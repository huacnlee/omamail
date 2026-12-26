use super::*;
use std::{fs, os::unix::fs::PermissionsExt};

const URL: &str = "https://example.org/confirmed";

fn script(name: &str, body: &str) {
    fs::write(name, format!("#!/bin/sh\nset -eu\n{body}\n")).unwrap();
    fs::set_permissions(name, fs::Permissions::from_mode(0o700)).unwrap();
}

// Give each scenario its own compositor, desktop entries and process state.
// Do not change PATH for other tests or talk to the developer's desktop.
fn isolated(test: fn()) {
    isolated_env(&[], test);
}

fn isolated_env(vars: &[(&str, &str)], test: fn()) {
    if std::env::var_os("OMAMAIL_WORKSPACE_TEST").is_none() {
        let dir = std::env::temp_dir().join(browser_title().unwrap());
        fs::create_dir(&dir).unwrap();
        let result = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", std::thread::current().name().unwrap()])
            .current_dir(&dir)
            .env_clear()
            .envs(vars.iter().copied())
            .env("OMAMAIL_WORKSPACE_TEST", "1")
            .env("PATH", format!("{}:/usr/bin:/bin", dir.display()))
            .env("HOME", &dir)
            .env("XDG_DATA_HOME", &dir)
            .env("XDG_DATA_DIRS", dir.join("system"))
            .output()
            .unwrap();
        let ran = dir.join("done").exists();
        fs::remove_dir_all(dir).unwrap();
        assert!(
            ran && result.status.success(),
            "{}{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        return;
    }
    fs::create_dir("applications").unwrap();
    fs::write("pid", std::process::id().to_string()).unwrap();
    script("xdg-mime", "exec omarchy-cmd-default-browser");
    script(
        "gio",
        r#"[ "$1" = mime ]
        handler=$(xdg-mime query default "$2")
        echo "Default application for “$2”: $handler""#,
    );
    script("omarchy-cmd-default-browser", "echo firefox.desktop");
    script(
        "hyprctl",
        r#"
case "$1 $2" in
  "-j clients")
    [ ! -f wrong-browser ] || exit 1
    [ ! -f offline ] || exit 1
    workspace=special:omamail-inbox
    if [ -f moved ]; then workspace=1; fi
    printf '[{"pid":%s,"address":"0x1","initialTitle":"Omamail","workspace":{"name":"%s"}}' "$(cat pid)" "$workspace"
    if [ -f dialog ]; then
      printf ',{"pid":%s,"address":"0xa","initialTitle":"Software Update","workspace":{"name":"special:omamail-inbox"}}' "$(cat pid)"
      printf ',{"pid":%s,"address":"0xb","initialTitle":"Software Update","workspace":{"name":"1"}}' "$(cat pid)"
      printf ',{"pid":0,"address":"0xc","initialTitle":"Software Update","workspace":{"name":"special:omamail-inbox"}}'
    fi
    for window in bootstrap link; do
      if [ -f "$window" ]; then
        location=special:omamail-inbox
        if [ "$window" = link ] && [ -f returned ]; then location=1; fi
        printf ',{"pid":4242,"address":"0x%s","title":"%s","workspace":{"name":"%s"}}' "$(cat "$window.id")" "$(cat "$window")" "$location"
      fi
    done
    echo ']'
    # Chromium maps the link just after the first release snapshot.
    if [ -f moving ] && [ -f late ]; then mv late link; fi ;;
  "-j monitors")
    name=special:omamail-inbox
    if [ -f hidden ]; then name=""; fi
    printf '[{"focused":true,"activeWorkspace":{"id":1},"specialWorkspace":{"name":"%s"}}]\n' "$name" ;;
  eval*window.move*address:0xb*|eval*window.move*address:0xc*) touch unrelated; echo ok ;;
  eval*window.move*address:0xa*) touch dialog-returned; echo ok ;;
  eval*window.close*address:0x2*) rm -f bootstrap; echo ok ;;
  eval*toggle_special*) if [ -f hidden ]; then rm hidden; else touch hidden; fi; echo ok ;;
  eval*window.move*address:0x1*) touch moving; echo ok ;;
  eval*window.move*special:omamail-inbox*address:0x3*) touch reclaimed; echo ok ;;
  eval*window.move*address:0x3*) touch returned; echo ok ;;
  eval*) echo ok ;;
  *) exit 1 ;;
esac"#,
    );
    test();
    fs::write("done", "").unwrap();
}

fn test_launcher(url: &str) -> Option<&'static str> {
    launcher::browser_command(url, &std::env::current_dir().unwrap(), Path::new("etc"))
}

