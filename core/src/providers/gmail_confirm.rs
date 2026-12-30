//! Settles a send whose answer was lost by looking for the message in Sent.
//! Read-only: it can prove that Gmail accepted a message, never that it did not.
use super::{AccountSession, Session, gmail_http, quota_cost, refresh_grant};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use mailparse::{MailHeaderMap, ParsedMail};
use serde_json::{Value, json};
use std::{collections::HashSet, sync::Arc, time::Duration};

// The outbox gives a delivery one minute, of which the send itself may use 20
// seconds. Gmail can also list a message a moment after accepting it.
const BUDGET: Duration = Duration::from_secs(30);
const BEFORE_DEADLINE: Duration = Duration::from_secs(5);
// Gmail's answer carries the message as base64 within the 16 MiB read limit.
const MAX_RAW: usize = 15 * 1024 * 1024;
const READ_DEADLINE: Duration = Duration::from_secs(10);
#[cfg(not(test))]
const WAITS: [Duration; 4] = [
    Duration::ZERO,
    Duration::from_secs(2),
    Duration::from_secs(5),
    Duration::from_secs(10),
];
#[cfg(test)]
const WAITS: [Duration; 2] = [Duration::ZERO, Duration::from_millis(10)];

/// What identifies a message in Gmail's own copy. Gmail replaces the Message-ID
/// and Date of a message sent through its API, so neither can.
#[derive(PartialEq)]
struct Content {
    addresses: [Vec<String>; 5],
    subject: String,
    parts: Vec<Part>,
}

#[derive(PartialEq)]
struct Part {
    kind: String,
    filename: String,
    body: Vec<u8>,
}

impl Content {
    fn parse(raw: &str) -> Option<Self> {
        let bytes = URL_SAFE_NO_PAD.decode(raw.trim_end_matches('=')).ok()?;
        let mail = mailparse::parse_mail(&bytes).ok()?;
        let mut parts = Vec::new();
        collect(&mail, 0, &mut parts)?;
        Some(Self {
            // Batches of one announcement can differ in Bcc alone.
            addresses: [
                addresses(&mail, "From")?,
                addresses(&mail, "Reply-To")?,
                addresses(&mail, "To")?,
                addresses(&mail, "Cc")?,
                addresses(&mail, "Bcc")?,
            ],
            subject: mail
                .headers
                .get_first_value("Subject")
                .unwrap_or_default()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" "),
            parts,
        })
    }

    /// Decoding a large message must not hold up the async runtime.
    async fn from_raw(raw: String) -> Option<Self> {
        tokio::task::spawn_blocking(move || Self::parse(&raw))
            .await
            .ok()
            .flatten()
    }
}

fn addresses(mail: &ParsedMail<'_>, name: &str) -> Option<Vec<String>> {
    let mut found = Vec::new();
    for header in mail.headers.get_all_headers(name) {
        for address in mailparse::addrparse_header(header).ok()?.iter() {
            match address {
                mailparse::MailAddr::Single(one) => found.push(one.addr.to_lowercase()),
                mailparse::MailAddr::Group(group) => {
                    found.extend(group.addrs.iter().map(|one| one.addr.to_lowercase()));
                }
            }
        }
    }
    found.sort();
    Some(found)
}

fn collect(mail: &ParsedMail<'_>, depth: usize, parts: &mut Vec<Part>) -> Option<()> {
    if depth > 32 {
        return None;
    }
    if mail.subparts.is_empty() {
        let kind = mail.ctype.mimetype.to_lowercase();
        let mut body = mail.get_body_raw().ok()?;
        if kind.starts_with("text/") {
            // Transports may rewrite line endings and the final newline.
            body.retain(|byte| *byte != b'\r');
            body.truncate(body.trim_ascii_end().len());
        }
        let filename = mail
            .get_content_disposition()
            .params
            .get("filename")
            .cloned()
            .unwrap_or_default();
        parts.push(Part {
            kind,
            filename,
            body,
        });
    }
    for child in &mail.subparts {
        collect(child, depth + 1, parts)?;
    }
    Some(())
}

/// The newest messages in Sent just before a send. Only a message listed above
/// all of them can be that send, whatever this computer's clock says.
pub(super) struct Sent {
    session: Arc<AccountSession>,
    account: String,
    before: Vec<String>,
}

