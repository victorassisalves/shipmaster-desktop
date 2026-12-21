//! The app's backend: nine commands for the front, `app_info`, `orq_read`, `orq_watch`,
//! `orq_item_check`, `orq_item_new`, `orq_item_new_probe`, `orq_answer`, `log_front` and
//! `notices_config` (the notices' on/off and words). Notices of
//! new pending entries are decided and sent here (`notices`), with a reader of its own while
//! the page sleeps. `orq_read` runs only `orq status|pending|report <path> --json`;
//! `orq_watch` runs `orq watch <queue> <project> <id> --json --after=<cursor> --limit=<n>`
//! (orq item 117) for a project of the last good `orq status`; `orq_item_check` runs
//! `shipmaster item check <project> <id> --json` (shipmaster items 103 and 104) for a project
//! path of the last good status, on its own slot; `orq_item_new`, a write, runs
//! `shipmaster item new <project> <id> <slug> --json` (shipmaster item 105) for such a path, and
//! `orq_item_new_probe` asks whether the installed shipmaster has it; `orq_answer`, a write,
//! runs `orq answer <queue> <id> <choice> [--note] --json` for what the last good `orq pending`
//! offers. One call at a time (see `commands`), and one watch at a time beside it.

pub mod applog;
pub mod commands;
pub mod config;
pub mod front_hash;
pub mod notices;
pub mod orq;
pub mod platform;

use serde::Serialize;
use std::sync::{Arc, OnceLock};
use tauri::Manager;
use tauri_plugin_notification::NotificationExt;

use commands::{AppState, Ctx};
use config::FileConfig;
use orq::Outcome;

/// The hash of the front embedded in this binary (build.rs).
pub const FRONT_HASH: &str = env!("FRONT_HASH");

/// `/etc/paths` and `/etc/paths.d`, read once: they change with an installer, not while the app runs.
static ETC_PATHS: OnceLock<Vec<String>> = OnceLock::new();

/// The context of a call, cached until `config.json` changes (its modification time), so the
/// polling neither rereads the config nor `/etc/paths.d` every few seconds.
fn ctx(app: &tauri::AppHandle, state: &AppState) -> Arc<Ctx> {
    let dir = app.path().app_config_dir();
    let stamp = dir
        .as_ref()
        .ok()
        .and_then(|d| std::fs::metadata(d.join(config::CONFIG_FILE)).ok())
        .and_then(|m| m.modified().ok());
    state.ctx_cached(stamp, || {
        let home = app.path().home_dir().ok();
        let (cfg, cfg_error) = match &dir {
            Ok(dir) => match FileConfig::read(dir) {
                Ok(c) => (c, None),
                Err(e) => (FileConfig::default(), Some(e)),
            },
            Err(e) => (FileConfig::default(), Some(e.to_string())),
        };
        let inherited = std::env::var_os("PATH");
        let child_path = config::child_path(
            &cfg,
            inherited.as_deref(),
            ETC_PATHS.get_or_init(config::read_etc_paths),
            home.as_deref(),
        );
        Ctx {
            cfg,
            cfg_error,
            home,
            child_path,
            env_bin: std::env::var("ORQ_BIN").ok(),
            ship_bin: std::env::var("SHIPMASTER_BIN").ok(),
            wsl_bin: std::sync::Mutex::new(None),
            session: orq::in_agent_session(|name| std::env::var_os(name)),
        }
    })
}

#[derive(Serialize)]
struct AppInfo {
    queue: Option<String>,
    wsl: bool,
    orq: Option<String>,
    orq_error: Option<String>,
    /// Which back end was found, by its file's name: "shipmaster" or "orq"; null when the file
    /// has another name, when none was found, or under WSL before the first read looked it up.
    bin: Option<&'static str>,
    config_file: Option<String>,
    config_error: Option<String>,
    front: &'static str,
    platform: &'static str,
    log_file: Option<String>,
    /// A notice of a new pending entry was clicked since the last app_info: the front opens
    /// "Needs you". Read once (taken).
    notice_clicked: bool,
    /// The app runs inside an agent session (`SHIPMASTER_SESSION` or `ORQ_SESSION` set, even
    /// empty): every answer would be refused, so the front shows the answer buttons off, with
    /// the reason.
    in_agent_session: bool,
}

/// Set when a notice is clicked (the plugin's on_action), taken by the next app_info.
static NOTICE_CLICKED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// What the page runs when a notice is clicked: opens "Needs you" at once, also when the
/// window already has the focus (no focus event then). The flag stays as the fallback for a
/// page not loaded yet.
const NOTICE_CLICK_JS: &str = "window.__orqNoticeClicked && window.__orqNoticeClicked()";

