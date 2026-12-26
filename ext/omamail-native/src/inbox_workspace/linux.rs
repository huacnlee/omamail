use serde_json::Value;
use socket2::{Domain, SockAddr, Socket, Type};
use std::{
    fs::File,
    io::{Read, Write},
    net::Shutdown,
    os::{
        fd::AsRawFd,
        unix::{ffi::OsStrExt, fs::MetadataExt, net::UnixStream},
    },
    path::Path,
    process::{Command, Stdio},
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    thread::sleep,
    time::{Duration, Instant},
};

pub(super) const WORKSPACE: &str = "special:omamail-inbox";
const TOGGLE: &str = r#"hl.dsp.workspace.toggle_special("omamail-inbox")"#;
struct Visibility {
    // Keep the destination of an unfinished transition to a regular window.
    destination: Option<String>,
    mail_was_floating: bool,
    dismissal_generation: u64,
}

impl Visibility {
    fn dismiss(&mut self) {
        self.dismissal_generation = self.dismissal_generation.wrapping_add(1);
    }
}

static VISIBILITY: Mutex<Visibility> = Mutex::new(Visibility {
    destination: None,
    mail_was_floating: false,
    dismissal_generation: 0,
});
static BROWSER_LAUNCH: Mutex<()> = Mutex::new(());
static BROWSER: Mutex<Vec<Companion>> = Mutex::new(Vec::new());
static BOOTSTRAPS: Mutex<Vec<Companion>> = Mutex::new(Vec::new());
static QUITTING: AtomicBool = AtomicBool::new(false);

pub(super) fn supported() -> bool {
    static SUPPORTED: OnceLock<bool> = OnceLock::new();
    std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_some_and(|signature| !signature.is_empty())
        && *SUPPORTED.get_or_init(|| {
            matches!(
                output_with_timeout("0.5s", "hyprctl", &["eval",
                    "assert(type(hl.dispatch) == 'function' and type(hl.dsp.workspace.toggle_special) == 'function')"]),
                Ok(reply) if reply.trim() == "ok"
            )
        })
}

fn output(program: &str, args: &[&str]) -> Result<String, &'static str> {
    output_with_timeout("2s", program, args)
}

fn output_with_timeout(limit: &str, program: &str, args: &[&str]) -> Result<String, &'static str> {
    let reply = Command::new("timeout")
        .args([limit, program])
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|_| "workspace_unavailable")?;
    if !reply.status.success() {
        return Err("workspace_unavailable");
    }
    String::from_utf8(reply.stdout).map_err(|_| "workspace_unavailable")
}

fn query(key: &str) -> Result<Value, &'static str> {
    serde_json::from_str(&output("hyprctl", &["-j", key])?).map_err(|_| "workspace_unavailable")
}

fn dispatch(actions: &[String]) -> Result<(), &'static str> {
    let code = actions
        .iter()
        .map(|action| format!("hl.dispatch({action})"))
        .collect::<Vec<_>>()
        .join("; ");
    if output("hyprctl", &["eval", &code])?.trim() == "ok" {
        Ok(())
    } else {
        Err("workspace_unavailable")
    }
}

fn array(value: &Value) -> Result<&[Value], &'static str> {
    value
        .as_array()
        .map(Vec::as_slice)
        .ok_or("workspace_unavailable")
}

fn address(client: &Value) -> Option<&str> {
    let address = client["address"].as_str()?;
    let hex = address.strip_prefix("0x")?;
    (!hex.is_empty() && hex.len() <= 16 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then_some(address)
}

fn belongs(client: &Value) -> bool {
    client["workspace"]["name"] == WORKSPACE
}

fn is_mail(client: &Value) -> bool {
    client["pid"].as_u64() == Some(std::process::id().into())
        && client["initialTitle"] == "Omamail"
        && address(client).is_some()
}

fn wait_client(
    mut matches: impl FnMut(&Value) -> bool,
    seconds: u64,
) -> Result<Value, &'static str> {
    let deadline = Instant::now() + Duration::from_secs(seconds);
    loop {
        let clients = query("clients")?;
        if let Some(client) = array(&clients)?.iter().find(|client| matches(client)) {
            return Ok(client.clone());
        }
        if Instant::now() >= deadline {
            return Err("workspace_window_missing");
        }
        sleep(Duration::from_millis(100));
    }
}

fn visible_monitor(monitors: &[Value]) -> Option<&Value> {
    monitors
        .iter()
        .find(|monitor| monitor["specialWorkspace"]["name"] == WORKSPACE)
}