impl Sent {
    /// `None` when Sent cannot be read or the message is too large to compare:
    /// the send goes ahead, and a lost answer then stays unknown.
    pub(super) async fn before_send(gmail: &Session, params: &Value) -> Option<Self> {
        if params["raw"].as_str()?.len() > MAX_RAW {
            return None;
        }
        let account = params["accountId"].as_str()?.to_lowercase();
        if !registered(&account).await {
            return None;
        }
        let mut sent = Self {
            session: gmail.account(&account).ok()?,
            account,
            before: Vec::new(),
        };
        let rows = tokio::time::timeout(BEFORE_DEADLINE, sent.list())
            .await
            .ok()?
            .ok()?;
        sent.before = rows.into_iter().map(|(id, _)| id).collect();
        Some(sent)
    }

    /// Gmail's copy of the message in `params`, or `None` while its fate stays
    /// unknown.
    pub(super) async fn find(&self, params: &Value) -> Option<Value> {
        let wanted = Content::from_raw(params["raw"].as_str()?.to_owned()).await?;
        let thread = params["threadId"].as_str().filter(|id| !id.is_empty());
        let mut compared = HashSet::new();
        tokio::time::timeout(BUDGET, async {
            for wait in WAITS {
                tokio::time::sleep(wait).await;
                // A mailbox signed out or removed meanwhile is not read again.
                if self.session.check().is_err() || !registered(&self.account).await {
                    return None;
                }
                // A failed read proves nothing; the network may be back next time.
                if let Ok(Some(message)) = self.look(&wanted, thread, &mut compared).await {
                    return Some(message);
                }
            }
            None
        })
        .await
        .ok()
        .flatten()
    }

    async fn look(
        &self,
        wanted: &Content,
        thread: Option<&str>,
        compared: &mut HashSet<String>,
    ) -> Result<Option<Value>, &'static str> {
        let rows = self.list().await?;
        let new = rows.iter().position(|(id, _)| self.before.contains(id));
        let new = match new {
            Some(end) => &rows[..end],
            None if self.before.is_empty() => &rows[..],
            // Nothing marks where the older messages start.
            None => return Ok(None),
        };
        for (id, found) in new {
            if compared.contains(id) || thread.is_some_and(|thread| found != thread) {
                continue;
            }
            let query = [("format".into(), "raw".into())];
            let message = match self.get(&["messages", id], &query).await {
                Ok(message) => message,
                Err("gmail_session_invalidated") => return Err("gmail_session_invalidated"),
                Err("gmail_response_too_large") => {
                    compared.insert(id.clone());
                    continue;
                }
                Err(_) => continue,
            };
            compared.insert(id.clone());
            let Some(raw) = message["raw"].as_str() else {
                continue;
            };
            if Content::from_raw(raw.to_owned()).await.as_ref() == Some(wanted) {
                return Ok(Some(json!({"id":id,"threadId":found})));
            }
        }
        Ok(None)
    }

    /// Message and thread ids, newest first. The label lists a message at
    /// once, where Gmail's search index can lag.
    async fn list(&self) -> Result<Vec<(String, String)>, &'static str> {
        let query = [
            ("labelIds".into(), "SENT".into()),
            ("maxResults".into(), "10".into()),
        ];
        let sent = self.get(&["messages"], &query).await?;
        Ok(sent["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|row| {
                let thread = row["threadId"].as_str().unwrap_or("");
                Some((row["id"].as_str()?.to_owned(), thread.to_owned()))
            })
            .collect())
    }

    /// Reads only through the session held since before the send. It issues no
    /// token once signed out; looking it up again would start a new one.
    async fn get(&self, path: &[&str], query: &[(String, String)]) -> Result<Value, &'static str> {
        self.session.pace(quota_cost("gmail.read")).await?;
        let token = self
            .session
            .token_with(|| refresh_grant(self.account.clone()))
            .await?;
        let answer =
            tokio::time::timeout(READ_DEADLINE, gmail_http::get(path, query, &token.value))
                .await
                .map_err(|_| "gmail_timeout")?;
        self.session.check()?;
        if answer == Err("gmail_unauthorized") {
            self.session.reject(&token).await?;
        }
        answer
    }
}

async fn registered(account: &str) -> bool {
    let Ok(Ok(accounts)) = tokio::task::spawn_blocking(crate::account::list_readonly).await else {
        return false;
    };
    accounts["accounts"].as_array().is_some_and(|entries| {
        entries
            .iter()
            .any(|a| a["id"] == account && a["provider"] == "gmail")
    })
}
