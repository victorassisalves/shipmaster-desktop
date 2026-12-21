//! The app's command layer, without Tauri, so it can be tested: one orq call at a time, a
//! report only for a project of the last good `orq status`, an answer only to what the last
//! good `orq pending` offers, and a log line per call.

use std::collections::{BTreeMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use crate::config::{self, FileConfig};
use crate::orq::{self, Note, Outcome, Refusal, Sub};
use crate::platform::Launcher;
use serde_json::Value;

/// What the commands share across calls.
#[derive(Default)]
pub struct AppState {
    /// One orq call at a time: each `orq status` runs git in every project.
    busy: AtomicBool,
    /// The projects of the last good `orq status`, normalized: `report` runs only on these.
    known_projects: Mutex<HashSet<PathBuf>>,
    /// The project names of the last good `orq status`: `watch` runs only on these.
    known_names: Mutex<HashSet<String>>,
    /// `orq watch`'s own slot (orq item 117): one at a time, apart from `busy`. A watch only
    /// reads an item's events files (no git), and the open panel asks every 1.5 s: sharing the
    /// one slot would keep `orq status` waiting for its next refresh.
    watch_busy: AtomicBool,
    /// `shipmaster item check`'s own slot (shipmaster items 103 and 104): one at a time, apart
    /// from `busy` and `watch_busy`. The board asks one per complete card after each status, and
    /// the open panel one for its item: sharing the read slot would keep the status waiting.
    check_busy: AtomicBool,
    /// `shipmaster item new`'s own slot (shipmaster item 105), a write, and its probe: one at a time.
    new_busy: AtomicBool,
    /// The last good `orq pending`: its queue (normalized) and document. An answer must name
    /// that queue, an id of its entries and a choice that entry's `answers` lists. Cleared by a
    /// successful answer, so the next one waits for a fresh read.
    last_pending: Mutex<Option<PendingSnapshot>>,
    /// The last context built, with the config file's modification time it was built for.
    ctx: Mutex<Option<(Option<SystemTime>, Arc<Ctx>)>>,
    /// Which pending entries get a notice (notices.rs), for every good pending read.
    pub notices: Mutex<crate::notices::Notices>,
    /// Notices decided by a read and not shown yet: lib.rs takes and shows them.
    pub outbox: Mutex<Vec<crate::notices::Notice>>,
}

impl AppState {
    /// The cached context while `stamp` (the config file's modification time) is unchanged.
    pub fn ctx_cached(&self, stamp: Option<SystemTime>, build: impl FnOnce() -> Ctx) -> Arc<Ctx> {
        let mut slot = match self.ctx.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some((s, c)) = slot.as_ref() {
            if *s == stamp {
                return Arc::clone(c);
            }
        }
        let c = Arc::new(build());
        *slot = Some((stamp, Arc::clone(&c)));
        c
    }
}

/// What a call reads from the machine. Cached until `config.json` changes, so an edited config
/// counts without a restart.
pub struct Ctx {
    pub cfg: FileConfig,
    pub cfg_error: Option<String>,
    pub home: Option<PathBuf>,
    pub child_path: OsString,
    /// `ORQ_BIN`.
    pub env_bin: Option<String>,
    /// `SHIPMASTER_BIN`, read before `ORQ_BIN`.
    pub ship_bin: Option<String>,
    /// What the WSL lookup found and when (see [`Ctx::launcher`]).
    pub wsl_bin: Mutex<Option<(Instant, Result<String, String>)>>,
    /// The app runs inside an agent session ([`orq::in_agent_session`]: `SHIPMASTER_SESSION` or
    /// `ORQ_SESSION`, even empty), where `orq answer` refuses and so does the app.
    pub session: bool,
}

/// How long a failed WSL lookup is kept before the next read tries again (a found path is
/// kept for the context's life: until config.json changes).
pub const WSL_LOOKUP_RETRY: Duration = Duration::from_secs(30);

impl Ctx {
    fn env(&self) -> config::EnvBins {
        config::EnvBins {
            shipmaster: self.ship_bin.clone(),
            orq: self.env_bin.clone(),
        }
    }
    /// How to start the back end, for a read or the answer (their own thread). Under WSL with
    /// no path in config.json this may run the lookup inside WSL, once, and keep what it found.
    pub fn launcher(&self) -> Result<Launcher, String> {
        self.launcher_with(&mut |wsl, path| orq::wsl_lookup(wsl, path))
    }
    /// [`Ctx::launcher`] with the lookup given, so tests never start `wsl.exe`.
    pub fn launcher_with(&self, lookup: &mut config::WslLookup) -> Result<Launcher, String> {
        self.resolve(Some(lookup))
    }
    /// For `app_info`, on the main thread: never runs the WSL lookup and never records
    /// anything, only says what the last one found (or that none ran yet).
    pub fn launcher_known(&self) -> Result<Launcher, String> {
        self.resolve(None)
    }
    fn resolve(&self, mut lookup: Option<&mut config::WslLookup>) -> Result<Launcher, String> {
        let mut cached = |wsl: &Path, path: &str| {
            let mut slot = self.wsl_bin.lock().unwrap_or_else(PoisonError::into_inner);
            match (&*slot, &mut lookup) {
                (Some((_, Ok(b))), _) => return Ok(b.clone()),
                (Some((at, Err(e))), _) if at.elapsed() < WSL_LOOKUP_RETRY => return Err(e.clone()),
                (Some((_, Err(e))), None) => return Err(e.clone()),
                (None, None) => {
                    return Err("not looked up inside WSL yet: the first read does it".into())
                }
                _ => {}
            }
            let Some(run) = lookup.as_mut() else {
                unreachable!("handled above")
            };
            let found = run(wsl, path);
            *slot = Some((Instant::now(), found.clone()));
            found
        };
        config::resolve_launcher(
            &self.cfg,
            &self.env(),
            &self.child_path,
            self.home.as_deref(),
            &mut cached,
        )
    }
}

/// The single call slot: taken with compare_exchange, given back on drop.
struct Slot<'a>(&'a AtomicBool);

impl<'a> Slot<'a> {
    fn take(flag: &'a AtomicBool) -> Option<Slot<'a>> {
        flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Slot(flag))
    }
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// The same project written two ways (a trailing slash, `.` parts, a symlink) is one project.
/// A path the system can resolve is compared resolved. One it cannot (it does not exist here,
/// say) is compared as written, without `.` parts; with a `..` part it is `None`: `..` cannot
/// be undone on text alone (`a/link/..` is not `a` when `link` is a symlink), so such a path
/// is never taken for a known project.
pub fn normalize(p: &Path) -> Option<PathBuf> {
    if let Ok(c) = std::fs::canonicalize(p) {
        return Some(c);
    }
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => return None,
            other => out.push(other.as_os_str()),
        }
    }
    Some(out)
}

/// How orq is run; the real one is `orq::run`, tests pass a fake.
pub type Runner<'a> = &'a dyn Fn(&Launcher, Sub, &[String], &OsStr, Duration) -> Outcome;

/// [`Runner`] for the write, which may carry a note for orq's standard input (orq item 145).
pub type AnswerRunner<'a> =
    &'a dyn Fn(&Launcher, Sub, &[String], &OsStr, Duration, Option<&Note>) -> Outcome;

/// Who asked for a read: the page, or the app's own idle reader (lib.rs) while the page sleeps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum From {
    Page,
    Idle,
}

/// One read by the page: checks the request, takes the slot, runs orq, and remembers the
/// projects of a good `orq status` and the last good `orq pending` (the answer's gate).
pub fn handle(state: &AppState, ctx: &Ctx, sub: &str, path: &str, runner: Runner) -> Outcome {
    handle_from(state, ctx, sub, path, runner, From::Page)
}

/// One idle tick (lib.rs runs it every notices::POLL): when the page has not read for
/// notices::IDLE and notices are on, reads the current queue's pending for the notices only.
/// Returns the queue read and its outcome, or None when nothing was due.
pub fn idle_tick(
    state: &AppState,
    ctx: &Ctx,
    now: Instant,
    runner: Runner,
) -> Option<(String, Outcome)> {
    let queue = state.notices.lock().ok()?.idle_queue(now)?;
    let out = handle_from(state, ctx, "pending", &queue, runner, From::Idle);
    Some((queue, out))
}

/// A read. A page read marks the page awake (whatever the sub, before the slot, even if it
/// ends Busy) and keeps the answer's snapshot; an idle read touches neither, nor which queue
/// is current: it only feeds the notices, so the answer's gate stays what the page showed.
pub fn handle_from(
    state: &AppState,
    ctx: &Ctx,
    sub: &str,
    path: &str,
    runner: Runner,
    from: From,
) -> Outcome {
    // The queue as the page names it: the notices' key.
    let queue = path.to_string();
    if from == From::Page {
        if let Ok(mut n) = state.notices.lock() {
            n.read_at(Instant::now());
        }
    }
    let Some(sub) = Sub::parse(sub) else {
        return Outcome::InvalidRequest {
            detail: format!("subcommand not on the list: {sub}"),
        };
    };
    let launcher = match ctx.launcher() {
        Ok(l) => l,
        Err(detail) => return Outcome::NotFound { detail },
    };
    let path = match orq::checked_path(path, ctx.home.as_deref(), launcher.wants_unix_paths()) {
        Ok(p) => p,
        Err(detail) => return Outcome::InvalidRequest { detail },
    };
    if sub == Sub::Report {
        let known = state
            .known_projects
            .lock()
            .map(|k| normalize(&path).is_some_and(|p| k.contains(&p)))
            .unwrap_or(false);
        if !known {
            return Outcome::InvalidRequest {
                detail: format!(
                    "{} is not a project of the last shipmaster status; report runs only on the queue's projects",
                    path.display()
                ),
            };
        }
    }
    let argv = match orq::build_argv(sub, &path) {
        Ok(a) => a,
        Err(detail) => return Outcome::InvalidRequest { detail },
    };
    if from == From::Page && matches!(sub, Sub::Status | Sub::Pending) {
        if let Ok(mut n) = state.notices.lock() {
            n.asked(&queue);
        }
    }
    let Some(_slot) = Slot::take(&state.busy) else {
        return Outcome::Busy;
    };
    let out = runner(&launcher, sub, &argv, &ctx.child_path, sub.deadline());
    if sub == Sub::Pending {
        if let Ok(mut n) = state.notices.lock() {
            // Only from a document the page would take too (its schema and version).
            if let Outcome::Ok { doc, .. } = &out {
                let said = if crate::notices::is_pending_doc(doc) {
                    n.see(&queue, doc)
                } else {
                    vec![]
                };
                if let Ok(mut o) = state.outbox.lock() {
                    o.extend(said);
                }
            }
        }
    }
    if let (Sub::Pending, Outcome::Ok { doc, .. }, From::Page) = (sub, &out, from) {
        // Bound to the queue file orq printed (`file`, canonical), which the answer runs on.
        // A good read that cannot be bound (no `file`, a path that cannot be normalized)
        // clears the old snapshot: an answer is never checked against an older read.
        let file = doc["file"].as_str().map(str::to_string);
        if let Ok(mut slot) = state.last_pending.lock() {
            *slot = match (normalize(&path), file) {
                (Some(asked), Some(file)) => Some(PendingSnapshot {
                    asked,
                    file,
                    doc: doc.clone(),
                }),
                _ => None,
            };
        }
    }
    if let (Sub::Status, Outcome::Ok { doc, .. }) = (sub, &out) {
        let paths = doc["projects"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| p["path"].as_str())
            .filter_map(|p| normalize(Path::new(p)));
        if let Ok(mut k) = state.known_projects.lock() {
            k.clear();
            k.extend(paths);
        }
        let names = doc["projects"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| p["name"].as_str())
            .map(str::to_string);
        if let Ok(mut k) = state.known_names.lock() {
            k.clear();
            k.extend(names);
        }
    }
    out
}