fn workspace_selector(workspace: &Value) -> Option<String> {
    let kind = workspace["type"].as_str();
    if kind.is_some_and(|kind| kind != "normal") {
        return None;
    }
    let name = match workspace["id"].as_i64() {
        Some(id) if id > 0 => return Some(id.to_string()),
        Some(id) if id < 0 => workspace["name"].as_str()?,
        // Hyprland 0.57 omits the numerical id for named workspaces.
        None if kind == Some("normal") => workspace["address"].as_str()?,
        _ => return None,
    };
    (!name.is_empty()
        && name != "special"
        && !name.starts_with("special:")
        && !name.chars().any(char::is_control))
    .then(|| format!("name:{name}"))
}

fn regular_workspace(monitors: &[Value]) -> Option<String> {
    let monitor = monitors.iter().find(|monitor| monitor["focused"] == true)?;
    workspace_selector(&monitor["activeWorkspace"])
}

fn move_window(client: &Value, destination: &str) -> Result<String, &'static str> {
    let address = address(client).ok_or("workspace_window_missing")?;
    let destination = destination.replace('\\', r"\\").replace('"', r#"\""#);
    Ok(format!(
        r#"hl.dsp.window.move({{ workspace = "{destination}", follow = false, window = "address:{address}" }})"#
    ))
}

fn float_window(client: &Value, floating: bool) -> Result<String, &'static str> {
    let address = address(client).ok_or("workspace_window_missing")?;
    let action = if floating { "on" } else { "off" };
    Ok(format!(
        r#"hl.dsp.window.float({{ action = "{action}", window = "address:{address}" }})"#
    ))
}

fn placement_actions(client: &Value, was_floating: &mut bool) -> Result<Vec<String>, &'static str> {
    let mut actions = Vec::new();
    if !belongs(client) {
        *was_floating = client["floating"] == true;
        actions.push(move_window(client, WORKSPACE)?);
    }
    if client["floating"] == true {
        actions.push(float_window(client, false)?);
    }
    Ok(actions)
}

fn place(client: &Value, was_floating: &mut bool) -> Result<(), &'static str> {
    let actions = placement_actions(client, was_floating)?;
    if actions.is_empty() {
        Ok(())
    } else {
        dispatch(&actions)
    }
}

