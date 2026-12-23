// @ts-check
// Reading orq's v1 documents (orq-status, orq-pending, orq-report, orq-watch). Contract rules: v1 documents
// only gain keys; the app ignores unknown keys; an unknown code (state, reason, action) shows as
// the code itself. Before a screen reads a document, `docProblem` checks the envelope and the
// types of the fields the screens use: a wrong type is a bad document, never an empty screen.

export const SCHEMAS = {
  status: 'orq-status',
  pending: 'orq-pending',
  report: 'orq-report',
  watch: 'orq-watch',
  'item-check': 'shipmaster-item-check',
  'item-new': 'shipmaster-item-new',
};
/** The two prefixes of the same v1 documents: orq item 124 renames orq-X to shipmaster-X, with no other change. */
export const SCHEMA_PREFIXES = /** @type {const} */ (['orq-', 'shipmaster-']);
/** Whether `schema` names the `kind` document, under either prefix. */
export const schemaIs = (/** @type {unknown} */ schema, /** @type {keyof typeof SCHEMAS} */ kind) => SCHEMA_PREFIXES.some((p) => schema === p + kind);

/**
 * The array, or an empty one. A typed array keeps its item type; anything else gives `unknown[]`.
 * @template T
 * @param {readonly T[] | null | undefined} v
 * @returns {T[]}
 */
export const arr = (v) => (Array.isArray(v) ? /** @type {T[]} */ (v) : []);
/**
 * The object, or an empty one. A typed object keeps its keys, all optional (an empty one has none).
 * @template {object} T
 * @param {T | null | undefined} v
 * @returns {Partial<T>}
 */
export const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
/** A map keyed by document text, with no prototype (no `__proto__` surprises). */
export const dict = () => /** @type {Record<string, any>} */ (Object.create(null));

/**
 * A shape: `'str' | 'num' | 'bool' | 'any'`, with a trailing `?` when null or missing is fine;
 * `[shape]` for a required array, `['?', shape]` for an optional one; an object of shapes, with
 * `'?': true` when the object itself may be null or missing. Keys a shape does not name are
 * not checked (v1 documents only gain keys).
 * @typedef {string | any[] | { [k: string]: any }} Shape
 */

