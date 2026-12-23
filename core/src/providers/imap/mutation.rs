//! Native action planning and submission. Mutations are never retried.
use super::read::{Mailboxes, archive_folder, mailboxes, resolve};
use super::*;
use base64::engine::general_purpose::{STANDARD_NO_PAD, URL_SAFE_NO_PAD};
use std::collections::BTreeMap;
fn ids(p: &Value) -> Result<BTreeMap<(String, u32), Vec<u32>>> {
    let entries = p["ids"].as_array().ok_or("invalid_params")?;
    if entries.len() > 500 {
        return Err("invalid_params");
    }
    let mut groups: BTreeMap<(String, u32), Vec<u32>> = BTreeMap::new();
    for id in entries {
        let id = message_id(id.as_str().ok_or("invalid_params")?)?;
        groups
            .entry((id.folder.to_owned(), id.validity))
            .or_default()
            .push(id.uid);
    }
    Ok(groups)
}
fn strings(p: &Value, key: &str) -> Result<Vec<String>> {
    p[key]
        .as_array()
        .ok_or("invalid_params")?
        .iter()
        .map(|v| {
            let value = v.as_str().ok_or("invalid_params")?;
            quote(value)?;
            Ok(value.to_owned())
        })
        .collect()
}
/// `from_inbox` says every message comes from INBOX: only then may Gmail's
/// All Mail stand in for Archive, since moving out of a label there removes
/// that label rather than Inbox.
fn plan(
    method: &str,
    p: &Value,
    boxes: &Mailboxes,
    from_inbox: bool,
) -> Result<(Vec<String>, Vec<String>, Option<String>)> {
    if method == "imap.trash" {
        return Ok((vec![], vec![], Some(resolve(boxes, "\\Trash")?)));
    }
    if method == "imap.untrash" {
        return Ok((vec![], vec!["\\Deleted".into()], Some("INBOX".into())));
    }
    let added = strings(p, "addLabelIds")?;
    let removed = strings(p, "removeLabelIds")?;
    let has = |items: &[String], name: &str| items.iter().any(|v| v.eq_ignore_ascii_case(name));
    let target = if has(&removed, "INBOX") {
        added.first().cloned()
    } else {
        None
    };
    let mut add = Vec::new();
    let mut remove = Vec::new();
    let mut destination = None;
    if target.is_none() && has(&added, "UNREAD") {
        remove.push("\\Seen".into())
    }
    if has(&removed, "UNREAD") {
        add.push("\\Seen".into())
    }
    if target.is_none() && has(&added, "STARRED") {
        add.push("\\Flagged".into())
    }
    if has(&removed, "STARRED") {
        remove.push("\\Flagged".into())
    }
    if has(&removed, "INBOX") {
        destination = Some(if let Some(target) = target.clone() {
            quote(&target)?;
            target
        } else {
            archive_folder(boxes, from_inbox)?
        });
    }
    if target.is_none() {
        for (label, folder) in [("INBOX", "INBOX"), ("TRASH", "\\Trash"), ("SPAM", "\\Junk")] {
            if has(&added, label) {
                destination = Some(resolve(boxes, folder)?);
            }
        }
    }
    Ok((add, remove, destination))
}
fn encoded_mailbox(name: &str) -> Result<String> {
    if name.trim().is_empty() || name.len() > 4096 || !safe(name) {
        return Err("invalid_params");
    }
    let mut out = String::new();
    let mut run = Vec::new();
    fn flush(out: &mut String, run: &mut Vec<u8>) {
        if !run.is_empty() {
            out.push('&');
            out.push_str(&STANDARD_NO_PAD.encode(&*run).replace('/', ","));
            out.push('-');
            run.clear();
        }
    }
    for ch in name.chars() {
        if ch.is_ascii() {
            flush(&mut out, &mut run);
            if ch == '&' {
                out.push_str("&-")
            } else {
                out.push(ch)
            }
        } else {
            let mut buf = [0; 2];
            for unit in ch.encode_utf16(&mut buf) {
                run.extend_from_slice(&unit.to_be_bytes());
            }
        }
    }
    flush(&mut out, &mut run);
    Ok(out)
}
async fn append(w: &mut Wire, folder: &str, body: &[u8], flag: &str) -> Result<()> {
    write(
        w,
        format!(
            "O1 APPEND {} ({flag}) {{{}}}\r\n",
            quote(folder)?,
            body.len()
        )
        .as_bytes(),
    )
    .await?;
    continuation(w, "imap_command_failed").await?;
    write(w, body).await?;
    write(w, b"\r\n").await?;
    response(w, "O1", false).await?;
    Ok(())
}
async fn delete_uid(w: &mut Wire, uid: u32) -> Result<()> {
    command(w, &format!("UID STORE {uid} +FLAGS.SILENT (\\Deleted)")).await?;
    command(w, &format!("UID EXPUNGE {uid}")).await?;
    Ok(())
}
fn raw(p: &Value) -> Result<Vec<u8>> {
    let text = string(p, "raw")?;
    if text.len() > LIMIT * 4 / 3 + 4 {
        return Err("invalid_params");
    }
    let body = URL_SAFE_NO_PAD.decode(text).map_err(|_| "invalid_params")?;
    if body.is_empty() || body.len() > crate::message::MAX_MESSAGE {
        return Err("invalid_params");
    }
    Ok(body)
}
fn envelope(body: &[u8], fallback: &str) -> Result<(String, Vec<String>)> {
    let (headers, _) = mailparse::parse_headers(body).map_err(|_| "invalid_message")?;
    let from = crate::message::envelope::sender(&headers)?.unwrap_or_else(|| fallback.into());
    let mut recipients = Vec::new();
    for key in ["To", "Cc", "Bcc"] {
        for address in crate::message::envelope::addresses(&headers, key)? {
            if !recipients.contains(&address) {
                recipients.push(address);
            }
        }
    }
    if recipients.is_empty() {
        return Err("smtp_no_recipients");
    }
    Ok((from, recipients))
}
fn without_bcc(body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len());
    let mut headers = true;
    let mut omit = false;
    for line in body.split_inclusive(|b| *b == b'\n') {
        if headers {
            let content = line
                .strip_suffix(b"\n")
                .unwrap_or(line)
                .strip_suffix(b"\r")
                .unwrap_or(line.strip_suffix(b"\n").unwrap_or(line));
            if content.is_empty() {
                headers = false;
                omit = false;
            } else if !matches!(line.first(), Some(b' ' | b'\t')) {
                omit = content
                    .iter()
                    .position(|b| *b == b':')
                    .is_some_and(|at| content[..at].trim_ascii().eq_ignore_ascii_case(b"Bcc"));
            }
        }
        if !omit {
            out.extend_from_slice(line)
        }
    }
    out
}
pub(super) fn validate(method: &str, p: &Value) -> Result<()> {
    match method {
        "imap.createFolder" => {
            encoded_mailbox(string(p, "name")?)?;
        }
        "imap.renameFolder" => {
            let id = string(p, "id")?;
            if id.is_empty() {
                return Err("invalid_params");
            }
            quote(id)?;
            encoded_mailbox(string(p, "name")?)?;
        }
        "imap.deleteFolder" => {
            let id = string(p, "id")?;
            if id.is_empty() {
                return Err("invalid_params");
            }
            quote(id)?;
        }
        "imap.modify" => {
            ids(p)?;
            strings(p, "addLabelIds")?;
            strings(p, "removeLabelIds")?;
        }
        "imap.trash" | "imap.untrash" => {
            ids(p)?;
        }
        "imap.deleteDraft" => {
            message_id(string(p, "id")?)?;
        }
        "imap.saveDraft" | "imap.send" => {
            let body = raw(p)?;
            if method == "imap.saveDraft"
                && let Some(value) = p.get("draftId")
            {
                let id = value.as_str().ok_or("invalid_params")?;
                if !id.is_empty() {
                    // A legacy draft may be saved as a new copy. Its old UID
                    // is never used for cleanup.
                    if let Err(error) = message_id(id)
                        && error != "imap_message_expired"
                    {
                        return Err(error);
                    }
                }
            }
            if method == "imap.send" {
                smtp_data(&body)?;
                envelope(&body, "unused@example.org")?;
            }
        }
        _ => {}
    }
    Ok(())
}
pub(super) async fn call(method: &str, p: &Value, phase: &mut SendPhase) -> Result<Value> {
    call_planned(method, p, phase, None, None).await
}
pub(super) async fn call_planned(
    method: &str,
    p: &Value,
    phase: &mut SendPhase,
    planned: Option<&Mailboxes>,
    mut completed_folders: Option<&mut Vec<(String, u32)>>,
) -> Result<Value> {
    if method == "imap.send" {
        let body = raw(p)?;
        if p["oauth"] == true && p["settings"]["send"] == "graph" {
            let result =
                crate::auth::graph_send(&json!({"accountId":p["accountId"],"raw":p["raw"]}), phase)
                    .await?;
            *phase = SendPhase::Accepted;
            return Ok(result);
        }
        let (from, recipients) = envelope(&body, string(&p["settings"], "username")?)?;
        let mut submit = p.clone();
        submit["from"] = json!(from);
        submit["recipients"] = json!(recipients);
        submit["body"] = json!(STANDARD.encode(without_bcc(&body)));
        super::send(&submit, phase).await?;
        *phase = SendPhase::Accepted;
        let copy = async {
            let (mut w, key) = acquire(p).await?;
            let boxes = mailboxes(&mut w, p).await?;
            let folder = resolve(&boxes, "\\Sent")?;
            append(&mut w, &folder, &body, "\\Seen").await?;
            release(w, key).await;
            Ok::<_, &'static str>(())
        }
        .await;
        return Ok(
            json!({"sent":true,"warning":if copy.is_ok(){""}else{"Sent, but the copy for the Sent folder could not be saved"}}),
        );
    }
    // Validate every mutation's identifiers and bytes before connecting.
    let folder_command = match method {
        "imap.createFolder" => Some(format!(
            "CREATE {}",
            quote(&encoded_mailbox(string(p, "name")?)?)?
        )),
        "imap.renameFolder" => Some(format!(
            "RENAME {} {}",
            quote(string(p, "id")?)?,
            quote(&encoded_mailbox(string(p, "name")?)?)?
        )),
        "imap.deleteFolder" => {
            let id = string(p, "id")?;
            if id.is_empty() {
                return Err("invalid_params");
            }
            Some(format!("DELETE {}", quote(id)?))
        }
        _ => None,
    };
    let groups = if matches!(method, "imap.modify" | "imap.trash" | "imap.untrash") {
        let groups = ids(p)?;
        if method == "imap.modify" {
            strings(p, "addLabelIds")?;
            strings(p, "removeLabelIds")?;
        }
        Some(groups)
    } else {
        None
    };
    let draft = if method == "imap.saveDraft" {
        Some(raw(p)?)
    } else {
        None
    };
    let deleting = if method == "imap.deleteDraft" {
        Some(message_id(string(p, "id")?)?)
    } else {
        None
    };
    let (mut w, key) = acquire(p).await?;
    let result = if let Some(command_text) = folder_command {
        command(&mut w, &command_text).await?;
        read::invalidate().await;
        json!({})
    } else {
        let boxes = match planned {
            Some(boxes) => boxes.clone(),
            None => mailboxes(&mut w, p).await?,
        };
        let supports = |name| {
            boxes
                .capabilities
                .iter()
                .any(|v| v.eq_ignore_ascii_case(name))
        };
        let can_expunge = supports("UIDPLUS") || supports("IMAP4rev2");
        if let Some(groups) = groups {
            let from_inbox = groups
                .keys()
                .all(|(folder, _)| folder.eq_ignore_ascii_case("INBOX"));
            let (add, remove, destination) = plan(method, p, &boxes, from_inbox)?;
            let can_move = supports("MOVE") || supports("IMAP4rev2");
            // Refuse the whole plan before changing flags or copying any group.
            if !can_move
                && !can_expunge
                && destination
                    .as_ref()
                    .is_some_and(|target| groups.keys().any(|(folder, _)| folder != target))
            {
                return Err("imap_command_failed");
            }
            for ((folder, validity), uids) in groups {
                select_current(&mut w, &folder, validity).await?;
                let set = uids
                    .iter()
                    .map(u32::to_string)
                    .collect::<Vec<_>>()
                    .join(",");
                for (mode, flags) in [("+", &add), ("-", &remove)] {
                    if !flags.is_empty() {
                        command(
                            &mut w,
                            &format!("UID STORE {set} {mode}FLAGS.SILENT ({})", flags.join(" ")),
                        )
                        .await?;
                    }
                }
                if let Some(target) = &destination
                    && target != &folder
                {
                    if can_move {
                        command(&mut w, &format!("UID MOVE {set} {}", quote(target)?)).await?;
                    } else {
                        command(&mut w, &format!("UID COPY {set} {}", quote(target)?)).await?;
                        command(
                            &mut w,
                            &format!("UID STORE {set} +FLAGS.SILENT (\\Deleted)"),
                        )
                        .await?;
                        command(&mut w, &format!("UID EXPUNGE {set}")).await?;
                    }
                }
                // Record only a fully acknowledged group. Keep the ledger
                // outside this future so later errors and deadline cancellation
                // cannot discard earlier successes or invite their retry.
                if let Some(completed) = completed_folders.as_mut() {
                    completed.push((folder, validity));
                }
            }
            json!({})
        } else if let Some(body) = draft {
            let folder = resolve(&boxes, "\\Drafts")?;
            append(&mut w, &folder, &body, "\\Draft").await?;
            let warning = if let Some(id) = p["draftId"].as_str().filter(|id| !id.is_empty()) {
                if let Ok(previous) = message_id(id)
                    && previous.folder == folder
                {
                    let cleanup = async {
                        if !can_expunge {
                            return Err("imap_command_failed");
                        }
                        select_current(&mut w, &folder, previous.validity).await?;
                        delete_uid(&mut w, previous.uid).await
                    }
                    .await;
                    if cleanup.is_err() {
                        // A failed command can leave unread replies on this wire.
                        return Ok(
                            json!({"saved":true,"warning":"The updated draft was saved, but the old copy could not be removed"}),
                        );
                    }
                    ""
                } else {
                    "The updated draft was saved, but the old copy could not be identified"
                }
            } else {
                ""
            };
            json!({"saved":true,"warning":warning})
        } else if let Some(id) = deleting {
            if !can_expunge {
                return Err("imap_command_failed");
            }
            select_current(&mut w, id.folder, id.validity).await?;
            delete_uid(&mut w, id.uid).await?;
            json!({})
        } else {
            return Err("method_not_found");
        }
    };
    release(w, key).await;
    Ok(result)
}
#[cfg(test)]
mod tests;