fn chromium_bootstrap() {
    script("omarchy-cmd-default-browser", "echo chromium.desktop");
    fs::write(
        "applications/chromium.desktop",
        "[Desktop Entry]\nExec=chromium %U\n[Desktop Action private]\nExec=chromium --incognito\n",
    )
    .unwrap();
    fs::write("bootstrap.id", "2").unwrap();
    fs::write("link.id", "3").unwrap();
    script(
        "chromium",
        r#"echo "$1" | sed -E 's/.*Omamail%20([0-9a-f]{24}).*/Omamail \1/' > bootstrap"#,
    );
}

fn open_in_chromium(on_link: fn(UnixStream, &str)) -> Result<bool, &'static str> {
    chromium_bootstrap();
    let (sender, mut browser) = UnixStream::pair().unwrap();
    let listener = std::thread::spawn(move || {
        let mut request = String::new();
        browser.read_to_string(&mut request).unwrap();
        assert!(request.ends_with(URL));
        assert_eq!(request.matches(URL).count(), 1);
        let title = request
            .split('\0')
            .find_map(|s| s.strip_prefix("--window-name="))
            .unwrap();
        on_link(browser, title);
    });
    let result = open_link_with(URL, test_launcher, |pid| {
        assert_eq!(pid, 4242);
        Ok(sender)
    });
    listener.join().unwrap();
    result
}

#[test]
fn a_missing_browser_delegates_the_unsent_link_without_tracking_a_window() {
    isolated(|| {
        let result = open_link_with(
            URL,
            |_| Some("./missing-browser"),
            |_| panic!("unexpected handoff"),
        );
        assert_eq!(result, Ok(false));
        assert!(BOOTSTRAPS.lock().unwrap().is_empty());
        assert!(BROWSER.lock().unwrap().is_empty());
    });
}

#[test]
fn an_unsent_link_after_a_connection_failure_is_only_delegated_while_visible() {
    isolated(|| {
        chromium_bootstrap();
        for hidden in [false, true] {
            let mut attempts = 0;
            let result = open_link_with(URL, test_launcher, |pid| {
                assert_eq!(pid, 4242);
                attempts += 1;
                if hidden {
                    fs::write("hidden", "").unwrap();
                }
                Err("workspace_browser_unavailable")
            });
            assert_eq!(attempts, 1);
            assert!(!Path::new("bootstrap").exists());
            assert!(BROWSER.lock().unwrap().is_empty());
            if hidden {
                assert!(result.is_err());
            } else {
                assert_eq!(result, Ok(false));
            }
        }
    });
}

#[test]
fn quit_recovers_a_browser_window_even_when_its_ack_is_lost() {
    isolated(|| {
        let result = open_in_chromium(|_browser, title| {
            fs::write("link", title).unwrap();
            // The browser consumed the request and mapped the window, but
            // closed its socket without acknowledging the launch.
        });
        let released = release();
        assert!(Path::new("returned").exists(), "Quit stranded the browser");
        assert_eq!(released, Ok(true));
        assert_eq!(result, Err("workspace_delivery_unconfirmed"));
    });
}

#[test]
fn window_mode_brings_the_apps_update_prompt_out_of_the_hidden_workspace() {
    isolated(|| {
        fs::write("dialog", "").unwrap();
        assert_eq!(present(false), Ok("window"));
        assert!(Path::new("moving").exists());
        assert!(Path::new("dialog-returned").exists());
        assert!(!Path::new("unrelated").exists());
    });
}

#[test]
fn late_placement_cannot_reclaim_a_released_browser() {
    isolated(|| {
        let pending = Companion {
            command: "chromium",
            title: browser_title().unwrap(),
            pid: Some(4242),
            pending_until: Some(Instant::now() + Duration::from_secs(BROWSER_MAP_SECONDS)),
            was_floating: false,
        };
        fs::write("link.id", "3").unwrap();
        fs::write("link", &pending.title).unwrap();
        BROWSER.lock().unwrap().push(pending.clone());

        // Window releases the browser before the launch worker resumes.
        // By the time the worker sees the compositor, the inbox is back.
        assert_eq!(present(false), Ok("window"));
        assert!(Path::new("returned").exists());
        assert_eq!(place_companion(pending), Ok(()));
        assert!(!Path::new("reclaimed").exists());
        assert!(BROWSER.lock().unwrap().is_empty());
    });
}

#[test]
fn window_mode_recovers_a_browser_after_losing_contact_with_hyprland() {
    isolated(|| {
        let result = open_in_chromium(|mut browser, title| {
            fs::write("late", title).unwrap();
            fs::write("offline", "").unwrap();
            browser.write_all(b"ACK").unwrap();
        });
        assert_eq!(result, Err("workspace_placement_failed"));
        fs::remove_file("offline").unwrap();
        assert_eq!(present(false), Ok("window"));
        assert!(
            Path::new("returned").exists(),
            "the delivered link was stranded in the hidden workspace"
        );
    });
}

