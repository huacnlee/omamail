//! Native, pooled HTTP to fixed Google origins. Errors never include request data.
use super::SendPhase;
use crate::network::{self, ProxyMode};
use serde_json::Value;
use std::time::Duration;

#[cfg(test)]
#[path = "gmail_http_runtime_tests.rs"]
mod runtime_tests;

#[derive(Clone)]
struct Request {
    url: String,
    method: reqwest::Method,
    content_type: &'static str,
    authorization: Option<reqwest::header::HeaderValue>,
    body: Option<String>,
}

const MAX_INPUT: usize = 64 * 1024;
const MAX_RESPONSE: usize = 16 * 1024 * 1024;
const DEADLINE: Duration = Duration::from_secs(20);
// Gmail meters each user at 250 quota units per second and rejects the excess
// with 403 rateLimitExceeded or 429. Google asks for exponential backoff
// starting at one second. A rejected request never ran, so resending it —
// even a mutation — cannot duplicate anything; a timeout is different and is
// never retried.
const RATE_LIMIT_BACKOFF: Duration = Duration::from_secs(1);
const RATE_LIMIT_RETRIES: usize = 3;

// The integration fixture exercises the real dispatcher, credential reader and
// request serializer. This override exists only in test builds and only inside
// its task scope; production has no environment/configuration bypass.
#[cfg(test)]
tokio::task_local! {
    static TEST_TRANSPORT: (reqwest::Client, String);
}

/// The queue drainer runs in its own task and inherits the scope explicitly.
#[cfg(test)]
pub(crate) fn current_test_transport() -> Option<(reqwest::Client, String)> {
    TEST_TRANSPORT.try_with(Clone::clone).ok()
}

#[cfg(test)]
pub(crate) async fn with_test_transport<T>(
    client: reqwest::Client,
    origin: String,
    work: impl std::future::Future<Output = T>,
) -> T {
    TEST_TRANSPORT.scope((client, origin), work).await
}

/// Path entries are individual components, never an arbitrary URL or slash path.
pub async fn get(
    path: &[&str],
    query: &[(String, String)],
    token: &str,
) -> Result<Value, &'static str> {
    get_with_proxy(ProxyMode::Direct, path, query, token).await
}

pub(crate) async fn get_with_proxy(
    mode: ProxyMode,
    path: &[&str],
    query: &[(String, String)],
    token: &str,
) -> Result<Value, &'static str> {
    let request = prepare_get(path, query, token)?;
    send(mode, request, &mut SendPhase::default()).await
}

pub async fn refresh(id: &str, secret: &str, token: &str) -> Result<Value, &'static str> {
    refresh_with_proxy(ProxyMode::Direct, id, secret, token).await
}

pub(crate) async fn refresh_with_proxy(
    mode: ProxyMode,
    id: &str,
    secret: &str,
    token: &str,
) -> Result<Value, &'static str> {
    let request = prepare_refresh(id, secret, token)?;
    send(mode, request, &mut SendPhase::default()).await
}

fn http_error(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "gmail_timeout"
    } else if error.is_connect() {
        "gmail_connect_failed"
    } else {
        "gmail_http_failed"
    }
}

#[cfg(test)]
async fn execute(
    client: &reqwest::Client,
    request: Request,
    deadline: Duration,
) -> Result<Value, &'static str> {
    execute_with_backoff(
        client,
        request,
        deadline,
        RATE_LIMIT_BACKOFF,
        &mut SendPhase::default(),
    )
    .await
}

/// The whole retry budget, waits included, stays inside `deadline`.
async fn execute_with_backoff(
    client: &reqwest::Client,
    request: Request,
    deadline: Duration,
    backoff: Duration,
    phase: &mut SendPhase,
) -> Result<Value, &'static str> {
    #[cfg(test)]
    let test_transport = TEST_TRANSPORT.try_with(Clone::clone).ok();
    #[cfg(test)]
    let (client, request) = if let Some((ref client, ref origin)) = test_transport {
        let mut request = request;
        let url = reqwest::Url::parse(&request.url).unwrap();
        assert_eq!(url.scheme(), "https");
        assert!(matches!(
            url.host_str(),
            Some("gmail.googleapis.com" | "oauth2.googleapis.com")
        ));
        request.url = format!("{origin}{}", url.path());
        if let Some(query) = url.query() {
            request.url.push('?');
            request.url.push_str(query);
        }
        (client, request)
    } else {
        (client, request)
    };
    let started = std::time::Instant::now();
    for retry in 0..=RATE_LIMIT_RETRIES {
        let remaining = deadline.saturating_sub(started.elapsed());
        let answer = attempt(client, request.clone(), remaining, phase).await;
        if answer != Err("gmail_rate_limited") || retry == RATE_LIMIT_RETRIES {
            return answer;
        }
        // Jitter from the clock keeps a screen of parallel calls from
        // returning as the same burst that was just refused.
        let jitter = backoff.as_nanos() as u64 / 2;
        let jitter = Duration::from_nanos(
            (std::time::SystemTime::UNIX_EPOCH
                .elapsed()
                .map_or(0, |t| t.subsec_nanos() as u64)
                ^ started.elapsed().subsec_nanos() as u64)
                % jitter.max(1),
        );
        let wait = backoff.saturating_mul(1 << retry) + jitter;
        if started.elapsed() + wait >= deadline {
            return answer;
        }
        tokio::time::sleep(wait).await;
    }
    unreachable!()
}