/// A notice action: only a click on the notice itself ("tap") opens the app; any other action
/// is ignored. Returns whether it was a click (and sets the flag).
fn notice_action(action_id: &str, flag: &std::sync::atomic::AtomicBool) -> bool {
    if action_id != "tap" {
        return false;
    }
    flag.store(true, std::sync::atomic::Ordering::SeqCst);
    true
}

#[tauri::command]
fn app_info(app: tauri::AppHandle, state: tauri::State<'_, Arc<AppState>>) -> AppInfo {
    let c = ctx(&app, &state);
    // The main thread: never the WSL lookup here, only what a read already found.
    let launcher = c.launcher_known();
    AppInfo {
        queue: config::default_queue(&c.cfg),
        wsl: c.cfg.wsl,
        bin: launcher.as_ref().ok().and_then(|l| l.bin_name()),
        orq: launcher.as_ref().ok().map(|l| l.describe()),
        orq_error: launcher.err(),
        config_file: app
            .path()
            .app_config_dir()
            .ok()
            .map(|d| d.join(config::CONFIG_FILE).display().to_string()),
        config_error: c.cfg_error.clone(),
        front: FRONT_HASH,
        platform: std::env::consts::OS,
        log_file: applog::file().map(|p| p.display().to_string()),
        notice_clicked: NOTICE_CLICKED.swap(false, std::sync::atomic::Ordering::SeqCst),
        in_agent_session: c.session,
    }
}

/// The page's notice settings: on or off, and the words in the person's language.
#[tauri::command]
fn notices_config(state: tauri::State<'_, Arc<AppState>>, config: notices::NoticeConfig) {
    if let Ok(mut n) = state.notices.lock() {
        n.configure(config);
    }
}

/// Shows the notices the last reads decided (commands::handle puts them in the outbox).
fn send_notices(app: &tauri::AppHandle, state: &AppState) {
    let out: Vec<notices::Notice> = match state.outbox.lock() {
        Ok(mut o) => std::mem::take(&mut *o),
        Err(_) => return,
    };
    for n in out {
        if let Err(e) = app
            .notification()
            .builder()
            .title(&n.title)
            .body(&n.body)
            .show()
        {
            applog::line(&format!(
                "notice failed: {}",
                commands::clean(&e.to_string(), 400)
            ));
        }
    }
}

/// Reads pending itself while the page is asleep (a hidden WebView holds its timers), so a
/// new pending entry still gets its notice (commands::idle_tick decides when). A panic in a
/// tick is caught and logged, and the loop goes on; the same failure is logged once until
/// the outcome changes (or every 10 minutes), not every 15 s.
fn idle_reader(app: tauri::AppHandle) {
    let mut last_logged: Option<(String, std::time::Instant)> = None;
    loop {
        std::thread::sleep(notices::POLL);
        let tick = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let state = Arc::clone(app.state::<Arc<AppState>>().inner());
            let c = ctx(&app, &state);
            let started = std::time::Instant::now();
            let done = commands::idle_tick(&state, &c, started, &|l, s, a, p, d| {
                orq::run(l, s, a, p, d, orq::OUTPUT_CAP)
            });
            send_notices(&app, &state);
            done.map(|(queue, out)| (queue, out, started.elapsed().as_millis()))
        }));
        match tick {
            Ok(Some((queue, out, ms))) => {
                let kind = out.kind().to_string();
                if idle_log_due(&mut last_logged, &kind, std::time::Instant::now()) {
                    commands::log_call("pending (idle)", &queue, &out, ms);
                }
            }
            Ok(None) => {}
            Err(_) => applog::line("the idle reader's tick panicked; it goes on"),
        }
    }
}

/// Whether an idle read is logged: an ok one always (one line per 15 s, while the page
/// sleeps), a failure when its kind changed or 10 minutes passed since it was last logged.
fn idle_log_due(
    last: &mut Option<(String, std::time::Instant)>,
    kind: &str,
    now: std::time::Instant,
) -> bool {
    const AGAIN: std::time::Duration = std::time::Duration::from_secs(600);
    if kind == "ok" {
        *last = None;
        return true;
    }
    let due = match last {
        Some((k, at)) => k != kind || now.duration_since(*at) >= AGAIN,
        None => true,
    };
    if due {
        *last = Some((kind.to_string(), now));
    }
    due
}