#[test]
fn external_reopen_accepts_new_links_and_keeps_old_ones_canceled() {
    isolated(|| {
        assert_eq!(open_link(URL), Ok(false));
        assert_eq!(hide(), Ok(true));
        assert!(open_link(URL).is_err());
        fs::remove_file("hidden").unwrap();
        assert_eq!(open_link(URL), Ok(false));
        assert!(link_visibility(0).is_err());
    });
}

#[test]
fn failed_discovery_delegates_only_while_visible() {
    isolated(|| {
        script("omarchy-cmd-default-browser", "exit 1");
        assert_eq!(open_link(URL), Ok(false));
        fs::write("hidden", "").unwrap();
        assert!(open_link(URL).is_err());
    });
}

#[test]
fn a_profile_override_never_launches_the_stock_browser() {
    isolated(|| {
        script("omarchy-cmd-default-browser", "echo chromium.desktop");
        script("chromium", "touch wrong-browser");
        fs::create_dir_all("system/applications").unwrap();
        fs::write(
            "system/applications/chromium.desktop",
            "[Desktop Entry]\nExec=chromium %U\n",
        )
        .unwrap();
        for command in [
            "/opt/work/launch %U",
            "chromium --profile-directory=Work %u",
        ] {
            fs::write(
                "applications/chromium.desktop",
                format!("[Desktop Entry]\nExec={command}\n"),
            )
            .unwrap();
            let result = open_link_with(URL, test_launcher, |_| panic!("unexpected handoff"));
            assert!(!Path::new("wrong-browser").exists());
            assert_eq!(result, Ok(false));
        }
    });
}

#[test]
fn private_launch_flags_never_send_a_link_directly() {
    isolated(|| {
        script("omarchy-cmd-default-browser", "echo chromium.desktop");
        fs::write(
            "applications/chromium.desktop",
            "[Desktop Entry]\nExec=chromium %U\n",
        )
        .unwrap();
        script("chromium", "touch wrong-browser");
        fs::create_dir(".config").unwrap();
        let flags = ".config/chromium-flags.conf";
        fs::write(
            flags,
            "# Defaults\n--ozone-platform=wayland\n--no-first-run\n",
        )
        .unwrap();
        assert_eq!(test_launcher(URL), Some("chromium"));
        // PATH shadows /usr/bin/chromium with a user launcher.
        assert_eq!(open_link(URL), Ok(false));
        for option in ["--incognito", "--profile-directory=Work", "--guest"] {
            fs::write(flags, format!("--ozone-platform=wayland\n{option}\n")).unwrap();
            let result = open_link_with(URL, test_launcher, |_| panic!("sent a private URL"));
            assert!(
                !Path::new("wrong-browser").exists(),
                "unexpected browser bootstrap"
            );
            assert_eq!(result, Ok(false));
        }
    });
}

#[test]
fn the_browser_environment_can_select_a_private_profile() {
    isolated_env(&[("CHROMIUM_USER_FLAGS", "--incognito")], || {
        script("omarchy-cmd-default-browser", "echo chromium.desktop");
        fs::write(
            "applications/chromium.desktop",
            "[Desktop Entry]\nExec=chromium %U\n",
        )
        .unwrap();
        script("chromium", "touch wrong-browser");
        assert_eq!(
            open_link_with(URL, test_launcher, |_| panic!("sent a private URL")),
            Ok(false)
        );
        assert!(!Path::new("wrong-browser").exists());
    });
}

#[test]
fn standalone_activation_reveals_but_never_dismisses_the_inbox() {
    isolated(|| {
        assert_eq!(hide(), Ok(true));
        assert!(Path::new("hidden").exists());
        for _ in 0..2 {
            assert_eq!(reopen(), Ok("shown"));
            assert!(!Path::new("hidden").exists());
            assert!(!Path::new("moving").exists());
        }
    });
}

#[test]
fn gio_private_handler_takes_precedence_over_the_xdg_mime_fallback() {
    isolated(|| {
        script("xdg-mime", "echo chromium.desktop");
        script("chromium", "touch wrong-browser");
        fs::write(
            "applications/chromium.desktop",
            "[Desktop Entry]\nExec=chromium %U\n",
        )
        .unwrap();
        assert_eq!(test_launcher(URL), Some("chromium"));
        // xdg-mime can skip a quoted executable that GIO accepts.
        script(
            "gio",
            r#"echo "Default application for “$2”: private.desktop"
            echo "Registered applications:"
            echo "  chromium.desktop""#,
        );
        let result = open_link_with(URL, test_launcher, |_| panic!("unexpected handoff"));
        assert!(!Path::new("wrong-browser").exists());
        assert_eq!(result, Ok(false));
        script("gio", "exit 1");
        assert_eq!(test_launcher(URL), None);
    });
}

