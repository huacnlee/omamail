//! Durable delayed sends. Every delivery is attempted once, in account order.
//! A restart never resumes a send: queued mail is recoverable and an interrupted
//! delivery is unknown, because a lost acknowledgement cannot prove non-delivery.
use crate::providers::SendPhase;
use futures_util::{FutureExt, future::BoxFuture};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{Notify, broadcast};
pub mod delivery;
mod ipc;
mod storage;
#[cfg(test)]
mod tests;
pub type Executor =
    Arc<dyn Fn(Value) -> BoxFuture<'static, Result<Value, &'static str>> + Send + Sync>;
type PhasedExecutor = Arc<
    dyn for<'a> Fn(Value, &'a mut SendPhase) -> BoxFuture<'a, Result<Value, &'static str>>
        + Send
        + Sync,
>;
static SERIAL: AtomicU64 = AtomicU64::new(0);
const MAX_ENTRIES: usize = 65536;
const MAX_RECOVERABLE: usize = 128;
struct State {
    entries: Vec<Value>,
    loaded: bool,
    workers: HashSet<String>,
    revision: u64,
}
struct Inner {
    state: tokio::sync::Mutex<State>,
    executor: PhasedExecutor,
    events: broadcast::Sender<Value>,
    wake: Notify,
    stopping: AtomicBool,
    root: Option<PathBuf>,
    lease: Mutex<Option<Arc<storage::Lease>>>,
    writer: Arc<storage::Writer>,
    jobs: Mutex<Vec<tokio::task::JoinHandle<()>>>,
}
pub struct Outbox {
    inner: Arc<Inner>,
    compose_gate: tokio::sync::Mutex<()>,
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}
fn text<'a>(value: &'a Value, key: &str) -> Result<&'a str, &'static str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty() && v.len() <= 1024 && !v.chars().any(char::is_control))
        .ok_or("outbox_invalid_params")
}
fn terminal(state: &str) -> bool {
    matches!(state, "sent" | "failed" | "unknown" | "cancelled")
}
fn summary(entry: &Value, payload: bool) -> Value {
    let mut copy = entry.clone();
    if !payload {
        copy.as_object_mut().unwrap().remove("payload");
    }
    copy
}
fn snapshot(state: &State, account: &str, payload: bool) -> Value {
    json!({"accountId":account,"revision":state.revision,"entries":state.entries.iter().filter(|entry|entry["accountId"]==account&&(payload||entry["acknowledged"]!=true)).map(|entry|summary(entry,payload)).collect::<Vec<_>>()})
}
fn emit(inner: &Inner, state: &State, account: &str) {
    let _ = inner.events.send(
        json!({"jsonrpc":"2.0","method":"outbox.changed","params":snapshot(state,account,false)}),
    );
}
async fn save(inner: &Inner, entries: &[Value]) -> Result<(), &'static str> {
    let root = inner.root.clone().map(Ok).unwrap_or_else(storage::home)?;
    let value = json!(entries);
    let writer = inner.writer.clone();
    let sequence = writer.reserve();
    let lease = inner
        .lease
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .ok_or("outbox_storage_unavailable")?;
    tokio::task::spawn_blocking(move || {
        let _lease = lease;
        writer.write(sequence, &root, &value)
    })
    .await
    .map_err(|_| "outbox_storage_unavailable")?
}
async fn load(inner: &Arc<Inner>, state: &mut State) -> Result<(), &'static str> {
    if state.loaded {
        return Ok(());
    }
    let root = inner.root.clone().map(Ok).unwrap_or_else(storage::home)?;
    let existing = inner
        .lease
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let (lease, value) = tokio::task::spawn_blocking(move || {
        let lease = match existing {
            Some(lease) => lease,
            None => Arc::new(storage::lease(&root)?),
        };
        let value = storage::read(&root)?;
        Ok::<_, &'static str>((lease, value))
    })
    .await
    .map_err(|_| "outbox_storage_unavailable")??;
    let entries = value
        .as_array()
        .filter(|entries| entries.len() <= MAX_ENTRIES)
        .ok_or("outbox_storage_invalid")?;
    let mut recovered = Vec::new();
    let mut ids = HashSet::new();
    for entry in entries {
        text(entry, "accountId")?;
        text(entry, "provider")?;
        let id = text(entry, "id")?;
        if !ids.insert((entry["accountId"].clone().to_string(), id.to_owned())) {
            return Err("outbox_storage_invalid");
        }
        let mut entry = entry.clone();
        if entry.get("digest").is_none()
            && let Some(payload) = entry.get("payload")
        {
            entry["digest"] = digest(payload);
        }
        if entry["state"] == "sent" {
            entry.as_object_mut().unwrap().remove("payload");
        }
        match entry["state"].as_str() {
            Some("queued") => {
                entry["state"] = json!("cancelled");
                entry["error"] = json!("outbox_recovered_unsent");
            }
            Some("sending") => {
                entry["state"] = json!("unknown");
                entry["error"] = json!("outbox_delivery_unknown");
            }
            Some(state) if terminal(state) => (),
            _ => return Err("outbox_storage_invalid"),
        }
        recovered.push(entry);
    }
    *inner.lease.lock().unwrap_or_else(|e| e.into_inner()) = Some(lease);
    save(inner, &recovered).await?;
    state.entries = recovered;
    ipc::listen(inner)?;
    state.loaded = true;
    Ok(())
}
impl Outbox {
    pub fn new(executor: Executor) -> Self {
        Self::with_root(executor, None)
    }
    fn with_root(executor: Executor, root: Option<PathBuf>) -> Self {
        Self::with_phased_executor(
            Arc::new(move |job, phase| {
                // Callers of the public executor API do not report wire progress.
                *phase = SendPhase::AwaitingReply;
                executor(job)
            }),
            root,
        )
    }
    pub(crate) fn with_phased_executor(executor: PhasedExecutor, root: Option<PathBuf>) -> Self {
        let (events, _) = broadcast::channel(128);
        Self {
            inner: Arc::new(Inner {
                state: tokio::sync::Mutex::new(State {
                    entries: vec![],
                    loaded: false,
                    workers: HashSet::new(),
                    revision: 0,
                }),
                executor,
                events,
                wake: Notify::new(),
                stopping: AtomicBool::new(false),
                root,
                lease: Mutex::new(None),
                writer: Arc::new(storage::Writer::default()),
                jobs: Mutex::new(vec![]),
            }),
            compose_gate: tokio::sync::Mutex::new(()),
        }
    }
    pub fn subscribe(&self) -> broadcast::Receiver<Value> {
        self.inner.events.subscribe()
    }
    /// Keep the owning runtime alive through the worker's durable terminal
    /// transition. Subscribe before inspecting state to avoid a lost wakeup.
    pub(crate) async fn wait_for_send(
        &self,
        account: &str,
        id: &str,
    ) -> Result<Value, &'static str> {
        let mut events = self.subscribe();
        loop {
            let value = self
                .shared_call("outbox.snapshot", &json!({"accountId":account,"sendId":id}))
                .await?;
            let entry = value["entries"]
                .as_array()
                .and_then(|entries| entries.first())
                .ok_or("outbox_not_found")?;
            if terminal(entry["state"].as_str().unwrap_or("")) {
                return Ok(value);
            }
            let received = tokio::select! {
                received = events.recv() => received,
                _ = tokio::time::sleep(Duration::from_millis(100)) => continue,
            };
            match received {
                Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => (),
                Err(broadcast::error::RecvError::Closed) => return Err("outbox_stopping"),
            }
        }
    }
    /// Serialize explicit-ID composition with its enqueue. Replays retain the
    /// original timestamp, MIME boundary and message ID; `call` remains the sole
    /// owner of digest conflict checks and exactly-once queue insertion.
    pub(crate) async fn enqueue_mail(
        &self,
        prepared: crate::mail::send::Prepared,
        send_id: Option<&str>,
    ) -> Result<Value, &'static str> {
        let _gate = self.compose_gate.lock().await;
        let account = prepared.account.id.clone();
        let provider = prepared.account.provider.id();
        let mut stamp = now();
        let id = match send_id {
            Some(id) => {
                text(&json!({"sendId":id}), "sendId")?;
                let snapshot = self
                    .shared_call("outbox.snapshot", &json!({"accountId":account,"sendId":id}))
                    .await?;
                if let Some(entry) = snapshot["entries"]
                    .as_array()
                    .and_then(|entries| entries.first())
                {
                    stamp = entry["order"].as_u64().ok_or("outbox_storage_invalid")?;
                }
                id.to_owned()
            }
            None => format!(
                "send-{stamp}-{}-{}",
                std::process::id(),
                SERIAL.fetch_add(1, Ordering::Relaxed)
            ),
        };
        let seed = id.clone();
        let payload = tokio::task::spawn_blocking(move || prepared.payload(stamp, &seed))
            .await
            .map_err(|_| "worker_failed")??;
        let answer = self.shared_call("outbox.enqueue", &json!({"accountId":account,"provider":provider,"sendId":id,"order":stamp,"payload":payload})).await?;
        Ok(
            json!({"dryRun":false,"executed":true,"accountId":account,"sendId":answer["id"],"outbox":answer["snapshot"]}),
        )
    }
    pub async fn call(&self, method: &str, params: &Value) -> Result<Value, &'static str> {
        // Raw RPC uses the same narrow owner bridge as prepared mail sends.
        // Unkeyed operations and payload recovery still require local ownership.
        if matches!(method, "outbox.enqueue" | "outbox.snapshot")
            && text(params, "sendId").is_ok()
            && params.get("includePayloads").is_none()
        {
            return self.shared_call(method, params).await;
        }
        self.inner.call(method, params).await
    }

    /// Only these idempotent, ID-bound operations may cross to the lease
    /// owner. Retrying submission reuses the exact persisted ID and digest.
    async fn shared_call(&self, method: &str, params: &Value) -> Result<Value, &'static str> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(25);
        loop {
            match self.inner.call(method, params).await {
                Err("outbox_in_use") => (),
                result => return result,
            }
            let root = self
                .inner
                .root
                .clone()
                .map(Ok)
                .unwrap_or_else(storage::home)?;
            match ipc::request(&root, method, params).await {
                Err("outbox_owner_unavailable") if tokio::time::Instant::now() < deadline => {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                result => return result,
            }
        }
    }
    pub async fn shutdown(&self) -> Result<(), &'static str> {
        self.inner.stopping.store(true, Ordering::Release);
        self.inner.wake.notify_waiters();
        let jobs = std::mem::take(&mut *self.inner.jobs.lock().unwrap_or_else(|e| e.into_inner()));
        for job in jobs {
            job.abort();
            let _ = job.await;
        }
        let mut state = self.inner.state.lock().await;
        if !state.loaded {
            return Ok(());
        }
        for entry in &mut state.entries {
            if entry["state"] == "queued" {
                entry["state"] = json!("cancelled");
                entry["error"] = json!("outbox_stopped_unsent");
            } else if entry["state"] == "sending" {
                entry["state"] = json!("unknown");
                entry["error"] = json!("outbox_delivery_unknown");
            }
        }
        save(&self.inner, &state.entries).await
    }
}
impl Inner {
    async fn call(self: &Arc<Self>, method: &str, params: &Value) -> Result<Value, &'static str> {
        let account = text(params, "accountId")?.to_owned();
        let fields = params.as_object().ok_or("outbox_invalid_params")?;
        let allowed: &[&str] = match method {
            "outbox.enqueue" => &[
                "accountId",
                "provider",
                "payload",
                "sendId",
                "order",
                "delaySeconds",
            ],
            "outbox.snapshot" => &["accountId", "includePayloads", "sendId"],
            "outbox.undo" | "outbox.forget" => &["accountId", "sendId"],
            "outbox.flush" | "outbox.abandon" => &["accountId"],
            _ => return Err("outbox_unknown_method"),
        };
        if fields.keys().any(|key| !allowed.contains(&key.as_str())) {
            return Err("outbox_invalid_params");
        }
        let mut state = self.state.lock().await;
        load(self, &mut state).await?;
        if method == "outbox.snapshot" {
            if params
                .get("includePayloads")
                .is_some_and(|v| !v.is_boolean())
            {
                return Err("outbox_invalid_params");
            }
            let wanted = params
                .get("sendId")
                .map(|_| text(params, "sendId"))
                .transpose()?;
            if params["includePayloads"] == true && wanted.is_none() {
                return Err("outbox_payload_id_required");
            }
            if let Some(id) = wanted
                && state.entries.iter().any(|entry| {
                    entry["accountId"] == account
                        && entry["id"] == id
                        && terminal(entry["state"].as_str().unwrap_or(""))
                })
            {
                // A delivery acknowledgement is authoritative only after this
                // transition is durable, including replies to another process.
                save(self, &state.entries).await?;
            }
            return Ok(if let Some(id) = wanted {
                json!({"accountId":account,"revision":state.revision,"entries":state.entries.iter().filter(|entry|entry["accountId"]==account&&entry["id"]==id).map(|entry|summary(entry,params["includePayloads"]==true)).collect::<Vec<_>>()})
            } else {
                snapshot(&state, &account, false)
            });
        }
        if self.stopping.load(Ordering::Acquire) {
            return Err("outbox_stopping");
        }
        let mut next = state.entries.clone();
        let mut selected = String::new();
        match method {
            "outbox.enqueue" => {
                let provider = text(params, "provider")?;
                if !["gmail", "outlook", "imap", "jmap", "hey", "m365"].contains(&provider) {
                    return Err("outbox_invalid_provider");
                }
                let payload = params
                    .get("payload")
                    .filter(|value| value.is_object())
                    .ok_or("outbox_invalid_params")?;
                if payload.as_object().unwrap().keys().any(|key| {
                    !["raw", "threadId", "draftId", "attachments", "sendId"].contains(&key.as_str())
                }) {
                    return Err("outbox_invalid_payload");
                }
                if serde_json::to_vec(payload)
                    .map_err(|_| "outbox_invalid_params")?
                    .len()
                    > 48 * 1024 * 1024
                {
                    return Err("outbox_message_too_large");
                }
                let delay = match params.get("delaySeconds") {
                    None => 10,
                    Some(value) => value
                        .as_u64()
                        .filter(|v| *v <= 60)
                        .ok_or("outbox_invalid_delay")?,
                };
                let stamp = now();
                selected = match params.get("sendId") {
                    None => format!(
                        "send-{stamp}-{}-{}",
                        std::process::id(),
                        SERIAL.fetch_add(1, Ordering::Relaxed)
                    ),
                    Some(_) => text(params, "sendId")?.into(),
                };
                if let Some(existing) = next
                    .iter()
                    .find(|entry| entry["accountId"] == account && entry["id"] == selected)
                {
                    if existing["digest"] != digest(payload) || existing["provider"] != provider {
                        return Err("outbox_send_id_conflict");
                    }
                    return Ok(
                        json!({"id":selected,"duplicate":true,"snapshot":snapshot(&state,&account,false)}),
                    );
                }
                if next.len() >= MAX_ENTRIES
                    || next
                        .iter()
                        .filter(|entry| entry.get("payload").is_some())
                        .count()
                        >= MAX_RECOVERABLE
                {
                    return Err("outbox_full");
                }
                let order = params
                    .get("order")
                    .map(|v| v.as_u64().ok_or("outbox_invalid_params"))
                    .transpose()?
                    .unwrap_or(stamp);
                next.push(json!({"id":selected,"accountId":account,"provider":provider,"payload":payload,"digest":digest(payload),"state":"queued","queuedAt":stamp,"dueAt":stamp.saturating_add(delay*1000),"order":order,"draftId":payload.get("draftId").and_then(Value::as_str).unwrap_or("")}));
            }
            "outbox.undo" => {
                let wanted = params
                    .get("sendId")
                    .map(|_| text(params, "sendId"))
                    .transpose()?;
                let entry = next
                    .iter_mut()
                    .rev()
                    .find(|entry| {
                        entry["accountId"] == account
                            && entry["state"] == "queued"
                            && wanted.is_none_or(|id| entry["id"] == id)
                    })
                    .ok_or("outbox_not_queued")?;
                selected = entry["id"].as_str().unwrap().into();
                entry["state"] = json!("cancelled");
            }
            "outbox.flush" => {
                for entry in &mut next {
                    if entry["accountId"] == account && entry["state"] == "queued" {
                        entry["dueAt"] = json!(0);
                    }
                }
            }
            "outbox.abandon" => {
                for entry in &mut next {
                    if entry["accountId"] == account && entry["state"] == "queued" {
                        entry["state"] = json!("cancelled");
                    }
                }
            }
            "outbox.forget" => {
                let id = text(params, "sendId")?;
                let entry = next
                    .iter()
                    .find(|entry| entry["accountId"] == account && entry["id"] == id)
                    .ok_or("outbox_not_found")?;
                if !terminal(entry["state"].as_str().unwrap_or("")) {
                    return Err("outbox_not_finished");
                }
                let entry = next
                    .iter_mut()
                    .find(|entry| entry["accountId"] == account && entry["id"] == id)
                    .unwrap();
                entry.as_object_mut().unwrap().remove("payload");
                entry["acknowledged"] = json!(true);
            }
            _ => unreachable!(),
        }
        save(self, &next).await?;
        state.entries = next;
        state.revision += 1;
        emit(self, &state, &account);
        if state
            .entries
            .iter()
            .any(|entry| entry["accountId"] == account && entry["state"] == "queued")
            && state.workers.insert(account.clone())
        {
            let inner = self.clone();
            let worker_account = account.clone();
            let job = tokio::spawn(async move {
                worker(inner, worker_account).await;
            });
            let mut jobs = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
            jobs.retain(|job| !job.is_finished());
            jobs.push(job);
        }
        self.wake.notify_waiters();
        Ok(json!({"id":selected,"snapshot":snapshot(&state,&account,false)}))
    }
}
impl Drop for Outbox {
    fn drop(&mut self) {
        self.inner.stopping.store(true, Ordering::Release);
        self.inner.wake.notify_waiters();
        for job in self
            .inner
            .jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .drain(..)
        {
            job.abort();
        }
    }
}
async fn worker(inner: Arc<Inner>, account: String) {
    loop {
        // Register before reading state so a concurrent undo/flush cannot lose a wake.
        let notified = inner.wake.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let mut state = inner.state.lock().await;
        if inner.stopping.load(Ordering::Acquire) {
            state.workers.remove(&account);
            return;
        }
        let Some(index) = state
            .entries
            .iter()
            .position(|entry| entry["accountId"] == account && entry["state"] == "queued")
        else {
            state.workers.remove(&account);
            return;
        };
        let due = state.entries[index]["dueAt"].as_u64().unwrap_or(0);
        if due > now() {
            let delay = Duration::from_millis(due.saturating_sub(now()).min(60000));
            drop(state);
            tokio::select! {_=tokio::time::sleep(delay)=>(),_=&mut notified=>()};
            continue;
        }
        let mut next = state.entries.clone();
        next[index]["state"] = json!("sending");
        if save(&inner, &next).await.is_err() {
            state.entries[index]["state"] = json!("failed");
            state.entries[index]["error"] = json!("outbox_storage_unavailable");
            state.revision += 1;
            emit(&inner, &state, &account);
            // Only this entry failed; later queued mail still gets its own attempt.
            continue;
        }
        state.entries = next;
        state.revision += 1;
        let entry = state.entries[index].clone();
        emit(&inner, &state, &account);
        drop(state);
        let request = json!({"accountId":account,"provider":entry["provider"],"payload":entry["payload"],"sendId":entry["id"]});
        let mut phase = SendPhase::default();
        let delivery =
            std::panic::AssertUnwindSafe((inner.executor)(request, &mut phase)).catch_unwind();
        let result = match tokio::time::timeout(Duration::from_secs(60), delivery).await {
            Ok(answer) => answer.unwrap_or(Err("outbox_delivery_unknown")),
            Err(_) => phase.queued_result(Err("outbox_delivery_unknown")),
        };
        let mut state = inner.state.lock().await;
        let Some(index) = state
            .entries
            .iter()
            .position(|current| current["accountId"] == account && current["id"] == entry["id"])
        else {
            continue;
        };
        match result {
            Ok(answer) => {
                state.entries[index]["state"] = json!("sent");
                state.entries[index]
                    .as_object_mut()
                    .unwrap()
                    .remove("payload");
                state.entries[index]["result"] = delivery_result(&answer);
            }
            Err(error) if definitely_refused(error) => {
                state.entries[index]["state"] = json!("failed");
                state.entries[index]["error"] = json!(match error {
                    "gmail_proxy_unavailable" | "gmail_proxy_missing" | "gmail_proxy_choice_invalid" | "proxy_config_unavailable" => error,
                    _ => "outbox_send_refused",
                });
            }
            _ => {
                state.entries[index]["state"] = json!("unknown");
                state.entries[index]["error"] = json!("outbox_delivery_unknown");
            }
        }
        // If this write fails, disk still says sending and restart recovers unknown.
        // No retry is safe, regardless of whether the acknowledgement was received.
        state.revision += 1;
        let _ = save(&inner, &state.entries).await;
        emit(&inner, &state, &account);
    }
}
fn definitely_refused(error: &str) -> bool {
    matches!(
        error,
        "invalid_params"
            | "outbox_invalid_provider"
            | "outbox_account_unavailable"
            | "outbox_invalid_payload"
            // Gmail answered before accepting the message, or no token could be had.
            | "gmail_signed_out"
            | "gmail_unauthorized"
            | "gmail_forbidden"
            // JMAP reported the submission as notCreated.
            | "jmap_submission_failed"
            // SMTP refused authentication or a command before DATA; failures after
            // DATA starts are reported as smtp_delivery_unknown instead.
            | "mail_auth_failed"
            | "smtp_command_failed"
            | "outbox_send_refused"
            | "gmail_proxy_unavailable"
            | "gmail_proxy_missing"
            | "gmail_proxy_choice_invalid"
            | "proxy_config_unavailable"
            // Microsoft 365: its explicit refusal, a failure before the request that could create
            // the message was written, and an oversize message refused before any I/O.
            | "m365_send_rejected"
            | "m365_send_not_attempted"
            | "m365_message_too_large"
    )
}

fn delivery_result(answer: &Value) -> Value {
    let mut result = json!({});
    for key in ["id", "threadId", "draftId"] {
        if let Some(value) = answer
            .get(key)
            .and_then(Value::as_str)
            .filter(|v| v.len() <= 1024 && !v.chars().any(char::is_control))
        {
            result[key] = json!(value);
        }
    }
    if answer["draftRemoved"] == true {
        result["draftRemoved"] = json!(true);
    }
    if answer
        .get("warning")
        .and_then(Value::as_str)
        .is_some_and(|v| !v.is_empty())
    {
        result["warning"] = json!("Sent, but a follow-up operation failed");
    }
    result
}

fn digest(value: &Value) -> Value {
    use sha2::{Digest, Sha256};
    json!(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(value).unwrap_or_default())
    ))
}
