//! Closed executor for `orq`: the reads `status`, `pending` and `report`, and the writes,
//! `answer` (which commands::answer alone builds) and `item new` (commands::item_new), always with `--json`, no shell, with a
//! deadline per call, and the result classified for the front.
//!
//! Nothing here writes a file or runs any program other than the resolved `orq` binary; the
//! write is orq's own (`orq answer` appends to the queue's answers file).

use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use crate::config;
use crate::platform::{self, Launcher};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

/// The only subcommands the app runs. There is no variant for `run` or `queue`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sub {
    Status,
    Pending,
    Report,
    /// `orq answer`, the app's first write. Never reached through [`Sub::parse`] (the reads'
    /// list): only [`build_answer_argv`] builds its call, after the app's own checks.
    Answer,
    /// `orq watch` (orq item 117), a read: an item's live agent events, a page at a time. Its
    /// call takes a project, an id and a cursor, so only [`build_watch_argv`] builds it, and
    /// [`Sub::parse`] does not list it.
    Watch,
    /// `shipmaster item check <project> <id> --json` (shipmaster items 103 and 104), a read: what
    /// an item's card still needs before its RED, and whether it can be marked ready. Its call
    /// takes a project's path and an id, so only [`build_item_check_argv`] builds it.
    ItemCheck,
    /// `shipmaster item new <project> <id> <slug> --json` (shipmaster item 105), a write: one new
    /// item file in the project's `docs/items`, never overwritten, never committed. Only
    /// [`build_item_new_argv`] builds its call (and [`build_item_new_probe_argv`] the probe).
    ItemNew,
}

impl Sub {
    pub fn parse(s: &str) -> Option<Sub> {
        match s {
            "status" => Some(Sub::Status),
            "pending" => Some(Sub::Pending),
            "report" => Some(Sub::Report),
            _ => None,
        }
    }
    pub fn word(self) -> &'static str {
        match self {
            Sub::Status => "status",
            Sub::Pending => "pending",
            Sub::Report => "report",
            Sub::Answer => "answer",
            Sub::Watch => "watch",
            Sub::ItemCheck => "item check",
            Sub::ItemNew => "item new",
        }
    }
    /// The `schema` the JSON document carries before orq item 124; [`schema_is`] also takes its
    /// `shipmaster-` name.
    pub fn schema(self) -> &'static str {
        match self {
            Sub::Status => "orq-status",
            Sub::Pending => "orq-pending",
            Sub::Report => "orq-report",
            Sub::Answer => "orq-answer",
            Sub::Watch => "orq-watch",
            // New after orq item 124: it has only the `shipmaster-` name.
            Sub::ItemCheck => "shipmaster-item-check",
            Sub::ItemNew => "shipmaster-item-new",
        }
    }
    /// Deadline per call. The report reads the whole journal and `shipcraft report`: it is the slowest
    /// (3.6 s on the real journal of 2026-12-11); status takes ~0.2 s. Since orq item 138 pending runs
    /// `shipcraft report` once for each project with a stopped item, one after the other: ~4 s each,
    /// 10 s and a few more when it hangs. The front's ANSWER_BUSY_BUDGET_MS must stay above both.
    /// The app's writes: an exit 1 without a document is not a refusal (the program may have
    /// written), and the call keeps the agent-session marks, so the program refuses inside one.
    pub fn writes(self) -> bool {
        matches!(self, Sub::Answer | Sub::ItemNew)
    }
    pub fn deadline(self) -> Duration {
        match self {
            // The check reads git and the journal of one project (~0.15 s on 133 items, item 104 L7).
            Sub::Status | Sub::Answer | Sub::Watch | Sub::ItemCheck | Sub::ItemNew => {
                Duration::from_secs(20)
            }
            Sub::Pending | Sub::Report => Duration::from_secs(90),
        }
    }
}

/// orq's refusal: from the `orq-error` v1 document orq prints on stdout under `--json` (orq
/// item 082), or from the three lines it printed on stderr before (`<by> refused: …`,
/// `Why: …`, `Next: …`). The app reads both, so neither orq loses the refusal's text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Refusal {
    pub what: String,
    pub why: Option<String>,
    pub next: Option<String>,
    /// orq-error's `code`; `refused` for the three lines, which carry none. Open: the front
    /// reads a code it does not know as `refused`.
    pub code: String,
    /// Who refused: `orq`, or a tool whose refusal orq passed on (`shipcraft`, `git`).
    pub by: String,
    /// orq-error's `args` (strings only; other values are left out). Empty for the three lines.
    pub args: BTreeMap<String, String>,
}

/// Longest `by` kept: a tool's name, never a paragraph.
const MAX_BY: usize = 40;

/// The generic code, and the one a code the app does not know reads as.
pub const REFUSED: &str = "refused";

/// Reads the refusal by each line's prefix; `None` if there is no `<by> refused:` line.
pub fn parse_refusal(stderr: &str) -> Option<Refusal> {
    let mut head: Option<(String, String)> = None;
    let mut why = None;
    let mut next = None;
    for line in stderr.lines() {
        if head.is_none() {
            if let Some((by, rest)) = line.split_once(" refused: ") {
                if !by.is_empty() && !by.contains(' ') && by.chars().count() <= MAX_BY {
                    head = Some((by.to_string(), rest.trim_end().to_string()));
                }
            }
        } else if let Some(rest) = line.strip_prefix("Why: ") {
            why.get_or_insert_with(|| rest.trim_end().to_string());
        } else if let Some(rest) = line.strip_prefix("Next: ") {
            next.get_or_insert_with(|| rest.trim_end().to_string());
        }
    }
    head.map(|(by, what)| Refusal {
        what,
        why,
        next,
        code: REFUSED.into(),
        by,
        args: BTreeMap::new(),
    })
}

/// The two prefixes of the same v1 documents: orq item 124 renames `orq-X` to `shipmaster-X`
/// and changes nothing else, so the app takes both while one release passes.
pub const SCHEMA_PREFIXES: [&str; 2] = ["orq-", "shipmaster-"];

/// Whether `schema` is `orq-<name>` or `shipmaster-<name>`.
pub fn schema_is(schema: &str, name: &str) -> bool {
    SCHEMA_PREFIXES
        .iter()
        .any(|p| schema.strip_prefix(p) == Some(name))
}

/// The bare name of a document schema (`status` for `orq-status`).
fn base(schema: &str) -> &str {
    schema.split_once('-').map_or(schema, |(_, b)| b)
}

/// The `orq-error` (or `shipmaster-error`) v1 document on stdout (orq item 082): the refusal and its `text`, or `None`
/// when stdout is not one. Keys it does not know are ignored; `why` and `next` that are empty
/// (usage) read as absent.
pub fn parse_error_doc(stdout: &[u8]) -> Option<(Refusal, String)> {
    let v: Value = serde_json::from_slice(stdout).ok()?;
    if !schema_is(v.get("schema")?.as_str()?, "error") || v.get("version")?.as_u64()? != 1 {
        return None;
    }
    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let opt = |k: &str| s(k).filter(|x| !x.is_empty());
    let args = v
        .get("args")
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .filter_map(|(k, x)| x.as_str().map(|x| (k.clone(), x.to_string())))
                .collect()
        })
        .unwrap_or_default();
    let refusal = Refusal {
        what: s("what")?,
        why: opt("why"),
        next: opt("next"),
        code: s("code")
            .filter(|c| !c.is_empty())
            .unwrap_or_else(|| REFUSED.into()),
        by: s("by")
            .filter(|b| !b.is_empty())
            .map(|b| b.chars().take(MAX_BY).collect())
            .unwrap_or_else(|| "orq".into()),
        args,
    };
    Some((refusal, s("text").unwrap_or_default()))
}

/// The result of a call, as the front receives it (`kind` says which).
#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Outcome {
    Ok {
        doc: Value,
        ms: u64,
    },
    /// exit 1: orq's refusal. `text` is the whole refusal as orq printed it (orq-error's
    /// `text`, or stderr), or a piece of stdout when there was nothing else.
    Refused {
        refusal: Option<Refusal>,
        text: String,
    },
    /// exit 2: usage error (the app built the call wrong). `refusal` holds the usage document's
    /// parts when orq printed one (orq item 082).
    Usage {
        refusal: Option<Refusal>,
        text: String,
    },
    /// Any other exit, or death by signal (`exit` is null).
    Failed {
        exit: Option<i32>,
        stderr: String,
    },
    Timeout {
        after_ms: u64,
    },
    NotFound {
        detail: String,
    },
    SpawnFailed {
        detail: String,
    },
    BadJson {
        detail: String,
    },
    /// stdout or stderr passed `OUTPUT_CAP`.
    TooLarge {
        limit_bytes: u64,
    },
    /// orq exited, but a process outside its group (one that called `setsid`, say) still
    /// holds its output, and what arrived is not a whole document. `stuck` names the pipes.
    OutputHeld {
        exit: Option<i32>,
        stuck: Vec<&'static str>,
        after_ms: u64,
    },
    Busy,
    InvalidRequest {
        detail: String,
    },
    /// orq was started, but waiting for it failed: it may have run. Unlike `SpawnFailed`
    /// (orq never started).
    WaitFailed {
        detail: String,
    },
    /// An answer whose result is not known: orq may have written it (it writes before it
    /// prints). `reason` is the kind of what happened (`timeout`, `failed`, `bad_json`,
    /// `too_large`, `output_held`), or `mismatch` when its document does not match the request.
    Uncertain {
        reason: String,
        detail: String,
    },
}

impl Outcome {
    /// The `kind` the front reads (serde's tag), for an uncertain answer's reason.
    pub fn kind(&self) -> &'static str {
        match self {
            Outcome::Ok { .. } => "ok",
            Outcome::Refused { .. } => "refused",
            Outcome::Usage { .. } => "usage",
            Outcome::Failed { .. } => "failed",
            Outcome::Timeout { .. } => "timeout",
            Outcome::NotFound { .. } => "not_found",
            Outcome::SpawnFailed { .. } => "spawn_failed",
            Outcome::WaitFailed { .. } => "wait_failed",
            Outcome::BadJson { .. } => "bad_json",
            Outcome::TooLarge { .. } => "too_large",
            Outcome::OutputHeld { .. } => "output_held",
            Outcome::Busy => "busy",
            Outcome::InvalidRequest { .. } => "invalid_request",
            Outcome::Uncertain { .. } => "uncertain",
        }
    }
}