/// One page of an item's live agent events: `orq watch <queue> <project> <id> --json
/// --after=<cursor> --limit=<n>` (orq item 117), a read. The project must be one the last good
/// `orq status` named; the arguments are checked as [`orq::build_watch_argv`] says. It takes
/// its own slot ([`AppState`]'s `watch_busy`), so it never holds up `orq status`, and leaves
/// the notices and the answer's snapshot alone. An orq without `watch` (before item 117)
/// answers with its usage line, exit 2: a `usage` outcome the front reads as "not there yet".
#[allow(clippy::too_many_arguments)]
pub fn watch(
    state: &AppState,
    ctx: &Ctx,
    queue: &str,
    project: &str,
    item: &str,
    after: &str,
    limit: u32,
    runner: Runner,
) -> Outcome {
    let launcher = match ctx.launcher() {
        Ok(l) => l,
        Err(detail) => return Outcome::NotFound { detail },
    };
    let queue = match orq::checked_path(queue, ctx.home.as_deref(), launcher.wants_unix_paths()) {
        Ok(p) => p,
        Err(detail) => return Outcome::InvalidRequest { detail },
    };
    let argv = match orq::build_watch_argv(&queue, project, item, after, limit) {
        Ok(a) => a,
        Err(detail) => return Outcome::InvalidRequest { detail },
    };
    let known = state
        .known_names
        .lock()
        .map(|k| k.contains(project))
        .unwrap_or(false);
    if !known {
        return Outcome::InvalidRequest {
            detail: format!(
                "{} is not a project of the last shipmaster status; watch runs only on the queue's projects",
                project.escape_debug()
            ),
        };
    }
    let Some(_slot) = Slot::take(&state.watch_busy) else {
        return Outcome::Busy;
    };
    runner(
        &launcher,
        Sub::Watch,
        &argv,
        &ctx.child_path,
        Sub::Watch.deadline(),
    )
}

/// What `shipmaster item check <project> <id> --json` says of one item (shipmaster items 103
/// and 104), a read. The project must be a path the last good status named (as `report`); the
/// arguments are checked as [`orq::build_item_check_argv`] says. It takes its own slot
/// ([`AppState`]'s `check_busy`) and leaves the notices and the answer's snapshot alone. A
/// shipmaster without `item check` (0.51.0 and before) answers with its usage line, exit 2: a
/// `usage` outcome the front reads as "not there yet".
pub fn item_check(
    state: &AppState,
    ctx: &Ctx,
    project: &str,
    item: &str,
    runner: Runner,
) -> Outcome {
    let launcher = match ctx.launcher() {
        Ok(l) => l,
        Err(detail) => return Outcome::NotFound { detail },
    };
    let path = match orq::checked_path(project, ctx.home.as_deref(), launcher.wants_unix_paths()) {
        Ok(p) => p,
        Err(detail) => return Outcome::InvalidRequest { detail },
    };
    let argv = match orq::build_item_check_argv(&path, item) {
        Ok(a) => a,
        Err(detail) => return Outcome::InvalidRequest { detail },
    };
    let known = state
        .known_projects
        .lock()
        .map(|k| normalize(&path).is_some_and(|p| k.contains(&p)))
        .unwrap_or(false);
    if !known {
        return Outcome::InvalidRequest {
            detail: format!(
                "{} is not a project of the last shipmaster status; item check runs only on the queue's projects",
                path.display()
            ),
        };
    }
    let Some(_slot) = Slot::take(&state.check_busy) else {
        return Outcome::Busy;
    };
    runner(
        &launcher,
        Sub::ItemCheck,
        &argv,
        &ctx.child_path,
        Sub::ItemCheck.deadline(),
    )
}

/// One new item file (`shipmaster item new <project> <id> <slug> --json`, shipmaster item 105),
/// the app's second write. The project must be a path the last good status named; the id and
/// the slug are checked as [`orq::build_item_new_argv`] says. Inside an agent session the app
/// refuses first with shipmaster's own code (`item_in_agent_session`), and shipmaster is not run.
/// Its own slot; it leaves the notices and the answer's snapshot alone.
pub fn item_new(
    state: &AppState,
    ctx: &Ctx,
    project: &str,
    item: &str,
    slug: &str,
    runner: Runner,
) -> Outcome {
    if ctx.session {
        return app_refusal(
            ITEM_IN_SESSION,
            "the app runs inside an agent session, and shipmaster item new does not run there".into(),
            "SHIPMASTER_SESSION or ORQ_SESSION is set for the app, and shipmaster sets both in every agent session it starts",
            "start the app from your own shell or the Dock, outside every agent session",
            BTreeMap::new(),
        );
    }
    let launcher = match ctx.launcher() {
        Ok(l) => l,
        Err(detail) => return Outcome::NotFound { detail },
    };
    let path = match orq::checked_path(project, ctx.home.as_deref(), launcher.wants_unix_paths()) {
        Ok(p) => p,
        Err(detail) => return Outcome::InvalidRequest { detail },
    };
    let argv = match orq::build_item_new_argv(&path, item, slug) {
        Ok(a) => a,
        Err(detail) => return Outcome::InvalidRequest { detail },
    };
    let known = state
        .known_projects
        .lock()
        .map(|k| normalize(&path).is_some_and(|p| k.contains(&p)))
        .unwrap_or(false);
    if !known {
        return Outcome::InvalidRequest {
            detail: format!(
                "{} is not a project of the last shipmaster status; item new runs only on the queue's projects",
                path.display()
            ),
        };
    }
    let Some(_slot) = Slot::take(&state.new_busy) else {
        return Outcome::Busy;
    };
    runner(
        &launcher,
        Sub::ItemNew,
        &argv,
        &ctx.child_path,
        Sub::ItemNew.deadline(),
    )
}

/// Whether the installed shipmaster has `item new` (shipmaster item 105): its probe
/// ([`orq::build_item_new_probe_argv`], which writes nothing) answers with the usage line of
/// `item new`. The version cannot tell: a build of main still prints 0.51.0. `None` when the
/// probe did not run or gave no answer (busy, not found, a failure): ask again later.
pub fn item_new_probe(state: &AppState, ctx: &Ctx, runner: Runner) -> Option<bool> {
    let launcher = ctx.launcher().ok()?;
    let _slot = Slot::take(&state.new_busy)?;
    let out = runner(
        &launcher,
        Sub::ItemNew,
        &orq::build_item_new_probe_argv(),
        &ctx.child_path,
        Sub::ItemNew.deadline(),
    );
    match out {
        Outcome::Usage { .. } => Some(orq::names_item_new(&out)),
        _ => None,
    }
}

/// shipmaster's code for `item new` inside an agent session (item 105), which the app also uses.
pub const ITEM_IN_SESSION: &str = "item_in_agent_session";

/// The app's own refusal of an answer: orq is not run. `answer_not_offered` when the last good
/// `orq pending` does not offer it; `answer_in_agent_session` when the app itself runs inside
/// an agent session. `by` names the app; `args.reason` says why, for the front to translate.
pub const NOT_OFFERED: &str = "answer_not_offered";
/// orq's own code for an answer inside an agent session (item 082), which the app also uses.
pub const IN_SESSION: &str = "answer_in_agent_session";
/// `by` of a refusal the app makes itself.
pub const APP: &str = "orq-desktop";

/// Why the app did not offer an answer (`args.reason`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotOffered {
    /// No good `orq pending` since the app started or since the last answer that ran orq.
    NoPending,
    /// The last good `orq pending` read another queue.
    OtherQueue,
    /// The last good `orq pending` lists no entry with this id.
    UnknownId,
    /// The entry's `answers` (or `accepts`, for a verdict or a change) do not list this choice.
    NotListed,
    /// The entry's `accepts` (orq item 145) list no note for the agent with a retry.
    NoNote,
}

impl NotOffered {
    fn word(self) -> &'static str {
        match self {
            NotOffered::NoPending => "no_pending",
            NotOffered::OtherQueue => "other_queue",
            NotOffered::UnknownId => "unknown_id",
            NotOffered::NotListed => "not_listed",
            NotOffered::NoNote => "no_note",
        }
    }
    fn why(self) -> &'static str {
        match self {
            NotOffered::NoPending => {
                "no shipmaster pending was read since the app started or since the last answer"
            }
            NotOffered::OtherQueue => "the last shipmaster pending read another queue",
            NotOffered::UnknownId => "the last shipmaster pending lists no entry with this id",
            NotOffered::NotListed => "its entry does not list this choice",
            NotOffered::NoNote => "its entry does not say that a retry takes a note",
        }
    }
}

/// An app refusal: English parts for the log and the text, `args` for the front's own words.
fn app_refusal(
    code: &str,
    what: String,
    why: &str,
    next: &str,
    args: BTreeMap<String, String>,
) -> Outcome {
    let text = format!("{APP} refused: {what}\nWhy: {why}\nNext: {next}");
    Outcome::Refused {
        refusal: Some(Refusal {
            what,
            why: Some(why.to_string()),
            next: Some(next.to_string()),
            code: code.into(),
            by: APP.into(),
            args,
        }),
        text,
    }
}

fn not_offered(id: &str, choice: &str, why: NotOffered) -> Outcome {
    let args = BTreeMap::from([
        ("id".to_string(), id.to_string()),
        ("choice".to_string(), choice.to_string()),
        ("reason".to_string(), why.word().to_string()),
    ]);
    app_refusal(
        NOT_OFFERED,
        format!("{id} does not offer {choice} in the last shipmaster pending"),
        why.why(),
        "read shipmaster pending again and answer with a choice its entry lists",
        args,
    )
}

/// The last good `orq pending`: the queue as asked (normalized), the queue file orq printed
/// (`file`, its canonical path: what the answer runs on), and the document.
#[derive(Clone)]
pub struct PendingSnapshot {
    asked: PathBuf,
    file: String,
    doc: Value,
}

/// Whether an entry's `accepts` (orq item 145) take a message for the agent with `choice`. An
/// element with a word this app does not know is skipped; no key (before 145) takes none.
fn accepts(entry: &Value, choice: &str) -> bool {
    entry["accepts"].as_array().into_iter().flatten().any(|a| {
        a["choice"].as_str() == Some(choice)
            && a["to"].as_str() == Some("agent")
            && matches!(a["note"].as_str(), Some("optional" | "required"))
    })
}

/// Whether the snapshot offers `choice` for `id` on `queue`, with a note when `noted`. `retry`
/// and `hold` are in the entry's `answers`; a verdict (orq item 146) and a change (item 147)
/// only in its `accepts`. That a change needs a note is orq's to refuse (`answer_note_missing`).
fn offered(
    snap: &PendingSnapshot,
    queue: &Path,
    id: &str,
    choice: &str,
    noted: bool,
) -> Result<(), NotOffered> {
    if normalize(queue).as_ref() != Some(&snap.asked) {
        return Err(NotOffered::OtherQueue);
    }
    let entry = snap.doc["entries"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|e| e["id"].as_str() == Some(id))
        .ok_or(NotOffered::UnknownId)?;
    let listed = entry["answers"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|c| c.as_str() == Some(choice));
    let message_only = !matches!(choice, "retry" | "hold");
    let takes = if message_only {
        accepts(entry, choice)
    } else {
        listed
    };
    if !takes {
        Err(NotOffered::NotListed)
    } else if noted && !accepts(entry, choice) {
        Err(NotOffered::NoNote)
    } else {
        Ok(())
    }
}

/// The `orq-answer` document checked against the request: `file` is the queue file the answer
/// ran on, `answer.id` and `answer.choice` are the ones asked, `answer.at` a time. `Err` says
/// what differs.
pub fn check_ack(doc: &Value, file: &str, id: &str, choice: &str) -> Result<(), String> {
    let s = |v: &Value| v.as_str().map(str::to_string);
    let a = &doc["answer"];
    let checks = [
        ("file", s(&doc["file"]), Some(file.to_string())),
        ("answer.id", s(&a["id"]), Some(id.to_string())),
        ("answer.choice", s(&a["choice"]), Some(choice.to_string())),
    ];
    for (key, got, want) in checks {
        if got != want {
            return Err(format!(
                "orq-answer {key} is {got:?}, the request was {want:?}"
            ));
        }
    }
    if !a["at"].as_str().is_some_and(is_orq_time) {
        return Err(format!(
            "orq-answer answer.at is {:?}, not a time of the form 2026-01-05T10:00:00.000Z",
            a["at"]
        ));
    }
    Ok(())
}