async fn attempt(
    client: &reqwest::Client,
    request: Request,
    deadline: Duration,
    phase: &mut SendPhase,
) -> Result<Value, &'static str> {
    tokio::time::timeout(deadline, async {
        let empty_success =
            request.authorization.is_some() && request.method != reqwest::Method::GET;
        let empty_post = request.body.is_none()
            && matches!(
                request.method,
                reqwest::Method::POST | reqwest::Method::PUT | reqwest::Method::PATCH
            );
        let mut builder = client.request(request.method, &request.url);
        if let Some(body) = request.body {
            builder = builder
                .header(reqwest::header::CONTENT_TYPE, request.content_type)
                .body(body);
        } else if empty_post {
            // Bodyless Gmail trash/untrash requests still need explicit framing.
            // Some gateways reject a POST without Content-Length with HTTP 411.
            builder = builder.header(reqwest::header::CONTENT_LENGTH, "0");
        }
        if let Some(authorization) = request.authorization {
            builder = builder.header(reqwest::header::AUTHORIZATION, authorization);
        }
        let mut response = phase.request(builder).await.map_err(http_error)?;
        // These statuses reject this request. A 5xx or a lost response may follow
        // acceptance. Record the status before reading an optional error body.
        if matches!(
            response.status().as_u16(),
            400 | 401 | 403 | 404 | 411 | 429
        ) {
            *phase = SendPhase::NotSent;
        }
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err("gmail_unauthorized");
        }
        if !response.status().is_success() {
            return Err(match response.status().as_u16() {
                400 if invalid_grant(&mut response).await => "gmail_signed_out",
                403 if rate_limited(&mut response).await => "gmail_rate_limited",
                403 => "gmail_forbidden",
                411 => "gmail_length_required",
                429 => "gmail_rate_limited",
                _ => "gmail_http_failed",
            });
        }
        if response
            .content_length()
            .is_some_and(|size| size > MAX_RESPONSE as u64)
        {
            return Err("gmail_response_too_large");
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(http_error)? {
            if chunk.len() > MAX_RESPONSE - bytes.len() {
                return Err("gmail_response_too_large");
            }
            bytes.extend_from_slice(&chunk);
        }
        if bytes.is_empty() && empty_success {
            return Ok(serde_json::json!({}));
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| "gmail_invalid_response")?;
        if !value.is_object() {
            return Err("gmail_invalid_response");
        }
        Ok(value)
    })
    .await
    .map_err(|_| "gmail_timeout")?
}

// The token endpoint answers a revoked or expired refresh token with 400
// invalid_grant. Only a new sign-in recovers it, unlike a transient failure.
async fn invalid_grant(response: &mut reqwest::Response) -> bool {
    json_body(response)
        .await
        .is_some_and(|body| body["error"] == "invalid_grant")
}

async fn json_body(response: &mut reqwest::Response) -> Option<Value> {
    let mut bytes = Vec::new();
    while let Ok(Some(chunk)) = response.chunk().await {
        if chunk.len() > MAX_INPUT - bytes.len() {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).ok()
}

// Gmail signals per-user throttling as 403 with a usageLimits reason, in the
// same shape as a scope refusal. Only the reason tells the two apart, and only
// throttling is worth a retry: a daily quota does not come back in seconds.
async fn rate_limited(response: &mut reqwest::Response) -> bool {
    let Some(body) = json_body(response).await else {
        return false;
    };
    body["error"]["errors"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|error| {
            error["domain"] == "usageLimits"
                && matches!(
                    error["reason"].as_str(),
                    Some("rateLimitExceeded" | "userRateLimitExceeded")
                )
        })
}

fn valid(value: &str) -> Result<(), &'static str> {
    if value.len() > MAX_INPUT || value.bytes().any(|b| b < 32 || b == 127) {
        return Err("gmail_invalid_input");
    }
    Ok(())
}

pub(super) fn validate_path_part(value: &str) -> Result<(), &'static str> {
    valid(value)?;
    if value.is_empty() || matches!(value, "." | "..") {
        return Err("gmail_invalid_input");
    }
    Ok(())
}