/// Most bytes read from each of stdout and stderr. The real report is ~340 KB; anything near
/// this is a broken orq, and reading on would only grow the app's memory.
pub const OUTPUT_CAP: usize = 32 * 1024 * 1024;

/// Expands `~/` and checks the path is absolute. With `unix_paths` (orq under WSL) the path is
/// a Linux path and must start with `/`, whatever the host system says is absolute.
pub fn checked_path(raw: &str, home: Option<&Path>, unix_paths: bool) -> Result<PathBuf, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("empty path".into());
    }
    if raw.contains('\0') {
        return Err("path holds a NUL character".into());
    }
    if unix_paths && raw.starts_with('~') {
        // The Windows home is not the Linux one, and no shell runs to expand it.
        return Err(format!(
            "under WSL, ~ is not expanded: give the Linux path from /, for example /home/<you>/{}",
            raw.trim_start_matches('~').trim_start_matches('/')
        ));
    }
    let p = if raw == "~" || raw.starts_with("~/") {
        let home = home.ok_or("no home folder to expand ~")?;
        if raw == "~" {
            home.to_path_buf()
        } else {
            home.join(&raw[2..])
        }
    } else {
        PathBuf::from(raw)
    };
    let absolute = if unix_paths {
        p.to_string_lossy().starts_with('/')
    } else {
        p.is_absolute()
    };
    if !absolute {
        return Err(format!("the path must be absolute: {raw}"));
    }
    Ok(p)
}

/// Builds orq's arguments: `[sub, path, "--json"]`. The path is absolute, so it never starts
/// with `-` and orq never reads it as a flag.
pub fn build_argv(sub: Sub, path: &Path) -> Result<Vec<String>, String> {
    let s = path
        .to_str()
        .ok_or_else(|| "path is not UTF-8".to_string())?;
    if s.starts_with('-') || !(path.is_absolute() || s.starts_with('/')) {
        return Err(format!("path refused: {s}"));
    }
    Ok(vec![sub.word().into(), s.into(), "--json".into()])
}

/// The choices `orq answer` takes: orq item 082's two, the verdicts on a reported test (item 146)
/// and a change asked for during the merge wait (item 147).
pub const CHOICES: [&str; 5] = ["retry", "hold", "test_wrong", "test_right", "change"];

/// `answer <queue> <id> <choice> --json`: the queue as [`build_argv`] checks a path, an id that
/// is not empty, has no control character and cannot read as a flag, and a choice of
/// [`CHOICES`]. orq's own checks come after (a listed id, a choice the entry takes).
pub fn build_answer_argv(queue: &Path, id: &str, choice: &str) -> Result<Vec<String>, String> {
    let mut argv = build_argv(Sub::Answer, queue)?;
    if id.is_empty() || id.starts_with('-') || id.chars().any(char::is_control) || id.len() > 512 {
        return Err(format!("answer id refused: {}", id.escape_debug()));
    }
    if !CHOICES.contains(&choice) {
        return Err(format!("answer choice refused: {}", choice.escape_debug()));
    }
    argv.truncate(2);
    argv.extend([id.to_string(), choice.to_string(), "--json".into()]);
    Ok(argv)
}

/// Most bytes of UTF-8 a note has (orq item 145).
pub const NOTE_BYTES: usize = 8192;

/// The text a person sends with an answer (orq item 145). It reaches orq by standard input and
/// nothing else: never an argument, a log line or an error. Its `Debug` says only the size.
#[derive(Clone, PartialEq, Eq)]
pub struct Note(String);

impl std::fmt::Debug for Note {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Note({} bytes)", self.0.len())
    }
}

impl Note {
    /// The text trimmed, if orq would take it: something left without its control characters,
    /// and at most [`NOTE_BYTES`]. The error never quotes it.
    pub fn new(text: &str) -> Result<Note, String> {
        let text = text.trim();
        if text.chars().all(|c| c.is_control() || c.is_whitespace()) {
            return Err("the note is empty".into());
        }
        if text.len() > NOTE_BYTES {
            return Err(format!(
                "the note has {} bytes, over {NOTE_BYTES}",
                text.len()
            ));
        }
        Ok(Note(text.to_string()))
    }
}

/// `answer <queue> <id> <choice> --note --json` (orq item 145), checked as [`build_answer_argv`];
/// a `hold` takes no note. The note itself is not here: it goes to [`run_with_note`].
pub fn build_note_argv(queue: &Path, id: &str, choice: &str) -> Result<Vec<String>, String> {
    if choice == "hold" {
        return Err("a hold takes no note".into());
    }
    let mut argv = build_answer_argv(queue, id, choice)?;
    argv.insert(4, "--note".into());
    Ok(argv)
}

/// Most events one `orq watch` page asks for (orq item 117's `WATCH_LIMIT_MAX`).
pub const WATCH_LIMIT_MAX: u32 = 1000;
/// Longest cursor the app passes back: orq's `next` is opaque (item 117 L8), today a `u64` in
/// decimal; this leaves room for another form.
const MAX_CURSOR: usize = 64;

/// orq's item id (shipmaster-cli `is_item_id`): 1 to 40 of `a`-`z`, `0`-`9` and `_`, not starting
/// with `_`.
pub fn is_item_id(id: &str) -> bool {
    (1..=40).contains(&id.len())
        && !id.starts_with('_')
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// `watch <queue> <project> <id> --json --after=<cursor> --limit=<n>` (orq item 117): the
/// queue as [`build_argv`] checks a path; a project name that is not empty, has no control
/// character and cannot read as a flag (the caller also checks it is one the last good
/// `orq status` named); an item id as orq checks it; a cursor of 1 to 64 letters, digits, `.`,
/// `_`, `:` or `-` that does not start with `-` (orq's `next`, passed back as given); a limit
/// of 1 to [`WATCH_LIMIT_MAX`].
pub fn build_watch_argv(
    queue: &Path,
    project: &str,
    item: &str,
    after: &str,
    limit: u32,
) -> Result<Vec<String>, String> {
    let mut argv = build_argv(Sub::Watch, queue)?;
    if project.is_empty()
        || project.starts_with('-')
        || project.chars().any(char::is_control)
        || project.len() > 512
    {
        return Err(format!("watch project refused: {}", project.escape_debug()));
    }
    if !is_item_id(item) {
        return Err(format!("watch item refused: {}", item.escape_debug()));
    }
    let cursor_ok = (1..=MAX_CURSOR).contains(&after.len())
        && !after.starts_with('-')
        && after
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'));
    if !cursor_ok {
        return Err(format!("watch cursor refused: {}", after.escape_debug()));
    }
    if !(1..=WATCH_LIMIT_MAX).contains(&limit) {
        return Err(format!("watch limit refused: {limit}"));
    }
    argv.truncate(2);
    argv.extend([
        project.to_string(),
        item.to_string(),
        "--json".into(),
        format!("--after={after}"),
        format!("--limit={limit}"),
    ]);
    Ok(argv)
}

/// Whether a call is one of the app's writes (`answer`, or `item new` but its probe), by its
/// arguments: those keep the agent-session marks.
pub fn is_write_argv(argv: &[String]) -> bool {
    match argv.first().map(String::as_str) {
        Some("answer") => true,
        Some("item") => argv.get(1).map(String::as_str) == Some("new") && argv.len() > 3,
        _ => false,
    }
}

/// shipmaster's slug (item 105, `is_item_slug`): 1 to 60 of `a`-`z` and `0`-`9`, in words joined
/// by one `-` (none at either end, never two in a row).
pub fn is_item_slug(slug: &str) -> bool {
    (1..=60).contains(&slug.len())
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && !slug.contains("--")
        && slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// `item new <project> <id> <slug> --json` (shipmaster item 105): the project's path as
/// [`build_argv`] checks a path (the caller also checks it is one the last good status named),
/// an item id and a slug as shipmaster checks them.
pub fn build_item_new_argv(project: &Path, item: &str, slug: &str) -> Result<Vec<String>, String> {
    let checked = build_argv(Sub::ItemNew, project)?;
    if !is_item_id(item) {
        return Err(format!("item new id refused: {}", item.escape_debug()));
    }
    if !is_item_slug(slug) {
        return Err(format!("item new slug refused: {}", slug.escape_debug()));
    }
    Ok(vec![
        "item".into(),
        "new".into(),
        checked[1].clone(),
        item.to_string(),
        slug.to_string(),
        "--json".into(),
    ])
}

/// The probe for `item new`: `item new --json` with no project, which shipmaster answers with
/// its usage line (exit 2) and writes nothing. A shipmaster with `item new` names it in that
/// line ([`names_item_new`]); one without answers with another command's usage line.
pub fn build_item_new_probe_argv() -> Vec<String> {
    vec!["item".into(), "new".into(), "--json".into()]
}

/// Whether a probe's outcome is the usage line of `item new` (a shipmaster with item 105).
pub fn names_item_new(out: &Outcome) -> bool {
    const LINE: &str = "item new <project> <id> <slug>";
    match out {
        Outcome::Usage { refusal, text } => {
            text.contains(LINE) || refusal.as_ref().is_some_and(|r| r.what.contains(LINE))
        }
        _ => false,
    }
}

/// `item check <project> <id> --json` (shipmaster items 103 and 104): the project's path as
/// [`build_argv`] checks a path (the caller also checks it is one the last good status named),
/// and an item id as shipmaster checks it.
pub fn build_item_check_argv(project: &Path, item: &str) -> Result<Vec<String>, String> {
    let checked = build_argv(Sub::ItemCheck, project)?;
    if !is_item_id(item) {
        return Err(format!("item check id refused: {}", item.escape_debug()));
    }
    Ok(vec![
        "item".into(),
        "check".into(),
        checked[1].clone(),
        item.to_string(),
        "--json".into(),
    ])
}

/// Checks the document: JSON, the expected `schema` and `version` 1. Unknown keys are ignored.
pub fn check_doc(sub: Sub, stdout: &[u8]) -> Result<Value, String> {
    let v: Value = serde_json::from_slice(stdout).map_err(|e| format!("unreadable JSON: {e}"))?;
    let schema = v.get("schema").and_then(Value::as_str);
    if !schema.is_some_and(|s| schema_is(s, base(sub.schema()))) {
        return Err(format!(
            "schema {:?}, expected {:?} or \"shipmaster-{}\"",
            schema.unwrap_or("(none)"),
            sub.schema(),
            base(sub.schema())
        ));
    }
    match v.get("version").and_then(Value::as_u64) {
        Some(1) => Ok(v),
        other => Err(format!(
            "version {other:?} of {}; this app reads version 1 only",
            sub.schema()
        )),
    }
}

/// Most characters of stdout kept as a refusal's text when orq printed nothing else.
const STDOUT_SNIPPET: usize = 2000;

/// A refusal's or usage error's text: stderr, else a piece of stdout, so the card is never
/// blank.
fn fallback_text(stdout: &[u8], err: String) -> String {
    if !err.trim().is_empty() {
        return err;
    }
    String::from_utf8_lossy(stdout)
        .chars()
        .take(STDOUT_SNIPPET)
        .collect()
}

/// Classifies how the process ended.
pub fn classify(sub: Sub, exit: Option<i32>, stdout: &[u8], stderr: &[u8], ms: u64) -> Outcome {
    let err = String::from_utf8_lossy(stderr).into_owned();
    match exit {
        Some(0) => match check_doc(sub, stdout) {
            Ok(doc) => Outcome::Ok { doc, ms },
            Err(detail) => Outcome::BadJson { detail },
        },
        // orq 082 and later: the refusal is a document on stdout, stderr empty. Before: three
        // lines on stderr. Both are read.
        Some(1) => match parse_error_doc(stdout) {
            Some((refusal, text)) => Outcome::Refused {
                refusal: Some(refusal),
                text,
            },
            // orq 082 and later always print an orq-error document with exit 1 under --json
            // (item 082's frozen interface). For the write, an exit 1 without one is outside
            // that contract: orq may have written, so it is not a refusal.
            None if sub.writes() => Outcome::Uncertain {
                reason: "refused_without_document".into(),
                detail: fallback_text(stdout, err),
            },
            None => Outcome::Refused {
                refusal: parse_refusal(&err),
                text: fallback_text(stdout, err),
            },
        },
        Some(2) => match parse_error_doc(stdout) {
            Some((refusal, text)) => Outcome::Usage {
                refusal: Some(refusal),
                text,
            },
            None if sub.writes() => Outcome::Uncertain {
                reason: "refused_without_document".into(),
                detail: fallback_text(stdout, err),
            },
            None => Outcome::Usage {
                refusal: None,
                text: fallback_text(stdout, err),
            },
        },
        other => Outcome::Failed {
            exit: other,
            stderr: err,
        },
    }
}

/// What a reader has gathered so far. The reader thread appends to it and marks the end, so
/// the caller can take what arrived at any moment, even when the pipe never closes.
#[derive(Default)]
struct Stream {
    buf: Vec<u8>,
    over: bool,
    eof: bool,
    /// The caller stopped waiting for this reader; it ends when the pipe closes.
    abandoned: bool,
}

type Shared = Arc<Mutex<Stream>>;

fn lock(s: &Shared) -> std::sync::MutexGuard<'_, Stream> {
    s.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Reader threads still blocked on a pipe that something outside orq's group holds open.
static ABANDONED: AtomicUsize = AtomicUsize::new(0);
/// Past this many held output streams (two per call at most), calls are refused until those
/// pipes close: each costs a thread.
const MAX_ABANDONED: usize = 16;

/// Reads into a shared [`Stream`], keeping at most `cap` bytes and draining the rest so the
/// child never blocks on a full pipe.
fn reader<R: Read + Send + 'static>(mut r: R, cap: usize) -> Shared {
    let shared: Shared = Arc::default();
    let mine = Arc::clone(&shared);
    thread::spawn(move || {
        let mut chunk = [0u8; 64 * 1024];
        loop {
            match r.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut s = lock(&mine);
                    let room = cap.saturating_sub(s.buf.len());
                    if n > room {
                        s.over = true;
                    }
                    let keep = n.min(room);
                    s.buf.extend_from_slice(&chunk[..keep]);
                }
            }
        }
        let mut s = lock(&mine);
        s.eof = true;
        if s.abandoned {
            ABANDONED.fetch_sub(1, Ordering::SeqCst);
        }
    });
    shared
}