/// orq's time form (item 082's frozen interface): `YYYY-MM-DDTHH:MM:SS.mmmZ`, digits where the
/// form has them. Only the form is checked, not that the date exists.
fn is_orq_time(t: &str) -> bool {
    const FORM: &[u8] = b"dddd-dd-ddTdd:dd:dd.dddZ";
    t.len() == FORM.len()
        && t.bytes().zip(FORM).all(|(c, f)| {
            if *f == b'd' {
                c.is_ascii_digit()
            } else {
                c == *f
            }
        })
}

/// Every reason an uncertain answer can carry: "mismatch", the kind of each outcome that is
/// neither a success nor `wrote_nothing`, classify's own, and lib.rs's join failure. The front
/// translates each one (fixtures/uncertain-reasons.json, written by a test, ties the lists).
pub const UNCERTAIN_REASONS: &[&str] = &[
    "mismatch",
    "failed",
    "timeout",
    "wait_failed",
    "bad_json",
    "too_large",
    "output_held",
    "refused_without_document",
    "join_failed",
];

/// Whether orq certainly wrote nothing: it refused with its document, it was never started,
/// or the app stopped the call before it. Anything else that is not a checked success may have written.
fn wrote_nothing(out: &Outcome) -> bool {
    matches!(
        out,
        // A refusal only with orq's document (classify turns an exit 1 or 2 without one into
        // Uncertain for the write): orq refused before writing.
        Outcome::Refused {
            refusal: Some(_),
            ..
        } | Outcome::Usage {
            refusal: Some(_),
            ..
        } | Outcome::NotFound { .. }
            | Outcome::SpawnFailed { .. }
            | Outcome::Busy
            | Outcome::InvalidRequest { .. }
    )
}

/// [`answer_with`] and no note.
#[cfg(test)]
fn answer(
    state: &AppState,
    ctx: &Ctx,
    queue: &str,
    id: &str,
    choice: &str,
    runner: Runner,
) -> Outcome {
    answer_with(state, ctx, queue, id, choice, None, &|l, s, a, p, d, _| {
        runner(l, s, a, p, d)
    })
}

/// The app's one write: `orq answer <file> <id> <choice> --json`, with the reads' slot,
/// executor and deadline, and only for what the last good `orq pending` of that queue offers.
///
/// Order: the request's own checks, the agent-session refusal, the call slot, then (slot in
/// hand) the snapshot is taken out and checked, so two calls never pass on one snapshot. orq
/// runs on the queue file the snapshot's `orq pending` printed. A refusal, or a call orq never
/// ran, puts the snapshot back; a checked success or an uncertain result spends it, so the next
/// answer waits for a fresh read.
///
/// With a `note` (orq item 145; never with `hold`), the entry's `accepts` must take one too,
/// the arguments gain `--note`, and the text goes to the runner apart from them.
pub fn answer_with(
    state: &AppState,
    ctx: &Ctx,
    queue: &str,
    id: &str,
    choice: &str,
    note: Option<&str>,
    runner: AnswerRunner,
) -> Outcome {
    let note = match note.map(Note::new).transpose() {
        Ok(n) => n,
        Err(detail) => return Outcome::InvalidRequest { detail },
    };
    let build = |queue: &Path| match note {
        Some(_) => orq::build_note_argv(queue, id, choice),
        None => orq::build_answer_argv(queue, id, choice),
    };
    let launcher = match ctx.launcher() {
        Ok(l) => l,
        Err(detail) => return Outcome::NotFound { detail },
    };
    let queue = match orq::checked_path(queue, ctx.home.as_deref(), launcher.wants_unix_paths()) {
        Ok(p) => p,
        Err(detail) => return Outcome::InvalidRequest { detail },
    };
    if let Err(detail) = build(&queue) {
        return Outcome::InvalidRequest { detail };
    }
    if ctx.session {
        // orq refuses an answer inside an agent session (SHIPMASTER_SESSION or ORQ_SESSION,
        // even empty); so does the app, which runs inside that session's environment.
        return app_refusal(
            IN_SESSION,
            "shipmaster answer does not run inside an agent session".into(),
            "the app was started with SHIPMASTER_SESSION or ORQ_SESSION in its environment, the mark of an agent session",
            "answer from an app started outside any agent session",
            BTreeMap::new(),
        );
    }
    let Some(_slot) = Slot::take(&state.busy) else {
        return Outcome::Busy;
    };
    let taken = state.last_pending.lock().ok().and_then(|mut s| s.take());
    let Some(snap) = taken else {
        return not_offered(id, choice, NotOffered::NoPending);
    };
    // The slot is held, so no read can store a snapshot meanwhile: putting it back is safe.
    let put_back = |snap: PendingSnapshot| {
        if let Ok(mut s) = state.last_pending.lock() {
            *s = Some(snap);
        }
    };
    if let Err(why) = offered(&snap, &queue, id, choice, note.is_some()) {
        put_back(snap);
        return not_offered(id, choice, why);
    }
    let argv = match build(Path::new(&snap.file)) {
        Ok(a) => a,
        Err(detail) => {
            put_back(snap);
            return Outcome::InvalidRequest { detail };
        }
    };
    let out = runner(
        &launcher,
        Sub::Answer,
        &argv,
        &ctx.child_path,
        Sub::Answer.deadline(),
        note.as_ref(),
    );
    match out {
        Outcome::Ok { ref doc, .. } => match check_ack(doc, &snap.file, id, choice) {
            Ok(()) => out,
            Err(detail) => Outcome::Uncertain {
                reason: "mismatch".into(),
                detail,
            },
        },
        ref o if wrote_nothing(o) => {
            put_back(snap);
            out
        }
        // Already uncertain (classify's refused_without_document): its own reason reaches the front.
        Outcome::Uncertain { .. } => out,
        other => Outcome::Uncertain {
            reason: other.kind().into(),
            detail: summary(&other),
        },
    }
}

/// Text for the log: control characters escaped, at most `max` characters, so a path or a
/// message from the front can neither forge a log line nor grow the file without bound.
pub fn clean(s: &str, max: usize) -> String {
    let mut out: String = s.chars().flat_map(char::escape_debug).take(max).collect();
    if s.chars().flat_map(char::escape_debug).nth(max).is_some() {
        out.push('…');
    }
    out
}

/// The outcome in one short line: its kind and why, never the document.
pub fn summary(out: &Outcome) -> String {
    // A refusal with no text of its own carries a piece of stdout: a document there can hold a
    // person's note (orq status `message`), so it is named, never copied.
    let first = |s: &str| match s.trim_start().starts_with('{') {
        true => "a document on stdout".to_string(),
        false => s.lines().next().unwrap_or("").to_string(),
    };
    match out {
        Outcome::Ok { .. } => "ok".into(),
        Outcome::Refused { refusal, text } => format!(
            "refused: {}",
            refusal
                .as_ref()
                .map(|r| r.what.clone())
                .unwrap_or_else(|| first(text))
        ),
        Outcome::Usage { text, .. } => format!("usage: {}", first(text)),
        Outcome::Failed { exit, stderr } => match exit {
            Some(c) => format!("failed: exit {c}: {}", first(stderr)),
            None => format!("failed: by a signal: {}", first(stderr)),
        },
        Outcome::Timeout { after_ms } => format!("timeout after {after_ms} ms"),
        Outcome::TooLarge { limit_bytes } => format!("too_large: over {limit_bytes} bytes"),
        Outcome::OutputHeld { exit, stuck, .. } => format!(
            "output_held: exit {}, {} still open",
            exit.map_or("none".into(), |c| c.to_string()),
            stuck.join(" and ")
        ),
        Outcome::NotFound { detail } => format!("not_found: {detail}"),
        Outcome::SpawnFailed { detail } => format!("spawn_failed: {detail}"),
        Outcome::BadJson { detail } => format!("bad_json: {detail}"),
        Outcome::Busy => "busy".into(),
        Outcome::InvalidRequest { detail } => format!("invalid_request: {detail}"),
        Outcome::WaitFailed { detail } => format!("wait_failed: {detail}"),
        Outcome::Uncertain { reason, detail } => format!("uncertain ({reason}): {detail}"),
    }
}

/// [`summary`] for an answer with a note: what orq printed is left out (only a code or a
/// reason stays), so the note cannot reach the log even if orq repeated it.
pub fn note_summary(out: &Outcome) -> String {
    match out {
        Outcome::Refused { refusal, .. } | Outcome::Usage { refusal, .. } => format!(
            "{}: {}",
            out.kind(),
            refusal.as_ref().map_or("no document", |r| r.code.as_str())
        ),
        Outcome::Uncertain { reason, .. } => format!("uncertain ({reason})"),
        _ => out.kind().into(),
    }
}

/// The log line of an answer; with a note it says so, never the text.
pub fn log_answer(queue: &str, id: &str, choice: &str, noted: bool, out: &Outcome, ms: u128) {
    let what = format!("{queue} {id} {choice}");
    if !noted {
        return log_call("answer", &what, out, ms);
    }
    crate::applog::line(&format!(
        "orq answer {} with a note -> {} in {ms} ms",
        clean(&what, 300),
        clean(&note_summary(out), 400)
    ));
}

/// One log line per call: what was asked (cleaned, as received), how it ended and why.
pub fn log_call(sub: &str, path: &str, out: &Outcome, ms: u128) {
    crate::applog::line(&format!(
        "orq {} {} -> {} in {ms} ms",
        clean(sub, 40),
        clean(path, 300),
        clean(&summary(out), 400)
    ));
}

/// A line from the front (a screen that failed, an uncaught error). Only two levels exist.
pub fn log_front(level: &str, message: &str) {
    if let Some(note) = FRONT_LIMIT.admit(Instant::now()) {
        if !note.is_empty() {
            crate::applog::line(note);
        }
        let level = if level == "warn" { "warn" } else { "error" };
        crate::applog::line(&format!("front {level}: {}", clean(message, 2000)));
    }
}

/// Most front lines per window; the front already logs each message once, so this only
/// bounds a page gone wrong (or a hostile one) that sends many different ones.
const FRONT_LINES: u32 = 30;
const FRONT_WINDOW: Duration = Duration::from_secs(60);

static FRONT_LIMIT: RateLimit = RateLimit::new(FRONT_LINES, FRONT_WINDOW);

/// A fixed window: `max` lines per `window`, the rest dropped and counted.
pub struct RateLimit {
    max: u32,
    window: Duration,
    state: Mutex<Option<(Instant, u32, u32)>>,
}

impl RateLimit {
    pub const fn new(max: u32, window: Duration) -> RateLimit {
        RateLimit {
            max,
            window,
            state: Mutex::new(None),
        }
    }

    /// `None` drops the line. `Some(note)` lets it through, with a note (non-empty) saying how
    /// many were dropped in the window that just ended.
    pub fn admit(&self, now: Instant) -> Option<&'static str> {
        let mut st = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let (start, used, dropped) = st.get_or_insert((now, 0, 0));
        let mut note = "";
        if now.duration_since(*start) >= self.window {
            if *dropped > 0 {
                note = "front lines were dropped in the last minute (over the limit)";
            }
            *start = now;
            *used = 0;
            *dropped = 0;
        }
        if *used >= self.max {
            *dropped += 1;
            return None;
        }
        *used += 1;
        Some(note)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::RefCell;

    /// An absolute path on this system: `/x` on Unix, `C:\\x` on Windows (the CI runs both).
    fn abs(p: &str) -> String {
        if cfg!(windows) {
            format!("C:{}", p.replace('/', "\\"))
        } else {
            p.to_string()
        }
    }

    fn ctx() -> Ctx {
        // ORQ_BIN must name an executable file; the test binary itself is one.
        Ctx {
            cfg: FileConfig::default(),
            cfg_error: None,
            home: Some(PathBuf::from(abs("/home/v"))),
            child_path: OsString::new(),
            env_bin: Some(std::env::current_exe().unwrap().display().to_string()),
            ship_bin: None,
            wsl_bin: Mutex::new(None),
            session: false,
        }
    }