const isObj = (/** @type {unknown} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** @type {Record<string, (v: unknown) => boolean>} */
const SCALAR = {
  str: (v) => typeof v === 'string',
  num: (v) => typeof v === 'number' && isFinite(v),
  bool: (v) => typeof v === 'boolean',
  any: () => true,
};

/**
 * The first place where `v` does not fit `shape`, as text; null when it fits.
 * @param {unknown} v @param {Shape} shape @param {string} where
 * @returns {string | null}
 */
function check(v, shape, where) {
  if (typeof shape === 'string') {
    const opt = shape.endsWith('?');
    if (v == null) return opt ? null : where + ' is missing';
    return SCALAR[opt ? shape.slice(0, -1) : shape](v) ? null : where + ' has the wrong type';
  }
  if (Array.isArray(shape)) {
    const opt = shape[0] === '?';
    if (v == null && opt) return null;
    if (!Array.isArray(v)) return where + ' is not an array';
    const inner = opt ? shape[1] : shape[0];
    for (let n = 0; n < v.length; n++) {
      const bad = check(v[n], inner, where + '[' + n + ']');
      if (bad) return bad;
    }
    return null;
  }
  if (v == null && shape['?']) return null;
  if (!isObj(v)) return where + ' is not an object';
  const o = /** @type {Record<string, unknown>} */ (v);
  for (const [k, sub] of Object.entries(shape)) {
    if (k === '?') continue;
    const bad = check(o[k], sub, where ? where + '.' + k : k);
    if (bad) return bad;
  }
  return null;
}

const LIMIT = /** @type {const} */ ({ '?': true, used: 'num?', allowed: 'num?' });
const ANSWER = /** @type {const} */ ({ '?': true, choice: 'str?', at: 'str?' });
// orq item 133: how `shipmaster close` closed a done entry; null otherwise, absent up to 0.47.0. `at` is
// when it was closed, not a delivery date; `by` is always "migration", on a day-to-day close too. `source` is an open set ("shipcraft-report", "pr").
const CLOSURE = /** @type {const} */ ({ '?': true, at: 'str?', by: 'str?', evidence: { '?': true, source: 'str?', ref: 'str?' } });
// orq item 138: the merge of the item's last lock, by Shipcraft's record on this machine. null or
// absent (up to 0.48.0) is "not known", never "not merged": no screen says so.
const MERGED = /** @type {const} */ ({ '?': true, lock: 'str?', pr: 'num?' });
const SLOT = /** @type {const} */ ({ index: 'num?', state: 'str?', pid: 'num?', session_dir: 'str?', detail: 'str?' });
/** shipmaster item 103: `ready` of a status item and of the item check (`owners`: who fills the gaps). */
const READY = /** @type {const} */ ({ '?': true, complete: 'bool?', gaps: ['?', 'str'], owners: ['?', 'str'], text: 'str?' });
/** shipmaster item 103: an item's origin, `{url, label}`. */
const SOURCE = /** @type {const} */ ({ '?': true, url: 'str?', label: 'str?' });
/** shipmaster item 104: a block of `blocked_by` or a note of `notes`. */
const MARK = /** @type {const} */ ({ code: 'str?', text: 'str?' });
const STATUS_ITEM = /** @type {const} */ ({
  id: 'str',
  areas: 'str?',
  worktree: 'str?',
  item_file_error: 'str?',
  item_lock_error: 'str?',
  branches: ['?', 'str'],
  card: { '?': true, complete: 'bool?', criteria: 'num?', gaps: ['?', 'str'], text: 'str?' },
  last_row: { '?': true, phase: 'str?', attempt: 'num?', kind: 'str?', result: 'str?', at: 'str?' },
  item_lock: { '?': true, held: 'bool?', pid: 'num?' },
  // orq item 098: the item file's title and the step its --queue run is in; both may be absent.
  title: 'str?',
  step: 'str?',
  // orq item 119: "<key>-<id>", a label only (the identity stays project + id); may be absent.
  display_id: 'str?',
  // shipmaster item 103 (after 0.51.0): what the card still needs before its RED, the same object
  // as shipmaster item check's, and the card's origin; both absent before it.
  ready: READY,
  source: SOURCE,
});
const COUNTS = /** @type {const} */ ({ '?': true, ok: 'num?', refused: 'num?', failed: 'num?', wrong_test: 'num?', interrupted: 'num?' });
const TOKEN_FIELDS = /** @type {const} */ ({ input: 'num?', cache_read: 'num?', cache_write: 'num?', output: 'num?', reasoning: 'num?' });
const TOKENS = /** @type {const} */ ({ '?': true, ...TOKEN_FIELDS });
/** Phase and item totals (orq-report `phases[]` and `items[].total`). */
const TOTAL = /** @type {const} */ ({
  '?': true,
  attempts: 'num?',
  cost_usd: 'num?',
  cost_known: 'num?',
  wall_ms: 'num?',
  results: COUNTS,
  tokens: ['?', { agent: 'str?', ...TOKEN_FIELDS }],
});

/**
 * Every field a screen reads, per document: the one table the run-time check (docProblem),
 * the documents' types (types/shapes.d.ts) and the tests derive from.
 */
export const SHAPES = /** @type {const} */ ({
  status: {
    file: 'str?',
    item_locks_error: 'str?',
    limits: { wip: LIMIT, sessions: LIMIT, runners: LIMIT },
    slots: { '?': true, runners: ['?', SLOT], sessions: ['?', SLOT] },
    // `answer` here is the choice's name (orq-status), not the object orq-pending has.
    entries: [
      {
        project: 'str',
        item: 'str',
        state: 'str',
        list: 'str?',
        reason: 'str?',
        text: 'str?',
        start: 'str?',
        held: 'bool?',
        answer: 'str?',
        closure: CLOSURE,
        // orq item 135: false for an item outside the queue file (`list` "unlisted"); absent reads as true.
        listed: 'bool?',
        // orq item 149: the item's last message and its state. 'any': one this app does not know is
        // ignored (notes.js messageOf), never a reason to refuse the document.
        message: 'any?',
      },
    ],
    projects: [
      {
        name: 'str',
        path: 'str?',
        problem: 'str?',
        wip: LIMIT,
        in_progress: ['?', 'str'],
        stale_base: 'str?',
        stale_base_behind: 'num?',
        stale_base_detail: 'str?',
        card_gate: 'bool?',
        // orq item 119: the project's key (the queue file's, else its name in capitals); may be absent.
        key: 'str?',
        items: ['?', STATUS_ITEM],
      },
    ],
  },
  pending: {
    count: 'num?',
    held: 'num?',
    file: 'str?',
    entries: [
      {
        id: 'str',
        project: 'str',
        item: 'str?',
        reason: 'str',
        action: 'str',
        phase: 'str?',
        attempt: 'num?',
        list: 'str?',
        merged: MERGED,
        why: 'str?',
        next: 'str?',
        held: 'bool?',
        wrong_test: 'str?',
        branches: ['?', 'str'],
        refusal: ['?', 'str'],
        command: { '?': true, text: 'str?', argv: ['?', 'str'] },
        evidence: { '?': true, item_file: 'str?', journal: 'str?', log: 'str?', worktree: 'str?', wrong_test_report: 'str?' },
        pr: { '?': true, number: 'num?', url: 'str?' },
        decisions: ['?', { label: 'str?', text: 'str?' }],
        answer: ANSWER,
        // The choices `orq answer` takes for this entry, in orq's order (orq item 082).
        answers: ['?', 'str'],
        // orq item 145: the messages it takes (`choice`, `note`, `to`). 'any': an element this app does
        // not know is skipped (acceptsMessage), never a bad document.
        accepts: ['?', 'any?'],
      },
    ],
  },
  // orq item 117 (amended at orq 79953f1): `orq watch --json`, one page of an item's agent events (item 116's lines).
  // `kind`, `role` and `result` are open sets; `model` may be null; `text` and `result` only when present.
  watch: {
    events: [
      {
        seq: 'num',
        // The events file's <n> (item 117 as amended at orq 79953f1).
        session: 'num',
        at: 'str?',
        role: 'str?',
        agent: 'str?',
        model: 'str?',
        kind: 'str',
        summary: 'str?',
        truncated: 'bool?',
        text: 'str?',
        result: 'str?',
      },
    ],
    next: 'str',
    more: 'bool',
    live: 'bool',
    dropped_before: 'num?',
    // One per session orq still keeps for the item, whatever the page holds; `state` is ended,
    // running or unknown (another value reads as unknown). The only source of a session's state.
    sessions: [{ session: 'num', role: 'str?', agent: 'str?', model: 'str?', state: 'str' }],
  },
  report: {
    not_measured: ['?', 'str'],
    items: [
      {
        item: 'str',
        // orq item 135: "merged", "closed" or null. The list also has items with no attempt (see `attempted`).
        delivered: 'str?',
        attempts: [
          // `reason` (a fix's: ci, review, change) is an open set.
          {
            phase: 'str?',
            attempt: 'num?',
            reason: 'str?',
            agent: 'str?',
            model: 'str?',
            effort: 'str?',
            started: 'str?',
            result: 'str?',
            cost_usd: 'num?',
            wall_ms: 'num?',
            tokens: TOKENS,
          },
        ],
        ci_fix_rounds: 'num?',
        review_fix_rounds: 'num?',
        rounds: ['?', { reason: 'str?', last: 'str?' }],
        total: TOTAL,
      },
    ],
    shipcraft: {
      '?': true,
      measured: 'bool?',
      reason: 'str?',
      items: ['?', { item: 'str?', prs: ['?', { pr: 'num?', rounds: 'num?', first_round_approved: 'bool?', red_to_merge: 'num?' }] }],
    },
    outside_waits: {
      '?': true,
      median_ms: 'num?',
      median_items: 'num?',
      effort_not_measured: 'str?',
      items: [
        '?',
        {
          item: 'str?',
          open: 'num?',
          waited_ms: 'num?',
          merge_waits_unknown: 'num?',
          waits: ['?', { kind: 'str?', ms: 'num?', phase: 'str?', result: 'str?' }],
          outside_actions: { '?': true, merges: 'num?', reruns: 'num?', hand_repairs: 'num?' },
        },
      ],
    },
  },
  // shipmaster items 103 and 104 (after 0.51.0): `shipmaster item check <project> <id> --json`.
  // The 104 keys (state, can_mark_ready, blocked_by, notes, main, record.anchor_*) may be absent.
  'item-check': {
    project: 'str?',
    item: 'str?',
    file: 'str?',
    item_file_error: 'str?',
    title: 'str?',
    lane: 'str?',
    source: SOURCE,
    ready: READY,
    record: {
      '?': true,
      anchor: 'str?',
      result: 'str?',
      cases: 'num?',
      product_lines: 'num?',
      adversarial: 'str?',
      weighted_hundredths: 'num?',
      case_limit: 'num?',
      line_limit: 'num?',
      overrun_percent: 'num?',
      anchor_on_main: 'bool?',
      anchor_behind: 'num?',
    },
    requirements: ['?', { applies: 'bool?', code: 'str?', field: 'str?', gap: 'str?', met: 'bool?', owner: 'str?' }],
    text: 'str?',
    state: 'str?',
    can_mark_ready: 'bool?',
    blocked_by: ['?', MARK],
    notes: ['?', MARK],
    main: { '?': true, base: 'str?', file: 'str?', error: 'str?' },
  },
  // shipmaster item 105 (after 0.51.0): `shipmaster item new <project> <id> <slug> --json`.
  'item-new': { project: 'str', item: 'str', file: 'str', title: 'str?', check_command: 'str?', text: 'str?' },
});

/**
 * Null when the document can be read, or why not (a technical text, in English).
 * @param {keyof typeof SCHEMAS} kind @param {unknown} doc
 */
export function docProblem(kind, doc) {
  if (!isObj(doc)) return 'the document is not a JSON object';
  const d = /** @type {Record<string, any>} */ (doc);
  if (!schemaIs(d.schema, kind))
    return 'schema ' + JSON.stringify(d.schema) + ', expected ' + JSON.stringify(SCHEMAS[kind]) + ' or ' + JSON.stringify('shipmaster-' + kind);
  if (d.version !== 1) return 'version ' + JSON.stringify(d.version) + ' of ' + SCHEMAS[kind] + '; this app reads version 1 only';
  return check(d, SHAPES[kind], '');
}

/**
 * orq's codes per group, as the screens label them with i18n's `label(group, code)`: taken from
 * orq's own writers (shipmaster-core status.rs, pending.rs, journal.rs, stale_base.rs, card.rs) and
 * the app's outcome kinds. tests/i18n.test.js checks both catalogs label every one.
 */
export const CODES = /** @type {const} */ ({
  state: ['can_start', 'running', 'waits', 'waits_for_person', 'done'],
  start: ['fresh', 'resume'],
  reason: [
    'area_held',
    'branch_exists',
    'card',
    'failed',
    'no_facts',
    'no_rows',
    'not_in_now',
    'not_listed',
    'ok_end',
    'old_layout',
    'overall_limit',
    'overall_unknown',
    'project_limit',
    'project_unread',
    'refused',
    'stale_base',
    'started_already',
    'two_interrupts',
    'unknown_project',
    'wrong_test',
    'merge_wait',
    'unknown',
  ],
  action: ['rerun', 'judge_test', 'pr_stage', 'merge', 'clean_branch', 'switch_back', 'pull', 'fix_base', 'fix_project', 'read_status', 'close'],
  list: ['now', 'next', 'later', 'unlisted'],
  phase: ['red', 'green', 'fix', 'draft'],
  // orq-status `step` (item 098); any other value reads as null.
  step: ['red', 'draft', 'green', 'fix', 'pr', 'merge_wait'],
  result: ['ok', 'refused', 'failed', 'wrong_test', 'interrupted'],
  // orq items 146 and 147 add a verdict on a reported test and a change before the merge.
  choice: ['retry', 'hold', 'test_wrong', 'test_right', 'change'],
  // Not a closed list of orq's: orq passes the role's effort through as written (shipmaster-core
  // lib.rs). These are the levels the agents take (Claude Code's --effort, Codex's
  // model_reasoning_effort), so each has a label; any other shows as written.
  effort: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  round: ['review', 'ci', 'change'],
  slot: ['free', 'held', 'orphan', 'unjudged'],
  base: ['current', 'behind', 'not_checked', 'unknown'],
  gap: ['unread', 'section', 'problem', 'signal', 'criteria'],
  // orq-error's codes (orq item 082), `usage` included; any other reads as `refused`.
  refusal_code: [
    'refused',
    'argument_not_utf8',
    'queue_file_missing',
    'queue_file_unreadable',
    'queue_file_invalid',
    'queue_file_inside_project',
    'git_missing',
    'git_failed',
    'journal_unreadable',
    'journal_missing',
    'report_item_unknown',
    'answer_in_agent_session',
    'answers_unusable',
    // The app's own (commands.rs): an answer the last pending did not offer; orq not run.
    'answer_not_offered',
    'answer_id_unknown',
    'answer_choice_not_taken',
    // orq item 145, a retry with a note: args id; id and choice; id and path (the item's folder).
    'answer_note_invalid',
    'answer_note_not_taken',
    'answer_checkout_dirty',
    // orq item 147, a change with no note: args id and choice.
    'answer_note_missing',
    // orq item 078: git, gh or shipcraft ran past its deadline (5 or 60 min); no args.
    'command_deadline',
    // orq item 117: `orq watch` names a project its queue file does not name (args file, project).
    'watch_project_unknown',
    // orq item 117: an item's events folder is a link, not a folder, or cannot be listed (args file, project, item).
    'events_unreadable',
    // shipmaster item 103, item check: args path; path and item; path, item and files.
    'project_not_found',
    'item_file_missing',
    'item_file_ambiguous',
    // shipmaster item 105, item new: no args; path, item and files; path and file.
    'item_in_agent_session',
    'item_id_taken',
    'item_write_failed',
    'usage',
  ],
  slotkind: ['runner', 'session'],
  // shipmaster item 103: the 23 parts of ReadyGap::ALL, in its order, and who fills them (GapOwner).
  // Open sets: an unknown part shows by its gap's text, an unknown owner as written.
  ready_gap: [
    'unread',
    'title_missing',
    'title_too_long',
    'title_is_id',
    'lane',
    'area',
    'section',
    'problem',
    'signal',
    'process',
    'criteria',
    'criteria_numbering',
    'choices',
    'frozen_interface',
    'placeholders',
    'gate',
    'gate_anchor',
    'gate_result',
    'gate_lines',
    'lines_over',
    'gate_cases',
    'cases_over',
    'adversarial',
  ],
  gap_owner: ['owner', 'pm', 'prep'],
  // shipmaster item 104: what blocks marking the card ready, in its order, and the note (anchor_behind).
  // Open set: an unknown code shows by its text.
  mark_block: [
    'state_unknown',
    'item_finished',
    'item_started',
    'not_ready',
    'main_unread',
    'not_on_main',
    'differs_from_main',
    'anchor_not_on_main',
    'anchor_behind',
  ],
  // shipmaster item 104: the item's state (an unknown one shows as blocked; `finished` is the app's
  // own word for `started` whose first block is item_finished) and the card on main.
  mark_state: ['started', 'finished', 'missing', 'blocked', 'uncommitted', 'ready'],
  main_file: ['same', 'differs', 'missing'],
  // orq item 117's event kinds, roles and session ends (open sets: an unknown one shows as orq wrote it).
  watch_kind: ['session_start', 'message', 'tool', 'result', 'session_end'],
  watch_role: ['red', 'green', 'fix', 'review', 'draft'],
  watch_end: ['ok', 'failed', 'refused', 'interrupted'],
  tokens: ['input', 'cache_read', 'cache_write', 'output', 'reasoning'],
  outcome: [
    'ok',
    'refused',
    'usage',
    'failed',
    'timeout',
    'not_found',
    'spawn_failed',
    'wait_failed',
    'bad_json',
    'busy',
    'invalid_request',
    'too_large',
    'output_held',
  ],
});

/** Pending actions the app knows; an unknown one is read as read_status (orq's item 053). */
export const ACTIONS = /** @type {readonly string[]} */ (CODES.action);
export const actionCode = (/** @type {unknown} */ c) => (typeof c === 'string' && ACTIONS.includes(c) ? c : 'read_status');

/** The choices a button of their own answers; the others go with a message (`accepts`). */
const PLAIN_CHOICES = ['retry', 'hold'];
/** A person's decision on a reported test (orq item 146). */
export const VERDICTS = ['test_wrong', 'test_right'];

/** @typedef {{ accepts?: unknown, answers?: readonly (string | null)[] | null, merged?: unknown, refusal?: unknown, action?: unknown, next?: unknown }} Answerable */

/**
 * Whether an entry's `accepts` (orq item 145) takes a message for the agent with `choice`: its
 * one sign, never the action or the reason. An element with a word this app does not know is skipped.
 * @param {Answerable} pe @param {string} choice
 */
export const acceptsMessage = (pe, choice) =>
  arr(/** @type {unknown[] | null} */ (pe.accepts))
    .map((a) => /** @type {Record<string, unknown>} */ (obj(/** @type {object | null} */ (a))))
    .some((a) => a.choice === choice && a.to === 'agent' && (a.note === 'optional' || a.note === 'required'));

/** The first line of an entry's refusal. @param {Answerable} pe */
export const refusalHead = (pe) => String(arr(/** @type {unknown[] | null} */ (pe.refusal)).find((l) => typeof l === 'string') || '');

/**
 * A change made on a PR that could no longer take it (orq item 147, L18): the first line of the
 * refusal is the only sign, and the entry's `next`, command, `answers` and `accepts` contradict
 * it. Read before `merged`: a PR merged by Shipcraft on this machine fills `merged` too.
 * @param {Answerable} pe
 */
export const changeLost = (pe) => /does not hold the change|, not at the change/.test(refusalHead(pe));
/** The one of those a plain retry solves, once the person has reopened the PR. @param {Answerable} pe */
export const changeReopen = (pe) => !pe.merged && / is closed at .*does not hold the change/.test(refusalHead(pe));
/**
 * A PR stage that stopped after a change and may not hold it (orq item 151): no key says so, only
 * `do not merge` in `next`. A merged entry is a delivery, as before.
 * @param {Answerable} pe
 */
export const changeUnread = (pe) => !!pe && pe.action === 'pr_stage' && !pe.merged && !changeLost(pe) && String(pe.next).includes('do not merge');
/**
 * That entry's refusal names the change and is not the run's interruption: its Next says what to
 * do, not a retry. @param {Answerable} pe
 */
export const unreadRefused = (pe) => {
  const change = (/after the change ([0-9a-f]{40})/.exec(String(pe.next)) || [])[1];
  const lines = arr(/** @type {unknown[] | null} */ (pe.refusal)).map(String);
  return changeUnread(pe) && !!change && lines.some((l) => l.includes(change)) && !/ run was interrupted$/.test(lines[0] || '');
};

// Stops of the PR stage told only by the refusal's text, in the exact form of pr.rs (shipmaster
// 0.51.0), like the fix cap: any other wording stays as before. Only on a `pr_stage` entry not yet
// merged: after the merge the entry turns into `close`, a delivery, and keeps the refusal.

/** Line `n` of an entry's refusal, or ''. @param {Answerable} pe @param {number} n */
const refusalLine = (pe, n) => {
  const l = arr(/** @type {unknown[] | null} */ (pe.refusal))[n];
  return typeof l === 'string' ? l : '';
};
/** A PR stage that a person may still merge. @param {Answerable} pe */
const prStop = (pe) => !!pe && pe.action === 'pr_stage' && !pe.merged;
/** What a refusal's first line says after `<program> refused: `. @param {Answerable} pe */
const refusedWhat = (pe) => {
  const l = refusalLine(pe, 0);
  const k = l.indexOf(' refused: ');
  return k > 0 && !/\s/.test(l.slice(0, k)) ? l.slice(k + 10) : null;
};
/** The refusal's `Next:` line, without the label. @param {Answerable} pe */
export const refusalNext = (pe) => {
  const l = arr(/** @type {unknown[] | null} */ (pe.refusal)).find((x) => typeof x === 'string' && x.startsWith('Next: '));
  return typeof l === 'string' ? l.slice(6) : null;
};
/** A URL the screen shows as a PR's: https only, no spaces. @param {unknown} u */
export const safeUrl = (u) => (typeof u === 'string' && /^https:\/\/\S+$/.test(u) ? u : null);
/** The PR stage stopped at the fix cap (orq item 150's sign). @param {Answerable} pe */
export const capRefused = (pe) => /reached its (CI|review) round cap/.test(refusalHead(pe));

/**
 * orq item 147, `same_pr`: the PR was closed after the run read it, and `shipcraft pr` opened
 * another one with the change. A retry waits for the merge of the new one, pushing nothing.
 * @param {Answerable} pe @returns {{ to: number, from: number, url: string | null } | null}
 */
export function secondPr(pe) {
  const w = prStop(pe) && refusedWhat(pe);
  const m = w ? /^shipcraft pr opened PR #(\d+) for the change, not PR #(\d+)$/.exec(w) : null;
  if (!m || arr(/** @type {unknown[] | null} */ (pe.refusal)).length !== 3) return null;
  if (!refusalLine(pe, 1).startsWith('Why: PR #' + m[2] + ' was no longer open when shipcraft pr ran; the change is commit ')) return null;
  const u = new RegExp('^Next: check PR #' + m[1] + ' on (\\S+): merge it yourself if you want the change, or close it; ').exec(refusalLine(pe, 2));
  return u ? { to: Number(m[1]), from: Number(m[2]), url: safeUrl(u[1]) } : null;
}

/**
 * The PR the run waited on was closed without a merge (`again`: a retry found it still closed, and
 * the entry lost its `pr`). @param {Answerable} pe @returns {{ n: number, url: string | null, again: boolean } | null}
 */
export function prClosed(pe) {
  const w = prStop(pe) && refusedWhat(pe);
  if (!w) return null;
  let m = /^PR #(\d+) was closed without a merge$/.exec(w);
  if (m) {
    const u = new RegExp('^Next: reopen it at (\\S+) and merge it yourself with shipcraft merge ' + m[1] + ', ').exec(refusalLine(pe, 2));
    return { n: Number(m[1]), url: u ? safeUrl(u[1]) : null, again: false };
  }
  m = /^PR #(\d+) for \S+ is closed, not open$/.exec(w);
  return m ? { n: Number(m[1]), url: null, again: true } : null;
}

/**
 * The PR got a commit the run did not judge while it waited (`again`: a retry found it still there).
 * @param {Answerable} pe @returns {{ n: number, x: string, again: boolean } | null}
 */
export function prNewHead(pe) {
  const w = prStop(pe) && refusedWhat(pe);
  if (!w) return null;
  let m = /^PR #(\d+) has a new head ([0-9a-f]{40}) while \S+ waited$/.exec(w);
  if (m) return { n: Number(m[1]), x: m[2], again: false };
  m = /^PR #(\d+) head ([0-9a-f]{40}) is not HEAD [0-9a-f]{40} of \S+$/.exec(w);
  return m ? { n: Number(m[1]), x: m[2], again: true } : null;
}

/**
 * shipmaster item 157: the resumed run found the PR merged, but at another commit (step 5). A retry
 * refuses again: the person acts. @param {Answerable} pe @returns {{ n: number, again: true } | null}
 */
export function prMerged(pe) {
  const w = prStop(pe) && refusedWhat(pe);
  const m = w ? /^PR #(\d+) for \S+ is merged, not open$/.exec(w) : null;
  return m ? { n: Number(m[1]), again: true } : null;
}

/**
 * shipmaster item 157: the refusal's Next line is a step that fits the PR's state. With 0.51.0 it
 * sends the person to `shipcraft pr`, which opens a second PR on a merged or closed one.
 * @param {Answerable} pe
 */
export const safeNext = (pe) => (refusalNext(pe) || '').includes('never run shipcraft pr');

/**
 * shipmaster item 158: the item stopped at the PR stage and its worktree was removed. The queue
 * never starts an item without its folder, so the entry takes no message (`accepts` empty) and a
 * retry does nothing; the step is its command, which makes the folder again from the branch.
 * @param {Answerable & { item?: unknown, evidence?: unknown }} pe
 */
export const noTreeStop = (pe) =>
  prStop(pe) &&
  pe.item != null &&
  Array.isArray(pe.accepts) &&
  pe.accepts.length === 0 &&
  obj(/** @type {Record<string, unknown> | null} */ (pe.evidence)).worktree === null;

/**
 * Where the step is the refusal's `Next:` and the entry's `next` is the general text of `ok_end`:
 * the fix cap, the second PR and the new commit, before the merge. Since shipmaster item 157, also
 * the PR merged at another commit and the PR still closed, when the Next line is the safe one. With
 * 0.51.0 the closed PR's Next lines do not apply ("does not resume", and `shipcraft pr`, which opens
 * another PR on a closed one), and the general `next` is what holds once the PR is reopened.
 * @param {Answerable} pe
 */
export const ownNext = (pe) => {
  if (!prStop(pe)) return null;
  const pc = prClosed(pe);
  const safe = safeNext(pe) && (prMerged(pe) || (pc && pc.again));
  return capRefused(pe) || secondPr(pe) || prNewHead(pe) || safe ? refusalNext(pe) : null;
};

/** Whether a person can judge the reported test here (orq item 146): both verdicts, or none. @param {Answerable | null | undefined} pe */
export const takesVerdict = (pe) => !!pe && !pe.merged && !changeLost(pe) && VERDICTS.every((v) => acceptsMessage(pe, v));

/**
 * The plain answers `orq answer` takes for a pending entry: orq's own `answers` (orq item 082),
 * the rule's one home, so the app never copies it. Only choices the app knows, in orq's order.
 * `null` when the entry has no `answers` (an orq before 082): the app does not guess, and offers
 * none. A merged entry (orq item 138) takes none here, held or not: a retry could start a
 * session on merged work, and only its `close` command is left to run. No retry where a verdict
 * is asked (it starts no session), nor on a change the PR can no longer take, but for a closed PR.
 * @param {Answerable | null | undefined} entry
 * @returns {string[] | null}
 */
export function offeredAnswers(entry) {
  if (entry && entry.merged) return [];
  if (!entry || !Array.isArray(entry.answers)) return null;
  const known = entry.answers.filter((c) => typeof c === 'string' && PLAIN_CHOICES.includes(c)).map(String);
  if (changeLost(entry)) return changeReopen(entry) ? known.filter((c) => c === 'retry') : [];
  // shipmaster items 157 and 158: a retry refuses again on a PR merged elsewhere, and the queue never starts an item without its folder.
  return takesVerdict(entry) || prMerged(entry) || noTreeStop(entry) ? known.filter((c) => c !== 'retry') : known;
}

/** Board columns, by orq status's state and reason. An unknown state goes to "other". */
/** Whether the queue file lists an entry (orq item 135); an older back end sends no `listed`, which reads as true. */
export const isListed = (/** @type {Record<string, any>} */ e) => e.listed !== false;
/** A wait that is only "not in Now" or "not in the queue file": no bottleneck, no alert. */
export const quietWait = (/** @type {Record<string, any>} */ e) => e.reason === 'not_in_now' || e.reason === 'not_listed';
/** Done and outside the queue file: history. Only the Board's two groups show it; no other screen counts it. */
export const isHistory = (/** @type {Record<string, any>} */ e) => !isListed(e) && e.state === 'done';
/** Whether an entry holds one of its project's slots, by orq's own list (`projects[].in_progress`). */
export const holdsSlot = (/** @type {any} */ status, /** @type {Record<string, any>} */ e) =>
  arr(status.projects)
    .map(obj)
    .some((p) => p.name === e.project && arr(p.in_progress).includes(e.item));
/** The report's items that have an attempt; since orq item 135 it also lists items with none. @template {{ attempts?: unknown }} T @param {T[]} items */
export const attempted = (items) => items.filter((it) => arr(/** @type {any} */ (it.attempts)).length > 0);

/** @type {{ id: string, test: (e: Record<string, any>) => boolean }[]} */
export const COLUMNS = [
  { id: 'out', test: (e) => e.state === 'waits' && quietWait(e) },
  { id: 'can_start', test: (e) => e.state === 'can_start' },
  { id: 'waits', test: (e) => e.state === 'waits' && !quietWait(e) },
  { id: 'running', test: (e) => e.state === 'running' },
  { id: 'waits_for_person', test: (e) => e.state === 'waits_for_person' },
  { id: 'done', test: (e) => e.state === 'done' },
];
export const columnOf = (/** @type {Record<string, any>} */ e) => (COLUMNS.find((c) => c.test(e)) || { id: 'other' }).id;

/** The attempt results the journal knows (orq item 019); new keys in total.results are ignored. */
export const RESULT_KEYS = CODES.result;
/** The evidence keys of a pending entry (orq item 053). */
export const EVIDENCE_KEYS = ['item_file', 'journal', 'log', 'worktree', 'wrong_test_report'];
/** The queue file's own lists, in its order (`unlisted` is not one: orq item 135). */
export const LISTS = /** @type {const} */ (['now', 'next', 'later']);

/**
 * Who the back end itself is, as a refusal's `by` says it: `orq` before its item 123 (ADR-016),
 * `shipmaster` from it on, with no alias. A refusal by either is the back end's own, not one it
 * passed on from a tool (git, gh, shipcraft).
 */
export const SELF_NAMES = /** @type {const} */ (['shipmaster', 'orq']);
/** Whether `by` names the back end itself (either name). */
export const isSelf = (/** @type {unknown} */ by) => SELF_NAMES.some((n) => n === by);

/** An orq-error code as the app reads it: one it knows, else `refused` (orq item 082). */
export const refusalCode = (/** @type {unknown} */ c) =>
  typeof c === 'string' && /** @type {readonly string[]} */ (CODES.refusal_code).includes(c) ? c : 'refused';

// ---- shipmaster items 103 and 104: what an item's card still needs before its RED.

/** Whether the status has item 103's keys: some item carries `ready` (a shipmaster after 0.51.0). @param {unknown} status */
export const readyKnown = (status) => {
  const s = /** @type {Record<string, any>} */ (isObj(status) ? status : {});
  return arr(s.projects).some((/** @type {any} */ p) => arr(obj(p).items).some((/** @type {any} */ it) => isObj(obj(it).ready)));
};
/** An item's `ready` from the status, or null. @param {Record<string, any>} it */
export const readyOf = (it) => (isObj(it.ready) ? /** @type {Record<string, any>} */ (it.ready) : null);
/**
 * `ready` unread with no item_file_error: the status did not read the project (item 103 L8), and
 * the card may be fine; the project's `problem` says why.
 * @param {Record<string, any>} it
 */
export const projectUnread = (it) => {
  const r = readyOf(it);
  return !!r && r.complete === false && arr(r.gaps).includes('unread') && !it.item_file_error;
};
/** The blocks only main resolves: the card is complete in the checkout, but not on main yet (or main is behind). */
export const MAIN_ONLY = /** @type {const} */ (['main_unread', 'not_on_main', 'differs_from_main', 'anchor_not_on_main']);
/** Whether an item check document has item 104's keys. @param {Record<string, any>} d */
export const hasMark = (d) => typeof d.can_mark_ready === 'boolean';
/**
 * A complete card that only main keeps from being marked ready (item 104): its blocks, else null.
 * @param {Record<string, any>} d an item check document
 */
export function mainOnlyBlocks(d) {
  if (!hasMark(d) || d.can_mark_ready !== false || obj(d.ready).complete !== true) return null;
  const bl = arr(d.blocked_by).map(obj);
  return bl.length && bl.every((b) => /** @type {readonly unknown[]} */ (MAIN_ONLY).includes(b.code)) ? bl : null;
}
/**
 * The state's code as the screen shows it: `started` whose first block is item_finished is
 * `finished`; a value the app does not know (or `finished` itself) shows as `blocked`.
 * @param {unknown} state @param {unknown} blocks
 */
export function markState(state, blocks) {
  const first = /** @type {Record<string, any>} */ (obj(/** @type {any} */ (arr(/** @type {any} */ (blocks))[0])));
  if (state === 'started') return first.code === 'item_finished' ? 'finished' : 'started';
  return typeof state === 'string' && state !== 'finished' && /** @type {readonly string[]} */ (CODES.mark_state).includes(state) ? state : 'blocked';
}

// ---- shipmaster item 105: a new item file.

/** shipmaster's item id: 1 to 40 of a-z, 0-9 and _, not starting with _. @param {unknown} id */
export const isItemId = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9_]{0,39}$/.test(id);
/** shipmaster's slug (item 105): 1 to 60 of a-z and 0-9, in words joined by one -. @param {unknown} slug */
export const isItemSlug = (slug) => typeof slug === 'string' && slug.length <= 60 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);
/** The title item new writes: the slug with a space for each -, its first letter in upper case. @param {string} slug */
export const itemTitle = (slug) => {
  const t = slug.replace(/-/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};
