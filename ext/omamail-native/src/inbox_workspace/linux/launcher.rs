use super::output;
use std::path::{Path, PathBuf};

fn env(name: &str) -> Option<std::ffi::OsString> {
    std::env::var_os(name).filter(|value| !value.is_empty())
}

// Omarchy's router resolves the default HTTP browser. A user can select
// another launcher for HTTPS, so start with the actual protocol handler.
pub(super) fn browser_command(url: &str, bin: &Path, etc: &Path) -> Option<&'static str> {
    let kind = if url.split_once(':')?.0.eq_ignore_ascii_case("https") {
        "x-scheme-handler/https"
    } else {
        "x-scheme-handler/http"
    };
    let mut handler = output("xdg-mime", &["query", "default", kind]).ok()?;
    // NSH's GtkUriLauncher uses GIO. xdg-mime can skip a private entry
    // whose executable is quoted and report a regular browser instead.
    // Only the first line of gio mime names the default, not the alternatives.
    let gio = output("env", &["LC_ALL=C", "gio", "mime", kind]).ok()?;
    if gio.lines().next()?.split_once(": ")?.1 != handler.trim() {
        return None;
    }
    if handler.trim() == "omarchy-browser.desktop" {
        let router = stock_launcher(
            &desktop_entry("omarchy-browser.desktop")?,
            &[
                "omarchy-launch-browser",
                "/usr/bin/omarchy-launch-browser",
                "/usr/share/omarchy/bin/omarchy-launch-browser",
            ],
        )?;
        if !system_command(router, bin)
            && !system_command(router, Path::new("/usr/share/omarchy/bin"))
        {
            return None;
        }
        handler = output("omarchy-cmd-default-browser", &[]).ok()?;
    }
    let desktop = handler.trim();
    let (commands, flags): (&[&'static str], _) = match desktop {
        "brave-browser.desktop" => (
            &[
                "brave",
                "brave-browser",
                "/usr/bin/brave",
                "/usr/bin/brave-browser",
            ],
            "brave-flags.conf",
        ),
        "chromium.desktop" => (&["chromium", "/usr/bin/chromium"], "chromium-flags.conf"),
        "google-chrome.desktop" => (
            &[
                "google-chrome-stable",
                "google-chrome",
                "/usr/bin/google-chrome-stable",
                "/usr/bin/google-chrome",
            ],
            "chrome-flags.conf",
        ),
        _ => return None,
    };
    let command = stock_launcher(&desktop_entry(desktop)?, commands)?;
    let config = env("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| env("HOME").map(|home| PathBuf::from(home).join(".config")))?;
    let overrides = [
        "CHROMIUM_USER_FLAGS",
        "CHROME_USER_FLAGS",
        "BRAVE_USER_FLAGS",
        "CHROME_USER_DATA_DIR",
        "CHROME_CONFIG_HOME",
    ];
    (system_command(command, bin)
        && !overrides.iter().any(|key| env(key).is_some())
        && startup_flags_only(&etc.join(flags))
        && startup_flags_only(&config.join(flags)))
    .then_some(command)
}

// Even an ordinary desktop entry can resolve to a wrapper on PATH.
fn system_command(command: &str, bin: &Path) -> bool {
    if Path::new(command).is_absolute() {
        return true; // stock_launcher already matched the full path.
    }
    let Some(path) = env("PATH") else {
        return false;
    };
    std::env::split_paths(&path)
        .map(|dir| dir.join(command))
        .find(|candidate| candidate.try_exists().unwrap_or(true))
        .is_some_and(|first| first == bin.join(command))
}

fn desktop_entry(desktop: &str) -> Option<String> {
    let home = env("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| env("HOME").map(|home| PathBuf::from(home).join(".local/share")))?;
    let dirs = env("XDG_DATA_DIRS").unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    for root in std::iter::once(home).chain(std::env::split_paths(&dirs)) {
        if !root.is_absolute() {
            continue;
        }
        let applications = root.join("applications");
        // XDG maps both brave/browser.desktop and brave-browser.desktop
        // to the same ID. Leave ambiguous IDs to the desktop.
        if let Some((vendor, name)) = desktop.split_once('-')
            && applications
                .join(vendor)
                .join(name)
                .try_exists()
                .unwrap_or(true)
        {
            return None;
        }
        let path = applications.join(desktop);
        match std::fs::metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Ok(meta) if meta.is_file() && meta.len() <= 128 * 1024 => {}
            _ => return None,
        }
        return std::fs::read_to_string(path).ok();
    }
    None
}

fn stock_launcher(entry: &str, commands: &[&'static str]) -> Option<&'static str> {
    let mut command = None;
    let mut main = false;
    for line in entry.lines().map(str::trim) {
        if line.starts_with('[') {
            main = line == "[Desktop Entry]";
        } else if main && let Some((key, value)) = line.split_once('=') {
            match key.trim() {
                "Hidden" | "DBusActivatable" if value.trim() != "false" => return None,
                "Exec" => {
                    let mut fields = value.split_ascii_whitespace();
                    let name = fields.next()?;
                    if command.is_some()
                        || !matches!(fields.next(), Some("%u" | "%U"))
                        || fields.next().is_some()
                    {
                        return None;
                    }
                    command = Some(
                        commands
                            .iter()
                            .copied()
                            .find(|candidate| *candidate == name)?,
                    );
                }
                _ => {}
            }
        }
    }
    command
}

// The singleton request bypasses the launcher. Only allow process-wide
// switches already in effect, as in Omarchy's browser handoff. Unknown or
// per-launch switches (in particular private mode and profile selection)
// must go through the user's normal system opener on every click.
fn startup_flags_only(path: &Path) -> bool {
    match std::fs::metadata(path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return true,
        Ok(meta) if meta.is_file() && meta.len() <= 128 * 1024 => {}
        _ => return false,
    }
    let Ok(text) = std::fs::read_to_string(path) else {
        return false;
    };
    text.lines().map(str::trim_ascii).all(|line| {
        line.starts_with('#')
            || line
                .split_ascii_whitespace()
                .all(|word| match word.split_once('=') {
                    Some((key, _)) => matches!(
                        key,
                        "--ozone-platform"
                            | "--ozone-platform-hint"
                            | "--password-store"
                            | "--enable-features"
                            | "--disable-features"
                            | "--load-extension"
                            | "--use-gl"
                            | "--use-angle"
                            | "--wayland-text-input-version"
                    ),
                    None => matches!(
                        word,
                        "--no-default-browser-check"
                            | "--no-first-run"
                            | "--enable-gpu-rasterization"
                            | "--enable-zero-copy"
                            | "--enable-wayland-ime"
                            | "--ignore-gpu-blocklist"
                    ),
                })
    })
}