fn toggle(monitor: Option<&Value>) -> Result<(), &'static str> {
    let mut actions = Vec::new();
    if let Some(monitor) = monitor.filter(|monitor| monitor["focused"] != true) {
        let name = monitor["name"]
            .as_str()
            .filter(|name| {
                !name.is_empty()
                    && name
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
            })
            .ok_or("workspace_unavailable")?;
        actions.push(format!(r#"hl.dsp.focus({{ monitor = "{name}" }})"#));
    }
    actions.push(TOGGLE.into());
    dispatch(&actions)
}

// A standalone activation (e.g. pressing a reminder) reveals the inbox
// where it is. Hyprland can also show or hide the workspace independently.
pub(super) fn reopen() -> Result<&'static str, &'static str> {
    let _visibility = VISIBILITY.lock().map_err(|_| "workspace_unavailable")?;
    let client = wait_client(is_mail, 3)?;
    if !belongs(&client) {
        return Ok("window");
    }
    if visible_monitor(array(&query("monitors")?)?).is_none() {
        toggle(None)?;
    }
    let _ = focus_window(&client);
    Ok("shown")
}

pub(super) fn present(drop_down: bool) -> Result<&'static str, &'static str> {
    let mut visibility = VISIBILITY.lock().map_err(|_| "workspace_unavailable")?;
    let mut client = wait_client(is_mail, 3)?;
    if !drop_down || visibility.destination.is_some() {
        switch_to_window(&client, &mut visibility)?;
        if !drop_down {
            // Wayland may ignore GTK activation without a token. If Hyprland
            // cannot raise the window, the caller still asks GTK to do so.
            let _ = focus_window(&client);
            return Ok("window");
        }
        client = wait_client(is_mail, 3)?;
    }
    let monitors = query("monitors")?;
    let monitors = array(&monitors)?;
    let visible = visible_monitor(monitors);
    let was_placed = belongs(&client);
    place(&client, &mut visibility.mail_was_floating)?;
    if (visible.is_none() || was_placed)
        && let Err(error) = toggle(visible)
    {
        if !was_placed && let Some(workspace) = workspace_selector(&client["workspace"]) {
            // The original client snapshot predates the move into the special
            // workspace. Roll back by address and restore the old float state.
            let restored = move_window(&client, &workspace)
                .and_then(|action| dispatch(&[action]))
                .and_then(|()| restore_float(&client, visibility.mail_was_floating));
            if restored.is_ok() {
                visibility.mail_was_floating = false;
            }
        }
        return Err(error);
    }
    if was_placed && visible.is_some() {
        visibility.dismiss();
        Ok("hidden")
    } else {
        Ok("shown")
    }
}

fn switch_to_window(client: &Value, visibility: &mut Visibility) -> Result<(), &'static str> {
    let in_workspace = belongs(client);
    if visibility.destination.is_none() && in_workspace {
        let monitors = query("monitors")?;
        visibility.destination =
            Some(regular_workspace(array(&monitors)?).ok_or("workspace_unavailable")?);
    }
    let Some(destination) = visibility.destination.as_deref() else {
        if visibility.mail_was_floating {
            restore_float(client, true)?;
            visibility.mail_was_floating = false;
        }
        release_companions(None)?;
        return Ok(());
    };
    if in_workspace {
        dispatch(&[move_window(client, destination)?])?;
    }
    restore_float(client, visibility.mail_was_floating)?;
    visibility.mail_was_floating = false;
    let monitors = query("monitors")?;
    if let Some(monitor) = visible_monitor(array(&monitors)?) {
        toggle(Some(monitor))?;
    }
    // NSH can open a second window (for example Software Update) in the
    // active workspace. Once hidden, bring out only our own windows that
    // stayed behind. Other apps in the drop-down belong to the user.
    let clients = query("clients")?;
    for other in array(&clients)? {
        if belongs(other)
            && other["pid"].as_u64() == Some(std::process::id().into())
            && address(other).is_some()
            && address(other) != address(client)
        {
            dispatch(&[move_window(other, destination)?])?;
        }
    }
    release_companions(Some(destination))?;
    visibility.destination = None;
    Ok(())
}

pub(super) fn hide() -> Result<bool, &'static str> {
    let mut visibility = VISIBILITY.lock().map_err(|_| "workspace_unavailable")?;
    let clients = query("clients")?;
    if !array(&clients)?
        .iter()
        .any(|client| is_mail(client) && belongs(client))
    {
        return Ok(false);
    }
    let monitors = query("monitors")?;
    if let Some(monitor) = visible_monitor(array(&monitors)?) {
        toggle(Some(monitor))?;
    }
    visibility.dismiss();
    Ok(true)
}

mod launcher;

#[derive(Clone)]
struct Companion {
    command: &'static str,
    title: String,
    pid: Option<u32>,
    pending_until: Option<Instant>,
    was_floating: bool,
}

impl Companion {
    fn pending(&self) -> bool {
        self.pending_until
            .is_some_and(|deadline| Instant::now() < deadline)
    }

    fn has_title(&self, value: &Value) -> bool {
        value.as_str().is_some_and(|title| {
            title == self.title
                || title
                    .strip_prefix(&self.title)
                    .is_some_and(|suffix| suffix.starts_with(" - "))
        })
    }

    fn matches(&self, client: &Value) -> bool {
        address(client).is_some()
            && self.pid.is_none_or(|pid| window_pid(client) == Ok(pid))
            && (self.has_title(&client["initialTitle"]) || self.has_title(&client["title"]))
    }
}

fn browser_title() -> Result<String, &'static str> {
    let mut bytes = [0u8; 12];
    File::open("/dev/urandom")
        .and_then(|mut file| file.read_exact(&mut bytes))
        .map_err(|_| "workspace_browser_unavailable")?;
    Ok(format!(
        "Omamail {}",
        bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    ))
}