#[test]
fn https_can_have_its_own_private_browser() {
    isolated(|| {
        script("omarchy-cmd-default-browser", "echo chromium.desktop");
        script(
            "xdg-mime",
            r#"case "$3" in
            x-scheme-handler/https) echo private-work.desktop ;;
            x-scheme-handler/http) echo chromium.desktop ;;
            *) exit 1 ;;
        esac"#,
        );
        fs::write(
            "applications/chromium.desktop",
            "[Desktop Entry]\nExec=chromium %U\n",
        )
        .unwrap();
        script("chromium", "touch wrong-browser");
        assert_eq!(test_launcher("http://example.org/"), Some("chromium"));
        let result = open_link_with(URL, test_launcher, |_| panic!("sent to the HTTP browser"));
        assert!(
            !Path::new("wrong-browser").exists(),
            "started the HTTP browser"
        );
        assert_eq!(result, Ok(false));
    });
}

#[test]
fn links_refused_by_the_system_opener_never_reach_the_browser() {
    for link in [
        "https://example.org:99999/",
        &format!("https://example.org/{}", "a".repeat(17 * 1024)),
    ] {
        assert_eq!(
            open_link_with(
                link,
                |_| panic!("resolved the browser"),
                |_| panic!("connected to browser")
            ),
            Err("workspace_invalid_link")
        );
    }
}

#[test]
fn returning_to_window_during_bootstrap_delegates_the_unsent_link() {
    isolated(|| {
        script("omarchy-cmd-default-browser", "echo chromium.desktop");
        fs::write(
            "applications/chromium.desktop",
            "[Desktop Entry]\nExec=chromium %U\n",
        )
        .unwrap();
        fs::write("bootstrap.id", "2").unwrap();
        script(
            "chromium",
            r#"touch moved
            echo "$1" | sed -E 's/.*Omamail%20([0-9a-f]{24}).*/Omamail \1/' > bootstrap"#,
        );
        let result = open_link_with(URL, test_launcher, |_| panic!("sent link after switch"));
        assert!(Path::new("moved").exists());
        assert_eq!(result, Ok(false));
    });
}

#[test]
fn only_the_stock_omarchy_router_can_delegate_to_its_default_browser() {
    isolated(|| {
        script("xdg-mime", "echo omarchy-browser.desktop");
        script("omarchy-launch-browser", "touch wrong-browser");
        script("omarchy-cmd-default-browser", "echo brave-browser.desktop");
        script("brave", "touch wrong-browser");
        fs::write(
            "applications/brave-browser.desktop",
            "[Desktop Entry]\nExec=brave %U\n",
        )
        .unwrap();
        let router = "applications/omarchy-browser.desktop";
        fs::write(router, "[Desktop Entry]\nExec=omarchy-launch-browser %U\n").unwrap();
        assert_eq!(test_launcher(URL), Some("brave"));
        fs::write(
            router,
            "[Desktop Entry]\nExec=omarchy-launch-browser --private %U\n",
        )
        .unwrap();
        assert_eq!(test_launcher(URL), None);
        assert!(!Path::new("wrong-browser").exists());
    });
}

#[test]
fn a_missing_bootstrap_is_only_remembered_while_it_can_still_appear() {
    isolated(|| {
        let start = Instant::now();
        for deadline in [start, start + Duration::from_secs(30)] {
            BOOTSTRAPS.lock().unwrap().push(Companion {
                command: "chromium",
                title: browser_title().unwrap(),
                pid: None,
                pending_until: Some(deadline),
                was_floating: false,
            });
        }
        cleanup_bootstraps().unwrap();
        let pending = BOOTSTRAPS.lock().unwrap();
        assert_eq!(pending.len(), 1);
        assert!(pending[0].pending());
    });
}

#[test]
fn nested_desktop_overrides_never_launch_the_stock_browser() {
    isolated(|| {
        script("xdg-mime", "echo brave-browser.desktop");
        script("brave", "touch wrong-browser");
        fs::create_dir_all("system/applications").unwrap();
        fs::write(
            "system/applications/brave-browser.desktop",
            "[Desktop Entry]\nExec=brave %U\n",
        )
        .unwrap();
        assert_eq!(test_launcher(URL), Some("brave"));
        fs::create_dir("applications/brave").unwrap();
        fs::write(
            "applications/brave/browser.desktop",
            "[Desktop Entry]\nExec=brave --incognito %U\n",
        )
        .unwrap();
        let result = open_link_with(URL, test_launcher, |_| panic!("sent to the stock browser"));
        assert!(
            !Path::new("wrong-browser").exists(),
            "ignored the nested user launcher"
        );
        assert_eq!(result, Ok(false));
    });
}