/// Waits until both streams ended or `until` passes; true when both ended.
fn wait_eof(a: &Shared, b: &Shared, until: Instant) -> bool {
    loop {
        if lock(a).eof && lock(b).eof {
            return true;
        }
        if Instant::now() >= until {
            return false;
        }
        thread::sleep(Duration::from_millis(10));
    }
}

/// The two readers of one call. Dropped on every return of [`run`]: a reader that has not
/// ended then is abandoned and counted until its pipe closes, whatever the outcome.
struct Readers {
    out: Shared,
    err: Shared,
}

impl Readers {
    /// How many of the two have not ended (what dropping this abandons).
    fn open(&self) -> usize {
        usize::from(!lock(&self.out).eof) + usize::from(!lock(&self.err).eof)
    }
}

impl Drop for Readers {
    fn drop(&mut self) {
        abandon(&self.out);
        abandon(&self.err);
    }
}

/// Stops waiting for a reader that has not ended; it is counted until its pipe closes.
fn abandon(s: &Shared) {
    let mut s = lock(s);
    if !s.eof && !s.abandoned {
        s.abandoned = true;
        ABANDONED.fetch_add(1, Ordering::SeqCst);
    }
}

/// How long the readers get after orq exits before the app stops what orq left running.
const AFTER_EXIT_GRACE: Duration = Duration::from_millis(1000);
/// How long the readers get after that stop.
const AFTER_STOP_GRACE: Duration = Duration::from_millis(1000);
/// How often the app looks whether orq exited.
const POLL: Duration = Duration::from_millis(15);

/// The variables that mark an agent session (orq item 125): the current name and the older one.
pub const SESSION_MARKERS: [&str; 2] = ["SHIPMASTER_SESSION", "ORQ_SESSION"];

/// Whether an environment is an agent session's: either marker is set, even empty.
pub fn in_agent_session(get: impl Fn(&str) -> Option<OsString>) -> bool {
    SESSION_MARKERS.iter().any(|name| get(name).is_some())
}

/// The command the app starts, before spawning: the launcher, orq's arguments, the child's
/// PATH, no stdin, piped output, and, for a read, none of [`SESSION_MARKERS`]. Its own process group (or job) comes
/// with [`platform::Group::spawn`].
pub fn command(
    launcher: &Launcher,
    argv: &[String],
    child_path: &OsStr,
    deadline: Duration,
) -> Command {
    let mut cmd = Command::new(launcher.program());
    cmd.args(launcher.prefix(deadline))
        .args(argv)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PATH", child_path);
    // A read the app starts is never an agent session's. The writes keep the marks: the app
    // refuses an answer or an item new inside a session first (commands), and orq refuses too.
    if !is_write_argv(argv) {
        for name in SESSION_MARKERS {
            cmd.env_remove(name);
        }
    }
    if launcher.wants_unix_paths() {
        // wsl.exe prints its own errors in UTF-16 unless told otherwise.
        cmd.env("WSL_UTF8", "1");
    }
    cmd
}

/// Under WSL with no path given: asks the distribution which back end its PATH has
/// ([`config::WSL_LOOKUP`]), in its own group, within [`config::WSL_LOOKUP_SECS`]. Run only from
/// a read's thread, never from `app_info` (the main thread): the first `wsl.exe` can take seconds.
pub fn wsl_lookup(wsl: &Path, path: &str) -> Result<String, String> {
    let mut cmd = Command::new(wsl);
    cmd.args(config::wsl_lookup_args(path))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("WSL_UTF8", "1");
    let mut group =
        platform::Group::spawn(&mut cmd).map_err(|e| format!("{}: {e}", wsl.display()))?;
    let end = Instant::now() + Duration::from_secs(config::WSL_LOOKUP_SECS);
    loop {
        match group.exited() {
            Ok(true) => break,
            Ok(false) if Instant::now() >= end => {
                group.stop();
                let _ = group.reap();
                return Err(format!(
                    "the lookup of shipmaster or orq inside WSL took over {} s",
                    config::WSL_LOOKUP_SECS
                ));
            }
            Ok(false) => thread::sleep(POLL),
            Err(e) => {
                group.stop();
                let _ = group.reap();
                return Err(format!("waiting for the lookup inside WSL failed: {e}"));
            }
        }
    }
    let mut out = Vec::new();
    if let Some(mut s) = group.child().stdout.take() {
        let _ = s.by_ref().take(4096).read_to_end(&mut out);
    }
    let _ = group.reap();
    config::parse_wsl_lookup(&out, path)
}

/// Runs orq, reading stdout and stderr at once (the report is over 300 KB: without this the
/// child blocks on a full pipe), with a cap on each.
///
/// At the deadline the whole group stops, so git, gh and shipcraft started by orq stop too.
/// After orq exits, a process it left behind may still hold a pipe (an ssh ControlPersist
/// master, say): the readers get a short grace, then the group is stopped, the leader still
/// unreaped so its pgid is not reused. A process that left the group can hold a pipe even
/// then: the call takes what arrived, which is a whole document or `output_held`, and leaves
/// that reader behind. The call never waits past its deadline plus the stop.
pub fn run(
    launcher: &Launcher,
    sub: Sub,
    argv: &[String],
    child_path: &OsStr,
    deadline: Duration,
    cap: usize,
) -> Outcome {
    run_counted(launcher, sub, argv, child_path, deadline, cap, None).0
}

/// [`run`] with a note on orq's standard input, which is then closed. Without one, standard
/// input is null, as in [`run`].
pub fn run_with_note(
    launcher: &Launcher,
    sub: Sub,
    argv: &[String],
    child_path: &OsStr,
    deadline: Duration,
    cap: usize,
    note: Option<&Note>,
) -> Outcome {
    run_counted(launcher, sub, argv, child_path, deadline, cap, note).0
}