fn browser_spawn(executable: &'static str, title: &str) -> Result<(), &'static str> {
    // A titled neutral page identifies the browser instance selected by its
    // ordinary launcher, without passing the mail link on the command line.
    let bootstrap = format!(
        "data:text/html,%3Ctitle%3E{}%3C%2Ftitle%3E",
        title.replace(' ', "%20")
    );
    // The temporary app window keeps the page's actual title, so we can
    // dispose of it safely. The process can keep this command line.
    let mut child = Command::new(executable)
        .arg(format!("--app={bootstrap}"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "workspace_browser_unavailable")?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn singleton_paths(table: &[u8]) -> impl Iterator<Item = &Path> {
    table.split(|byte| *byte == b'\n').filter_map(|line| {
        let mut fields = line.splitn(7, |byte| *byte == b' ');
        // Only listening stream sockets. The final field includes the path
        // and can contain spaces, so stop splitting before the inode.
        if fields.nth(3)? != b"00010000" || fields.next()? != b"0001" || fields.next()? != b"01" {
            return None;
        }
        let tail = fields.next()?.trim_ascii_start();
        let end_of_inode = tail.iter().position(|byte| *byte == b' ')?;
        let path = tail[end_of_inode..].trim_ascii_start();
        let path = Path::new(std::ffi::OsStr::from_bytes(path));
        (path.is_absolute()
            && path
                .file_name()
                .is_some_and(|name| name == "SingletonSocket"))
        .then_some(path)
    })
}

fn connect_browser(socket: &Path, pid: u32) -> Option<UnixStream> {
    // SAFETY: geteuid has no arguments or memory preconditions.
    let uid = unsafe { libc::geteuid() };
    if std::fs::metadata(socket).ok()?.uid() != uid {
        return None;
    }
    let address = SockAddr::unix(socket).ok()?;
    let connection = Socket::new(Domain::UNIX, Type::STREAM, None).ok()?;
    // A full Unix-socket backlog can block connect before the read/write
    // timeouts apply. Skip sockets that cannot accept a connection now.
    connection.set_nonblocking(true).ok()?;
    connection.connect(&address).ok()?;
    connection.set_nonblocking(false).ok()?;
    let stream: UnixStream = connection.into();
    let mut credentials = std::mem::MaybeUninit::<libc::ucred>::uninit();
    let mut size = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: credentials has space for ucred. On success getsockopt
    // initializes the returned number of bytes.
    let peer = unsafe {
        (libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            credentials.as_mut_ptr().cast(),
            &mut size,
        ) == 0
            && size as usize == std::mem::size_of::<libc::ucred>())
        .then(|| credentials.assume_init())
    };
    // Hyprland supplies the PID of the selected Chromium window.
    peer.is_some_and(|peer| peer.pid as u32 == pid && peer.uid == uid)
        .then_some(stream)
}

fn browser_stream(pid: u32) -> Result<UnixStream, &'static str> {
    const ERROR: &str = "workspace_browser_unavailable";
    // The browser can choose any profile directory and rewrite its own
    // command line. Locate the listening endpoint the kernel reports.
    let table = std::fs::read("/proc/net/unix").map_err(|_| ERROR)?;
    singleton_paths(&table)
        .find_map(|socket| connect_browser(socket, pid))
        .ok_or(ERROR)
}

#[derive(Debug, PartialEq)]
enum Delivery {
    Acknowledged,
    Unconfirmed,
}

// Chromium's POSIX ProcessSingleton accepts a NUL-delimited command line.
fn send_browser_link(
    mut stream: UnixStream,
    title: &str,
    url: &str,
    monitors: &Value,
) -> Result<Delivery, &'static str> {
    const ERROR: &str = "workspace_browser_unavailable";
    if visible_monitor(array(monitors)?).is_none() {
        return Err(ERROR);
    }
    const TIMEOUT: Option<Duration> = Some(Duration::from_secs(2));
    let mut message =
        format!("START\0/\0browser\0--new-window\0--window-name={title}\0--\0").into_bytes();
    message.extend_from_slice(url.as_bytes());
    if message.len() > 32 * 1024 {
        return Err(ERROR);
    }
    stream.set_write_timeout(TIMEOUT).map_err(|_| ERROR)?;
    stream.set_read_timeout(TIMEOUT).map_err(|_| ERROR)?;
    // Even an interrupted write can leave bytes with the browser. After
    // attempting delivery, a missing ACK is never a reason to resend.
    let mut reply = [0; 3];
    if stream.write_all(&message).is_ok()
        && stream.shutdown(Shutdown::Write).is_ok()
        && stream.read_exact(&mut reply).is_ok()
        && &reply == b"ACK"
    {
        Ok(Delivery::Acknowledged)
    } else {
        Ok(Delivery::Unconfirmed)
    }
}

fn window_pid(window: &Value) -> Result<u32, &'static str> {
    window["pid"]
        .as_u64()
        .and_then(|pid| u32::try_from(pid).ok())
        .filter(|pid| *pid != 0)
        .ok_or("workspace_browser_unavailable")
}