#[tauri::command]
async fn orq_read(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    sub: String,
    path: String,
) -> Result<Outcome, ()> {
    let state = Arc::clone(&state);
    let c = ctx(&app, &state);
    let started = std::time::Instant::now();
    let (sub2, path2) = (sub.clone(), path.clone());
    let out = tauri::async_runtime::spawn_blocking(move || {
        commands::handle(&state, &c, &sub2, &path2, &|l, s, a, p, d| {
            orq::run(l, s, a, p, d, orq::OUTPUT_CAP)
        })
    })
    .await
    .unwrap_or_else(|err| Outcome::SpawnFailed {
        detail: err.to_string(),
    });
    commands::log_call(&sub, &path, &out, started.elapsed().as_millis());
    // commands::handle marked the page awake (any read, before the slot).
    send_notices(&app, &app.state::<Arc<AppState>>());
    Ok(out)
}

/// The app's first write: answers a pending entry with `retry` or `hold` (`orq answer --json`),
/// only as the last good `orq pending` of that queue offers it (commands::answer_with). `note`:
/// the text for the agent (orq item 145), passed to orq by standard input only.
#[tauri::command]
async fn orq_answer(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    queue: String,
    id: String,
    choice: String,
    note: Option<String>,
) -> Result<Outcome, ()> {
    let state = Arc::clone(&state);
    let c = ctx(&app, &state);
    let started = std::time::Instant::now();
    let noted = note.is_some();
    let (q2, id2, ch2) = (queue.clone(), id.clone(), choice.clone());
    let out = tauri::async_runtime::spawn_blocking(move || {
        let note = note.as_deref();
        commands::answer_with(&state, &c, &q2, &id2, &ch2, note, &|l, s, a, p, d, n| {
            orq::run_with_note(l, s, a, p, d, orq::OUTPUT_CAP, n)
        })
    })
    .await
    .unwrap_or_else(|err| Outcome::Uncertain {
        // The blocking task failed or was cancelled: orq may have run.
        reason: "join_failed".into(),
        detail: err.to_string(),
    });
    let ms = started.elapsed().as_millis();
    commands::log_answer(&queue, &id, &choice, noted, &out, ms);
    Ok(out)
}

/// One page of an item's live agent events (`orq watch --json`, orq item 117), a read on its
/// own slot (commands::watch). Not logged per call: the open panel asks every 1.5 s.
#[tauri::command]
async fn orq_watch(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    queue: String,
    project: String,
    item: String,
    after: String,
    limit: u32,
) -> Result<Outcome, ()> {
    let state = Arc::clone(&state);
    let c = ctx(&app, &state);
    let out = tauri::async_runtime::spawn_blocking(move || {
        commands::watch(
            &state,
            &c,
            &queue,
            &project,
            &item,
            &after,
            limit,
            &|l, s, a, p, d| orq::run(l, s, a, p, d, orq::OUTPUT_CAP),
        )
    })
    .await
    .unwrap_or_else(|err| Outcome::SpawnFailed {
        detail: err.to_string(),
    });
    Ok(out)
}

/// What an item's card still needs before its RED, and whether it can be marked ready
/// (`shipmaster item check --json`, shipmaster items 103 and 104), a read on its own slot
/// (commands::item_check). Not logged per call: the board asks one per complete card.
#[tauri::command]
async fn orq_item_check(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    project: String,
    item: String,
) -> Result<Outcome, ()> {
    let state = Arc::clone(&state);
    let c = ctx(&app, &state);
    let out = tauri::async_runtime::spawn_blocking(move || {
        commands::item_check(&state, &c, &project, &item, &|l, s, a, p, d| {
            orq::run(l, s, a, p, d, orq::OUTPUT_CAP)
        })
    })
    .await
    .unwrap_or_else(|err| Outcome::SpawnFailed {
        detail: err.to_string(),
    });
    Ok(out)
}

/// One new item file (`shipmaster item new --json`, shipmaster item 105), a write on its own slot
/// (commands::item_new), logged like the answer.
#[tauri::command]
async fn orq_item_new(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    project: String,
    item: String,
    slug: String,
) -> Result<Outcome, ()> {
    let state = Arc::clone(&state);
    let c = ctx(&app, &state);
    let started = std::time::Instant::now();
    let (p2, i2, s2) = (project.clone(), item.clone(), slug.clone());
    let out = tauri::async_runtime::spawn_blocking(move || {
        commands::item_new(&state, &c, &p2, &i2, &s2, &|l, s, a, p, d| {
            orq::run(l, s, a, p, d, orq::OUTPUT_CAP)
        })
    })
    .await
    .unwrap_or_else(|err| Outcome::Uncertain {
        // The blocking task failed or was cancelled: shipmaster may have written.
        reason: "join_failed".into(),
        detail: err.to_string(),
    });
    commands::log_call(
        "item new",
        &format!("{project} {item} {slug}"),
        &out,
        started.elapsed().as_millis(),
    );
    Ok(out)
}

