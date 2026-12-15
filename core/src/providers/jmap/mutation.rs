use super::mailbox::{Context, SUBMISSION, Snapshot, argument, fill, ids};
use super::query::string;
use super::*;
use serde_json::Map;
enum SubmissionReply {
    Created { update_failed: bool },
    NotCreated,
    MethodRefused,
}

fn submission_reply(reply: &Value, account: &str) -> Result<SubmissionReply, &'static str> {
    const UNKNOWN: &str = "jmap_submission_unconfirmed";
    // This request has exactly one method call. RFC 8621 §7.5 allows an
    // implicit Email/set response after its result, with the same call ID.
    let replies = reply["methodResponses"].as_array().ok_or(UNKNOWN)?;
    let (primary, rest) = replies.split_first().ok_or(UNKNOWN)?;
    if primary.as_array().is_none_or(|parts| parts.len() != 3) || primary[2] != "0" {
        return Err(UNKNOWN);
    }
    let args = &primary[1];
    if primary[0] == "error" {
        // A method-level serverPartialFail explicitly allows partial changes.
        // Only recognize standard errors that guarantee no changes (RFC 8620 §3.6.2).
        if rest.is_empty()
            && args.get("accountId").is_none_or(|id| id == account)
            && matches!(
                args["type"].as_str(),
                Some(
                    "forbidden"
                        | "invalidArguments"
                        | "invalidResultReference"
                        | "unknownMethod"
                        | "accountNotFound"
                        | "accountReadOnly"
                        | "accountNotSupportedByMethod"
                        | "stateMismatch"
                        | "requestTooLarge"
                        | "serverUnavailable"
                        | "serverFail"
                )
            )
        {
            return Ok(SubmissionReply::MethodRefused);
        }
        return Err(UNKNOWN);
    }
    if primary[0] != "EmailSubmission/set" || args["accountId"] != account {
        return Err(UNKNOWN);
    }
    enum ImplicitUpdate {
        None,
        Applied,
        Failed,
    }
    fn valid_error(args: &Value) -> bool {
        args["type"]
            .as_str()
            .is_some_and(|kind| !kind.is_empty() && kind.bytes().all(|b| b.is_ascii_graphic()))
            && args.get("description").is_none_or(Value::is_string)
    }
    let update = match rest {
        [] => ImplicitUpdate::None,
        [implicit]
            if implicit.as_array().is_some_and(|parts| parts.len() == 3) && implicit[2] == "0" =>
        {
            let args = &implicit[1];
            match implicit[0].as_str() {
                Some("error")
                    if valid_error(args)
                        && args.get("accountId").is_none_or(|id| id == account) =>
                {
                    ImplicitUpdate::Failed
                }
                Some("Email/set") if args["accountId"] == account => {
                    let has_entries = |key: &str| match &args[key] {
                        Value::Null => Ok(false),
                        Value::Object(map) => Ok(!map.is_empty()),
                        _ => Err(UNKNOWN),
                    };
                    // onSuccessUpdateEmail requested updates only.
                    if has_entries("created")?
                        || has_entries("notCreated")?
                        || has_entries("notDestroyed")?
                        || !(args["destroyed"].is_null()
                            || args["destroyed"].as_array().is_some_and(Vec::is_empty))
                    {
                        return Err(UNKNOWN);
                    }
                    match (has_entries("updated")?, has_entries("notUpdated")?) {
                        (false, false) => ImplicitUpdate::None,
                        (true, false) => ImplicitUpdate::Applied,
                        (false, true) => ImplicitUpdate::Failed,
                        (true, true) => return Err(UNKNOWN),
                    }
                }
                _ => return Err(UNKNOWN),
            }
        }
        _ => return Err(UNKNOWN),
    };
    // A create result for any other key cannot confirm this single submission.
    fn item(map: &Value) -> Result<Option<&Value>, &'static str> {
        if map.is_null() || map.as_object().is_some_and(|m| m.is_empty()) {
            return Ok(None);
        }
        let map = map.as_object().filter(|m| m.len() == 1).ok_or(UNKNOWN)?;
        Ok(Some(
            map.get("send")
                .filter(|item| item.is_object())
                .ok_or(UNKNOWN)?,
        ))
    }
    match (item(&args["created"])?, item(&args["notCreated"])?) {
        (Some(created), None)
            if created["id"].as_str().is_some_and(|id| {
                (1..=255).contains(&id.len())
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            }) =>
        {
            Ok(SubmissionReply::Created {
                update_failed: matches!(update, ImplicitUpdate::Failed),
            })
        }
        (None, Some(refusal)) if valid_error(refusal) && matches!(update, ImplicitUpdate::None) => {
            Ok(SubmissionReply::NotCreated)
        }
        _ => Err(UNKNOWN),
    }
}
fn sender_identity(bytes: &[u8], identities: &Value) -> Result<String, &'static str> {
    let (headers, _) = mailparse::parse_headers(bytes).map_err(|_| "jmap_invalid_message")?;
    let wanted = crate::message::envelope::sender(&headers).map_err(|_| "jmap_invalid_message")?;
    let rows = identities.as_array().ok_or("jmap_invalid_response")?;
    let chosen = if let Some(wanted) = wanted {
        rows.iter()
            .find(|value| string(&value["email"]).eq_ignore_ascii_case(&wanted))
    } else {
        rows.iter()
            .find(|value| value["isDefault"] == true)
            .or_else(|| rows.first())
    };
    chosen
        .map(|value| string(&value["id"]).to_owned())
        .filter(|id| !id.is_empty())
        .ok_or("jmap_sender_unavailable")
}
fn has(values: &Value, wanted: &str) -> bool {
    values
        .as_array()
        .into_iter()
        .flatten()
        .any(|v| string(v).eq_ignore_ascii_case(wanted))
}
fn patch(
    added: &Value,
    removed: &Value,
    roles: &Value,
    membership: Option<&Value>,
) -> Result<Value, &'static str> {
    let mut result = Map::new();
    for (label, key, on, off) in [
        ("UNREAD", "keywords/$seen", Value::Null, json!(true)),
        ("STARRED", "keywords/$flagged", json!(true), Value::Null),
    ] {
        if has(added, label) {
            result.insert(key.into(), on);
        }
        if has(removed, label) {
            result.insert(key.into(), off);
        }
    }
    let mut movement = None;
    if has(removed, "INBOX") {
        movement = Some(("archive", "inbox", false));
    }
    if has(added, "INBOX") {
        movement = Some(("inbox", "archive", false));
    }
    if has(removed, "TRASH") {
        movement = Some(("inbox", "trash", false));
    }
    if has(added, "TRASH") {
        movement = Some(("trash", "", true));
    }
    if has(added, "SPAM") {
        movement = Some(("junk", "", true));
    }
    if let Some((to, from, replace)) = movement {
        let destination = string(&roles[to]);
        if destination.is_empty() {
            return Err("jmap_missing_mailbox");
        }
        let action = if to == "junk" { "spam" } else { to };
        if !applies_to_action(action, roles, membership) {
            return Ok(Value::Object(result));
        }
        if replace {
            result.insert("mailboxIds".into(), json!({destination:true}));
        } else {
            result.insert(format!("mailboxIds/{}", pointer(destination)), json!(true));
            let source = string(&roles[from]);
            if !source.is_empty() && source != destination {
                result.insert(format!("mailboxIds/{}", pointer(source)), Value::Null);
            }
        }
        if to == "junk" {
            result.insert("keywords/$junk".into(), json!(true));
            result.insert("keywords/$notjunk".into(), Value::Null);
        }
    }
    Ok(Value::Object(result))
}
fn pointer(value: &str) -> String {
    value.replace('~', "~0").replace('/', "~1")
}
fn can_send(snapshot: &Snapshot) -> bool {
    snapshot.document["capabilities"][SUBMISSION].is_object()
        && snapshot.document["accounts"][&snapshot.account]["accountCapabilities"][SUBMISSION]
            .is_object()
}
pub(super) fn learns_junk(snapshot: &Snapshot) -> bool {
    snapshot.document["capabilities"]["urn:stalwart:jmap"].is_object()||snapshot.document["accounts"][&snapshot.account]["accountCapabilities"]["urn:stalwart:jmap"].is_object()
        ||url(string(&snapshot.document["apiUrl"])).ok().and_then(|u|u.host_str().map(str::to_owned)).is_some_and(|h|h.ends_with(".fastmail.com"))
}
/// Whether a conversation member has a real provider mutation for this action.
/// Shared by preview expansion and Task 5's patch path.
/// Unknown membership (the desktop's direct-action path) does not exclude a
/// target. Without an Inbox role we likewise cannot classify non-Inbox mail.
/// A known empty membership is different: it excludes archive when Inbox exists.
pub(super) fn applies_to_action(action: &str, roles: &Value, membership: Option<&Value>) -> bool {
    let Some(membership) = membership else {
        return true;
    };
    let has = |role: &str| membership[string(&roles[role])] == true;
    match action {
        "archive" => string(&roles["inbox"]).is_empty() || has("inbox"),
        "spam" => !has("sent"),
        _ => true,
    }
}
impl Session {
    /// Internal mail executor: targets were already expanded and filtered by
    /// the reviewed action plan. Never consult mutable membership caches here.
    /// The desktop mutation entry point retains its established semantics.
    pub(crate) async fn execute_planned_action(
        &self,
        method: &str,
        params: &Value,
        roles: &Value,
    ) -> Result<Value, &'static str> {
        if !matches!(method, "jmap.batchModify" | "jmap.trash") {
            return Err("invalid_params");
        }
        let targets = super::mailbox::action_ids(&params["ids"])?;
        let context = self.context(text(params, "accountId")?)?;
        if context.rejected.load(std::sync::atomic::Ordering::Acquire) {
            return Err("jmap_unauthorized");
        }
        let snapshot = self.snapshot(text(params, "accountId")?, &context).await?;
        let (added, removed) = if method == "jmap.trash" {
            (json!(["TRASH"]), json!([]))
        } else {
            (
                params["addLabelIds"].clone(),
                params["removeLabelIds"].clone(),
            )
        };
        if has(&added, "SPAM") && !learns_junk(&snapshot) {
            return Err("jmap_spam_unavailable");
        }
        // All patches are validated before the first network mutation.
        let change = patch(&added, &removed, roles, None)?;
        if change.as_object().is_none_or(|change| change.is_empty()) {
            return Err("invalid_params");
        }
        let mut succeeded = Vec::new();
        for chunk in targets.chunks(snapshot.limit("maxObjectsInSet", 128)) {
            let update: Map<String, Value> = chunk
                .iter()
                .map(|id| (id.clone(), change.clone()))
                .collect();
            let result = async {
                let reply = self
                    .api(
                        &context,
                        &snapshot,
                        json!([["Email/set",{"accountId":snapshot.account,"update":update},"0"]]),
                        false,
                    )
                    .await?;
                let result = argument(&reply, "0", "Email/set")?;
                let updated = match &result["updated"] {
                    Value::Null => None,
                    Value::Object(map) => Some(map),
                    _ => return Err("jmap_invalid_response"),
                };
                let failed = match &result["notUpdated"] {
                    Value::Null => None,
                    Value::Object(map) => Some(map),
                    _ => return Err("jmap_invalid_response"),
                };
                let mut seen = std::collections::HashSet::new();
                for id in updated.into_iter().chain(failed).flat_map(|m| m.keys()) {
                    if !chunk.contains(id) || !seen.insert(id) {
                        return Err("jmap_invalid_response");
                    }
                }
                if seen.len() != chunk.len() {
                    return Err("jmap_invalid_response");
                }
                Ok::<_, &'static str>(
                    chunk
                        .iter()
                        .filter(|id| updated.is_some_and(|m| m.contains_key(*id)))
                        .cloned()
                        .collect::<Vec<_>>(),
                )
            }
            .await;
            match result {
                Ok(ids) => succeeded.extend(ids),
                // Unknown delivery: retain earlier acknowledgements, stop, and
                // report this chunk and every unsent target as failed.
                Err(_) => break,
            }
        }
        if !succeeded.is_empty() {
            if let Ok(mut summaries) = context.summaries.lock() {
                summaries.clear();
            }
            if let Ok(mut blocks) = context.blocks.lock() {
                blocks.clear();
            }
        }
        let failed: Vec<_> = targets
            .iter()
            .filter(|id| !succeeded.contains(id))
            .collect();
        Ok(json!({"succeededIds":succeeded,"failedIds":failed}))
    }

    pub(super) async fn mutation(
        &self,
        context: &Context,
        snapshot: &Snapshot,
        method: &str,
        params: &Value,
        phase: &mut SendPhase,
    ) -> Result<Value, &'static str> {
        match method {
            "jmap.modify" | "jmap.batchModify" | "jmap.trash" | "jmap.untrash" => {
                let targets = if params["ids"].is_array() {
                    ids(&params["ids"])?
                } else {
                    vec![text(params, "id")?.to_owned()]
                };
                let mut added = params["addLabelIds"].clone();
                let mut removed = params["removeLabelIds"].clone();
                if method == "jmap.trash" {
                    added = json!(["TRASH"]);
                    removed = json!([]);
                }
                if method == "jmap.untrash" {
                    added = json!([]);
                    removed = json!(["TRASH"]);
                }
                if has(&added, "SPAM") && !learns_junk(snapshot) {
                    return Err("jmap_spam_unavailable");
                }
                let mut updates = Map::new();
                {
                    let held = context.memberships.lock().map_err(|_| "session_failed")?;
                    for id in &targets {
                        let patch = patch(
                            &added,
                            &removed,
                            &snapshot.roles,
                            if targets.len() > 1 {
                                held.get(id)
                            } else {
                                None
                            },
                        )?;
                        if patch.as_object().is_some_and(|v| !v.is_empty()) {
                            updates.insert(id.clone(), patch);
                        }
                    }
                }
                let changes: Vec<_> = updates.into_iter().collect();
                for chunk in changes.chunks(snapshot.limit("maxObjectsInSet", 128)) {
                    let update: Map<String, Value> = chunk.iter().cloned().collect();
                    let reply=self.api(context,snapshot,json!([["Email/set",{"accountId":snapshot.account,"update":update},"0"]]),false).await?;
                    let result = argument(&reply, "0", "Email/set")?;
                    if let Some(errors) = result["notUpdated"].as_object() {
                        for error in errors.values() {
                            if !(targets.len() > 1 && error["type"] == "notFound") {
                                return Err("jmap_update_failed");
                            }
                        }
                    }
                }
                context
                    .summaries
                    .lock()
                    .map_err(|_| "session_failed")?
                    .clear();
                context.blocks.lock().map_err(|_| "session_failed")?.clear();
                Ok(Value::Null)
            }
            "jmap.sendAs" => self.identities(context, snapshot).await,
            "jmap.send" | "jmap.saveDraft" => {
                self.compose(context, snapshot, params, method == "jmap.send", phase)
                    .await
            }
            _ => Err("method_not_found"),
        }
    }
    async fn identities(
        &self,
        context: &Context,
        snapshot: &Snapshot,
    ) -> Result<Value, &'static str> {
        if !can_send(snapshot) {
            return Ok(json!([]));
        }
        let reply = self
            .api(
                context,
                snapshot,
                json!([["Identity/get",{"accountId":snapshot.account,"ids":null},"0"]]),
                true,
            )
            .await?;
        let rows = argument(&reply, "0", "Identity/get")?["list"]
            .as_array()
            .ok_or("jmap_invalid_response")?;
        Ok(json!(rows.iter().filter(|v|!string(&v["id"]).is_empty()&&!string(&v["email"]).is_empty()).map(|v|json!({"id":v["id"],"email":v["email"],"displayName":string(&v["name"]),"isPrimary":string(&v["email"]).eq_ignore_ascii_case(&snapshot.address),"isDefault":string(&v["email"]).eq_ignore_ascii_case(&snapshot.address)})).collect::<Vec<_>>()))
    }
    async fn compose(
        &self,
        context: &Context,
        snapshot: &Snapshot,
        params: &Value,
        send: bool,
        phase: &mut SendPhase,
    ) -> Result<Value, &'static str> {
        let raw = text(params, "raw")?;
        if raw.is_empty() || raw.len() > 24 * 1024 * 1024 {
            return Err("jmap_invalid_message");
        }
        let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(raw.trim_end_matches('='))
            .map_err(|_| "jmap_invalid_message")?;
        let ceiling = snapshot.document["capabilities"][mailbox::CORE]["maxSizeUpload"]
            .as_u64()
            .unwrap_or(0);
        if bytes.len() > MAX_BODY || (ceiling > 0 && bytes.len() as u64 > ceiling) {
            return Err("jmap_request_too_large");
        }
        if string(&snapshot.roles["drafts"]).is_empty()
            || (send && string(&snapshot.roles["sent"]).is_empty())
        {
            return Err("jmap_missing_mailbox");
        }
        if send && !can_send(snapshot) {
            return Err("jmap_send_unavailable");
        }
        let identity = if send {
            let identities = self.identities(context, snapshot).await?;
            sender_identity(&bytes, &identities)?
        } else {
            String::new()
        };
        let endpoint = fill(
            string(&snapshot.document["uploadUrl"]),
            &[("accountId", &snapshot.account)],
        );
        let mut request = prepare(
            &json!({"verb":"upload","url":endpoint,"credential":snapshot.credential,"body":""}),
        )?;
        request.body = Some(bytes);
        mailbox::active(context)?;
        let uploaded = {
            let _slot = snapshot
                .uploads
                .acquire()
                .await
                .map_err(|_| "session_failed")?;
            mailbox::active(context)?;
            execute(self.client.as_ref().map_err(|e| *e)?, request).await?
        };
        if uploaded["status"] == 401 {
            return Err("jmap_unauthorized");
        }
        if !uploaded["status"]
            .as_u64()
            .is_some_and(|s| (200..300).contains(&s))
        {
            return Err("jmap_upload_failed");
        }
        let blob: Value =
            serde_json::from_str(string(&uploaded["body"])).map_err(|_| "jmap_invalid_response")?;
        let blob = string(&blob["blobId"]);
        if blob.is_empty() {
            return Err("jmap_upload_failed");
        }
        let imported=self.api(context,snapshot,json!([["Email/import",{"accountId":snapshot.account,"emails":{"draft":{"blobId":blob,"mailboxIds":{string(&snapshot.roles["drafts"]):true},"keywords":{"$draft":true,"$seen":true}}}},"0"]]),false).await?;
        let imported = argument(&imported, "0", "Email/import")?;
        if imported["notCreated"]["draft"].is_object() {
            return Err("jmap_import_failed");
        }
        let new_id = string(&imported["created"]["draft"]["id"]);
        if new_id.is_empty() {
            return Err("jmap_import_failed");
        }
        let old_id = params["draftId"].as_str().unwrap_or("");
        if !send {
            let warning = if !old_id.is_empty()
                && old_id != new_id
                && self.destroy(context, snapshot, old_id).await.is_err()
            {
                "The draft was saved, but its previous copy could not be removed"
            } else {
                ""
            };
            return Ok(json!({"saved":true,"draftId":new_id,"warning":warning}));
        }
        let mut moved = Map::new();
        moved.insert(
            format!("mailboxIds/{}", pointer(string(&snapshot.roles["sent"]))),
            json!(true),
        );
        moved.insert(
            format!("mailboxIds/{}", pointer(string(&snapshot.roles["drafts"]))),
            Value::Null,
        );
        moved.insert("keywords/$draft".into(), Value::Null);
        let calls = json!([["EmailSubmission/set",{"accountId":snapshot.account,"create":{"send":{"emailId":new_id,"identityId":identity}},"onSuccessUpdateEmail":{"#send":moved}},"0"]]);
        let submitted = self
            .api_with_phase(context, snapshot, calls, true, phase)
            .await
            .map_err(|_| "jmap_submission_unconfirmed")?;
        let update_failed = match submission_reply(&submitted, &snapshot.account)? {
            SubmissionReply::NotCreated => {
                *phase = SendPhase::NotSent;
                let _ = self.destroy(context, snapshot, new_id).await;
                return Err("jmap_submission_failed");
            }
            SubmissionReply::MethodRefused => {
                *phase = SendPhase::NotSent;
                return Err("jmap_submission_unconfirmed");
            }
            SubmissionReply::Created { update_failed } => update_failed,
        };
        *phase = SendPhase::Accepted;
        let mut result = json!({});
        if update_failed {
            result["warning"] = json!("Sent, but the Sent folder update failed");
        }
        if !old_id.is_empty() {
            if self.destroy(context, snapshot, old_id).await.is_ok() {
                result["draftRemoved"] = json!(true);
            } else {
                result["warning"] = json!("Sent, but the original draft could not be removed");
            }
        }
        Ok(result)
    }
    async fn destroy(
        &self,
        context: &Context,
        snapshot: &Snapshot,
        id: &str,
    ) -> Result<(), &'static str> {
        // Cleanup survives cancellation of the composer request. Dropping a
        // JoinHandle detaches its owned task; no UI/request borrow outlives it.
        let url = snapshot.document["apiUrl"].clone();
        let credential = snapshot.credential.clone();
        let account = snapshot.account.clone();
        let drafts = string(&snapshot.roles["drafts"]).to_owned();
        let sent = string(&snapshot.roles["sent"]).to_owned();
        let id = id.to_owned();
        mailbox::active(context)?;
        let retired = context.retired.clone();
        let client = self.client.as_ref().map_err(|e| *e)?.clone();
        let slots = snapshot.slots.clone();
        tokio::spawn(async move {
            let _slot = slots.acquire().await.map_err(|_| "session_failed")?;
            let call = async |method: &str, args: Value| {
                let body = json!({
                    "using": [mailbox::CORE, mailbox::MAIL],
                    "methodCalls": [[method, args, "0"]]
                });
                let request = prepare(&json!({
                    "verb": "call", "url": url, "credential": credential, "body": body.to_string()
                }))?;
                if retired.load(std::sync::atomic::Ordering::Acquire) {
                    return Err("jmap_cancelled");
                }
                let reply = execute(&client, request).await?;
                if reply["status"] != 200 {
                    return Err("jmap_cleanup_failed");
                }
                let result: Value = serde_json::from_str(string(&reply["body"]))
                    .map_err(|_| "jmap_cleanup_failed")?;
                if !result["methodResponses"]
                    .as_array()
                    .is_some_and(|responses| responses.len() == 1)
                {
                    return Err("jmap_cleanup_failed");
                }
                let args = argument(&result, "0", method)?;
                if args["accountId"] != account {
                    return Err("jmap_cleanup_failed");
                }
                Ok(args.clone())
            };
            let current = call("Email/get", json!({
                "accountId": account, "ids": [id], "properties": ["id", "mailboxIds", "keywords"]
            })).await?;
            let list = current["list"].as_array().ok_or("jmap_cleanup_failed")?;
            if list.is_empty() && current["notFound"] == json!([id]) {
                return Ok(());
            }
            let [item] = list.as_slice() else {
                return Err("jmap_cleanup_failed");
            };
            if item["id"] != id
                || current["notFound"] != json!([])
                || item["keywords"]["$draft"] != true
                || item["mailboxIds"][&drafts] != true
                || item["mailboxIds"][&sent] == true
            {
                return Err("jmap_cleanup_failed");
            }
            // Another client can send the draft after Email/get. Never retry
            // this delete against a newer state without checking the item again.
            let state = current["state"]
                .as_str()
                .filter(|s| (1..=4096).contains(&s.len()))
                .ok_or("jmap_cleanup_failed")?;
            let result = call(
                "Email/set",
                json!({
                    "accountId": account, "ifInState": state, "destroy": [id]
                }),
            )
            .await?;
            if result["destroyed"] == json!([id])
                || result["notDestroyed"][&id]["type"] == "notFound"
            {
                Ok(())
            } else {
                Err("jmap_cleanup_failed")
            }
        })
        .await
        .map_err(|_| "worker_failed")?
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encoded_from_names_select_only_the_actual_jmap_identity() {
        let identities = json!([{"id":"victim","email":"victim@example.org","isDefault":true},{"id":"alias","email":"alias@example.org"}]);
        for name in ["工 <victim@example.org>, Alias", "工, Lee"] {
            let payload = crate::message::compose::build(&json!({"from":"alias@example.org","fromName":name,"to":"to@example.org","body":"body"})).unwrap();
            let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
                .decode(payload["raw"].as_str().unwrap())
                .unwrap();
            assert_eq!(sender_identity(&bytes, &identities).unwrap(), "alias");
        }
        assert!(sender_identity(b"From: unapproved@example.org\r\n\r\nbody", &identities).is_err());
    }
    #[test]
    fn preview_applicability_and_patch_agree_for_missing_roles_and_membership() {
        for roles in [
            json!({"inbox":"I","archive":"A","sent":"S","junk":"J","trash":"T"}),
            json!({"archive":"A","sent":"S","junk":"J","trash":"T"}),
        ] {
            for membership in [
                None,
                Some(json!({})),
                Some(json!({"I":true})),
                Some(json!({"S":true})),
            ] {
                for (action, added, removed) in [
                    ("archive", json!([]), json!(["INBOX"])),
                    ("spam", json!(["SPAM"]), json!([])),
                ] {
                    let expected = match action {
                        "archive" => {
                            membership.is_none()
                                || roles["inbox"].is_null()
                                || membership.as_ref().is_some_and(|m| m["I"] == true)
                        }
                        _ => !membership.as_ref().is_some_and(|m| m["S"] == true),
                    };
                    assert_eq!(
                        applies_to_action(action, &roles, membership.as_ref()),
                        expected
                    );
                    assert_eq!(
                        !patch(&added, &removed, &roles, membership.as_ref())
                            .unwrap()
                            .as_object()
                            .unwrap()
                            .is_empty(),
                        expected
                    );
                }
            }
        }
    }
    #[test]
    fn conversation_move_does_not_archive_sent_or_train_on_own_reply() {
        let roles = json!({"inbox":"I","archive":"A","sent":"S","junk":"J","trash":"T"});
        assert_eq!(
            patch(
                &json!([]),
                &json!(["INBOX"]),
                &roles,
                Some(&json!({"S":true}))
            )
            .unwrap(),
            json!({})
        );
        assert_eq!(
            patch(
                &json!(["SPAM"]),
                &json!([]),
                &roles,
                Some(&json!({"S":true}))
            )
            .unwrap(),
            json!({})
        );
        assert_eq!(
            patch(&json!(["UNREAD"]), &json!([]), &roles, None).unwrap(),
            json!({"keywords/$seen":null})
        );
        assert!(patch(&json!(["TRASH"]), &json!([]), &json!({}), None).is_err());
    }
}