fn valid_link(url: &str) -> bool {
    nsh_core::open_url::check_url(url).is_ok()
        && !url
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '\\')
        && url.split_once("://").is_some_and(|(scheme, _)| {
            scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http")
        })
        && omamail::message::html::is_public_url(url)
}

fn focus_window(window: &Value) -> Result<(), &'static str> {
    let address = address(window).ok_or("workspace_window_missing")?;
    dispatch(&[format!(
        r#"hl.dsp.focus({{ window = "address:{address}" }})"#
    )])
}

fn mail_in_workspace(clients: &[Value]) -> bool {
    clients
        .iter()
        .any(|client| is_mail(client) && belongs(client))
}

fn restore_float(client: &Value, was_floating: bool) -> Result<(), &'static str> {
    if was_floating {
        dispatch(&[float_window(client, true)?])?;
    }
    Ok(())
}

fn return_window(
    window: &Value,
    destination: Option<&str>,
    was_floating: bool,
) -> Result<(), &'static str> {
    if belongs(window) {
        let workspace;
        let destination = if let Some(destination) = destination {
            destination
        } else {
            let monitors = query("monitors")?;
            workspace = regular_workspace(array(&monitors)?).ok_or("workspace_unavailable")?;
            workspace.as_str()
        };
        dispatch(&[move_window(window, destination)?])?;
    }
    restore_float(window, was_floating)
}

fn require_visible_inbox() -> Result<(), &'static str> {
    if visible_monitor(array(&query("monitors")?)?).is_none() {
        return Err("workspace_browser_unavailable");
    }
    Ok(())
}

/// Retire only the synthetic app window, whose page title still identifies
/// it. Keep unresolved entries for a later launch or shutdown to try again.
fn cleanup_bootstraps() -> Result<(), &'static str> {
    let mut pending = BOOTSTRAPS.lock().map_err(|_| "workspace_unavailable")?;
    if pending.is_empty() {
        return Ok(());
    }
    let clients = query("clients")?;
    let clients = array(&clients)?;
    let mut failure = None;
    pending.retain(|bootstrap| {
        let Some(window) = clients.iter().find(|client| bootstrap.matches(client)) else {
            return bootstrap.pending();
        };
        if !bootstrap.has_title(&window["title"]) {
            // Someone navigated away from our bootstrap. Leave their window.
            return false;
        }
        let selector = address(window).expect("matched window has an address");
        match dispatch(&[format!(
            r#"hl.dsp.window.close({{ window = "address:{selector}" }})"#
        )]) {
            Ok(()) => false,
            Err(error) => {
                failure.get_or_insert(error);
                true
            }
        }
    });
    failure.map_or(Ok(()), Err)
}

fn link_visibility(
    generation: u64,
) -> Result<std::sync::MutexGuard<'static, Visibility>, &'static str> {
    let visibility = VISIBILITY.lock().map_err(|_| "workspace_unavailable")?;
    if visibility.dismissal_generation != generation {
        return Err("workspace_browser_unavailable");
    }
    if QUITTING.load(Ordering::Relaxed) {
        return Err("workspace_unavailable");
    }
    Ok(visibility)
}

pub(super) fn open_link(url: &str) -> Result<bool, &'static str> {
    open_link_with(
        url,
        |url| launcher::browser_command(url, Path::new("/usr/bin"), Path::new("/etc")),
        browser_stream,
    )
}

