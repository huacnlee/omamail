//! A private, application-wide local HTTP proxy. Gmail and its token exchange
//! share a pool. Saving replaces the route for the next request; existing
//! requests own a clone of their client and can finish on the previous route.
use crate::platform::{app_config, private_fs};
use serde::Deserialize;
use std::fs::{File, Metadata};
use std::{net::SocketAddr, sync::Mutex, time::Duration};

const UNAVAILABLE: &str = "proxy_config_unavailable";
const INVALID: &str = "proxy_invalid";
static ROUTE: Mutex<Option<Route>> = Mutex::new(None);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NetworkSettings {
    proxy: String,
    #[serde(default, deserialize_with = "present_bool")]
    legacy_gmail_proxy: Option<bool>,
}

// Only an absent key identifies the old address-only file.
fn present_bool<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<bool>, D::Error> {
    bool::deserialize(deserializer).map(Some)
}

// Omamail atomically replaces this file. Keep the previous handle open so
// another process cannot replace it and reuse its file ID under a cached pool.
struct NetworkFile {
    file: File,
    metadata: Metadata,
    id: (u64, u64),
}

impl NetworkFile {
    fn open() -> Result<Option<Self>, &'static str> {
        let Some(file) = app_config::open_network().map_err(|_| UNAVAILABLE)? else {
            return Ok(None);
        };
        let metadata = file.metadata().map_err(|_| UNAVAILABLE)?;
        #[cfg(unix)]
        let id = {
            use std::os::unix::fs::MetadataExt;
            (metadata.dev(), metadata.ino())
        };
        #[cfg(windows)]
        let id = {
            let (volume, index, _) = private_fs::file_id(&file).map_err(|_| UNAVAILABLE)?;
            (u64::from(volume), index)
        };
        Ok(Some(Self { file, metadata, id }))
    }
}

struct Route {
    source: Option<NetworkFile>,
    proxy: String,
    client: Option<reqwest::Client>,
    legacy_gmail_proxy: bool,
}

impl Route {
    fn new(input: &str) -> Result<Self, &'static str> {
        let input = input.trim_matches(' ');
        let proxy = if input.is_empty() {
            String::new()
        } else {
            let authority = input.strip_prefix("http://").ok_or(INVALID)?;
            let authority = authority.strip_suffix('/').unwrap_or(authority);
            // Parse a literal address and port, without URL normalization, DNS,
            // userinfo or IPv6 zone identifiers. Port 80 must also be explicit.
            let addr: SocketAddr = authority.parse().map_err(|_| INVALID)?;
            if !addr.ip().is_loopback() || addr.port() == 0 || authority.contains('%') {
                return Err(INVALID);
            }
            format!("http://{addr}")
        };
        Ok(Self {
            source: None,
            proxy,
            client: None,
            legacy_gmail_proxy: false,
        })
    }

    fn load(source: Option<NetworkFile>) -> Result<Self, &'static str> {
        let Some(file) = source.as_ref() else {
            return Self::new("");
        };
        let text = app_config::read_text(&file.file).map_err(|_| UNAVAILABLE)?;
        let config: NetworkSettings = serde_json::from_str(&text).map_err(|_| UNAVAILABLE)?;
        let mut route = Self::new(&config.proxy).map_err(|_| UNAVAILABLE)?;
        route.legacy_gmail_proxy = config.legacy_gmail_proxy.unwrap_or(!route.proxy.is_empty());
        route.source = source;
        Ok(route)
    }

    fn matches(&self, source: Option<&NetworkFile>) -> bool {
        match (self.source.as_ref(), source) {
            (Some(a), Some(b)) => {
                a.id == b.id && private_fs::same_file_version(&a.metadata, &b.metadata)
            }
            (None, None) => true,
            _ => false,
        }
    }
}