fn encode(value: &str) -> String {
    const HEX: &[u8] = b"0123456789ABCDEF";
    let mut result = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            result.push(byte as char);
        } else {
            result.push('%');
            result.push(HEX[(byte >> 4) as usize] as char);
            result.push(HEX[(byte & 15) as usize] as char);
        }
    }
    result
}

fn prepare_get(
    path: &[&str],
    query: &[(String, String)],
    token: &str,
) -> Result<Request, &'static str> {
    valid(token)?;
    if token.is_empty() || path.is_empty() || path.len() > 16 || query.len() > 100 {
        return Err("gmail_invalid_input");
    }
    let mut url = String::from("https://gmail.googleapis.com/gmail/v1/users/me/");
    for (index, part) in path.iter().enumerate() {
        validate_path_part(part)?;
        if index != 0 {
            url.push('/');
        }
        url.push_str(&encode(part));
    }
    for (index, (key, value)) in query.iter().enumerate() {
        valid(key)?;
        valid(value)?;
        url.push(if index == 0 { '?' } else { '&' });
        url.push_str(&encode(key));
        url.push('=');
        url.push_str(&encode(value));
        if url.len() > MAX_INPUT {
            return Err("gmail_invalid_input");
        }
    }
    if url.len() > MAX_INPUT {
        return Err("gmail_invalid_input");
    }
    let mut authorization = reqwest::header::HeaderValue::from_str(&format!("Bearer {token}"))
        .map_err(|_| "gmail_invalid_input")?;
    authorization.set_sensitive(true);
    Ok(Request {
        url,
        method: reqwest::Method::GET,
        content_type: "application/json",
        authorization: Some(authorization),
        body: None,
    })
}

fn prepare_refresh(id: &str, secret: &str, token: &str) -> Result<Request, &'static str> {
    for value in [id, secret, token] {
        valid(value)?;
        if value.is_empty() {
            return Err("gmail_invalid_input");
        }
    }
    let body = format!(
        "grant_type=refresh_token&client_id={}&client_secret={}&refresh_token={}",
        encode(id),
        encode(secret),
        encode(token)
    );
    if body.len() > MAX_INPUT {
        return Err("gmail_invalid_input");
    }
    Ok(Request {
        url: "https://oauth2.googleapis.com/token".into(),
        method: reqwest::Method::POST,
        content_type: "application/x-www-form-urlencoded",
        authorization: None,
        body: Some(body),
    })
}

/// Mutations are sent once. A timeout leaves completion unknown and is never retried.
pub async fn write(
    method: reqwest::Method,
    path: &[&str],
    body: Option<&Value>,
    token: &str,
) -> Result<Value, &'static str> {
    write_with_proxy(ProxyMode::Direct, method, path, body, token).await
}

pub(crate) async fn write_with_proxy(
    mode: ProxyMode,
    method: reqwest::Method,
    path: &[&str],
    body: Option<&Value>,
    token: &str,
) -> Result<Value, &'static str> {
    write_with_phase(mode, method, path, body, token, &mut SendPhase::default()).await
}

pub(super) async fn write_with_phase(
    mode: ProxyMode,
    method: reqwest::Method,
    path: &[&str],
    body: Option<&Value>,
    token: &str,
    phase: &mut SendPhase,
) -> Result<Value, &'static str> {
    let request = prepare_write(method, path, body, token)?;
    send(mode, request, phase).await
}

async fn send(
    mode: ProxyMode,
    request: Request,
    phase: &mut SendPhase,
) -> Result<Value, &'static str> {
    let (client, proxied) = network::gmail_client(mode)?;
    match execute_with_backoff(&client, request, DEADLINE, RATE_LIMIT_BACKOFF, phase).await {
        Err("gmail_connect_failed" | "gmail_timeout") if proxied => Err("gmail_proxy_unavailable"),
        Err("gmail_connect_failed") => Err("gmail_http_failed"),
        result => result,
    }
}

fn prepare_write(
    method: reqwest::Method,
    path: &[&str],
    body: Option<&Value>,
    token: &str,
) -> Result<Request, &'static str> {
    if !matches!(
        method,
        reqwest::Method::POST
            | reqwest::Method::PUT
            | reqwest::Method::PATCH
            | reqwest::Method::DELETE
    ) {
        return Err("gmail_invalid_input");
    }
    let mut request = prepare_get(path, &[], token)?;
    request.method = method;
    if let Some(body) = body {
        let body = serde_json::to_string(body).map_err(|_| "gmail_invalid_input")?;
        if body.len() > 48 * 1024 * 1024 {
            return Err("gmail_invalid_input");
        }
        request.body = Some(body);
    }
    Ok(request)
}