fn open_link_with(
    url: &str,
    resolve: impl FnOnce(&str) -> Option<&'static str>,
    connect: impl FnOnce(u32) -> Result<UnixStream, &'static str>,
) -> Result<bool, &'static str> {
    if !valid_link(url) {
        return Err("workspace_invalid_link");
    }
    // A dismissal cancels older clicks. Hyprland can show the inbox again
    // without calling present(), so only the compositor knows if it is visible.
    let dismissal_generation = VISIBILITY
        .lock()
        .map_err(|_| "workspace_unavailable")?
        .dismissal_generation;
    let _launch = BROWSER_LAUNCH.lock().map_err(|_| "workspace_unavailable")?;
    let _ = cleanup_bootstraps();
    let command = resolve(url);
    let (command, existing, bootstrap) = {
        let _visibility = link_visibility(dismissal_generation)?;
        let clients = query("clients")?;
        let clients = array(&clients)?;
        if !mail_in_workspace(clients) {
            return Ok(false);
        }
        require_visible_inbox()?;
        let Some(command) = command else {
            return Ok(false);
        };
        let mut companions = BROWSER.lock().map_err(|_| "workspace_unavailable")?;
        companions.retain(|companion| {
            companion.pending() || clients.iter().any(|client| companion.matches(client))
        });
        let existing = companions
            .iter()
            .rev()
            .filter(|companion| companion.command == command)
            .find_map(|companion| {
                clients
                    .iter()
                    .find(|client| companion.matches(client) && belongs(client))
            })
            .cloned();
        let bootstrap = if existing.is_none() {
            let bootstrap = Companion {
                command,
                title: browser_title()?,
                pid: None,
                // Allow one more mapping interval for a late temporary window.
                pending_until: Some(Instant::now() + Duration::from_secs(2 * BROWSER_MAP_SECONDS)),
                was_floating: false,
            };
            if browser_spawn(command, &bootstrap.title).is_err() {
                require_visible_inbox()?;
                return Ok(false);
            }
            BOOTSTRAPS
                .lock()
                .map_err(|_| "workspace_unavailable")?
                .push(bootstrap.clone());
            Some(bootstrap)
        } else {
            None
        };
        (command, existing, bootstrap)
    };
    let result = (|| {
        let peer = match bootstrap {
            Some(bootstrap) => wait_client(|client| bootstrap.matches(client), BROWSER_MAP_SECONDS),
            None => existing.ok_or("workspace_window_missing"),
        };
        let pid = match peer {
            Ok(window) => window_pid(&window)?,
            Err("workspace_window_missing") => return Ok(false),
            Err(error) => return Err(error),
        };
        let (companion, delivery) = {
            let _visibility = link_visibility(dismissal_generation)?;
            if !mail_in_workspace(array(&query("clients")?)?) {
                // A switch to Window during bootstrap leaves the URL unsent.
                // Dismissal and quit were excluded by link_visibility above.
                return Ok(false);
            }
            // A missing singleton leaves the link unsent. Once a write
            // has been attempted, even a lost ACK must never delegate.
            let Ok(stream) = connect(pid) else {
                return Ok(false);
            };
            // The singleton acknowledges process-level requests. Asking for a
            // named new window makes the destination independent of focus.
            let title = browser_title()?;
            let delivery = send_browser_link(stream, &title, url, &query("monitors")?)?;
            // Chromium can open the window even if its ACK is lost. Record
            // it before querying the compositor so Window or Quit can recover it.
            let companion = Companion {
                command,
                title,
                pid: Some(pid),
                pending_until: Some(Instant::now() + Duration::from_secs(BROWSER_MAP_SECONDS)),
                was_floating: false,
            };
            BROWSER
                .lock()
                .map_err(|_| "workspace_unavailable")?
                .push(companion.clone());
            (companion, delivery)
        };
        let placement = place_companion(companion);
        if delivery == Delivery::Unconfirmed {
            return Err("workspace_delivery_unconfirmed");
        }
        placement.map_err(|_| "workspace_placement_failed")?;
        Ok(true)
    })();
    // Cleanup is independent of the delivery result. If it fails, save the
    // pending bootstrap for another launch or shutdown; never retry the URL.
    let _ = cleanup_bootstraps();
    if result == Ok(false) {
        // A slow bootstrap or cleanup may have outlived the click. Only
        // hand the URL to the system if the inbox is still available.
        let _visibility = link_visibility(dismissal_generation)?;
        let clients = query("clients")?;
        let mail = array(&clients)?
            .iter()
            .find(|client| is_mail(client))
            .ok_or("workspace_window_missing")?;
        if belongs(mail) {
            require_visible_inbox()?;
        }
    }
    result
}

const BROWSER_MAP_SECONDS: u64 = 7;

fn place_companion(companion: Companion) -> Result<(), &'static str> {
    wait_client(|client| companion.matches(client), BROWSER_MAP_SECONDS)?;
    let visibility = VISIBILITY.lock().map_err(|_| "workspace_unavailable")?;
    // Window may have released this browser while Chromium was mapping
    // it. Reopening the inbox does not give us ownership of it again.
    let mut own = BROWSER.lock().map_err(|_| "workspace_unavailable")?;
    let Some(index) = own.iter().position(|entry| entry.title == companion.title) else {
        return Ok(());
    };
    let clients = query("clients")?;
    let clients = array(&clients)?;
    let Some(window) = clients.iter().find(|client| companion.matches(client)) else {
        return Ok(());
    };
    own[index].pending_until = None;
    if !QUITTING.load(Ordering::Relaxed) && mail_in_workspace(clients) {
        let tracked = &mut own[index];
        tracked.was_floating = window["floating"] == true;
        // Moving without following preserves an intervening dismissal.
        place(window, &mut tracked.was_floating)?;
    } else {
        return_window(window, visibility.destination.as_deref(), false)?;
        own.remove(index);
    }
    Ok(())
}