/// Whether the installed shipmaster has `item new` (commands::item_new_probe): true, false, or
/// null when it could not tell (ask again later).
#[tauri::command]
async fn orq_item_new_probe(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<Option<bool>, ()> {
    let state = Arc::clone(&state);
    let c = ctx(&app, &state);
    Ok(tauri::async_runtime::spawn_blocking(move || {
        commands::item_new_probe(&state, &c, &|l, s, a, p, d| {
            orq::run(l, s, a, p, d, orq::OUTPUT_CAP)
        })
    })
    .await
    .unwrap_or(None))
}

/// A screen that failed or an uncaught error in the front, into the app's log.
#[tauri::command]
fn log_front(level: String, message: String) {
    commands::log_front(&level, &message);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(Arc::new(AppState::default()))
        .setup(|app| {
            // A click on a notice brings the window to the front; the front reads app_info
            // when the window gets the focus and opens "Needs you".
            let handle = app.handle().clone();
            let _ = app.notification().on_action(move |performed| {
                if !notice_action(performed.action_id(), &NOTICE_CLICKED) {
                    return;
                }
                if let Some(w) = handle.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                    let _ = w.eval(NOTICE_CLICK_JS);
                }
            });
            let idle = app.handle().clone();
            std::thread::spawn(move || idle_reader(idle));
            if let Ok(dir) = app.path().app_log_dir() {
                applog::init(&dir);
            }
            applog::line(&format!("started, front {FRONT_HASH}"));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            orq_read,
            orq_answer,
            orq_watch,
            orq_item_check,
            orq_item_new,
            orq_item_new_probe,
            log_front,
            notices_config
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|e| {
            applog::line(&format!("the app could not start: {e}"));
            std::process::exit(1);
        });
}

#[cfg(test)]
mod tests {
    use super::{idle_log_due, notice_action};

    #[test]
    fn a_repeated_idle_failure_is_logged_once_until_it_changes_or_ten_minutes_pass() {
        let t0 = std::time::Instant::now();
        let mut last = None;
        assert!(idle_log_due(&mut last, "timeout", t0));
        assert!(!idle_log_due(
            &mut last,
            "timeout",
            t0 + std::time::Duration::from_secs(15)
        ));
        assert!(idle_log_due(
            &mut last,
            "not_found",
            t0 + std::time::Duration::from_secs(30)
        ));
        assert!(idle_log_due(
            &mut last,
            "not_found",
            t0 + std::time::Duration::from_secs(630)
        ));
        assert!(idle_log_due(
            &mut last,
            "ok",
            t0 + std::time::Duration::from_secs(645)
        ));
        assert!(idle_log_due(
            &mut last,
            "timeout",
            t0 + std::time::Duration::from_secs(660)
        ));
    }

    #[test]
    fn only_a_click_on_the_notice_sets_the_flag_and_app_info_takes_it_once() {
        let flag = std::sync::atomic::AtomicBool::new(false);
        assert!(!notice_action("snooze", &flag));
        assert!(!flag.load(std::sync::atomic::Ordering::SeqCst));
        assert!(notice_action("tap", &flag));
        assert!(
            flag.swap(false, std::sync::atomic::Ordering::SeqCst),
            "taken once"
        );
        assert!(!flag.swap(false, std::sync::atomic::Ordering::SeqCst));
    }

    #[test]
    fn the_binary_embeds_the_current_front() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src");
        assert_eq!(
            super::FRONT_HASH,
            super::front_hash::hash_dir(&dir).unwrap(),
            "the binary was built from another front: build.rs did not rerun after src/ changed"
        );
    }

    /// The same fixed folder hashes to the same value here and in scripts/front-hash.cjs.
    #[test]
    fn the_front_hash_matches_the_node_implementation() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/hash-fixture");
        assert_eq!(
            super::front_hash::hash_dir(&dir).unwrap(),
            include_str!("../../tests/hash-fixture.expected").trim()
        );
    }
}