fn current(slot: &mut Option<Route>) -> Result<&mut Route, &'static str> {
    let source = NetworkFile::open()?;
    if !slot
        .as_ref()
        .is_some_and(|route| route.matches(source.as_ref()))
    {
        *slot = Some(Route::load(source)?);
    }
    Ok(slot.as_mut().unwrap())
}

pub fn proxy_settings() -> Result<serde_json::Value, &'static str> {
    let mut slot = ROUTE.lock().map_err(|_| UNAVAILABLE)?;
    let route = current(&mut slot)?;
    Ok(serde_json::json!({"proxy": route.proxy, "legacyGmailProxy": route.legacy_gmail_proxy}))
}

pub fn save_proxy(value: &str) -> Result<String, &'static str> {
    let proxy = Route::new(value)?.proxy;
    let mut slot = ROUTE.lock().map_err(|_| UNAVAILABLE)?;
    // Absent settings mean a fresh install. Old address-only settings applied to
    // every Gmail account. Preserve that choice when rewriting the shared address.
    let legacy = current(&mut slot).is_ok_and(|route| route.legacy_gmail_proxy);
    let text = serde_json::json!({"proxy": proxy, "legacyGmailProxy": legacy}).to_string();
    if let Err(error) = app_config::write_network(&text) {
        // A filesystem may report a flush error after the rename committed.
        // Acknowledge that case only if the requested contents are visible.
        let committed = NetworkFile::open().and_then(Route::load);
        if !committed.is_ok_and(|route| {
            route.source.is_some() && route.proxy == proxy && route.legacy_gmail_proxy == legacy
        }) {
            return Err(error);
        }
    }
    *slot = None;
    Ok(proxy)
}

pub(crate) fn client_builder() -> reqwest::ClientBuilder {
    let builder = reqwest::Client::builder()
        .https_only(true)
        .hickory_dns(crate::platform::dns::HICKORY)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20));
    #[cfg(test)]
    let builder = tests::local_peers(builder);
    builder
}

/// Only old mailbox rows inherit the shared address. An explicit opt-in
/// requires an address even if another process clears it during a sync.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProxyMode {
    Direct,
    Required,
    Inherit,
}

impl ProxyMode {
    pub(crate) fn from_field(
        value: Option<&serde_json::Value>,
        default: Self,
    ) -> Result<Self, &'static str> {
        match value {
            None => Ok(default),
            Some(serde_json::Value::Bool(false)) => Ok(Self::Direct),
            Some(serde_json::Value::Bool(true)) => Ok(Self::Required),
            Some(_) => Err("invalid_params"),
        }
    }
}

fn direct_client() -> Result<(reqwest::Client, bool), &'static str> {
    static DIRECT: std::sync::OnceLock<Result<reqwest::Client, &'static str>> =
        std::sync::OnceLock::new();
    DIRECT
        .get_or_init(|| client_builder().build().map_err(|_| "gmail_http_failed"))
        .clone()
        .map(|client| (client, false))
}

pub(crate) fn gmail_client(mode: ProxyMode) -> Result<(reqwest::Client, bool), &'static str> {
    if mode == ProxyMode::Direct {
        return direct_client();
    }
    let mut slot = ROUTE.lock().map_err(|_| UNAVAILABLE)?;
    let route = current(&mut slot)?;
    if mode == ProxyMode::Required && route.proxy.is_empty() {
        return Err("gmail_proxy_missing");
    }
    if mode == ProxyMode::Inherit && !route.legacy_gmail_proxy {
        return direct_client();
    }
    let proxied = !route.proxy.is_empty();
    if let Some(client) = &route.client {
        return Ok((client.clone(), proxied));
    }
    let mut builder = client_builder();
    if proxied {
        builder = builder.proxy(reqwest::Proxy::https(&route.proxy).map_err(|_| INVALID)?);
    }
    let client = builder.build().map_err(|_| "gmail_http_failed")?;
    route.client = Some(client.clone());
    Ok((client, proxied))
}

#[cfg(test)]
mod tests;