pub(super) fn release() -> Result<bool, &'static str> {
    QUITTING.store(true, Ordering::Relaxed);
    // Let an in-flight browser window finish mapping before quitting. Never
    // take this lock inside the visibility lock used by present and hide.
    let _launch = BROWSER_LAUNCH.lock().map_err(|_| "workspace_unavailable")?;
    let visibility = VISIBILITY.lock().map_err(|_| "workspace_unavailable")?;
    let released = release_companions(visibility.destination.as_deref());
    let cleaned = cleanup_bootstraps();
    released.and_then(|released| cleaned.map(|()| released))
}

fn release_companions(destination: Option<&str>) -> Result<bool, &'static str> {
    let mut own = BROWSER.lock().map_err(|_| "workspace_unavailable")?;
    if own.is_empty() {
        return Ok(false);
    }
    // ACK can precede the first mapped window. Share the original deadline
    // across all pending windows, including after a compositor outage.
    let clients = loop {
        let snapshot = query("clients")?;
        let rows = array(&snapshot)?;
        if !own
            .iter()
            .any(|entry| entry.pending() && !rows.iter().any(|row| entry.matches(row)))
        {
            break snapshot;
        }
        sleep(Duration::from_millis(100));
    };
    let clients = array(&clients)?;
    let mut failure = None;
    own.retain(|companion| {
        let Some(window) = clients.iter().find(|client| companion.matches(client)) else {
            return false;
        };
        match return_window(window, destination, companion.was_floating) {
            Ok(()) => false,
            Err(error) => {
                failure.get_or_insert(error);
                true
            }
        }
    });
    failure.map_or(Ok(true), Err)
}