/// [`run`], and how many of this call's output streams were left held open (0, 1 or 2).
fn run_counted(
    launcher: &Launcher,
    sub: Sub,
    argv: &[String],
    child_path: &OsStr,
    deadline: Duration,
    cap: usize,
    note: Option<&Note>,
) -> (Outcome, usize) {
    let held = ABANDONED.load(Ordering::SeqCst);
    if held >= MAX_ABANDONED {
        let detail = format!(
            "{held} output streams of earlier calls are still held open by processes orq left outside its group; stop them and try again"
        );
        return (Outcome::SpawnFailed { detail }, 0);
    }
    let started = Instant::now();
    let mut cmd = command(launcher, argv, child_path, deadline);
    if note.is_some() {
        cmd.stdin(Stdio::piped());
    }
    let mut group = match platform::Group::spawn(&mut cmd) {
        Ok(g) => g,
        Err(e) => {
            let detail = format!("{}: {e}", launcher.describe());
            return (Outcome::SpawnFailed { detail }, 0);
        }
    };
    let (Some(stdout), Some(stderr)) = (group.child().stdout.take(), group.child().stderr.take())
    else {
        group.stop();
        let _ = group.reap();
        let detail = "orq started without its output pipes".into();
        return (Outcome::SpawnFailed { detail }, 0);
    };
    if let (Some(Note(text)), Some(mut stdin)) = (note.cloned(), group.child().stdin.take()) {
        // Its own thread: a pipe can hold less than a note (4 KB on Windows), and an orq that
        // does not read must not hold the call. A failed write is judged by orq's exit.
        thread::spawn(move || {
            let _ = stdin.write_all(text.as_bytes());
        });
    }
    let readers = Readers {
        out: reader(stdout, cap),
        err: reader(stderr, cap),
    };
    let (out, err) = (&readers.out, &readers.err);
    let end = started + deadline;
    let timed_out = loop {
        match group.exited() {
            Ok(true) => break false,
            Ok(false) if Instant::now() >= end => break true,
            Ok(false) => thread::sleep(POLL),
            Err(e) => {
                group.stop();
                let _ = group.reap();
                wait_eof(out, err, Instant::now() + AFTER_STOP_GRACE);
                // orq was started: it may have run, so this is not "never started".
                let detail = format!("waiting for orq failed: {e}");
                return (Outcome::WaitFailed { detail }, readers.open());
            }
        }
    };
    if timed_out {
        group.stop();
        let _ = group.reap();
        wait_eof(out, err, Instant::now() + AFTER_STOP_GRACE);
        let after_ms = started.elapsed().as_millis() as u64;
        return (Outcome::Timeout { after_ms }, readers.open());
    }
    // orq exited and is not reaped yet: its group can still be signalled safely.
    let first_wait = (Instant::now() + AFTER_EXIT_GRACE).min(end.max(Instant::now()));
    let mut ended = wait_eof(out, err, first_wait);
    if !ended {
        group.stop();
        ended = wait_eof(out, err, Instant::now() + AFTER_STOP_GRACE);
    }
    let code = group.reap().and_then(|s| s.code());
    let ms = started.elapsed().as_millis() as u64;
    let (o, e) = (lock(out), lock(err));
    if o.over || e.over {
        drop((o, e));
        let limit_bytes = cap as u64;
        return (Outcome::TooLarge { limit_bytes }, readers.open());
    }
    let mut outcome = classify(sub, code, &o.buf, &e.buf, ms);
    // Only a held stdout needs to know whether a whole orq-error document already arrived.
    let whole_doc = !o.eof && parse_error_doc(&o.buf).is_some();
    let stuck: Vec<&'static str> = [("stdout", o.eof), ("stderr", e.eof)]
        .into_iter()
        .filter(|(_, eof)| !eof)
        .map(|(n, _)| n)
        .collect();
    drop((o, e));
    // Under WSL the Linux `timeout` (see Launcher::prefix) ends orq first: 124 after its
    // SIGTERM, 137 after its SIGKILL. That is the deadline, not a failure.
    if launcher.wants_unix_paths()
        && matches!(
            outcome,
            Outcome::Failed {
                exit: Some(124 | 137),
                ..
            }
        )
    {
        outcome = Outcome::Timeout { after_ms: ms };
    }
    if ended {
        return (outcome, 0);
    }
    crate::applog::line(&format!(
        "orq {} exited, but {} stayed open (a process outside its group holds it)",
        sub.word(),
        stuck.join(" and ")
    ));
    // stdout complete, or a whole document already in it (a result, a refusal or a usage
    // document): what arrived is the answer.
    let whole = match &outcome {
        Outcome::Ok { .. } => true,
        Outcome::Refused { refusal, .. } | Outcome::Usage { refusal, .. } => {
            refusal.is_some() && whole_doc
        }
        _ => false,
    };
    let open = readers.open();
    if !stuck.contains(&"stdout") || whole {
        return (outcome, open);
    }
    let held = Outcome::OutputHeld {
        exit: code,
        stuck,
        after_ms: ms,
    };
    (held, open)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An absolute path on this system: `/x` on Unix, `C:\\x` on Windows (the CI runs both).
    fn abs(p: &str) -> String {
        if cfg!(windows) {
            format!("C:{}", p.replace('/', "\\"))
        } else {
            p.to_string()
        }
    }

    const FIX: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures");

    fn fixture(name: &str) -> String {
        std::fs::read_to_string(format!("{FIX}/{name}")).unwrap()
    }

    #[test]
    fn only_three_subcommands_parse() {
        assert_eq!(Sub::parse("status"), Some(Sub::Status));
        assert_eq!(Sub::parse("pending"), Some(Sub::Pending));
        assert_eq!(Sub::parse("report"), Some(Sub::Report));
        for bad in [
            "run",
            "queue",
            "answer",
            "shipcraft",
            "status --json",
            "",
            "STATUS",
        ] {
            assert_eq!(Sub::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn item_check_reads_the_real_documents_and_0_51_0_answers_with_its_usage() {
        assert_eq!(Sub::parse("item"), None);
        assert_eq!(Sub::parse("item check"), None);
        assert_eq!(Sub::ItemCheck.schema(), "shipmaster-item-check");
        let dir = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../fixtures/shipmaster-103-104/item-check"
        );
        let mut seen = 0;
        for f in std::fs::read_dir(dir).unwrap() {
            let path = f.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            let doc = std::fs::read(&path).unwrap();
            let refusal = [
                "project_not_found",
                "item_file_missing",
                "item_file_ambiguous",
            ]
            .iter()
            .find(|c| name == format!("{c}.json"));
            match (refusal, name.as_str()) {
                (Some(code), _) => match classify(Sub::ItemCheck, Some(1), &doc, b"", 1) {
                    Outcome::Refused {
                        refusal: Some(r), ..
                    } => {
                        assert_eq!(r.code, *code);
                        assert!(r.args.contains_key("path"), "{name}");
                    }
                    o => panic!("{name}: {o:?}"),
                },
                (None, "usage.json") => assert!(matches!(
                    classify(Sub::ItemCheck, Some(2), &doc, b"", 1),
                    Outcome::Usage {
                        refusal: Some(_),
                        ..
                    }
                )),
                (None, _) => {
                    assert!(
                        matches!(
                            classify(Sub::ItemCheck, Some(0), &doc, b"", 1),
                            Outcome::Ok { .. }
                        ),
                        "{name}"
                    );
                    assert!(matches!(
                        classify(Sub::Status, Some(0), &doc, b"", 1),
                        Outcome::BadJson { .. }
                    ));
                }
            }
            seen += 1;
        }
        assert_eq!(seen, 15);
        let usage = fixture("shipmaster-103-104/item-check-usage-0.51.0.stderr.txt");
        assert!(matches!(
            classify(Sub::ItemCheck, Some(2), b"", usage.as_bytes(), 1),
            Outcome::Usage { refusal: None, .. }
        ));
    }

    #[test]
    fn item_new_reads_the_real_documents_and_the_probe_tells_main_from_0_51_0() {
        assert_eq!(Sub::ItemNew.schema(), "shipmaster-item-new");
        assert!(Sub::ItemNew.writes() && Sub::Answer.writes() && !Sub::ItemCheck.writes());
        let fx = |n: &str| fixture(&format!("shipmaster-105/{n}"));
        assert!(matches!(
            classify(Sub::ItemNew, Some(0), fx("new-ok.json").as_bytes(), b"", 1),
            Outcome::Ok { .. }
        ));
        for (name, code) in [
            ("session", "item_in_agent_session"),
            ("not-found", "project_not_found"),
            ("taken-one", "item_id_taken"),
            ("taken-many", "item_id_taken"),
            ("write-failed", "item_write_failed"),
            ("not-inside", "item_write_failed"),
        ] {
            match classify(
                Sub::ItemNew,
                Some(1),
                fx(&format!("{name}.json")).as_bytes(),
                b"",
                1,
            ) {
                Outcome::Refused {
                    refusal: Some(r), ..
                } => assert_eq!(r.code, code, "{name}"),
                o => panic!("{name}: {o:?}"),
            }
        }
        for name in ["bad-slug", "bad-id"] {
            assert!(matches!(
                classify(
                    Sub::ItemNew,
                    Some(2),
                    fx(&format!("{name}.json")).as_bytes(),
                    b"",
                    1
                ),
                Outcome::Usage {
                    refusal: Some(_),
                    ..
                }
            ));
        }
        // An exit 1 with no document may have written: uncertain, never a refusal.
        assert!(matches!(
            classify(Sub::ItemNew, Some(1), b"", b"boom", 1),
            Outcome::Uncertain { .. }
        ));
        let main = classify(
            Sub::ItemNew,
            Some(2),
            fx("probe-main.json").as_bytes(),
            b"",
            1,
        );
        assert!(names_item_new(&main), "{main:?}");
        let old = classify(
            Sub::ItemNew,
            Some(2),
            b"",
            fx("probe-0.51.0.stderr.txt").as_bytes(),
            1,
        );
        assert!(!names_item_new(&old), "{old:?}");
        let check = fixture("shipmaster-103-104/item-check-usage-0.51.0.stderr.txt");
        assert!(!names_item_new(&classify(
            Sub::ItemNew,
            Some(2),
            b"",
            check.as_bytes(),
            1
        )));
        assert!(!names_item_new(&Outcome::Busy));
    }

    #[test]
    fn item_new_argv_checks_the_id_and_the_slug_and_keeps_the_session_marks() {
        let p = if cfg!(windows) {
            "C:\\x\\loja"
        } else {
            "/x/loja"
        };
        let argv = build_item_new_argv(Path::new(p), "160", "a-person-starts-a-card").unwrap();
        assert_eq!(
            argv,
            ["item", "new", p, "160", "a-person-starts-a-card", "--json"]
        );
        assert!(build_item_new_argv(Path::new("loja"), "160", "a").is_err());
        for slug in [
            "",
            "-a",
            "a-",
            "a--b",
            "A",
            "a b",
            "á",
            "a_b",
            &"a".repeat(61),
        ] {
            assert!(
                build_item_new_argv(Path::new(p), "160", slug).is_err(),
                "{slug}"
            );
        }
        assert!(is_item_slug(&"a".repeat(60)) && is_item_slug("a-1-b2"));
        for id in ["", "-1", "A", "_1"] {
            assert!(build_item_new_argv(Path::new(p), id, "a").is_err(), "{id}");
        }
        assert!(is_write_argv(&argv));
        assert!(!is_write_argv(&build_item_new_probe_argv()));
        assert!(!is_write_argv(
            &build_item_check_argv(Path::new(p), "160").unwrap()
        ));
        assert!(is_write_argv(
            &build_answer_argv(Path::new(p), "a1", "retry").unwrap()
        ));
    }

    #[test]
    fn item_check_argv_takes_an_absolute_path_and_an_item_id() {
        let p = if cfg!(windows) {
            "C:\\x\\loja"
        } else {
            "/x/loja"
        };
        assert_eq!(
            build_item_check_argv(Path::new(p), "201").unwrap(),
            ["item", "check", p, "201", "--json"]
        );
        assert!(build_item_check_argv(Path::new("loja"), "201").is_err());
        for id in ["", "-1", "A", "_1", "1/2", &"1".repeat(41)] {
            assert!(build_item_check_argv(Path::new(p), id).is_err(), "{id}");
        }
    }

    #[test]
    fn watch_is_not_a_read_by_name_and_reads_orq_watch_v1() {
        assert_eq!(Sub::parse("watch"), None);
        assert_eq!(Sub::Watch.schema(), "orq-watch");
        // orq item 117's five states, as the app's fixtures hold them.
        for state in ["live", "finished", "dead", "no-run", "paged"] {
            let doc = fixture(&format!("orq-watch/orq-watch-{state}.json"));
            assert!(
                matches!(
                    classify(Sub::Watch, Some(0), doc.as_bytes(), b"", 1),
                    Outcome::Ok { .. }
                ),
                "{state}"
            );
            assert!(
                matches!(
                    classify(Sub::Status, Some(0), doc.as_bytes(), b"", 1),
                    Outcome::BadJson { .. }
                ),
                "{state}"
            );
        }
        // orq 0.44.0 has no `watch`: its usage line, exit 2, even under --json.
        let usage = fixture("orq-watch/usage-0.44.0.stderr.txt");
        assert!(matches!(
            classify(Sub::Watch, Some(2), b"", usage.as_bytes(), 1),
            Outcome::Usage { refusal: None, .. }
        ));
    }

    #[test]
    fn watch_argv_passes_the_cursor_back_as_given_and_refuses_what_orq_would() {
        let a = build_watch_argv(Path::new("/q.toml"), "orq", "117", "0", 25).unwrap();
        assert_eq!(
            a,
            [
                "watch",
                "/q.toml",
                "orq",
                "117",
                "--json",
                "--after=0",
                "--limit=25"
            ]
        );
        let a = build_watch_argv(Path::new("/q.toml"), "my proj", "a_1", "v2:18.x", 1000).unwrap();
        assert_eq!(a[2], "my proj");
        assert_eq!(a[5], "--after=v2:18.x");
        for (project, item, after, limit) in [
            ("", "117", "0", 25),
            ("-x", "117", "0", 25),
            ("a\nb", "117", "0", 25),
            ("orq", "", "0", 25),
            ("orq", "_1", "0", 25),
            ("orq", "A1", "0", 25),
            ("orq", "1/2", "0", 25),
            ("orq", &"1".repeat(41), "0", 25),
            ("orq", "117", "", 25),
            ("orq", "117", "-5", 25),
            ("orq", "117", "a b", 25),
            ("orq", "117", &"9".repeat(65), 25),
            ("orq", "117", "0", 0),
            ("orq", "117", "0", 1001),
        ] {
            assert!(
                build_watch_argv(Path::new("/q.toml"), project, item, after, limit).is_err(),
                "{project:?} {item:?} {after:?} {limit}"
            );
        }
        assert!(build_watch_argv(Path::new("q.toml"), "orq", "117", "0", 25).is_err());
    }

    #[test]
    fn a_note_is_counted_in_bytes_trimmed_and_never_quoted() {
        assert!(Note::new(&"a".repeat(NOTE_BYTES)).is_ok());
        assert!(Note::new(&format!(" {}\n", "é".repeat(NOTE_BYTES / 2))).is_ok());
        let over = Note::new(&"é".repeat(NOTE_BYTES / 2 + 1)).unwrap_err();
        assert_eq!(over, "the note has 8194 bytes, over 8192");
        for empty in ["", " \n\t ", "\u{7}\u{0}", "\u{2028}"] {
            assert_eq!(Note::new(empty).unwrap_err(), "the note is empty");
        }
        let shown = format!("{:?}", Note::new("secret").unwrap());
        assert_eq!(shown, "Note(6 bytes)");
        assert!(build_note_argv(Path::new("/q.toml"), "-x", "retry").is_err());
    }

    #[test]
    fn argv_is_sub_path_json() {
        let a = build_argv(Sub::Report, Path::new("/x/y")).unwrap();
        assert_eq!(a, ["report", "/x/y", "--json"]);
        assert!(build_argv(Sub::Status, Path::new("relative/q.toml")).is_err());
        assert!(build_argv(Sub::Status, Path::new("-x")).is_err());
    }

    #[test]
    fn checked_path_expands_home_and_refuses_relative_and_flags() {
        let home_s = abs("/Users/v");
        let home = Path::new(&home_s);
        assert_eq!(
            checked_path("~/queues/queue.toml", Some(home), false).unwrap(),
            PathBuf::from(abs("/Users/v/queues/queue.toml"))
        );
        for unix in [false, true] {
            assert!(checked_path("--json", Some(home), unix).is_err());
            assert!(checked_path("-x", Some(home), unix).is_err());
            assert!(checked_path("queues/q.toml", Some(home), unix).is_err());
            assert!(checked_path("", Some(home), unix).is_err());
            assert!(checked_path("/a\0b", Some(home), unix).is_err());
        }
        assert!(checked_path("~/q", None, false).is_err());
        // Under WSL a Linux path is absolute even on a host that would not say so.
        assert!(checked_path("/home/v/q.toml", None, true).is_ok());
    }

    #[test]
    fn refusal_fixtures_parse_into_three_parts() {
        let r = parse_refusal(&fixture("refusal-status.stderr.txt")).unwrap();
        assert_eq!(r.what, "queue file /nonexistent/q.toml cannot be read");
        assert_eq!(r.why.as_deref(), Some("/nonexistent/q.toml does not exist"));
        assert_eq!(
            r.next.as_deref(),
            Some("give orq the path of a queue file it can read")
        );
        let r = parse_refusal(&fixture("refusal-report.stderr.txt")).unwrap();
        assert_eq!(r.what, "git rev-parse failed");
        assert!(r
            .next
            .unwrap()
            .starts_with("give orq report the top folder"));
    }

    fn error_fixture(name: &str) -> String {
        fixture(&format!("orq-error/{name}.json"))
    }

    /// orq item 082: under `--json` a refusal is an `orq-error` document on stdout, stderr empty.
    #[test]
    fn a_refusal_document_on_stdout_is_read_with_its_code_and_args() {
        match classify(
            Sub::Report,
            Some(1),
            error_fixture("report-item-unknown").as_bytes(),
            b"",
            1,
        ) {
            Outcome::Refused {
                refusal: Some(r),
                text: stderr,
            } => {
                assert_eq!(r.code, "report_item_unknown");
                assert_eq!(r.by, "orq");
                assert!(r.what.starts_with("item 17 has no attempt"));
                assert_eq!(
                    r.why.as_deref(),
                    Some("the journal holds items 901 and 902")
                );
                assert_eq!(r.args.get("item").map(String::as_str), Some("17"));
                assert!(r.args.contains_key("journal"));
                assert!(
                    stderr.starts_with("orq refused: item 17"),
                    "the text: {stderr}"
                );
            }
            o => panic!("{o:?}"),
        }
        // A tool's refusal passed on keeps who refused; a code from a later item is kept as
        // it is (the front reads it as refused), and an unknown key is ignored.
        let r = match classify(
            Sub::Report,
            Some(1),
            error_fixture("report-refused-by-shipcraft").as_bytes(),
            b"",
            1,
        ) {
            Outcome::Refused {
                refusal: Some(r), ..
            } => r,
            o => panic!("{o:?}"),
        };
        assert_eq!((r.code.as_str(), r.by.as_str()), ("refused", "shipcraft"));
        let r = match classify(
            Sub::Status,
            Some(1),
            error_fixture("status-future-code").as_bytes(),
            b"",
            1,
        ) {
            Outcome::Refused {
                refusal: Some(r), ..
            } => r,
            o => panic!("{o:?}"),
        };
        assert_eq!(r.code, "code_from_a_later_item");
        assert_eq!(r.args.len(), 2);
    }

    /// One outcome of each kind, serialized as the front receives it, is fixtures/outcomes.json:
    /// tests/outcomes.test.js checks the front's types (OUTCOME_KEYS) against it. Run with
    /// ORQ_DESKTOP_WRITE_FIXTURES=1 to write it after changing `Outcome`.
    #[test]
    fn every_outcome_kind_matches_the_front_fixture() {
        let (refusal, _) =
            parse_error_doc(error_fixture("status-queue-file-missing").as_bytes()).unwrap();
        let all = vec![
            Outcome::Ok {
                doc: serde_json::json!({"schema": "orq-pending", "version": 1}),
                ms: 12,
            },
            Outcome::Refused {
                refusal: Some(refusal.clone()),
                text: "orq refused: …".into(),
            },
            Outcome::Usage {
                refusal: Some(refusal),
                text: "orq: usage: …".into(),
            },
            Outcome::Failed {
                exit: Some(101),
                stderr: "panic".into(),
            },
            Outcome::Timeout { after_ms: 20000 },
            Outcome::NotFound { detail: "d".into() },
            Outcome::SpawnFailed { detail: "d".into() },
            Outcome::BadJson { detail: "d".into() },
            Outcome::TooLarge { limit_bytes: 1 },
            Outcome::OutputHeld {
                exit: Some(0),
                stuck: vec!["stdout"],
                after_ms: 1,
            },
            Outcome::Busy,
            Outcome::InvalidRequest { detail: "d".into() },
            Outcome::WaitFailed { detail: "d".into() },
            Outcome::Uncertain {
                reason: "timeout".into(),
                detail: "d".into(),
            },
        ];
        let got = serde_json::to_string_pretty(&all).unwrap() + "\n";
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/outcomes.json");
        if std::env::var_os("ORQ_DESKTOP_WRITE_FIXTURES").is_some() {
            std::fs::write(&path, &got).unwrap();
        }
        let want = std::fs::read_to_string(&path).unwrap_or_default();
        assert_eq!(
            got, want,
            "fixtures/outcomes.json is stale: run with ORQ_DESKTOP_WRITE_FIXTURES=1"
        );
    }

    /// The documents the real orq (main with item 082) printed for `orq answer --json`:
    /// fixtures/answer/, from a throwaway queue (scripts/make-answer-queue.sh).
    /// For the write, an exit 1 or 2 without orq's document is outside item 082's contract:
    /// uncertain, not a refusal. For a read it stays a refusal (an orq before 082).
    #[test]
    fn an_answer_exit_without_a_document_is_uncertain_a_read_stays_refused() {
        for code in [1, 2] {
            match classify(
                Sub::Answer,
                Some(code),
                b"",
                b"orq refused: x\nWhy: y\nNext: z\n",
                1,
            ) {
                Outcome::Uncertain { reason, .. } => assert_eq!(reason, "refused_without_document"),
                o => panic!("{code}: {o:?}"),
            }
        }
        assert!(matches!(
            classify(
                Sub::Status,
                Some(1),
                b"",
                b"orq refused: x\nWhy: y\nNext: z\n",
                1
            ),
            Outcome::Refused {
                refusal: Some(_),
                ..
            }
        ));
    }

    #[test]
    fn real_answer_documents_read_as_ok_refused_and_usage() {
        let fx = |n: &str| fixture(&format!("answer/{n}.json"));
        assert!(matches!(
            classify(Sub::Answer, Some(0), fx("answer-hold").as_bytes(), b"", 1),
            Outcome::Ok { .. }
        ));
        assert!(matches!(
            classify(Sub::Answer, Some(0), fx("answer-retry").as_bytes(), b"", 1),
            Outcome::Ok { .. }
        ));
        // A pending document is not an answer.
        assert!(matches!(
            classify(
                Sub::Answer,
                Some(0),
                fx("pending-before").as_bytes(),
                b"",
                1
            ),
            Outcome::BadJson { .. }
        ));
        for (name, code) in [
            ("answer-unknown-id", "answer_id_unknown"),
            ("answer-unusable", "answers_unusable"),
        ] {
            match classify(Sub::Answer, Some(1), fx(name).as_bytes(), b"", 1) {
                Outcome::Refused {
                    refusal: Some(r), ..
                } => assert_eq!(r.code, code),
                o => panic!("{name}: {o:?}"),
            }
        }
        assert!(matches!(
            classify(Sub::Answer, Some(2), fx("answer-usage").as_bytes(), b"", 1),
            Outcome::Usage {
                refusal: Some(_),
                ..
            }
        ));
        assert_eq!(
            build_answer_argv(Path::new("/q.toml"), "p1/901/refused/red-1", "retry").unwrap(),
            [
                "answer",
                "/q.toml",
                "p1/901/refused/red-1",
                "retry",
                "--json"
            ]
        );
    }

    /// stdout that is not an orq-error document and an empty stderr: the card still has text.
    #[test]
    fn a_refusal_with_nothing_readable_keeps_a_piece_of_stdout() {
        let junk = "x".repeat(5000);
        match classify(Sub::Status, Some(1), junk.as_bytes(), b"", 1) {
            Outcome::Refused {
                refusal: None,
                text,
            } => assert_eq!(text.len(), STDOUT_SNIPPET),
            o => panic!("{o:?}"),
        }
        let long_by = format!("{} refused: x\nWhy: y\nNext: z\n", "b".repeat(100));
        assert!(
            parse_refusal(&long_by).is_none(),
            "a 100-character tool name is not a `by`"
        );
        let mut doc: Value =
            serde_json::from_str(&error_fixture("report-refused-by-shipcraft")).unwrap();
        doc["by"] = Value::String("b".repeat(100));
        let (r, _) = parse_error_doc(doc.to_string().as_bytes()).unwrap();
        assert_eq!(r.by.chars().count(), MAX_BY);
    }

    #[test]
    fn the_usage_document_on_stdout_is_a_usage_outcome_with_its_line() {
        match classify(
            Sub::Status,
            Some(2),
            error_fixture("status-usage").as_bytes(),
            b"",
            1,
        ) {
            Outcome::Usage { refusal, text } => {
                assert_eq!(text, "orq: usage: orq status <file> [--json]");
                assert_eq!(refusal.map(|r| r.code), Some("usage".into()));
            }
            o => panic!("{o:?}"),
        }
    }

    /// The orq before 082 and the one after give the same refusal.
    #[test]
    fn both_refusal_formats_read_the_same() {
        let old = parse_refusal(&fixture("refusal-status.stderr.txt")).unwrap();
        let (new, _) =
            parse_error_doc(error_fixture("status-queue-file-missing").as_bytes()).unwrap();
        assert_eq!(
            (&old.what, &old.why, &old.next),
            (&new.what, &new.why, &new.next)
        );
        assert_eq!(old.code, "refused");
        assert_eq!(new.code, "queue_file_missing");
        assert_eq!(
            new.args.get("file").map(String::as_str),
            Some("/nonexistent/q.toml")
        );
        // A tool's three lines keep who refused.
        let r = parse_refusal("shipcraft refused: x\nWhy: y\nNext: z\n").unwrap();
        assert_eq!((r.by.as_str(), r.what.as_str()), ("shipcraft", "x"));
        // Not an orq-error document: not read as one.
        assert!(parse_error_doc(b"{\"schema\":\"orq-status\",\"version\":1}").is_none());
        assert!(
            parse_error_doc(b"{\"schema\":\"orq-error\",\"version\":2,\"what\":\"x\"}").is_none()
        );
        assert!(parse_error_doc(b"not json").is_none());
    }

    /// orq item 123: the binary prints its own name. Its three lines and its usage read as
    /// orq's did; the refusal keeps who said it.
    #[test]
    fn shipmaster_lines_read_as_orq_lines_did() {
        let r = parse_refusal("shipmaster refused: item 17 is not in the journal\nWhy: y\nNext: shipmaster status q.toml\n").unwrap();
        assert_eq!(r.by, "shipmaster");
        assert_eq!(r.what, "item 17 is not in the journal");
        assert_eq!(r.next.as_deref(), Some("shipmaster status q.toml"));
        match classify(
            Sub::Status,
            Some(1),
            b"",
            b"shipmaster refused: x\nWhy: y\nNext: z\n",
            1,
        ) {
            Outcome::Refused {
                refusal: Some(r),
                text,
            } => {
                assert_eq!(r.by, "shipmaster");
                assert!(text.starts_with("shipmaster refused: x"), "{text}");
            }
            o => panic!("{o:?}"),
        }
        match classify(
            Sub::Watch,
            Some(2),
            b"",
            b"shipmaster: usage: shipmaster run|status|...",
            1,
        ) {
            Outcome::Usage {
                refusal: None,
                text,
            } => assert!(text.starts_with("shipmaster: usage:"), "{text}"),
            o => panic!("{o:?}"),
        }
    }

    #[test]
    fn refusal_without_the_prefix_is_none() {
        assert_eq!(parse_refusal("something broke\n"), None);
        let r = parse_refusal("noise\norq refused: x\nWhy: y\n").unwrap();
        assert_eq!(r.what, "x");
        assert_eq!(r.why.as_deref(), Some("y"));
        assert_eq!(r.next, None);
    }

    /// orq item 124 (b7326b5): the same v1 documents named `shipmaster-X`, and the program's own
    /// `by` "shipmaster". Its real goldens (fixtures/shipmaster-124) and the orq-* ones they
    /// replace (kept while the app takes both) read alike; a near name does not.
    #[test]
    fn item_124_shipmaster_schemas_read_as_the_same_documents() {
        let mut docs = vec![
            (
                Sub::Status,
                "status",
                "shipmaster-v1/orq-status.json".to_string(),
            ),
            (
                Sub::Pending,
                "pending",
                "shipmaster-v1/orq-pending.json".to_string(),
            ),
            (
                Sub::Report,
                "report",
                "shipmaster-v1/orq-report.json".to_string(),
            ),
            (
                Sub::Answer,
                "answer",
                "shipmaster-v1/orq-answer.json".to_string(),
            ),
        ];
        for state in ["live", "finished", "dead", "no-run", "paged"] {
            docs.push((
                Sub::Watch,
                ["watch-", state].concat().leak(),
                format!("orq-watch/orq-watch-{state}.json"),
            ));
        }
        for (sub, name, old) in &docs {
            let new = format!("shipmaster-124/shipmaster-{name}.json");
            let a =
                check_doc(*sub, fixture(old).as_bytes()).unwrap_or_else(|e| panic!("{old}: {e}"));
            let b =
                check_doc(*sub, fixture(&new).as_bytes()).unwrap_or_else(|e| panic!("{new}: {e}"));
            assert_eq!(
                b["schema"],
                format!("shipmaster-{}", base(sub.schema())),
                "{new}"
            );
            let mut b_as_old = b.clone();
            b_as_old["schema"] = a["schema"].clone();
            assert_eq!(b_as_old, a, "{new}: only the schema differs");
        }
        let (a, ta) = parse_error_doc(fixture("shipmaster-v1/orq-error.json").as_bytes()).unwrap();
        let (b, tb) =
            parse_error_doc(fixture("shipmaster-124/shipmaster-error.json").as_bytes()).unwrap();
        assert_eq!((a.by.as_str(), b.by.as_str()), ("orq", "shipmaster"));
        assert_eq!(ta, tb);
        assert_eq!(
            Refusal {
                by: "orq".into(),
                ..b
            },
            a
        );
        let status = fixture("status-real.json");
        for bad in [
            "shipmaster-pending",
            "Shipmaster-status",
            "shipmasterstatus",
            "shipmaster-",
            "orq-shipmaster-status",
            "shipmaster-status-v1",
            "shipcraft-status",
        ] {
            let v = status.replacen("\"orq-status\"", &format!("{bad:?}"), 1);
            assert!(check_doc(Sub::Status, v.as_bytes()).is_err(), "{bad}");
        }
        let err = check_doc(Sub::Pending, status.as_bytes()).unwrap_err();
        assert!(
            err.contains("\"orq-pending\" or \"shipmaster-pending\""),
            "{err}"
        );
        assert!(schema_is("shipmaster-error", "error") && schema_is("orq-error", "error"));
        assert!(!schema_is("shipmaster-error", "status") && !schema_is("error", "error"));
        let doc = serde_json::json!({"schema": "shipmaster-error", "version": 1, "what": "x"});
        assert!(parse_error_doc(doc.to_string().as_bytes()).is_some());
        let v2 = serde_json::json!({"schema": "shipmaster-error", "version": 2, "what": "x"});
        assert!(parse_error_doc(v2.to_string().as_bytes()).is_none());
    }

    #[test]
    fn real_documents_pass_the_check_and_wrong_schema_or_version_fail() {
        for (sub, f) in [
            (Sub::Status, "status-real.json"),
            (Sub::Status, "loja-status.json"),
            (Sub::Pending, "pending-real-empty.json"),
            (Sub::Pending, "loja-pending.json"),
            (Sub::Report, "report-real.json"),
        ] {
            check_doc(sub, fixture(f).as_bytes()).unwrap_or_else(|e| panic!("{f}: {e}"));
        }
        assert!(check_doc(Sub::Pending, fixture("status-real.json").as_bytes()).is_err());
        let v2 = fixture("loja-pending.json").replace("\"version\": 1", "\"version\": 2");
        assert!(check_doc(Sub::Pending, v2.as_bytes()).is_err());
        assert!(check_doc(Sub::Pending, b"not json").is_err());
    }

    #[test]
    fn classify_maps_exit_codes() {
        let ok = fixture("loja-pending.json");
        assert!(matches!(
            classify(Sub::Pending, Some(0), ok.as_bytes(), b"", 5),
            Outcome::Ok { ms: 5, .. }
        ));
        let err = fixture("refusal-status.stderr.txt");
        match classify(Sub::Status, Some(1), b"", err.as_bytes(), 1) {
            Outcome::Refused { refusal, .. } => assert!(refusal.is_some()),
            o => panic!("{o:?}"),
        }
        assert!(matches!(
            classify(Sub::Status, Some(2), b"", b"orq: usage: ...", 1),
            Outcome::Usage { .. }
        ));
        assert!(matches!(
            classify(Sub::Status, None, b"", b"", 1),
            Outcome::Failed { exit: None, .. }
        ));
        assert!(matches!(
            classify(Sub::Status, Some(0), b"{}", b"", 1),
            Outcome::BadJson { .. }
        ));
    }

    #[test]
    fn either_session_mark_even_empty_is_an_agent_session() {
        let (new, old) = ("SHIPMASTER_SESSION", "ORQ_SESSION");
        let cases: [(&[(&str, &str)], bool); 9] = [
            (&[], false),
            (&[(new, "125")], true),
            (&[(old, "125")], true),
            (&[(new, "125"), (old, "125")], true),
            (&[(new, "")], true),
            (&[(old, "")], true),
            (&[(new, ""), (old, "")], true),
            (&[("SHIPMASTER_SESSIONS", "a")], false),
            (&[("SHIPMASTER_BIN", "/x/shipmaster")], false),
        ];
        for (env, want) in cases {
            let get = |name: &str| {
                env.iter()
                    .find(|(k, _)| *k == name)
                    .map(|(_, v)| OsString::from(v))
            };
            assert_eq!(in_agent_session(get), want, "{env:?}");
        }
    }

    #[test]
    fn the_command_drops_both_session_marks_and_sets_path() {
        let l = Launcher::Native(PathBuf::from("/x/orq"));
        let argv = build_argv(Sub::Status, Path::new("/q.toml")).unwrap();
        let cmd = command(&l, &argv, OsStr::new("/a:/b"), Duration::from_secs(20));
        let envs: Vec<(String, Option<String>)> = cmd
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.map(|v| v.to_string_lossy().into_owned()),
                )
            })
            .collect();
        // `None` means the variable is removed from the child's environment.
        for name in ["SHIPMASTER_SESSION", "ORQ_SESSION"] {
            assert!(envs.contains(&(name.into(), None)), "{name}: {envs:?}");
        }
        assert!(envs.contains(&("PATH".into(), Some("/a:/b".into()))));
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(args, ["status", "/q.toml", "--json"]);
        let wsl = Launcher::Wsl {
            wsl: PathBuf::from("wsl.exe"),
            orq: "orq".into(),
            path: "/usr/bin:/bin".into(),
        };
        let args: Vec<String> = command(&wsl, &argv, OsStr::new(""), Duration::from_secs(20))
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            [
                "-e",
                "env",
                "PATH=/usr/bin:/bin",
                "timeout",
                "-k",
                "2",
                "16",
                "orq",
                "status",
                "/q.toml",
                "--json"
            ]
        );
    }

    // A fake `orq` in sh, tests only, for the deadline, large pipes and exit codes.
    #[cfg(unix)]
    mod fake {
        use super::super::*;
        use std::os::unix::fs::PermissionsExt;

        pub fn orq(dir: &Path, body: &str) -> Launcher {
            let p = dir.join("orq");
            std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            Launcher::Native(p)
        }

        pub fn tmp(name: &str) -> PathBuf {
            let d = std::env::temp_dir()
                .join(format!("orq-desktop-test-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            d
        }

        pub const SYS_PATH: &str = "/usr/bin:/bin";

        fn alive(pid: &str) -> bool {
            let Ok(pid) = pid.parse::<libc::pid_t>() else {
                return false;
            };
            // SAFETY: signal 0 only asks whether the process exists.
            unsafe { libc::kill(pid, 0) == 0 }
        }

        /// orq item 145: the note reaches orq whole on standard input, which then closes, and is
        /// in no argument; a read, or an answer without one, still gets an empty standard input.
        #[test]
        fn a_note_goes_by_standard_input_only_whole_and_closed() {
            let d = tmp("note");
            let l = orq(
                &d,
                &format!(
                    "cat > '{0}/stdin'\nprintf '%s\\n' \"$@\" > '{0}/args'\nprintf '{{\"schema\":\"shipmaster-answer\",\"version\":1}}'",
                    d.display()
                ),
            );
            let text = "á\n".repeat(NOTE_BYTES / 3);
            let note = Note::new(&text).unwrap();
            let argv = build_note_argv(Path::new("/q.toml"), "p1/901/x", "retry").unwrap();
            assert_eq!(
                argv,
                ["answer", "/q.toml", "p1/901/x", "retry", "--note", "--json"]
            );
            let call = |n: Option<&Note>| {
                let o = run_with_note(
                    &l,
                    Sub::Answer,
                    &argv,
                    OsStr::new(SYS_PATH),
                    Duration::from_secs(20),
                    OUTPUT_CAP,
                    n,
                );
                assert!(matches!(o, Outcome::Ok { .. }), "{o:?}");
                std::fs::read_to_string(d.join("stdin")).unwrap()
            };
            assert_eq!(call(Some(&note)), text.trim());
            let args = std::fs::read_to_string(d.join("args")).unwrap();
            assert!(!args.contains('á'), "{args}");
            assert_eq!(call(None), "");
            // An orq that refuses without reading it: its own exit is the answer.
            let l = orq(&d, "exit 3");
            let o = run_with_note(
                &l,
                Sub::Answer,
                &argv,
                OsStr::new(SYS_PATH),
                Duration::from_secs(20),
                OUTPUT_CAP,
                Some(&note),
            );
            assert!(matches!(o, Outcome::Failed { exit: Some(3), .. }), "{o:?}");
        }

        #[test]
        fn the_deadline_stops_orq_and_every_process_it_started() {
            let d = tmp("deadline");
            let pidfile = d.join("grandchild.pid");
            // The grandchild holds stdout open and outlives a kill of orq alone.
            let l = orq(
                &d,
                &format!("sleep 30 & echo $! > '{}'\nwait", pidfile.display()),
            );
            let t = Instant::now();
            let o = run(
                &l,
                Sub::Status,
                &[],
                OsStr::new(SYS_PATH),
                // Long enough for the fake orq to start its grandchild even under load.
                Duration::from_millis(1500),
                OUTPUT_CAP,
            );
            assert!(matches!(o, Outcome::Timeout { .. }), "{o:?}");
            assert!(t.elapsed() < Duration::from_secs(5), "{:?}", t.elapsed());
            let pid = std::fs::read_to_string(&pidfile).unwrap();
            let pid = pid.trim();
            let gone = (0..50).any(|_| {
                std::thread::sleep(Duration::from_millis(20));
                !alive(pid)
            });
            assert!(gone, "grandchild {pid} still alive after the deadline");
        }

        #[test]
        fn a_process_left_holding_the_pipe_after_orq_exits_does_not_hold_the_call() {
            let d = tmp("orphan");
            let pidfile = d.join("orphan.pid");
            // orq prints its document and exits 0; a background sleep keeps stdout open.
            let l = orq(
                &d,
                &format!(
                    "printf '{{\"schema\":\"orq-status\",\"version\":1}}'\nsleep 30 & echo $! > '{}'\nexit 0",
                    pidfile.display()
                ),
            );
            let t = Instant::now();
            let o = run(
                &l,
                Sub::Status,
                &[],
                OsStr::new(SYS_PATH),
                Duration::from_secs(20),
                OUTPUT_CAP,
            );
            assert!(t.elapsed() < Duration::from_secs(5), "{:?}", t.elapsed());
            assert!(matches!(o, Outcome::Ok { .. }), "{o:?}");
            let pid = std::fs::read_to_string(&pidfile).unwrap();
            let pid = pid.trim();
            let gone = (0..50).any(|_| {
                std::thread::sleep(Duration::from_millis(20));
                !alive(pid)
            });
            assert!(gone, "the orphan {pid} still runs");
        }

        /// Waits for a pid in `file` to be gone, then kills it if it is not (cleanup).
        fn reap_pidfile(file: &Path) {
            if let Ok(pid) = std::fs::read_to_string(file) {
                if let Ok(pid) = pid.trim().parse::<libc::pid_t>() {
                    // SAFETY: a plain signal to a pid this test started.
                    unsafe { libc::kill(pid, libc::SIGKILL) };
                }
            }
        }

        const DOC: &str = "printf '{\"schema\":\"orq-status\",\"version\":1}'";

        fn call(l: &Launcher) -> (Outcome, Duration) {
            let t = Instant::now();
            let o = run(
                l,
                Sub::Status,
                &[],
                OsStr::new(SYS_PATH),
                Duration::from_secs(20),
                OUTPUT_CAP,
            );
            (o, t.elapsed())
        }

        #[test]
        fn stdout_done_and_only_stderr_held_keeps_the_document() {
            let d = tmp("stderr-held");
            let l = orq(&d, &format!("{DOC}\nsleep 30 >/dev/null &\nexit 0"));
            let (o, t) = call(&l);
            assert!(matches!(o, Outcome::Ok { .. }), "{o:?}");
            assert!(t < Duration::from_secs(5), "{t:?}");
        }

        #[test]
        fn stderr_done_and_only_stdout_held_keeps_the_document() {
            let d = tmp("stdout-held");
            let l = orq(&d, &format!("{DOC}\nsleep 30 2>/dev/null &\nexit 0"));
            let (o, t) = call(&l);
            assert!(matches!(o, Outcome::Ok { .. }), "{o:?}");
            assert!(t < Duration::from_secs(5), "{t:?}");
        }

        /// A process that calls setsid leaves orq's group: no stop reaches it, and it holds both
        /// pipes. A whole document that already arrived is still the answer.
        #[test]
        fn a_process_outside_the_group_holding_both_pipes_does_not_turn_a_document_into_a_timeout()
        {
            let d = tmp("setsid-ok");
            let pidfile = d.join("escaped.pid");
            let l = orq(
                &d,
                &format!(
                    "{DOC}\nperl -MPOSIX -e 'POSIX::setsid(); open(my $f, \">\", \"{}\"); print $f $$; close $f; sleep 30' &\nsleep 0.2\nexit 0",
                    pidfile.display()
                ),
            );
            let (o, t) = call(&l);
            reap_pidfile(&pidfile);
            assert!(matches!(o, Outcome::Ok { .. }), "{o:?}");
            assert!(t < Duration::from_secs(5), "{t:?}");
        }

        #[test]
        fn a_held_pipe_with_half_a_document_is_output_held() {
            let d = tmp("setsid-half");
            let pidfile = d.join("escaped.pid");
            let l = orq(
                &d,
                &format!(
                    "printf '{{\"schema\":'\nperl -MPOSIX -e 'POSIX::setsid(); open(my $f, \">\", \"{}\"); print $f $$; close $f; sleep 30' &\nsleep 0.2\nexit 0",
                    pidfile.display()
                ),
            );
            let (o, t) = call(&l);
            reap_pidfile(&pidfile);
            match o {
                Outcome::OutputHeld { exit, stuck, .. } => {
                    assert_eq!(exit, Some(0));
                    assert_eq!(stuck, ["stdout", "stderr"]);
                }
                other => panic!("{other:?}"),
            }
            assert!(t < Duration::from_secs(5), "{t:?}");
        }

        /// A process outside the group flooding stdout: the call ends as too large, and that
        /// reader is counted as held (it was not before, on this return).
        #[test]
        fn a_flood_from_outside_the_group_is_too_large_and_its_reader_is_counted() {
            let d = tmp("setsid-zero");
            let pidfile = d.join("escaped.pid");
            let l = orq(
                &d,
                &format!(
                    "perl -MPOSIX -e 'POSIX::setsid(); open(my $f, \">\", \"{}\"); print $f $$; close $f; exec(\"cat\", \"/dev/zero\")' &\nsleep 0.3\nexit 0",
                    pidfile.display()
                ),
            );
            let (o, open) = run_counted(
                &l,
                Sub::Status,
                &[],
                OsStr::new(SYS_PATH),
                Duration::from_secs(20),
                4096,
                None,
            );
            // The guard counted it on this return (other tests may hold some too: a lower bound).
            let held = ABANDONED.load(Ordering::SeqCst);
            reap_pidfile(&pidfile);
            assert!(
                matches!(o, Outcome::TooLarge { limit_bytes: 4096 }),
                "{o:?}"
            );
            assert!(open >= 1, "the flooding reader was not counted");
            assert!(held >= 1, "the guard did not add it to the held readers");
        }

        /// orq 082 prints its refusal and exits 1 while a process outside its group still holds
        /// stdout: the whole orq-error document that arrived is the answer, not output_held.
        #[test]
        fn a_whole_refusal_document_with_stdout_held_is_kept() {
            let d = tmp("setsid-refusal");
            let pidfile = d.join("escaped.pid");
            let docfile = d.join("doc.json");
            std::fs::write(
                &docfile,
                super::error_fixture("status-queue-file-missing").trim_end(),
            )
            .unwrap();
            let l = orq(
                &d,
                &format!(
                    "cat '{}'\nperl -MPOSIX -e 'POSIX::setsid(); open(my $f, \">\", \"{}\"); print $f $$; close $f; sleep 30' &\nsleep 0.2\nexit 1",
                    docfile.display(),
                    pidfile.display()
                ),
            );
            let (o, t) = call(&l);
            reap_pidfile(&pidfile);
            match o {
                Outcome::Refused {
                    refusal: Some(r), ..
                } => assert_eq!(r.code, "queue_file_missing"),
                other => panic!("{other:?}"),
            }
            assert!(t < Duration::from_secs(5), "{t:?}");
        }

        /// Under WSL the Linux `timeout` ends orq at the deadline with 124 (or 137): a timeout.
        #[test]
        fn under_wsl_the_exit_of_the_linux_timeout_is_a_timeout() {
            let d = tmp("wsl-timeout");
            for code in [124, 137] {
                let Launcher::Native(fake) = orq(&d, &format!("exit {code}")) else {
                    unreachable!()
                };
                let l = Launcher::Wsl {
                    wsl: fake,
                    orq: "orq".into(),
                    path: "/usr/bin".into(),
                };
                let (o, _) = call(&l);
                assert!(matches!(o, Outcome::Timeout { .. }), "{code}: {o:?}");
            }
            // The same exit from a native orq stays a failure.
            let (o, _) = call(&orq(&d, "exit 124"));
            assert!(
                matches!(
                    o,
                    Outcome::Failed {
                        exit: Some(124),
                        ..
                    }
                ),
                "{o:?}"
            );
        }

        #[test]
        fn run_drains_a_large_stdout_and_stderr() {
            let d = tmp("large");
            // ~1 MB of stderr before the document: without concurrent reads the child blocks.
            let l = orq(
                &d,
                "i=0; while [ $i -lt 20000 ]; do echo 'noise on stderr ..............................' >&2; i=$((i+1)); done\nprintf '{\"schema\":\"orq-pending\",\"version\":1,\"entries\":[],\"count\":0,\"file\":\"/q\",\"new\":{\"x\":1}}'",
            );
            let o = run(
                &l,
                Sub::Pending,
                &[],
                OsStr::new(SYS_PATH),
                Duration::from_secs(20),
                OUTPUT_CAP,
            );
            assert!(matches!(o, Outcome::Ok { .. }), "{o:?}");
        }

        #[test]
        fn output_over_the_cap_is_its_own_outcome() {
            let d = tmp("cap");
            let l = orq(&d, "head -c 5000 /dev/zero");
            let o = run(
                &l,
                Sub::Status,
                &[],
                OsStr::new(SYS_PATH),
                Duration::from_secs(10),
                1000,
            );
            assert!(
                matches!(o, Outcome::TooLarge { limit_bytes: 1000 }),
                "{o:?}"
            );
        }

        #[test]
        fn run_reports_refusal_and_spawn_failure() {
            let d = tmp("refusal");
            let l = orq(
                &d,
                "printf 'orq refused: a\\nWhy: b\\nNext: c\\n' >&2; exit 1",
            );
            match run(
                &l,
                Sub::Status,
                &[],
                OsStr::new(SYS_PATH),
                Duration::from_secs(5),
                OUTPUT_CAP,
            ) {
                Outcome::Refused { refusal, .. } => assert_eq!(
                    refusal,
                    Some(Refusal {
                        what: "a".into(),
                        why: Some("b".into()),
                        next: Some("c".into()),
                        code: REFUSED.into(),
                        by: "orq".into(),
                        args: BTreeMap::new(),
                    })
                ),
                o => panic!("{o:?}"),
            }
            let o = run(
                &Launcher::Native(d.join("missing")),
                Sub::Status,
                &[],
                OsStr::new(SYS_PATH),
                Duration::from_secs(5),
                OUTPUT_CAP,
            );
            assert!(matches!(o, Outcome::SpawnFailed { .. }), "{o:?}");
        }

        #[test]
        fn run_passes_argv_without_a_shell() {
            let d = tmp("argv");
            // The fake orq echoes what it received.
            let l = orq(
                &d,
                "printf '{\"schema\":\"orq-status\",\"version\":1,\"a1\":\"%s\",\"a2\":\"%s\",\"a3\":\"%s\"}' \"$1\" \"$2\" \"$3\"",
            );
            let argv = build_argv(Sub::Status, Path::new("/tmp/a b;$(x)")).unwrap();
            match run(
                &l,
                Sub::Status,
                &argv,
                OsStr::new(SYS_PATH),
                Duration::from_secs(5),
                OUTPUT_CAP,
            ) {
                Outcome::Ok { doc, .. } => {
                    assert_eq!(doc["a1"], "status");
                    assert_eq!(doc["a2"], "/tmp/a b;$(x)");
                    assert_eq!(doc["a3"], "--json");
                }
                o => panic!("{o:?}"),
            }
        }
    }
}