    /// Under WSL with no path given: the lookup runs once and what it found is kept; a failure
    /// is kept for [`WSL_LOOKUP_RETRY`]; app_info's [`Ctx::launcher_known`] never runs it.
    #[cfg(unix)]
    #[test]
    fn the_wsl_lookup_runs_once_and_app_info_never_runs_it() {
        use std::os::unix::fs::PermissionsExt;
        let d = std::env::temp_dir().join(format!("orq-desktop-wsl-cache-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let wsl = d.join("wsl.exe");
        std::fs::write(&wsl, "").unwrap();
        std::fs::set_permissions(&wsl, std::fs::Permissions::from_mode(0o755)).unwrap();
        let c = Ctx {
            cfg: FileConfig {
                wsl: true,
                ..Default::default()
            },
            child_path: d.clone().into_os_string(),
            ..ctx()
        };
        let known = c.launcher_known().unwrap_err();
        assert!(known.contains("not looked up"), "{known}");
        let runs = std::cell::Cell::new(0);
        let mut fail = |_: &Path, _: &str| {
            runs.set(runs.get() + 1);
            Err("neither".to_string())
        };
        assert_eq!(c.launcher_with(&mut fail).unwrap_err(), "neither");
        assert_eq!(c.launcher_with(&mut fail).unwrap_err(), "neither", "kept");
        assert_eq!(runs.get(), 1);
        // Past the retry time, the next read looks again.
        *c.wsl_bin.lock().unwrap() = Some((Instant::now() - WSL_LOOKUP_RETRY, Err("old".into())));
        let mut found = |_: &Path, _: &str| {
            runs.set(runs.get() + 1);
            Ok("/home/me/.cargo/bin/shipmaster".to_string())
        };
        assert_eq!(
            c.launcher_with(&mut found).unwrap().bin_name(),
            Some("shipmaster")
        );
        assert_eq!(
            c.launcher_with(&mut fail).unwrap().bin_name(),
            Some("shipmaster"),
            "kept"
        );
        assert_eq!(runs.get(), 2);
        assert_eq!(c.launcher_known().unwrap().bin_name(), Some("shipmaster"));
        std::fs::remove_dir_all(&d).unwrap();
    }

    fn status_with(paths: &[&str]) -> Outcome {
        let projects: Vec<_> = paths
            .iter()
            .map(|p| json!({"name": "p", "path": p}))
            .collect();
        Outcome::Ok {
            doc: json!({"schema": "orq-status", "version": 1, "projects": projects}),
            ms: 1,
        }
    }

    fn pending_fixture() -> Value {
        let p =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/answer/pending-before.json");
        serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
    }

    const ID: &str = "p1/901/refused/red-1";

    /// A state whose last good `orq pending` read `queue` and gave `doc`.
    fn read_pending(state: &AppState, c: &Ctx, queue: &str, doc: Value) {
        let out = handle(
            state,
            c,
            "pending",
            queue,
            &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Ok {
                doc: doc.clone(),
                ms: 1,
            },
        );
        assert!(matches!(out, Outcome::Ok { .. }));
    }

    /// An `orq-answer` v1 as the real orq prints it (fixtures/answer/answer-hold.json).
    fn ack(file: &str, id: &str, choice: &str) -> Value {
        json!({"schema": "orq-answer", "version": 1, "file": file, "text": "orq: answered",
               "answer": {"id": id, "choice": choice, "at": "2026-12-12T04:31:07.768Z", "at_row": "2026-01-05T10:05:00.000Z"}})
    }

    /// orq's own refusal, with its document (fixtures/answer/answer-unknown-id.json).
    fn orq_refused() -> Outcome {
        let p =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/answer/answer-unknown-id.json");
        let (refusal, text) =
            orq::parse_error_doc(std::fs::read_to_string(p).unwrap().as_bytes()).unwrap();
        Outcome::Refused {
            refusal: Some(refusal),
            text,
        }
    }

    fn not_offered_reason(o: &Outcome) -> Option<String> {
        match o {
            Outcome::Refused {
                refusal: Some(r), ..
            } if r.code == NOT_OFFERED => r.args.get("reason").cloned(),
            _ => None,
        }
    }

    fn not_offered_code(o: &Outcome) -> Option<&str> {
        match o {
            Outcome::Refused {
                refusal: Some(r), ..
            } if r.by == APP => Some(r.code.as_str()),
            _ => None,
        }
    }

    /// End to end with a real orq (item 082 or later): set ORQ_DESKTOP_E2E_ORQ to its path. A
    /// throwaway queue in a temp folder (scripts/make-answer-queue.sh), never ~/queues; only
    /// `orq pending`, `orq answer` and `orq status` run. Skipped without the variable.
    #[cfg(unix)]
    #[test]
    fn end_to_end_with_the_real_orq_hold_then_retry() {
        let Some(bin) = std::env::var_os("ORQ_DESKTOP_E2E_ORQ") else {
            eprintln!(
                "end_to_end_with_the_real_orq_hold_then_retry skipped: ORQ_DESKTOP_E2E_ORQ not set"
            );
            return;
        };
        let root = std::env::temp_dir().join(format!("orq-desktop-e2e-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/make-answer-queue.sh");
        let made = std::process::Command::new("sh")
            .arg(&script)
            .arg(&root)
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
        let q = String::from_utf8(made.stdout).unwrap().trim().to_string();
        let c = Ctx {
            cfg: FileConfig::default(),
            cfg_error: None,
            home: None,
            child_path: OsString::from("/usr/bin:/bin:/usr/sbin:/sbin"),
            env_bin: Some(bin.to_string_lossy().into_owned()),
            ship_bin: None,
            wsl_bin: Mutex::new(None),
            session: false,
        };
        let state = AppState::default();
        let real = |l: &Launcher, s: Sub, a: &[String], p: &OsStr, d: Duration| {
            orq::run(l, s, a, p, d, orq::OUTPUT_CAP)
        };
        let pending = |state: &AppState| match handle(state, &c, "pending", &q, &real) {
            Outcome::Ok { doc, .. } => doc,
            o => panic!("pending: {o:?}"),
        };
        let before = pending(&state);
        assert_eq!(before["entries"][0]["answers"], json!(["retry", "hold"]));
        // hold: written, then pending shows the same answer object, held.
        let held = match answer(&state, &c, &q, ID, "hold", &real) {
            Outcome::Ok { doc, .. } => doc,
            o => panic!("hold: {o:?}"),
        };
        // Item 124 renamed the documents and `by`: the binary says which it is, and both are read.
        let schema = held["schema"].as_str().unwrap().to_string();
        assert!(orq::schema_is(&schema, "answer"), "{schema}");
        let name = schema.strip_suffix("-answer").unwrap().to_string();
        let after = pending(&state);
        assert_eq!(after["entries"][0]["held"], true);
        assert_eq!(after["entries"][0]["answer"], held["answer"]);
        // Inside an agent session the app refuses first, and a binary with item 125 (it is past
        // item 124's names) refuses too, for either variable, even empty; nothing is written.
        let rows = Path::new(&q)
            .with_extension("toml.orq")
            .join("answers.jsonl");
        let written = std::fs::read(&rows).unwrap();
        for mark in orq::SESSION_MARKERS {
            if name != "shipmaster" {
                break;
            }
            let out = std::process::Command::new(&bin)
                .args(["answer", &q, ID, "retry", "--json"])
                .env_remove("SHIPMASTER_SESSION")
                .env_remove("ORQ_SESSION")
                .env(mark, "")
                .output()
                .unwrap();
            assert_eq!(out.status.code(), Some(1), "{mark}: {out:?}");
            let (refusal, _) = orq::parse_error_doc(&out.stdout).unwrap();
            let why = refusal.why.as_deref().unwrap_or_default();
            assert!(why.contains(mark), "{mark}: {refusal:?}");
            assert_eq!(std::fs::read(&rows).unwrap(), written, "{mark}");
        }
        // An id orq does not list, through the app's check: orq refuses with its code.
        let unknown = answer(&state, &c, &q, "p1/999/refused/red-1", "hold", &real);
        assert_eq!(not_offered_code(&unknown), Some(NOT_OFFERED));
        // Someone else answers retry with orq itself while the app still holds an older pending:
        // the app's check passes, and orq refuses with its own code (answer_id_unknown).
        let _ = pending(&state);
        let other = std::process::Command::new(&bin)
            .args(["answer", &q, ID, "retry"])
            .env_remove("SHIPMASTER_SESSION")
            .env_remove("ORQ_SESSION")
            .output()
            .unwrap();
        assert!(other.status.success(), "{other:?}");
        match answer(&state, &c, &q, ID, "hold", &real) {
            Outcome::Refused {
                refusal: Some(r), ..
            } => {
                assert_eq!(
                    (r.code.as_str(), r.by.as_str()),
                    ("answer_id_unknown", name.as_str())
                );
            }
            o => panic!("late hold: {o:?}"),
        }
        assert_eq!(pending(&state)["count"], 0);
        let status = match handle(&state, &c, "status", &q, &real) {
            Outcome::Ok { doc, .. } => doc,
            o => panic!("status: {o:?}"),
        };
        let e = status["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["item"] == "901")
            .unwrap()
            .clone();
        assert_eq!(e["answer"], "retry", "{e}");
        let answers = std::fs::read_to_string(
            Path::new(&q)
                .with_extension("toml.orq")
                .join("answers.jsonl"),
        )
        .unwrap();
        let rows: Vec<Value> = answers
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(
            rows.iter()
                .map(|r| r["choice"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["hold", "retry"]
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn inside_an_agent_session_the_app_refuses_to_answer_with_either_mark_even_empty() {
        let state = AppState::default();
        let q = abs("/fixture/queues/q.toml");
        let (new, old) = ("SHIPMASTER_SESSION", "ORQ_SESSION");
        for marks in [
            vec![(new, "s-1")],
            vec![(old, "s-1")],
            vec![(new, "s-1"), (old, "s-1")],
            vec![(new, "")],
            vec![(old, "")],
        ] {
            let mut c = ctx();
            c.session = orq::in_agent_session(|name| {
                let found = marks.iter().find(|(k, _)| *k == name);
                found.map(|(_, v)| OsString::from(v))
            });
            read_pending(&state, &c, &q, pending_fixture());
            let ran = RefCell::new(0);
            let o = answer(
                &state,
                &c,
                &q,
                ID,
                "hold",
                &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| {
                    *ran.borrow_mut() += 1;
                    Outcome::Busy
                },
            );
            match &o {
                Outcome::Refused {
                    refusal: Some(r), ..
                } => {
                    assert_eq!((r.code.as_str(), r.by.as_str()), (IN_SESSION, APP));
                    let why = r.why.as_deref().unwrap_or_default();
                    assert!(why.contains(new) && why.contains(old), "{why}");
                }
                o => panic!("{marks:?}: {o:?}"),
            }
            assert_eq!(*ran.borrow(), 0);
        }
        // The write keeps both marks for orq (which refuses too); the reads drop them.
        let l = Launcher::Native(PathBuf::from(abs("/bin/orq")));
        let w: Vec<String> = vec![
            "answer".into(),
            abs("/q"),
            ID.into(),
            "hold".into(),
            "--json".into(),
        ];
        let answer_cmd = orq::command(&l, &w, OsStr::new(""), Duration::from_secs(1));
        for name in [new, old] {
            assert!(
                !answer_cmd.get_envs().any(|(k, _)| k == name),
                "the write does not remove {name}"
            );
        }
        let r: Vec<String> = vec!["status".into(), abs("/q"), "--json".into()];
        let read_cmd = orq::command(&l, &r, OsStr::new(""), Duration::from_secs(1));
        for name in [new, old] {
            assert!(
                read_cmd.get_envs().any(|(k, v)| k == name && v.is_none()),
                "a read removes {name}"
            );
        }
    }

    #[test]
    fn an_uncertain_result_spends_the_pending_and_a_mismatched_document_is_uncertain() {
        let (state, c) = (AppState::default(), ctx());
        let q = abs("/fixture/queues/q.toml");
        let cases: Vec<(Outcome, &str)> = vec![
            (Outcome::Timeout { after_ms: 20000 }, "timeout"),
            (
                Outcome::Failed {
                    exit: None,
                    stderr: String::new(),
                },
                "failed",
            ),
            (Outcome::BadJson { detail: "x".into() }, "bad_json"),
            (
                Outcome::Ok {
                    doc: ack("/other/q.toml", ID, "hold"),
                    ms: 1,
                },
                "mismatch",
            ),
            (
                Outcome::Ok {
                    doc: ack("/fixture/queues/q.toml", "p1/1/x", "hold"),
                    ms: 1,
                },
                "mismatch",
            ),
            (
                Outcome::Ok {
                    doc: ack("/fixture/queues/q.toml", ID, "retry"),
                    ms: 1,
                },
                "mismatch",
            ),
            (
                Outcome::Ok {
                    doc: json!({"schema": "orq-answer", "version": 1}),
                    ms: 1,
                },
                "mismatch",
            ),
        ];
        for (from_orq, reason) in cases {
            read_pending(&state, &c, &q, pending_fixture());
            let out = RefCell::new(Some(from_orq));
            let o = answer(
                &state,
                &c,
                &q,
                ID,
                "hold",
                &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| {
                    out.borrow_mut().take().unwrap()
                },
            );
            match &o {
                Outcome::Uncertain { reason: r, .. } => assert_eq!(r, reason),
                o => panic!("{reason}: {o:?}"),
            }
            // orq may have written: the pending is spent until a fresh read.
            let again = answer(
                &state,
                &c,
                &q,
                ID,
                "hold",
                &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Busy,
            );
            assert_eq!(
                not_offered_reason(&again).as_deref(),
                Some("no_pending"),
                "{reason}"
            );
        }
    }

    /// The slot is taken before the snapshot is checked, and the snapshot is out of the state
    /// while orq runs: a second answer during the run finds the slot held (Busy), and after it
    /// finds no snapshot. With the check before the slot, the snapshot would still be there
    /// during the run, so a call that checked then could run orq a second time.
    #[test]
    fn a_second_answer_during_the_run_is_busy_and_after_it_finds_no_pending() {
        let (state, c) = (AppState::default(), ctx());
        let q = abs("/fixture/queues/q.toml");
        read_pending(&state, &c, &q, pending_fixture());
        let runs = RefCell::new(0);
        let inner: RefCell<Option<Outcome>> = RefCell::new(None);
        let first = answer(
            &state,
            &c,
            &q,
            ID,
            "hold",
            &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| {
                *runs.borrow_mut() += 1;
                assert!(
                    state.last_pending.lock().unwrap().is_none(),
                    "the snapshot is out while orq runs"
                );
                let nested = answer(
                    &state,
                    &c,
                    &q,
                    ID,
                    "hold",
                    &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| {
                        *runs.borrow_mut() += 1;
                        Outcome::Busy
                    },
                );
                *inner.borrow_mut() = Some(nested);
                Outcome::Ok {
                    doc: ack("/fixture/queues/q.toml", ID, "hold"),
                    ms: 1,
                }
            },
        );
        assert!(matches!(first, Outcome::Ok { .. }), "{first:?}");
        assert!(
            matches!(inner.borrow().as_ref(), Some(Outcome::Busy)),
            "{:?}",
            inner.borrow()
        );
        let after = answer(
            &state,
            &c,
            &q,
            ID,
            "hold",
            &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| {
                *runs.borrow_mut() += 1;
                Outcome::Busy
            },
        );
        assert_eq!(not_offered_reason(&after).as_deref(), Some("no_pending"));
        assert_eq!(*runs.borrow(), 1);
    }

    /// Every outcome of the write: orq certainly wrote nothing (the pending goes back, so a
    /// second answer runs), or it may have (uncertain, the pending is spent).
    #[test]
    fn each_outcome_gives_the_pending_back_or_reads_as_uncertain() {
        let q = abs("/fixture/queues/q.toml");
        let usage = {
            let p =
                Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/answer/answer-usage.json");
            let (refusal, text) =
                orq::parse_error_doc(std::fs::read_to_string(p).unwrap().as_bytes()).unwrap();
            Outcome::Usage {
                refusal: Some(refusal),
                text,
            }
        };
        let back: Vec<Outcome> = vec![
            orq_refused(),
            usage,
            Outcome::NotFound { detail: "d".into() },
            Outcome::SpawnFailed { detail: "d".into() },
            Outcome::Busy,
            Outcome::InvalidRequest { detail: "d".into() },
        ];
        for o in back {
            let (state, c) = (AppState::default(), ctx());
            read_pending(&state, &c, &q, pending_fixture());
            let kind = o.kind();
            let cell = RefCell::new(Some(o));
            let got = answer(
                &state,
                &c,
                &q,
                ID,
                "hold",
                &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| {
                    cell.borrow_mut().take().unwrap()
                },
            );
            assert_eq!(got.kind(), kind);
            let again = answer(
                &state,
                &c,
                &q,
                ID,
                "hold",
                &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Ok {
                    doc: ack("/fixture/queues/q.toml", ID, "hold"),
                    ms: 1,
                },
            );
            assert!(
                matches!(again, Outcome::Ok { .. }),
                "{kind}: the pending was not given back: {again:?}"
            );
        }
        let uncertain: Vec<(Outcome, &str)> = vec![
            (Outcome::TooLarge { limit_bytes: 1 }, "too_large"),
            (
                Outcome::OutputHeld {
                    exit: Some(0),
                    stuck: vec!["stdout"],
                    after_ms: 1,
                },
                "output_held",
            ),
            (
                Outcome::Failed {
                    exit: Some(101),
                    stderr: "panic".into(),
                },
                "failed",
            ),
            (
                Outcome::Failed {
                    exit: Some(3),
                    stderr: String::new(),
                },
                "failed",
            ),
            (Outcome::WaitFailed { detail: "d".into() }, "wait_failed"),
            (
                Outcome::Refused {
                    refusal: None,
                    text: "x".into(),
                },
                "refused",
            ),
        ];
        for (o, reason) in uncertain {
            let (state, c) = (AppState::default(), ctx());
            read_pending(&state, &c, &q, pending_fixture());
            let cell = RefCell::new(Some(o));
            let got = answer(
                &state,
                &c,
                &q,
                ID,
                "hold",
                &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| {
                    cell.borrow_mut().take().unwrap()
                },
            );
            match &got {
                Outcome::Uncertain { reason: r, .. } => assert_eq!(r, reason),
                o => panic!("{reason}: {o:?}"),
            }
            let again = answer(
                &state,
                &c,
                &q,
                ID,
                "hold",
                &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Busy,
            );
            assert_eq!(
                not_offered_reason(&again).as_deref(),
                Some("no_pending"),
                "{reason}"
            );
        }
    }

    /// orq runs on the queue file the pending printed, which differs from the path as asked
    /// (a symlink, /tmp and /private/tmp); a pending that cannot be bound clears the snapshot.
    #[test]
    fn the_answer_runs_on_the_printed_file_and_an_unbound_pending_clears_the_snapshot() {
        let (state, c) = (AppState::default(), ctx());
        let q = abs("/fixture/queues/q.toml");
        let mut doc = pending_fixture();
        doc["file"] = json!("/canonical/q.toml");
        read_pending(&state, &c, &q, doc);
        let argv = RefCell::new(vec![]);
        let o = answer(
            &state,
            &c,
            &q,
            ID,
            "hold",
            &|_: &Launcher, _: Sub, a: &[String], _: &OsStr, _: Duration| {
                *argv.borrow_mut() = a.to_vec();
                Outcome::Ok {
                    doc: ack("/canonical/q.toml", ID, "hold"),
                    ms: 1,
                }
            },
        );
        assert!(matches!(o, Outcome::Ok { .. }), "{o:?}");
        assert_eq!(argv.borrow()[1], "/canonical/q.toml");
        // A good read with no `file` (or a path that cannot be normalized) clears the old one.
        read_pending(&state, &c, &q, pending_fixture());
        let mut no_file = pending_fixture();
        no_file.as_object_mut().unwrap().remove("file");
        read_pending(&state, &c, &q, no_file);
        let o = answer(
            &state,
            &c,
            &q,
            ID,
            "hold",
            &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Busy,
        );
        assert_eq!(not_offered_reason(&o).as_deref(), Some("no_pending"));
    }

    /// classify's own uncertain reason passes through answer() as it is, not wrapped again.
    #[test]
    fn an_exit_without_a_document_reaches_the_front_as_refused_without_document() {
        let (state, c) = (AppState::default(), ctx());
        let q = abs("/fixture/queues/q.toml");
        read_pending(&state, &c, &q, pending_fixture());
        let o = answer(
            &state,
            &c,
            &q,
            ID,
            "hold",
            &|_: &Launcher, s: Sub, _: &[String], _: &OsStr, _: Duration| {
                orq::classify(s, Some(1), b"", b"orq refused: x\nWhy: y\nNext: z\n", 1)
            },
        );
        match o {
            Outcome::Uncertain { reason, .. } => assert_eq!(reason, "refused_without_document"),
            o => panic!("{o:?}"),
        }
    }

    /// The reasons the front must translate: every outcome kind that is neither a success nor
    /// wrote_nothing is in UNCERTAIN_REASONS, and the list is written to
    /// fixtures/uncertain-reasons.json (ORQ_DESKTOP_WRITE_FIXTURES=1), which the front checks.
    #[test]
    fn every_uncertain_reason_is_listed_for_the_front() {
        let spent = [
            Outcome::Failed {
                exit: Some(3),
                stderr: String::new(),
            },
            Outcome::Timeout { after_ms: 1 },
            Outcome::WaitFailed { detail: "d".into() },
            Outcome::BadJson { detail: "d".into() },
            Outcome::TooLarge { limit_bytes: 1 },
            Outcome::OutputHeld {
                exit: Some(0),
                stuck: vec!["stdout"],
                after_ms: 1,
            },
        ];
        for o in &spent {
            assert!(!wrote_nothing(o));
            assert!(UNCERTAIN_REASONS.contains(&o.kind()), "{}", o.kind());
        }
        let got = serde_json::to_string_pretty(UNCERTAIN_REASONS).unwrap() + "\n";
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/uncertain-reasons.json");
        if std::env::var_os("ORQ_DESKTOP_WRITE_FIXTURES").is_some() {
            std::fs::write(&path, &got).unwrap();
        }
        assert_eq!(
            got,
            std::fs::read_to_string(&path).unwrap_or_default(),
            "run with ORQ_DESKTOP_WRITE_FIXTURES=1"
        );
    }

    /// Every good pending read goes through the notices: the first only learns, a new entry
    /// lands in the outbox in the page's words.
    #[test]
    fn a_good_pending_read_puts_the_notice_of_a_new_entry_in_the_outbox() {
        use crate::notices::{NoticeConfig, NoticeText};
        let (state, c) = (AppState::default(), ctx());
        state.notices.lock().unwrap().configure(NoticeConfig {
            on: true,
            text: NoticeText {
                title: "t".into(),
                body: "{project} {item}: {reason}".into(),
                ..Default::default()
            },
        });
        let q = abs("/fixture/queues/q.toml");
        read_pending(&state, &c, &q, pending_fixture());
        assert!(
            state.outbox.lock().unwrap().is_empty(),
            "the first read only learns"
        );
        let mut more = pending_fixture();
        let mut e = more["entries"][0].clone();
        e["id"] = json!("p1/902/refused/red-1");
        e["item"] = json!("902");
        more["entries"].as_array_mut().unwrap().push(e);
        read_pending(&state, &c, &q, more);
        let out = std::mem::take(&mut *state.outbox.lock().unwrap());
        assert_eq!(out.len(), 1);
        assert!(out[0].body.starts_with("p1 902: "), "{}", out[0].body);
    }

    fn notices_on(state: &AppState) {
        use crate::notices::{NoticeConfig, NoticeText};
        state.notices.lock().unwrap().configure(NoticeConfig {
            on: true,
            text: NoticeText {
                title: "t".into(),
                body: "{project} {item}: {reason}".into(),
                ..Default::default()
            },
        });
    }
    fn pending_runner(
        doc: Value,
    ) -> impl Fn(&Launcher, Sub, &[String], &OsStr, Duration) -> Outcome {
        move |_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Ok {
            doc: doc.clone(),
            ms: 1,
        }
    }

    /// An idle read does not count as the page being awake, keeps the page's queue, and
    /// leaves the answer's snapshot alone: after a successful answer, an idle read, then a
    /// second answer still finds no_pending.
    #[test]
    fn an_idle_read_feeds_the_notices_only() {
        let (state, c) = (AppState::default(), ctx());
        notices_on(&state);
        let q = abs("/fixture/queues/q.toml");
        read_pending(&state, &c, &q, pending_fixture());
        let ok = answer(
            &state,
            &c,
            &q,
            ID,
            "hold",
            &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Ok {
                doc: ack("/fixture/queues/q.toml", ID, "hold"),
                ms: 1,
            },
        );
        assert!(matches!(ok, Outcome::Ok { .. }), "{ok:?}");
        let later = Instant::now() + crate::notices::IDLE;
        let (queue, out) =
            idle_tick(&state, &c, later, &pending_runner(pending_fixture())).expect("due");
        assert_eq!(queue, q);
        assert!(matches!(out, Outcome::Ok { .. }));
        assert!(
            state.last_pending.lock().unwrap().is_none(),
            "the idle read refilled the snapshot"
        );
        let again = answer(
            &state,
            &c,
            &q,
            ID,
            "hold",
            &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Busy,
        );
        assert_eq!(not_offered_reason(&again).as_deref(), Some("no_pending"));
        // Still asleep for the idle reader: its own read did not count.
        assert!(idle_tick(&state, &c, later, &pending_runner(pending_fixture())).is_some());
    }

    /// Any page read marks the page awake, a status that ends Busy too, so the idle reader
    /// does not fight the page for the one slot; a new entry seen by an idle read is said.
    #[test]
    fn a_page_read_of_any_kind_keeps_the_idle_reader_quiet() {
        let (state, c) = (AppState::default(), ctx());
        notices_on(&state);
        let q = abs("/fixture/queues/q.toml");
        read_pending(&state, &c, &q, pending_fixture());
        let after_pending = Instant::now();
        assert!(
            idle_tick(
                &state,
                &c,
                after_pending,
                &pending_runner(pending_fixture())
            )
            .is_none(),
            "the page just read"
        );
        // A second later the page asks for a status, which ends Busy: still a sign of life.
        std::thread::sleep(Duration::from_millis(1200));
        let held = Slot::take(&state.busy).unwrap();
        let busy = handle(
            &state,
            &c,
            "status",
            &q,
            &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Busy,
        );
        assert!(matches!(busy, Outcome::Busy));
        drop(held);
        // IDLE after the pending read, but not after the status: not due.
        let check = after_pending + crate::notices::IDLE + Duration::from_millis(100);
        assert!(idle_tick(&state, &c, check, &pending_runner(pending_fixture())).is_none());
        let mut more = pending_fixture();
        let mut e = more["entries"][0].clone();
        e["id"] = json!("p1/903/refused/red-1");
        e["item"] = json!("903");
        more["entries"].as_array_mut().unwrap().push(e);
        let late = Instant::now() + crate::notices::IDLE;
        assert!(idle_tick(&state, &c, late, &pending_runner(more)).is_some());
        let out = std::mem::take(&mut *state.outbox.lock().unwrap());
        assert_eq!(out.len(), 1, "{out:?}");
        assert!(out[0].body.starts_with("p1 903: "));
    }

    /// The page's real payload (fixtures/notice-config.json, checked by tests/notices.test.js)
    /// is what NoticeConfig takes.
    #[test]
    fn the_page_notice_config_deserializes() {
        let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/notice-config.json");
        let cfg: crate::notices::NoticeConfig =
            serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
        assert!(cfg.on);
        assert!(cfg.text.body_project.contains("{project}"));
        assert!(
            cfg.text.more.len() >= 2 && !cfg.text.more_many.is_empty() && !cfg.text.none.is_empty()
        );
        assert!(cfg.text.reasons.contains_key("refused"));
    }

    /// orq's own v1 examples (orq item 085, fixtures/orq-v1/), and the same examples once the
    /// binary is shipmaster (orq item 123, fixtures/shipmaster-v1/: "shipmaster refused: …",
    /// `by` still "orq"): the refusal reads with its code and string args, and the answer
    /// document passes check_ack. orq's example masks the answer's time as "<now>"; a real one
    /// has orq's form, as its `at_row` does.
    #[test]
    fn orq_real_v1_error_and_answer_examples_read() {
        for dir in ["orq-v1", "shipmaster-v1"] {
            real_v1_error_and_answer_read(dir);
        }
    }

    /// The real answer to a change (orq item 147) passes the check of the write.
    #[test]
    fn a_real_change_answer_passes_the_check() {
        let doc: Value = serde_json::from_str(include_str!(
            "../../fixtures/shipmaster-146-147/change-queued/answer.json"
        ))
        .unwrap();
        let (file, id) = (doc["file"].as_str(), doc["answer"]["id"].as_str());
        let (file, id) = (file.unwrap(), id.unwrap());
        assert_eq!(check_ack(&doc, file, id, "change"), Ok(()));
        assert!(check_ack(&doc, file, id, "retry").is_err());
    }

    fn real_v1_error_and_answer_read(dir: &str) {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../fixtures")
            .join(dir);
        let err = std::fs::read(dir.join("orq-error.json")).unwrap();
        let (refusal, text) = orq::parse_error_doc(&err).expect("an orq-error v1 document");
        assert_eq!(refusal.code, "answer_choice_not_taken");
        assert_eq!(refusal.by, "orq");
        assert!(refusal.why.is_some() && refusal.next.is_some() && !text.is_empty());
        assert_eq!(refusal.args.get("choice").map(String::as_str), Some("hold"));
        // The same refusal as an older binary prints it on stderr: "orq refused: …" or
        // "shipmaster refused: …" read alike, by the line's shape and not by a name.
        let lines = orq::parse_refusal(&text).expect("a <by> refused: line");
        assert_eq!(
            (lines.what, lines.why, lines.next),
            (
                refusal.what.clone(),
                refusal.why.clone(),
                refusal.next.clone()
            )
        );
        let mut ans: Value =
            serde_json::from_slice(&std::fs::read(dir.join("orq-answer.json")).unwrap()).unwrap();
        assert!(is_orq_time(ans["answer"]["at_row"].as_str().unwrap()));
        ans["answer"]["at"] = ans["answer"]["at_row"].clone();
        let file = ans["file"].as_str().unwrap().to_string();
        let id = ans["answer"]["id"].as_str().unwrap().to_string();
        let choice = ans["answer"]["choice"].as_str().unwrap().to_string();
        assert_eq!(check_ack(&ans, &file, &id, &choice), Ok(()));
    }

    /// A good `orq status` naming the projects `names`, at `abs("/fixture/<name>")`, read through
    /// the page's path.
    fn read_status(state: &AppState, c: &Ctx, queue: &str, names: &[&str]) {
        let projects: Vec<Value> = names
            .iter()
            .map(|n| json!({"name": n, "path": abs(&format!("/fixture/{n}"))}))
            .collect();
        let doc =
            json!({"schema": "orq-status", "version": 1, "entries": [], "projects": projects});
        let out = handle(
            state,
            c,
            "status",
            queue,
            &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Ok {
                doc: doc.clone(),
                ms: 1,
            },
        );
        assert!(matches!(out, Outcome::Ok { .. }), "{out:?}");
    }

    #[test]
    fn watch_runs_only_on_a_project_of_the_last_status_with_checked_arguments() {
        let (state, c) = (AppState::default(), ctx());
        let q = abs("/fixture/queues/q.toml");
        let calls: RefCell<Vec<(Sub, Vec<String>, Duration)>> = RefCell::new(vec![]);
        let runner = |_: &Launcher, sub: Sub, argv: &[String], _: &OsStr, d: Duration| {
            calls.borrow_mut().push((sub, argv.to_vec(), d));
            Outcome::Ok {
                doc: json!({"schema": "orq-watch", "version": 1}),
                ms: 1,
            }
        };
        // No status read yet: the project is unknown, orq is not run.
        let o = watch(&state, &c, &q, "orq", "117", "0", 25, &runner);
        assert!(matches!(o, Outcome::InvalidRequest { .. }), "{o:?}");
        read_status(&state, &c, &q, &["orq"]);
        let o = watch(&state, &c, &q, "other", "117", "0", 25, &runner);
        assert!(matches!(o, Outcome::InvalidRequest { .. }), "{o:?}");
        for (item, after, limit) in [
            ("../117", "0", 25),
            ("Item", "0", 25),
            ("_x", "0", 25),
            ("117", "", 25),
            ("117", "-1", 25),
            ("117", "1 2", 25),
            ("117", "0", 0),
            ("117", "0", 1001),
        ] {
            let o = watch(&state, &c, &q, "orq", item, after, limit, &runner);
            assert!(
                matches!(o, Outcome::InvalidRequest { .. }),
                "{item} {after} {limit}: {o:?}"
            );
        }
        assert!(calls.borrow().is_empty(), "orq ran for a refused watch");
        let o = watch(&state, &c, &q, "orq", "117", "42", 25, &runner);
        assert!(matches!(o, Outcome::Ok { .. }), "{o:?}");
        let (sub, argv, d) = calls.borrow()[0].clone();
        assert_eq!(sub, Sub::Watch);
        assert_eq!(
            argv,
            [
                "watch",
                q.as_str(),
                "orq",
                "117",
                "--json",
                "--after=42",
                "--limit=25"
            ]
        );
        assert_eq!(d, Sub::Watch.deadline());
    }

    #[test]
    fn watch_has_its_own_slot_and_never_holds_up_a_status_read() {
        let (state, c) = (AppState::default(), ctx());
        let q = abs("/fixture/queues/q.toml");
        read_status(&state, &c, &q, &["orq"]);
        // While the read slot is taken, a watch still runs.
        let _read = Slot::take(&state.busy).unwrap();
        let ok = |_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Ok {
            doc: json!({}),
            ms: 1,
        };
        assert!(matches!(
            watch(&state, &c, &q, "orq", "117", "0", 25, &ok),
            Outcome::Ok { .. }
        ));
        drop(_read);
        // While a watch runs, a second watch is busy and a status read is not.
        let _w = Slot::take(&state.watch_busy).unwrap();
        assert!(matches!(
            watch(&state, &c, &q, "orq", "117", "0", 25, &ok),
            Outcome::Busy
        ));
        read_status(&state, &c, &q, &["orq"]);
    }

    #[test]
    fn item_check_runs_only_on_a_project_path_of_the_last_status_with_checked_arguments() {
        let (state, c) = (AppState::default(), ctx());
        let q = abs("/fixture/queues/q.toml");
        let calls: RefCell<Vec<(Sub, Vec<String>, Duration)>> = RefCell::new(vec![]);
        let runner = |_: &Launcher, sub: Sub, argv: &[String], _: &OsStr, d: Duration| {
            calls.borrow_mut().push((sub, argv.to_vec(), d));
            Outcome::Ok {
                doc: json!({"schema": "shipmaster-item-check", "version": 1}),
                ms: 1,
            }
        };
        let loja = abs("/fixture/loja");
        // No status read yet: the project is unknown, shipmaster is not run.
        let o = item_check(&state, &c, &loja, "201", &runner);
        assert!(matches!(o, Outcome::InvalidRequest { .. }), "{o:?}");
        read_status(&state, &c, &q, &["loja"]);
        // A name is not a path, and a path the status did not name is refused.
        for project in ["loja".to_string(), abs("/fixture/other"), String::new()] {
            let o = item_check(&state, &c, &project, "201", &runner);
            assert!(
                matches!(o, Outcome::InvalidRequest { .. }),
                "{project}: {o:?}"
            );
        }
        for item in ["../201", "Item", "_x", "", "-x", "2 1"] {
            let o = item_check(&state, &c, &loja, item, &runner);
            assert!(matches!(o, Outcome::InvalidRequest { .. }), "{item}: {o:?}");
        }
        assert!(
            calls.borrow().is_empty(),
            "shipmaster ran for a refused check"
        );
        let o = item_check(&state, &c, &loja, "201", &runner);
        assert!(matches!(o, Outcome::Ok { .. }), "{o:?}");
        let (sub, argv, d) = calls.borrow()[0].clone();
        assert_eq!(sub, Sub::ItemCheck);
        assert_eq!(argv, ["item", "check", loja.as_str(), "201", "--json"]);
        assert_eq!(d, Sub::ItemCheck.deadline());
    }

    #[test]
    fn item_check_has_its_own_slot_and_never_holds_up_a_status_read_or_a_watch() {
        let (state, c) = (AppState::default(), ctx());
        let q = abs("/fixture/queues/q.toml");
        let loja = abs("/fixture/loja");
        read_status(&state, &c, &q, &["loja"]);
        let ok = |_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Ok {
            doc: json!({}),
            ms: 1,
        };
        let read = Slot::take(&state.busy).unwrap();
        let w = Slot::take(&state.watch_busy).unwrap();
        assert!(matches!(
            item_check(&state, &c, &loja, "201", &ok),
            Outcome::Ok { .. }
        ));
        drop((read, w));
        let _check = Slot::take(&state.check_busy).unwrap();
        assert!(matches!(
            item_check(&state, &c, &loja, "201", &ok),
            Outcome::Busy
        ));
        read_status(&state, &c, &q, &["loja"]);
        assert!(matches!(
            watch(&state, &c, &q, "loja", "201", "0", 1, &ok),
            Outcome::Ok { .. }
        ));
    }

    #[test]
    fn item_new_runs_only_on_a_project_path_of_the_last_status_and_never_inside_a_session() {
        let (state, mut c) = (AppState::default(), ctx());
        let q = abs("/fixture/queues/q.toml");
        let loja = abs("/fixture/loja");
        let calls: RefCell<Vec<(Sub, Vec<String>)>> = RefCell::new(vec![]);
        let runner = |_: &Launcher, sub: Sub, argv: &[String], _: &OsStr, _: Duration| {
            calls.borrow_mut().push((sub, argv.to_vec()));
            Outcome::Ok {
                doc: json!({"schema": "shipmaster-item-new", "version": 1}),
                ms: 1,
            }
        };
        let o = item_new(&state, &c, &loja, "160", "a-card", &runner);
        assert!(matches!(o, Outcome::InvalidRequest { .. }), "{o:?}");
        read_status(&state, &c, &q, &["loja"]);
        for (project, id, slug) in [
            ("loja".to_string(), "160", "a-card"),
            (abs("/fixture/other"), "160", "a-card"),
            (loja.clone(), "_1", "a-card"),
            (loja.clone(), "160", "A-card"),
            (loja.clone(), "160", "-a"),
        ] {
            let o = item_new(&state, &c, &project, id, slug, &runner);
            assert!(
                matches!(o, Outcome::InvalidRequest { .. }),
                "{project} {id} {slug}: {o:?}"
            );
        }
        assert!(calls.borrow().is_empty());
        let o = item_new(&state, &c, &loja, "160", "a-card", &runner);
        assert!(matches!(o, Outcome::Ok { .. }), "{o:?}");
        assert_eq!(
            calls.borrow()[0],
            (
                Sub::ItemNew,
                vec![
                    "item".into(),
                    "new".into(),
                    loja.clone(),
                    "160".into(),
                    "a-card".into(),
                    "--json".into()
                ]
            )
        );
        c.session = true;
        match item_new(&state, &c, &loja, "161", "a-card", &runner) {
            Outcome::Refused {
                refusal: Some(r), ..
            } => {
                assert_eq!(r.code, ITEM_IN_SESSION);
                assert_eq!(r.by, APP);
            }
            o => panic!("{o:?}"),
        }
        assert_eq!(calls.borrow().len(), 1, "shipmaster ran inside a session");
    }

    #[test]
    fn the_item_new_probe_writes_nothing_and_tells_whether_item_new_exists() {
        let (state, c) = (AppState::default(), ctx());
        let seen: RefCell<Vec<Vec<String>>> = RefCell::new(vec![]);
        let usage = |text: &'static str| {
            move |_: &Launcher, _: Sub, argv: &[String], _: &OsStr, _: Duration| {
                assert_eq!(argv, ["item", "new", "--json"]);
                Outcome::Usage {
                    refusal: None,
                    text: text.into(),
                }
            }
        };
        assert_eq!(
            item_new_probe(
                &state,
                &c,
                &usage("shipmaster: usage: shipmaster item new <project> <id> <slug> [--json]")
            ),
            Some(true)
        );
        assert_eq!(
            item_new_probe(&state, &c, &usage("shipmaster: usage: shipmaster run <project> <item> [--dry-run] | shipmaster --version")),
            Some(false)
        );
        let failed = |_: &Launcher, _: Sub, argv: &[String], _: &OsStr, _: Duration| {
            seen.borrow_mut().push(argv.to_vec());
            Outcome::Busy
        };
        assert_eq!(item_new_probe(&state, &c, &failed), None);
        let _w = Slot::take(&state.new_busy).unwrap();
        assert_eq!(item_new_probe(&state, &c, &failed), None);
        assert_eq!(seen.borrow().len(), 1, "a busy slot runs nothing");
    }

    #[test]
    fn answer_at_must_have_orq_time_form() {
        assert!(is_orq_time("2026-12-12T04:31:07.768Z"));
        for bad in [
            "",
            "2026-12-12",
            "2026-12-12T04:31:07Z",
            "2026-12-12T04:31:07.768+00:00",
            "x026-12-12T04:31:07.768Z",
        ] {
            assert!(!is_orq_time(bad), "{bad}");
            let mut d = ack("/f", ID, "hold");
            d["answer"]["at"] = json!(bad);
            assert!(check_ack(&d, "/f", ID, "hold").is_err(), "{bad}");
        }
    }

    #[test]
    fn an_answer_runs_orq_only_for_what_the_last_pending_of_that_queue_offers() {
        let (state, c) = (AppState::default(), ctx());
        let q = abs("/fixture/queues/q.toml");
        let calls: RefCell<Vec<(Sub, Vec<String>, Duration)>> = RefCell::new(vec![]);
        let runner = |_: &Launcher, sub: Sub, argv: &[String], _: &OsStr, d: Duration| {
            calls.borrow_mut().push((sub, argv.to_vec(), d));
            Outcome::Ok {
                doc: ack("/fixture/queues/q.toml", ID, "hold"),
                ms: 1,
            }
        };
        // Nothing read yet: refused by the app, orq not run.
        let o = answer(&state, &c, &q, ID, "hold", &runner);
        assert_eq!(not_offered_code(&o), Some(NOT_OFFERED), "{o:?}");
        read_pending(&state, &c, &q, pending_fixture());
        // Another queue, an unknown id, a choice the entry does not list: refused, orq not run.
        let other = abs("/fixture/queues/other.toml");
        assert_eq!(
            not_offered_code(&answer(&state, &c, &other, ID, "hold", &runner)),
            Some(NOT_OFFERED)
        );
        assert_eq!(
            not_offered_code(&answer(&state, &c, &q, "p1/999/x", "hold", &runner)),
            Some(NOT_OFFERED)
        );
        let mut only_hold = pending_fixture();
        only_hold["entries"][0]["answers"] = json!(["hold"]);
        read_pending(&state, &c, &q, only_hold);
        let o = answer(&state, &c, &q, ID, "retry", &runner);
        assert_eq!(not_offered_code(&o), Some(NOT_OFFERED));
        if let Outcome::Refused {
            refusal: Some(r), ..
        } = &o
        {
            assert_eq!(r.args.get("id").map(String::as_str), Some(ID));
            assert_eq!(r.args.get("choice").map(String::as_str), Some("retry"));
        }
        assert!(
            calls.borrow().is_empty(),
            "orq ran for an answer not offered"
        );
        // Offered: orq runs once, with the answer's deadline, and the pending is spent.
        let o = answer(&state, &c, &q, ID, "hold", &runner);
        assert!(matches!(o, Outcome::Ok { .. }), "{o:?}");
        assert_eq!(calls.borrow().len(), 1);
        let (sub, argv, d) = calls.borrow()[0].clone();
        assert_eq!(sub, Sub::Answer);
        // orq runs on the queue file the pending printed, not the path as asked.
        assert_eq!(
            argv,
            ["answer", "/fixture/queues/q.toml", ID, "hold", "--json"]
        );
        assert_eq!(d, Sub::Answer.deadline());
        // orq item 138: pending runs `shipcraft report`, so it gets the report's time; the front
        // waits 100 s for the slot (ANSWER_BUSY_BUDGET_MS in app.js), more than any read takes.
        assert_eq!(Sub::Pending.deadline(), Duration::from_secs(90));
        assert_eq!(Sub::Status.deadline(), Duration::from_secs(20));
        let again = answer(&state, &c, &q, ID, "hold", &runner);
        assert_eq!(
            not_offered_code(&again),
            Some(NOT_OFFERED),
            "a second answer waits for a fresh pending"
        );
        assert_eq!(calls.borrow().len(), 1);
    }

    /// orq item 145: a note needs an entry whose `accepts` take one with a retry, in the last good
    /// pending; the text reaches the runner apart from the arguments.
    #[test]
    fn a_note_is_sent_only_where_accepts_takes_one() {
        let c = ctx();
        let q = abs("/fixture/queues/q.toml");
        let seen = RefCell::new(Vec::<(Vec<String>, bool)>::new());
        let runner =
            |_: &Launcher, _: Sub, a: &[String], _: &OsStr, _: Duration, n: Option<&Note>| {
                seen.borrow_mut()
                    .push((a.to_vec(), n == Some(&Note::new("my note").unwrap())));
                Outcome::Ok {
                    doc: ack("/fixture/queues/q.toml", ID, "retry"),
                    ms: 1,
                }
            };
        let send = |accepts: Option<Value>, choice: &str, note: &str| {
            let state = AppState::default();
            let mut doc = pending_fixture();
            if let Some(a) = accepts {
                doc["entries"][0]["accepts"] = a;
            }
            read_pending(&state, &c, &q, doc);
            answer_with(&state, &c, &q, ID, choice, Some(note), &runner)
        };
        let element = |choice: &str, note: &str, to: &str| json!({"choice": choice, "note": note, "to": to, "new": 1});
        for (accepts, takes) in [
            (None, false),
            (Some(json!([])), false),
            (Some(json!(null)), false),
            (
                Some(json!([
                    element("ask", "optional", "agent"),
                    element("retry", "optional", "pm"),
                    element("retry", "none", "agent"),
                    "retry",
                    7
                ])),
                false,
            ),
            (Some(json!([element("retry", "optional", "agent")])), true),
            (
                Some(json!(["x", element("retry", "required", "agent")])),
                true,
            ),
        ] {
            seen.borrow_mut().clear();
            let o = send(accepts.clone(), "retry", " my note\n");
            if takes {
                assert!(matches!(o, Outcome::Ok { .. }), "{accepts:?}: {o:?}");
                let seen = seen.borrow();
                assert_eq!(seen.len(), 1);
                assert_eq!(seen[0].0[2..], [ID, "retry", "--note", "--json"]);
                assert!(seen[0].1, "the trimmed note, apart from the arguments");
            } else {
                assert_eq!(not_offered_reason(&o).as_deref(), Some("no_note"));
                assert!(seen.borrow().is_empty(), "{accepts:?}");
            }
        }
        seen.borrow_mut().clear();
        let yes = || Some(json!([element("retry", "optional", "agent")]));
        for (choice, note) in [("hold", "x"), ("retry", " "), ("retry", &*"é".repeat(4097))] {
            let o = send(yes(), choice, note);
            assert!(matches!(o, Outcome::InvalidRequest { .. }), "{o:?}");
            assert!(!format!("{o:?}").contains('é'));
        }
        assert!(seen.borrow().is_empty());
    }

    /// orq items 146 and 147: a verdict and a change are offered by `accepts` alone, with their
    /// own arguments; `answers` never offers them, and `accepts` never offers a plain retry.
    #[test]
    fn a_verdict_and_a_change_go_only_where_accepts_lists_them() {
        let (state, c) = (AppState::default(), ctx());
        let q = abs("/fixture/queues/q.toml");
        let seen = RefCell::new(None);
        let send = |accepts: Value, choice: &str, note: Option<&str>| {
            let mut doc = pending_fixture();
            doc["entries"][0]["answers"] = json!(["hold", "change", "test_wrong"]);
            doc["entries"][0]["accepts"] = accepts;
            read_pending(&state, &c, &q, doc);
            seen.replace(None);
            answer_with(&state, &c, &q, ID, choice, note, &|_, _, a, _, _, n| {
                seen.replace(Some((a[2..].to_vec(), n.is_some())));
                Outcome::Ok {
                    doc: ack("/fixture/queues/q.toml", ID, choice),
                    ms: 1,
                }
            })
        };
        let one = |choice: &str, note: &str, to: &str| json!([{"choice": choice, "note": note, "to": to}]);
        for choice in ["test_wrong", "test_right", "change"] {
            let o = send(one(choice, "optional", "agent"), choice, Some("my note"));
            assert!(matches!(o, Outcome::Ok { .. }), "{choice}: {o:?}");
            let want = [ID, choice, "--note", "--json"].map(String::from).to_vec();
            assert_eq!(seen.borrow().clone(), Some((want, true)));
            let o = send(one(choice, "optional", "agent"), choice, None);
            assert!(matches!(o, Outcome::Ok { .. }), "{choice}: {o:?}");
            let want = [ID, choice, "--json"].map(String::from).to_vec();
            assert_eq!(seen.borrow().clone(), Some((want, false)));
            for other in [
                json!([]),
                one("retry", "optional", "agent"),
                one(choice, "optional", "pm"),
                one(choice, "never", "agent"),
            ] {
                let o = send(other.clone(), choice, Some("my note"));
                assert_eq!(
                    not_offered_reason(&o).as_deref(),
                    Some("not_listed"),
                    "{other}"
                );
                assert!(seen.borrow().is_none());
            }
        }
        let o = send(one("retry", "optional", "agent"), "retry", None);
        assert_eq!(not_offered_reason(&o).as_deref(), Some("not_listed"));
    }

    /// What the log says of an answer with a note never has what orq printed.
    #[test]
    fn the_log_of_a_note_has_no_text_orq_printed() {
        let secret = "MY NOTE";
        let refusal = |code: &str| {
            Some(Refusal {
                what: secret.into(),
                why: Some(secret.into()),
                next: Some(secret.into()),
                code: code.into(),
                by: "shipmaster".into(),
                args: BTreeMap::new(),
            })
        };
        let text = || secret.to_string();
        for (o, want) in [
            (
                Outcome::Refused {
                    refusal: refusal("answer_checkout_dirty"),
                    text: text(),
                },
                "refused: answer_checkout_dirty",
            ),
            (
                Outcome::Usage {
                    refusal: None,
                    text: text(),
                },
                "usage: no document",
            ),
            (
                Outcome::Uncertain {
                    reason: "failed".into(),
                    detail: text(),
                },
                "uncertain (failed)",
            ),
            (
                Outcome::Failed {
                    exit: Some(3),
                    stderr: text(),
                },
                "failed",
            ),
            (Outcome::BadJson { detail: text() }, "bad_json"),
        ] {
            assert_eq!(note_summary(&o), want);
        }
    }

    /// End to end with a real shipmaster of item 145 or later (ORQ_DESKTOP_E2E_ORQ), on a
    /// throwaway queue: a dirty worktree refuses, the note is then written, and the entry leaves.
    #[cfg(unix)]
    #[test]
    fn end_to_end_a_note_with_the_real_shipmaster() {
        let Some(bin) = std::env::var_os("ORQ_DESKTOP_E2E_ORQ") else {
            eprintln!(
                "end_to_end_a_note_with_the_real_shipmaster skipped: ORQ_DESKTOP_E2E_ORQ not set"
            );
            return;
        };
        let root =
            std::env::temp_dir().join(format!("orq-desktop-e2e-note-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/make-answer-queue.sh");
        let made = std::process::Command::new("sh")
            .arg(&script)
            .arg(&root)
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
        let q = String::from_utf8(made.stdout).unwrap().trim().to_string();
        let c = Ctx {
            child_path: OsString::from("/usr/bin:/bin:/usr/sbin:/sbin"),
            env_bin: Some(bin.to_string_lossy().into_owned()),
            home: None,
            ..ctx()
        };
        let state = AppState::default();
        let pending = || match handle(&state, &c, "pending", &q, &|l, s, a, p, d| {
            orq::run(l, s, a, p, d, orq::OUTPUT_CAP)
        }) {
            Outcome::Ok { doc, .. } => doc,
            o => panic!("pending: {o:?}"),
        };
        let before = pending();
        if before["entries"][0].get("accepts").is_none() {
            eprintln!("skipped: this binary is older than item 145");
            let _ = std::fs::remove_dir_all(&root);
            return;
        }
        let send = |note: &str| {
            answer_with(
                &state,
                &c,
                &q,
                ID,
                "retry",
                Some(note),
                &|l, s, a, p, d, n| orq::run_with_note(l, s, a, p, d, orq::OUTPUT_CAP, n),
            )
        };
        let dirty = root.join("p1.orq/item-901/half-done");
        std::fs::write(&dirty, "x").unwrap();
        match send("a note") {
            Outcome::Refused {
                refusal: Some(r), ..
            } => {
                assert_eq!(r.code, "answer_checkout_dirty");
                assert!(r.args["path"].ends_with("p1.orq/item-901"), "{r:?}");
            }
            o => panic!("dirty: {o:?}"),
        }
        std::fs::remove_file(&dirty).unwrap();
        let text = format!("olá\n{}", "é".repeat(4000));
        let o = send(&text);
        assert!(matches!(o, Outcome::Ok { .. }), "{o:?}");
        let rows = std::fs::read_to_string(root.join("queues/q.toml.orq/answers.jsonl")).unwrap();
        let row: Value = serde_json::from_str(rows.lines().last().unwrap()).unwrap();
        assert_eq!(row["note"].as_str(), Some(text.as_str()));
        assert_eq!(pending()["count"], 0, "the entry left the list");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_refused_answer_keeps_the_pending_and_bad_arguments_never_reach_orq() {
        let (state, c) = (AppState::default(), ctx());
        let q = abs("/fixture/queues/q.toml");
        read_pending(&state, &c, &q, pending_fixture());
        let ran = RefCell::new(0);
        let refuse = |_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| {
            *ran.borrow_mut() += 1;
            orq_refused()
        };
        assert!(matches!(
            answer(&state, &c, &q, ID, "hold", &refuse),
            Outcome::Refused { .. }
        ));
        // orq refused: the pending is kept, so the person can try again after a fresh read.
        assert!(matches!(
            answer(&state, &c, &q, ID, "hold", &refuse),
            Outcome::Refused {
                refusal: Some(_),
                ..
            }
        ));
        assert_eq!(*ran.borrow(), 2);
        for (id, choice) in [
            ("-x", "hold"),
            ("", "hold"),
            ("a\nb", "hold"),
            (ID, "maybe"),
            (ID, "--json"),
        ] {
            let o = answer(&state, &c, &q, id, choice, &refuse);
            assert!(
                matches!(o, Outcome::InvalidRequest { .. }),
                "{id:?} {choice:?}: {o:?}"
            );
        }
        assert_eq!(*ran.borrow(), 2);
        // The reads' list never answers.
        assert_eq!(Sub::parse("answer"), None);
        assert!(matches!(
            handle(&state, &c, "answer", &q, &refuse),
            Outcome::InvalidRequest { .. }
        ));
    }

    #[test]
    fn report_runs_only_on_projects_of_the_last_good_status() {
        let state = AppState::default();
        let c = ctx();
        let calls = RefCell::new(vec![]);
        let runner = |_: &Launcher, sub: Sub, argv: &[String], _: &OsStr, _: Duration| {
            calls.borrow_mut().push(argv.to_vec());
            if sub == Sub::Status {
                status_with(&[
                    abs("/nonexistent/p1").as_str(),
                    abs("/nonexistent/p2/").as_str(),
                ])
            } else {
                Outcome::Busy
            }
        };
        let r = handle(&state, &c, "report", &abs("/nonexistent/p1"), &runner);
        assert!(matches!(r, Outcome::InvalidRequest { .. }), "{r:?}");
        assert!(calls.borrow().is_empty());
        handle(&state, &c, "status", "~/q.toml", &runner);
        assert_eq!(
            calls.borrow()[0],
            ["status", abs("/home/v/q.toml").as_str(), "--json"]
        );
        // Equivalent spellings of a known project pass; an unknown one does not.
        for p in ["/nonexistent/p1", "/nonexistent/p1/", "/nonexistent/./p2"] {
            handle(&state, &c, "report", &abs(p), &runner);
        }
        assert_eq!(calls.borrow().len(), 4);
        // `..` on a path the system cannot resolve is not undone on text: refused.
        let r = handle(&state, &c, "report", &abs("/nonexistent/x/../p2"), &runner);
        assert!(matches!(r, Outcome::InvalidRequest { .. }), "{r:?}");
        let r = handle(&state, &c, "report", &abs("/nonexistent/p3"), &runner);
        assert!(matches!(r, Outcome::InvalidRequest { .. }));
        // A failed status keeps the last good list.
        let failing = |_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| {
            Outcome::Timeout { after_ms: 1 }
        };
        handle(&state, &c, "status", &abs("/q.toml"), &failing);
        let r = handle(&state, &c, "report", &abs("/nonexistent/p1"), &runner);
        assert!(!matches!(r, Outcome::InvalidRequest { .. }));
    }

    #[test]
    fn a_second_call_while_one_runs_is_busy_and_the_slot_comes_back() {
        let state = AppState::default();
        let c = ctx();
        let inner = RefCell::new(None);
        let runner = |_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| {
            // A nested call while the slot is held.
            let nested = handle(
                &state,
                &c,
                "pending",
                &abs("/q.toml"),
                &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| Outcome::Busy,
            );
            *inner.borrow_mut() = Some(matches!(nested, Outcome::Busy));
            status_with(&[])
        };
        handle(&state, &c, "status", &abs("/q.toml"), &runner);
        assert_eq!(*inner.borrow(), Some(true));
        let ran = RefCell::new(false);
        handle(
            &state,
            &c,
            "pending",
            &abs("/q.toml"),
            &|_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| {
                *ran.borrow_mut() = true;
                Outcome::Busy
            },
        );
        assert!(*ran.borrow(), "the slot was not given back");
    }

    #[test]
    fn bad_requests_never_reach_orq() {
        let state = AppState::default();
        let c = ctx();
        let never = |_: &Launcher, _: Sub, _: &[String], _: &OsStr, _: Duration| -> Outcome {
            panic!("orq ran")
        };
        for (sub, path) in [
            ("run", "/q"),
            ("answer", "/q"),
            ("status", "q.toml"),
            ("status", "--json"),
            ("pending", ""),
        ] {
            assert!(
                matches!(
                    handle(&state, &c, sub, path, &never),
                    Outcome::InvalidRequest { .. }
                ),
                "{sub} {path}"
            );
        }
        let missing = Ctx {
            env_bin: Some(abs("/nonexistent/orq")),
            session: false,
            ..ctx()
        };
        assert!(matches!(
            handle(&state, &missing, "status", &abs("/q"), &never),
            Outcome::NotFound { .. }
        ));
    }

    #[test]
    fn log_text_is_escaped_and_bounded() {
        assert_eq!(clean("a\nb", 10), "a\\nb");
        assert_eq!(clean(&"x".repeat(50), 5), "xxxxx…");
        let s = summary(&Outcome::Failed {
            exit: Some(3),
            stderr: "boom\nmore".into(),
        });
        assert_eq!(s, "failed: exit 3: boom");
    }

    /// orq status carries a person's note (`message`, item 149): however the read ends, the log
    /// line never has it.
    #[test]
    fn a_status_note_never_reaches_the_log_line() {
        let doc = r#"{"entries":[{"item":"1","message":{"note":"ZEBRA149"}}],"schema":"shipmaster-status","version":1}"#;
        let other = doc.replace("shipmaster-status", "other");
        for body in [doc, &other, &doc[..60], "{\"message\":{\"note\":\"ZEBRA149"] {
            for exit in [Some(0), Some(1), Some(2), Some(3), None] {
                let out = crate::orq::classify(Sub::Status, exit, body.as_bytes(), b"", 1);
                let line = summary(&out);
                assert!(!line.contains("ZEBRA149"), "{exit:?}: {line}");
            }
        }
        let usage = crate::orq::classify(Sub::Status, Some(2), b"", b"usage: x\n", 1);
        assert_eq!(summary(&usage), "usage: usage: x");
    }

    #[test]
    fn front_lines_are_rate_limited_and_the_drop_is_noted() {
        let r = RateLimit::new(2, Duration::from_secs(60));
        let t = Instant::now();
        assert_eq!(r.admit(t), Some(""));
        assert_eq!(r.admit(t), Some(""));
        assert_eq!(r.admit(t), None);
        let later = t + Duration::from_secs(61);
        assert!(r.admit(later).is_some_and(|n| n.contains("dropped")));
        assert_eq!(r.admit(later), Some(""));
    }
}