#[cfg(test)]
mod launch_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mail_links_reach_only_the_browser_http_boundary() {
        for url in [
            "file:///etc/passwd",
            "--guest",
            "https://127.0.0.1/",
            "https://example.org/\n",
            "https://",
        ] {
            assert!(!valid_link(url), "{url:?}");
        }
        assert!(valid_link("https://example.org/test?a='a'"));
    }

    #[test]
    fn regular_workspace_selector_handles_named_and_numbered_workspaces() {
        assert_eq!(
            workspace_selector(
                &serde_json::json!({"address": "Mail", "type": "normal", "name": "Mail"})
            )
            .as_deref(),
            Some("name:Mail"),
        );
        assert_eq!(
            workspace_selector(
                &serde_json::json!({"address": "notes", "type": "special", "name": "notes"})
            ),
            None,
        );
        assert_eq!(
            workspace_selector(&serde_json::json!({"id": 4, "name": "Mail"})).as_deref(),
            Some("4")
        );
        assert_eq!(
            workspace_selector(&serde_json::json!({"id": -1337, "name": "Boîte \"Mail\""}))
                .as_deref(),
            Some(r#"name:Boîte "Mail""#)
        );
        assert_eq!(
            workspace_selector(&serde_json::json!({"id": -99, "name": "special:notes"})),
            None
        );
        assert_eq!(
            workspace_selector(&serde_json::json!({"id": 0, "name": ""})),
            None
        );
    }

    #[test]
    fn entering_and_reopening_remember_the_original_float_state() {
        let normal =
            serde_json::json!({"address": "0x1", "floating": true, "workspace": {"name": "1"}});
        let tiled = serde_json::json!({"address": "0x1", "floating": false, "workspace": {"name": WORKSPACE}});
        let mut was_floating = false;
        let actions = placement_actions(&normal, &mut was_floating).unwrap();
        assert_eq!(
            actions,
            [
                r#"hl.dsp.window.move({ workspace = "special:omamail-inbox", follow = false, window = "address:0x1" })"#,
                r#"hl.dsp.window.float({ action = "off", window = "address:0x1" })"#,
            ]
        );
        assert!(was_floating);
        assert!(
            placement_actions(&tiled, &mut was_floating)
                .unwrap()
                .is_empty()
        );
        assert!(
            was_floating,
            "reopening the now-tiled inbox must preserve its original float state"
        );
        assert_eq!(
            float_window(&tiled, true).unwrap(),
            r#"hl.dsp.window.float({ action = "on", window = "address:0x1" })"#
        );
    }

    #[test]
    fn named_workspace_cannot_escape_the_lua_string() {
        let client = serde_json::json!({"address": "0x1"});
        assert_eq!(
            move_window(&client, r#"name:A "quoted" \ name"#).unwrap(),
            r#"hl.dsp.window.move({ workspace = "name:A \"quoted\" \\ name", follow = false, window = "address:0x1" })"#
        );
    }

    #[test]
    fn singleton_paths_only_select_listeners_and_preserve_spaces() {
        let sockets =
            b"000000: 00000002 00000000 00010000 0001 01    42 /tmp/a b/SingletonSocket\n\
                        000000: 00000002 00000000 00000000 0001 03 12345 /tmp/c/SingletonSocket\n\
                        000000: 00000002 00000000 00010000 0001 01 12346 /tmp/other";
        assert_eq!(
            singleton_paths(sockets).collect::<Vec<_>>(),
            [Path::new("/tmp/a b/SingletonSocket")]
        );
    }

    #[test]
    fn companion_identity_survives_navigation_away_from_the_bootstrap_tab() {
        let browser = Companion {
            title: "Omamail probe".into(),
            command: "brave",
            pid: Some(42),
            pending_until: None,
            was_floating: false,
        };
        assert!(browser.matches(&serde_json::json!({
            "address": "0x1",
            "pid": 42,
            "initialTitle": "Omamail probe - Brave",
            "title": "Read more - Brave"
        })));
        assert!(!browser.matches(&serde_json::json!({
            "address": "0x2",
            "pid": 42,
            "initialTitle": "Omamail probe2 - Brave",
            "title": "Read more - Brave"
        })));
        assert!(!browser.matches(&serde_json::json!({
            "address": "0x1", "pid": 43, "title": "Omamail probe - Brave"
        })));
    }

    #[test]
    fn browser_url_is_sent_to_the_verified_socket() {
        use std::os::unix::net::UnixListener;

        let directory = std::env::temp_dir().join(browser_title().unwrap());
        std::fs::create_dir(&directory).unwrap();
        let socket = directory.join("SingletonSocket");
        let listener = UnixListener::bind(&socket).unwrap();
        let receiver = std::thread::spawn(move || {
            let (mut rejected, _) = listener.accept().unwrap();
            assert_eq!(rejected.read(&mut [0]).unwrap(), 0);

            let (mut hidden, _) = listener.accept().unwrap();
            assert_eq!(
                hidden.read(&mut [0]).unwrap(),
                0,
                "hidden workspace sends no URL"
            );

            let (mut accepted, _) = listener.accept().unwrap();
            let mut message = Vec::new();
            accepted.read_to_end(&mut message).unwrap();
            accepted.write_all(b"ACK").unwrap();
            message
        });
        let url = "https://example.org/reset?token=synthetic-test";
        assert!(connect_browser(&socket, 0).is_none());
        let hidden = serde_json::json!([{"specialWorkspace": {"name": ""}}]);
        let visible = serde_json::json!([{"specialWorkspace": {"name": WORKSPACE}}]);
        let stream = connect_browser(&socket, std::process::id()).unwrap();
        assert_eq!(
            send_browser_link(stream, "Omamail probe", url, &hidden),
            Err("workspace_browser_unavailable")
        );
        let stream = connect_browser(&socket, std::process::id()).unwrap();
        assert_eq!(
            send_browser_link(stream, "Omamail probe", url, &visible),
            Ok(Delivery::Acknowledged)
        );
        let received = receiver.join().unwrap();
        std::fs::remove_dir_all(directory).unwrap();
        assert_eq!(
            received
                .split(|byte| *byte == 0)
                .skip(2)
                .collect::<Vec<_>>(),
            [
                b"browser".as_slice(),
                b"--new-window",
                b"--window-name=Omamail probe",
                b"--",
                url.as_bytes()
            ]
        );
    }

    #[test]
    fn compositor_selectors_only_use_valid_hex_addresses() {
        assert_eq!(
            address(&serde_json::json!({"address": "0xabcdef"})),
            Some("0xabcdef")
        );
        assert_eq!(
            address(&serde_json::json!({"address": "0x0\" escape"})),
            None
        );
    }
}
