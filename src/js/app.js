// @ts-check
// The app shell: navigation, the top bar, the language and the screens. Every orq read goes
// through the scheduler (scheduler.js), one call at a time. A screen that throws shows an error
// card; an error anywhere else shows a banner, and both reach the app's log. A refresh that
// changes nothing touches no DOM; one that changes a part replaces only that part. main.js
// builds the app over the real window; tests build it over their own.
import { html, raw, str } from './html.js';
import { arr, obj, offeredAnswers, safeUrl, CODES, docProblem, readyKnown } from './contract.js';
import { wantsCheck } from './screens/ready.js';
import { newItemForm, formMsgs, formInfo, formReady, pathOf as projectPath } from './screens/newitem.js';
import { patch, forget } from './patch.js';
import { anchorKeep, POINTER } from './anchor.js';
import { LOCALES, makeI18n, pickLocale } from './i18n.js';
import { createScheduler } from './scheduler.js';
import { FILTER_VIEWS, emptyFilter } from './filters.js';
import { boardByOf } from './pipeline.js';
import { chips as filterChips } from './screens/fbar.js';
import { createWatch, pollWatch, markSeen, hasRunning, WATCH_POLL_MS } from './watch.js';
import { liveSay } from './screens/live.js';
import { boxReady, emptyNotes, draftKey, modeOf, needsYou, noteAgain, noteSize, noteText, parkNote, MASKED, pruneSent, reasonsWanted } from './notes.js';
import { itemOf, displayIdOf, cmd, binOf } from './ui.js';
import { outcomeCard, screenError } from './screens/errors.js';
import * as board from './screens/board.js';
import { PAGE } from './screens/paged.js';
import * as roadmap from './screens/roadmap.js';
import * as runners from './screens/runners.js';
import * as inbox from './screens/inbox.js';
import * as gargalos from './screens/gargalos.js';
import * as uso from './screens/uso.js';
import * as projetos from './screens/projetos.js';
import * as agentes from './screens/agentes.js';

/** @typedef {import('./ui.js').Ctx} Ctx */
/**
 * A screen, the queue documents it reads (`needs`), and whether it reads reports. It is drawn
 * only once every document in `needs` is there; an error on any of them shows above it, with
 * the time of the data it still shows.
 * @typedef {{ render: (c: Ctx) => unknown, needs: ('status' | 'pending')[], report?: boolean }} Screen
 */

/** @type {Record<string, Screen>} */
export const SCREENS = {
  board: { render: board.render, needs: ['status'] },
  roadmap: { render: roadmap.render, needs: ['status'] },
  runners: { render: runners.render, needs: ['status'], report: true },
  inbox: { render: inbox.render, needs: ['pending'] },
  gargalos: { render: gargalos.render, needs: ['status', 'pending'], report: true },
  // Usage and Agents show only reports, but the projects to report on come from the status.
  uso: { render: uso.render, needs: ['status'], report: true },
  projetos: { render: projetos.render, needs: ['status'] },
  agentes: { render: agentes.render, needs: ['status'], report: true },
};
const NAV = /** @type {const} */ ([
  ['nav.operation', ['board', 'roadmap', 'runners', 'inbox', 'gargalos', 'uso']],
  ['nav.backstage', ['projetos', 'agentes']],
]);
/** Prototype screens outside this app's scope yet: shown, disabled. */
const LATER = /** @type {const} */ ([
  ['nav.pm', 'tag.control'],
  ['nav.doctor', 'tag.doctor'],
  ['nav.settings', 'tag.next'],
]);

/** SVG paths written in this file, never data. */
/** @type {Record<string, string>} */
const ICONS = {
  board:
    '<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="9.5" y="4" width="5" height="11" rx="1.5"/><rect x="16" y="4" width="5" height="14" rx="1.5"/>',
  inbox: '<path d="M3 13l3-8h12l3 8v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 13h5l1 2.5h6l1-2.5h5"/>',
  uso: '<circle cx="12" cy="12" r="9"/><path d="M12 6.5v11M15 9.6c0-1.3-1.3-2-3-2s-3 .7-3 2 1.3 1.9 3 2.4 3 1.1 3 2.4-1.3 2-3 2-3-.7-3-2"/>',
  roadmap: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  runners:
    '<rect x="6" y="6" width="12" height="12" rx="2.5"/><path d="M9.5 2.5v3.5M14.5 2.5v3.5M9.5 18v3.5M14.5 18v3.5M2.5 9.5H6M2.5 14.5H6M18 9.5h3.5M18 14.5h3.5"/>',
  gargalos: '<path d="M4 20h16M7 16v-5M12 16V5M17 16V9"/>',
  projetos: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  agentes: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 9.5l3 2.5-3 2.5M13 14.5h4"/>',
  reload: '<path d="M4 5v5h5M4.6 10A8 8 0 1 1 5 15"/>',
};
const ico = (/** @type {string} */ k) => raw('<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[k] || '') + '</svg>');

/**
 * @typedef {{
 *   invoke: import('./tauri.js').Invoke | null,
 *   storage: { get: (k: string) => string | null, set: (k: string, v: string) => void },
 *   languages: readonly string[],
 *   pollMs?: number,
 *   reportMs?: number,
 *   fatalMs?: number,
 *   answerBusyMs?: number,
 *   answerBusyBudgetMs?: number,
 *   unusableWaitMs?: number,
 *   watchPollMs?: number,
 *   now?: () => number,
 * }} Env
 */

/** How long the log keeps quiet about a message it already has. */
// eslint-disable-next-line orq/no-prose -- a key name (KeyboardEvent.key), never shown
const ESCAPE = 'Escape';
// eslint-disable-next-line orq/no-prose -- key names (KeyboardEvent.key), never shown
const ENTER = 'Enter',
  SPACE = ' ';
/** Where the dismissed requests nobody read are kept (project, item and time, never the text), and how many. */
const SEEN_KEY = 'missed_changes';
const SEEN_MAX = 50;
const LOG_AGAIN_MS = 10 * 60_000;
/** How long an answer waits for the call slot while reads hold it: the longest read (report
 * and pending, 90 s) and a margin. Spent in answerBusyMs steps, "Answering…" meanwhile. */
const ANSWER_BUSY_BUDGET_MS = 100_000;
/** Summary forms sent ready to the backend: "and n more" for n = 1…NOTICE_FORMS. */
const NOTICE_FORMS = 50;
/** Who signs the app's own refusals (commands.rs APP). */
const APP_BY = 'orq-desktop';
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
/** A value for a CSS attribute selector in double quotes. */
const cssEsc = (/** @type {string} */ s) => s.replace(/["\\]/g, '\\$&');
/** Messages the log remembers for that; past this many it forgets them all. */
const LOG_KEYS = 200;
/** Longest message sent to the log (the backend cuts at 2,000 after escaping). */
const LOG_MAX_CHARS = 4000;
/** How long a toast stays. */
const TOAST_MS = 3200;

/** @param {string | null} text @returns {Set<string>} */
function readSeen(text) {
  try {
    return new Set(arr(JSON.parse(text || '[]')).map(String));
  } catch {
    return new Set();
  }
}

/** Text from an error for the log and the banner: the stack when there is one. */
const errText = (/** @type {unknown} */ e) => (e instanceof Error ? e.stack || e.message : String(e));

/** The Flotilla mark (the brand's logo-22.svg, the optical 22 px drawing): two follower hulls and the lead. Drawn at 22 px, never scaled. */
const MARK = raw(
  '<svg viewBox="0 0 22 22" width="22" height="22" focusable="false" data-mark="flotilla">' +
    '<path class="follow" d="M9.5 5.25Q6.25 1.75 3 1.75L5.5 5.25L3 8.75Q6.25 8.75 9.5 5.25Z"/>' +
    '<path class="follow" d="M9.5 16.75Q6.25 13.25 3 13.25L5.5 16.75L3 20.25Q6.25 20.25 9.5 16.75Z"/>' +
    '<path class="lead" d="M19.5 11Q15 6.25 10.5 6.25L13.25 11L10.5 15.75Q15 15.75 19.5 11Z"/>' +
    '</svg>',
);

/** @param {Env} env */
export function createApp(env) {
  const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
  const UI = {
    view: 'board',
    project: 'all',
    /** @type {any} */ info: null,
    /** @type {string | null} */ fatal: null,
    /** When the fatal error happened and in which cycle: see cycle(). */
    fatalAt: 0,
    fatalCycle: 0,
    cycles: 0,
    /** The answer being confirmed or sent, and the last one that did not go through (Inbox). */
    /** @type {import('./ui.js').AnswerState['ask']} */ ask: null,
    /** @type {import('./ui.js').AnswerState['last']} */ lastAnswer: null,
    /** The note being written, the drafts and the notes sent (notes.js): in memory only, never stored. */
    notes: { ...emptyNotes(), seen: readSeen(env.storage.get(SEEN_KEY)) },
    /** Each answer's number: a result for an older one is dropped. */
    answerSeq: 0,
    /** Whether the backend took the notices' words: until then it says nothing. */
    /** @type {'none' | 'sending' | 'ok' | 'failed'} */ noticeConfig: 'none',
    /** After an answer that may have reached orq: off until a good pending read of that queue. */
    /** @type {{ queue: string, pending: unknown } | null} */ answerLock: null,
    /** The board or roadmap card whose side panel is open ("project/item"), or none. */
    /** @type {string | null} */ detail: null,
    /** "Ao vivo" of the open panel's item (orq watch, orq item 117), or none. */
    /** @type {import('./watch.js').WatchState | null} */ watch: null,
    /** Running cards whose orq watch lists a running session (their "ao vivo"), by panel key. */
    /** @type {Set<string>} */ liveHints: new Set(),
    /** The installed orq has no `watch`: no card gets "ao vivo", and the hints are not read. */
    noWatch: false,
    /** The last `shipmaster item check` of the open panel's item and of each complete card (shipmaster items 103 and 104), by panel key. */
    /** @type {Map<string, import('./ui.js').ItemCheckRead>} */ checks: new Map(),
    /** The installed shipmaster has no `item check` (0.51.0 answers with its usage line): not read again until another queue opens. */
    noCheck: false,
    /** Whether the installed shipmaster has `item new` (shipmaster item 105): null until its probe answers. */
    /** @type {boolean | null} */ newOk: null,
    /** The files `item new` wrote while the window is open, by panel key: the status lists only the queue file. */
    /** @type {Map<string, import('./ui.js').NewFile>} */ newFiles: new Map(),
    /** The "Novo item" form, while it is open. */
    /** @type {import('./ui.js').NewItemForm | null} */ ni: null,
    /** The filter bar's state (Quadro, Roadmap, Precisa de você): in memory only, kept across screens. */
    f: emptyFilter(),
    /** The filter menu open now ('areas' or 'reasons'), if any. */
    /** @type {string | null} */ fOpen: null,
    /** The Board's columns, kept like the language: 'state' or 'phase'. */
    boardBy: boardByOf(env.storage.get('board_by')),
    /** How many cards each long list shows (paged.js PAGE when absent). In memory only. */
    /** @type {Record<string, number>} */ more: {},
  };
  const now = env.now || Date.now;
  /** How long a fatal banner stays at least, so an error from the background is still there when the person comes back. */
  const fatalMs = env.fatalMs ?? 60_000;
  /** Answers: the wait before trying a busy call again, and before the one retry of answers_unusable. */
  const answerBusyMs = env.answerBusyMs ?? 300;
  const answerBusyTries = Math.max(1, Math.ceil((env.answerBusyBudgetMs ?? ANSWER_BUSY_BUDGET_MS) / answerBusyMs));
  const unusableWaitMs = env.unusableWaitMs ?? 1500;
  /** How often the open panel reads orq watch; 0 or less: only when asked (tests call watchTick). */
  const watchPollMs = env.watchPollMs ?? WATCH_POLL_MS;
  /** Catalog keys that are missing go to the log (through `log`, declared below, called later). */
  const i18nOpts = { onMissing: (/** @type {string} */ text) => log('warn', text) };
  let i = makeI18n(pickLocale(env.storage.get('locale'), env.languages), i18nOpts);

  /**
   * Messages already logged, with when: a screen that throws throws on every redraw, and the
   * log gets it once per `LOG_AGAIN_MS`.
   * @type {Map<string, number>}
   */
  const logged = new Map();
  /** One line in the app's log, once per distinct message; never throws, never waits. */
  const log = (/** @type {'error' | 'warn'} */ level, /** @type {string} */ message) => {
    const text = message.slice(0, LOG_MAX_CHARS);
    // Keyed by the first line: the same error reached from another caller has another stack.
    const key = text.split('\n', 1)[0];
    const t = now();
    const last = logged.get(key);
    if (!env.invoke || (last !== undefined && t - last < LOG_AGAIN_MS)) return;
    if (logged.size >= LOG_KEYS) logged.clear();
    logged.set(key, t);
    env.invoke('log_front', { level, message: text }).catch(() => {});
  };

  const sched = createScheduler({
    read: async (sub, path) => {
      if (!env.invoke) return { kind: 'invalid_request', detail: i.t('err.no_backend') };
      const out = await env.invoke('orq_read', { sub, path });
      // orq missing or unstartable: the config may have changed, so read app_info again.
      if (out && (out.kind === 'not_found' || out.kind === 'spawn_failed')) await refreshInfo();
      return out;
    },
    onChange: () => later(),
    onBadDoc: (sub, path, problem) => log('warn', 'orq ' + sub + ' ' + path + ' answered ok, but the app refuses the document: ' + problem),
    pollMs: env.pollMs,
    reportMs: env.reportMs,
    // Why a fix ran is only in the report: read for the projects "Needs you" lacks it of.
    alsoReport: () => (UI.view === 'inbox' ? reasonsWanted(sched.state.status, sched.state.pending, sched.reportView('all').list) : []),
  });

  async function refreshInfo() {
    if (!env.invoke) return;
    try {
      UI.info = await env.invoke('app_info');
      // A notice was clicked (the backend brought the window to the front): open "Needs you".
      if (UI.info && UI.info.notice_clicked) openNeedsYou();
    } catch (e) {
      // The backend did not answer: not the same as "orq not found".
      UI.info = { ...(UI.info || {}), info_error: String(e) };
      log('error', 'app_info failed: ' + String(e));
    }
  }

  /**
   * The app's first write (the second is item new, shipmaster item 105): `orq answer` through the backend, which checks it against the last
   * good pending again (slot first, then the check) and runs orq on the queue file that
   * pending printed.
   *
   * Each answer is a request with its own number, queue and queue generation. A result that
   * comes back after the queue changed, or after another answer started, is dropped (logged),
   * never shown on the new queue; a retry stays on its own queue. While a call runs, and after
   * any answer until a good pending read, the answer buttons are off. "Busy" (a read holds
   * the call slot) is tried again a few times; answers_unusable once, after a short wait, as
   * orq item 082's table says; then the refusal shows.
   *
   * `note` (orq item 145) goes to the backend as its own argument, and from there to orq by
   * standard input; no log line here has it, nor what orq printed when it failed. The text
   * leaves the box only once orq says it took it. `boxed`: it comes from the message box, which a
   * verdict does with no note too.
   * @param {string} id @param {string} choice @param {string} [note] @param {boolean} [boxed]
   */
  async function sendAnswer(id, choice, note, boxed = note !== undefined) {
    if (UI.ask && UI.ask.phase === 'busy') return; // a double click, or a second answer
    const req = { seq: ++UI.answerSeq, queue: sched.state.queue, gen: sched.state.gen, id, choice };
    const current = () => UI.answerSeq === req.seq && sched.state.queue === req.queue && sched.state.gen === req.gen;
    const open = boxed ? UI.notes.open : null;
    UI.ask = { id, choice, phase: 'busy', note: boxed };
    UI.lastAnswer = null;
    render();
    /** @type {any} */
    let out;
    let unusableTried = false;
    for (let busyTries = 0; ;) {
      try {
        out = env.invoke
          ? await env.invoke('orq_answer', { queue: req.queue, id, choice, ...(note !== undefined ? { note } : {}) })
          : { kind: 'invalid_request', detail: i.t('err.no_backend') };
      } catch (e) {
        // The call to the backend itself failed: orq may have run.
        out = { kind: 'uncertain', reason: 'ipc_failed', detail: String(e) };
      }
      if (!current()) break;
      const code = out && out.refusal && out.refusal.code;
      if (out && out.kind === 'busy' && busyTries++ < answerBusyTries) {
        await sleep(answerBusyMs);
        if (!current()) break;
        continue;
      }
      if (code === 'answers_unusable' && !unusableTried) {
        unusableTried = true;
        await sleep(unusableWaitMs);
        if (!current()) break;
        continue;
      }
      break;
    }
    if (!current()) {
      log('warn', 'orq answer ' + id + ' ' + choice + ' came back after the queue or the answer changed; dropped: ' + describe(out, boxed));
      // Not shown on the new queue's screen, but a write that did (or may have) happen is said.
      const kind = out && out.kind;
      if (kind === 'ok') answered(req, out, open, note);
      if (kind === 'ok' || kind === 'uncertain')
        toast(i.t(kind === 'ok' ? 'answer.dropped_ok' : 'answer.dropped_uncertain', { id, choice: i.t(inbox.answerLabel(choice)), queue: req.queue }));
      return;
    }
    UI.ask = null;
    // The app's own refusals (by orq-desktop) never ran orq either: no lock after them.
    const byApp = !!(out && out.kind === 'refused' && out.refusal && out.refusal.by === APP_BY);
    const ran = !(out && (out.kind === 'busy' || out.kind === 'invalid_request' || out.kind === 'not_found' || out.kind === 'spawn_failed' || byApp));
    // After an answer that may have reached orq, the buttons wait for a good pending read.
    if (ran) UI.answerLock = { queue: req.queue, pending: sched.state.pending };
    if (out && out.kind === 'ok') {
      UI.lastAnswer = null;
      toast(open ? i.t(DONE[open.mode], { id }) : i.t('answer.done', { id, choice: i.t(inbox.answerLabel(choice)) }));
      answered(req, out, open, note);
    } else {
      // `before`: the pending shown now; the re-read message is derived from it (rereadOf).
      UI.lastAnswer = {
        seq: req.seq,
        queue: req.queue,
        id,
        choice,
        out,
        reread: 'reading',
        reading: true,
        before: sched.state.pending,
        unusableTried,
        note: boxed,
        noted: note !== undefined,
      };
      log('warn', 'orq answer ' + id + ' ' + choice + ' did not go through: ' + describe(out, boxed));
    }
    render();
    focusAfterAnswer(id);
    const card = document.querySelector('[data-answer-result="' + cssEsc(id) + '"]');
    if (card) announce(card.textContent || '');
    await sched.refresh();
    if (UI.answerSeq !== req.seq || sched.state.queue !== req.queue) return;
    if (UI.lastAnswer && UI.lastAnswer.seq === req.seq) UI.lastAnswer.reading = false;
    render();
    focusAfterAnswer(id);
  }

  /**
   * orq took an answer. A note goes from the box (or its draft) to the notes sent; any answer
   * to the same entry replaces the note sent before it (orq item 145: the last answer counts).
   * @param {{ queue: string, id: string, choice: string }} req @param {any} out @param {import('./notes.js').OpenNote | null} open @param {string} [note]
   */
  function answered(req, out, open, note) {
    const s = UI.notes;
    s.sent = s.sent.filter((m) => !(m.queue === req.queue && (m.id === req.id || (open && m.project === open.project && m.item === open.item))));
    if (!open) return;
    const text = note || '';
    if (s.open === open) s.open = null;
    s.drafts.delete(draftKey(open.queue, open));
    const here = sched.state.queue === req.queue;
    const at = String(obj(obj(out.doc).answer).at || '');
    const answered = String(obj(out.doc).text || '');
    s.texts.set(draftKey(open.queue, open), { at, text, answered });
    s.sent.push({
      ...open,
      text,
      choice: req.choice,
      answered,
      at,
      before: here ? sched.state.pending : null,
      beforeStatus: here ? sched.state.status : null,
    });
  }

  /** What the toast says once a message is taken. */
  const DONE = { retry: 'note.done', judge: 'note.done_judge', change: 'note.done_change' };

  /** An outcome for the log: its kind, and an uncertain one's reason and (never after a note) detail. @param {any} out @param {boolean} noted */
  const describe = (out, noted) =>
    String(out && out.kind) + (out && out.kind === 'uncertain' ? ' (' + String(out.reason) + (noted ? '' : ': ' + String(out.detail)) + ')' : '');

  /** Opens the note box on an entry, with its draft, or `text`. @param {string} id @param {string} [text] */
  function openNote(id, text) {
    const e = arr(obj(/** @type {any} */ (sched.state.pending)).entries)
      .map(obj)
      .find((x) => x.id === id);
    const mode = modeOf(e);
    if (!e || !mode || answersLocked() || (UI.ask && UI.ask.phase === 'busy')) return;
    const queue = sched.state.queue;
    parkNote(UI.notes);
    const key = draftKey(queue, e);
    const draft = UI.notes.drafts.get(key);
    UI.notes.drafts.delete(key);
    UI.notes.open = { queue, id, project: e.project, item: e.item ?? null, text: draft || text || '', mode, choice: mode === 'judge' ? '' : mode };
    UI.ask = null;
    UI.lastAnswer = null;
    render();
    const box = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('notetext'));
    if (box) {
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    }
  }
  /** Closes the box; `keep`: its text stays as a draft. @param {boolean} keep */
  function closeNote(keep) {
    const open = UI.notes.open;
    if (!open || (UI.ask && UI.ask.phase === 'busy')) return;
    if (keep) parkNote(UI.notes);
    UI.notes.open = null;
    if (UI.lastAnswer && UI.lastAnswer.note) UI.lastAnswer = null;
    render();
    const back = /** @type {HTMLElement | null} */ (document.querySelector('[data-key="note-open-' + cssEsc(open.id) + '"]'));
    (back || $('view')).focus();
  }
  function sendNote() {
    const open = UI.notes.open;
    if (!open || open.queue !== sched.state.queue || answersLocked() || !boxReady(open)) return;
    sendAnswer(open.id, open.choice, open.text.trim() ? noteText(open.text) : undefined, true);
  }

  /**
   * The re-read message, from the real state each time it is drawn: reading while the refresh
   * after the answer runs; then "read again" only if a good pending read landed after the
   * answer (a new document, no pending error), else "failed", until a later good read.
   * @param {NonNullable<typeof UI.lastAnswer>} l
   * @returns {'reading' | 'ok' | 'failed'}
   */
  const rereadOf = (l) => (l.reading ? 'reading' : !sched.state.err.pending && sched.state.pending !== l.before ? 'ok' : 'failed');

  /** Says a text once in the page's #announce region (role=status, outside the redrawn view). @param {string} text */
  function announce(text) {
    const el = document.getElementById('announce');
    if (!el) return;
    el.textContent = '';
    el.textContent = text.replace(/\s+/g, ' ').trim();
  }

  /**
   * Focus after an answer, in a set place: its result card if there is one, else the entry's
   * card, else the view. Never taken from the top bar (the queue field, the language): only
   * when the focus is nowhere or already in the view. @param {string} id
   */
  function focusAfterAnswer(id) {
    const act = document.activeElement;
    const view = $('view');
    if (act && act !== document.body && !view.contains(act)) return;
    const el = /** @type {HTMLElement | null} */ (
      document.querySelector('[data-answer-result="' + cssEsc(id) + '"]') ||
        document.querySelector('[data-sent="' + cssEsc(id) + '"]') ||
        document.querySelector('[data-key="entry-' + cssEsc(id) + '"]')
    );
    (el || view).focus();
  }

  /**
   * A confirmation for a choice the shown pending no longer offers (the entry left, or its
   * answers changed in a background read) is closed, and the focus goes to the entry.
   * @returns {string | null} the id whose confirmation closed
   */
  function pruneAsk() {
    const ask = UI.ask;
    if (!ask || ask.phase !== 'confirm') return null;
    const e = arr(obj(/** @type {any} */ (sched.state.pending)).entries)
      .map(obj)
      .find((x) => x.id === ask.id);
    const offered = e ? offeredAnswers(e) : null;
    if (offered && offered.includes(ask.choice)) return null;
    log('warn', 'answer ' + ask.id + ' ' + ask.choice + ': no longer offered; the confirmation closed');
    UI.ask = null;
    return ask.id;
  }

  /** The answer buttons are off while the lock's pending is still the one shown. */
  function answersLocked() {
    const l = UI.answerLock;
    if (!l) return false;
    if (sched.state.queue !== l.queue || (sched.state.pending !== l.pending && !sched.state.err.pending)) {
      UI.answerLock = null;
      return false;
    }
    return true;
  }

  /** Closes an answer's confirmation and gives the focus back to the button that opened it. */
  function closeConfirm() {
    const ask = UI.ask;
    UI.ask = null;
    render();
    if (!ask) return;
    const back = /** @type {HTMLElement | null} */ (
      document.querySelector('[data-act="answer"][data-id="' + cssEsc(ask.id) + '"][data-v="' + cssEsc(ask.choice) + '"]')
    );
    if (back) back.focus();
  }

  /**
   * Notices of new pending entries are decided and sent by the backend (src-tauri notices.rs),
   * which keeps reading pending while this page sleeps (a hidden WebView holds its timers).
   * The page only says whether they are on, and their words in the person's language, from
   * this catalog: at start, on the switch and on a language change.
   */
  function sendNoticeConfig() {
    if (!env.invoke) return;
    const config = noticeConfig();
    UI.noticeConfig = 'sending';
    env.invoke('notices_config', { config }).then(
      () => {
        UI.noticeConfig = 'ok';
        renderTop();
      },
      (e) => {
        // Not taken: the backend says nothing until it has the words. Said beside the
        // switch, and sent again at the next cycle.
        UI.noticeConfig = 'failed';
        log('warn', 'notices_config failed: ' + String(e));
        renderTop();
      },
    );
  }

  /**
   * What the backend needs to say a notice in the person's language (notices.rs NoticeText):
   * the templates with `{project}`, `{item}` and `{reason}`, the label of each reason and of a
   * missing one, and the summary ready for each count (the catalog's plural rule and number
   * format), up to NOTICE_FORMS, then `more_many`.
   */
  function noticeConfig() {
    const text = {
      title: i.t('notice.title'),
      body: i.t('notice.body'),
      body_project: i.t('notice.body_project'),
      more: Array.from({ length: NOTICE_FORMS }, (_, k) => i.t('notice.more', { n: k + 1 })),
      more_many: i.t('notice.more_many', { n: NOTICE_FORMS }),
      none: i.t('common.none'),
      reasons: Object.fromEntries(CODES.reason.map((c) => [c, i.label('reason', c)])),
    };
    return { on: noticesOn(), text };
  }

  const noticesOn = () => env.storage.get('notices') !== 'off';

  /** A clicked notice: "Needs you" with every project, so the new entry is not filtered out. */
  function openNeedsYou() {
    UI.project = 'all';
    if (UI.view !== 'inbox') go('inbox');
    else render();
  }

  function toast(/** @type {string} */ msg) {
    const d = document.createElement('div');
    d.className = 'toast';
    d.textContent = msg;
    $('toasts').appendChild(d);
    setTimeout(() => d.remove(), TOAST_MS);
  }

  /** @returns {Ctx} */
  function ctx() {
    const v = sched.reportView(UI.project);
    const answer = {
      queue: sched.state.queue,
      ask: UI.ask,
      last: UI.lastAnswer && { ...UI.lastAnswer, reread: rereadOf(UI.lastAnswer) },
      locked: answersLocked(),
      session: !!(UI.info && UI.info.in_agent_session),
    };
    return {
      i,
      scope: UI.project,
      status: sched.state.status,
      pending: sched.state.pending,
      reports: v.list,
      info: UI.info,
      answer,
      notes: UI.notes,
      now: now(),
      detail: UI.detail,
      watch: UI.watch,
      liveHints: UI.liveHints,
      view: UI.view,
      filter: UI.f,
      fOpen: UI.fOpen,
      boardBy: UI.boardBy,
      more: UI.more,
      prSeen: prSeen(),
      checks: UI.checks,
      noCheck: UI.noCheck,
      newOk: UI.newOk === true,
      newFiles: UI.newFiles,
    };
  }

  // The last PR each item showed in a pending read of this queue (2026-12-20): a refusal that
  // took the `pr` off the entry still names it. Kept while the app is open, per queue file.
  /** @type {{ queue: string, doc: unknown, seen: Map<string, { number: number, url: string | null }> }} */
  const seenPrs = { queue: '', doc: null, seen: new Map() };
  function prSeen() {
    const { queue, pending } = sched.state;
    if (seenPrs.queue !== queue) Object.assign(seenPrs, { queue, doc: null, seen: new Map() });
    if (pending && seenPrs.doc !== pending) {
      seenPrs.doc = pending;
      for (const e of arr(obj(pending).entries).map(obj)) {
        const pr = obj(e.pr);
        if (e.item != null && Number.isInteger(pr.number)) seenPrs.seen.set(e.project + '/' + e.item, { number: pr.number, url: safeUrl(pr.url) });
      }
    }
    return seenPrs.seen;
  }

  function renderNav() {
    const s = sched.state;
    const projects = s.status
      ? arr(s.status.projects)
          .map(obj)
          .map((p) => String(p.name))
      : [];
    if (UI.project !== 'all' && s.status && !projects.includes(UI.project)) UI.project = 'all';
    const need = s.pending
      ? arr(s.pending.entries)
          .map(obj)
          .filter((e) => needsYou(s.status, e) && (UI.project === 'all' || e.project === UI.project)).length
      : 0;
    const item = (/** @type {string} */ id) =>
      html`<button
        class="navitem ${UI.view === id ? 'on' : ''}"
        data-act="go"
        data-v="${id}"
        data-key="${'nav-' + id}"
        ${UI.view === id ? raw('aria-current="page"') : ''}
      >
        ${ico(id)}${i.t('nav.' + id)}${id === 'inbox' && need ? html`<span class="count">${i.num(need)}</span>` : ''}
      </button>`;
    const front = UI.info && UI.info.front ? i.t('nav.front', { hash: String(UI.info.front).slice(0, 7) }) : '';
    const markup = str(
      html`<div class="brand">
          <span class="logo" aria-hidden="true">${MARK}</span
          ><span>${i.t('nav.app')}<small title="${i.t('nav.front_tip')}">${i.t('nav.mode')}${front}</small></span>
        </div>
        <div class="navgroup">${i.t('nav.projects')}</div>
        ${['all', ...projects].map(
          (n) =>
            html`<button
              class="navitem proj ${UI.project === n ? 'sel' : ''}"
              data-act="project"
              data-v="${n}"
              data-key="${'proj-' + n}"
              aria-pressed="${UI.project === n ? 'true' : 'false'}"
            >
              <span class="pdot${n === 'all' ? ' all' : ''}"></span><span class="pname">${n === 'all' ? i.t('nav.all') : n}</span>
            </button>`,
        )}
        ${NAV.map(
          ([g, ids]) =>
            html`<div class="navgroup">${i.t(g)}</div>
              ${ids.map(item)}`,
        )}
        <div class="navgroup">${i.t('nav.later')}</div>
        ${LATER.map(([n, tag]) => html`<button class="navitem dim" disabled title="${i.t(tag)}">${i.t(n)}</button>`)}`,
    );
    patch($('nav'), markup);
  }

  /**
   * The top bar is built once per language. The queue field shows the active queue until the
   * person types; then it keeps their draft until they open it (submit) or clear it.
   */
  function renderTop() {
    if (!document.getElementById('qf')) {
      $('top').innerHTML = str(
        html`<form class="row grow gap6" data-form="queue">
            <label class="small muted" for="qf">${i.t('top.queue')}</label
            ><input id="qf" data-key="queue" type="text" class="grow mono small qf" spellcheck="false" /><button class="btn sm" type="submit">
              ${i.t('top.open')}
            </button>
          </form>
          <select id="lang" class="small" aria-label="${i.t('top.language')}">
            ${LOCALES.map((l) => html`<option value="${l}">${i.t('lang.' + l)}</option>`)}
          </select>
          <button class="btn sm toggle" id="noticebtn" data-act="notices" title="${i.t('notice.toggle_tip')}" aria-describedby="noticetip noticestate">
            ${i.t('notice.label')}</button
          ><span class="sr-only" id="noticetip">${i.t('notice.toggle_tip')}</span><span class="small muted" id="noticestate"></span>
          <span class="small muted" id="readstate"></span
          ><button class="btn icon" id="reloadbtn" data-act="reload" title="${i.t('top.reload')}" aria-label="${i.t('top.reload')}">${ico('reload')}</button>`,
      );
    }
    const qf = /** @type {HTMLInputElement} */ ($('qf'));
    // Never under the person's cursor: while the field has focus, what is in it is theirs.
    if (qf.dataset.draft !== 'yes' && document.activeElement !== qf && qf.value !== sched.state.queue) qf.value = sched.state.queue;
    /** @type {HTMLSelectElement} */ ($('lang')).value = i.locale;
    const s = sched.state;
    $('readstate').textContent = s.busy ? i.t('top.reading') : i.t('top.read_at', { at: s.at.status ? i.timeSec(s.at.status) : i.t('top.never') });
    /** @type {HTMLButtonElement} */ ($('reloadbtn')).disabled = s.busy;
    const nb = $('noticebtn');
    // One fixed label; the state is aria-pressed (and its look), never said twice.
    nb.setAttribute('aria-pressed', noticesOn() ? 'true' : 'false');
    $('noticestate').textContent = !noticesOn() ? '' : UI.noticeConfig === 'failed' ? i.t('notice.not_active') : i.t('notice.system_decides');
  }

  /**
   * The filter bar, on Quadro, Roadmap and Precisa de você. The search field is built once (per
   * language), so typing never loses the caret; the chips are patched on each redraw.
   */
  function renderFbar() {
    const fb = document.getElementById('fbar');
    if (!fb) return; // a page without the bar
    const show = FILTER_VIEWS.includes(UI.view) && !!sched.state.queue;
    fb.hidden = !show;
    if (!show) return;
    if (!document.getElementById('fq')) {
      fb.innerHTML = str(
        html`<span class="fsearch"
            ><input id="fq" data-key="fq" type="text" autocomplete="off" spellcheck="false" title="${i.t('filter.search_tip')}" /><button
              class="fqx"
              id="fqx"
              data-act="f-qclear"
              aria-label="${i.t('filter.clear_q')}"
              hidden
            >
              ×
            </button></span
          ><span id="fchips" class="row gap6"></span>`,
      );
    }
    const fq = /** @type {HTMLInputElement} */ ($('fq'));
    if (document.activeElement !== fq && fq.value !== UI.f.q) fq.value = UI.f.q;
    const ph = UI.view === 'inbox' ? i.t('filter.search_inbox') : i.t('filter.search');
    fq.placeholder = ph;
    fq.setAttribute('aria-label', ph);
    $('fqx').hidden = !fq.value;
    patch($('fchips'), str(filterChips(ctx())));
  }
  /** A filter changed: the bar and the screen. */
  function filtered() {
    $('view').scrollTop = 0;
    render();
  }
  function clearFilters() {
    UI.f = emptyFilter();
    UI.fOpen = null;
    const fq = /** @type {HTMLInputElement | null} */ (document.getElementById('fq'));
    if (fq) fq.value = '';
    filtered();
  }

  function setupProblem() {
    const info = UI.info || {};
    return html`${
      info.orq_error
        ? html`<div class="card refusal" data-kind="not_found">
            <b>${i.t('setup.no_orq', { bin: binOf({ info: UI.info }) })}</b>
            <p class="small mono">${info.orq_error}</p>
            <p class="small">${i.t('setup.no_orq_hint', { file: info.config_file || 'config.json', bin: binOf({ info: UI.info }) })}</p>
            ${info.platform === 'windows' ? html`<p class="small" data-wsl-hint>${i.t('setup.no_orq_wsl_hint', { bin: binOf({ info: UI.info }) })}</p>` : ''}
          </div>`
        : ''
    }
    ${
      info.info_error
        ? html`<div class="attention" data-kind="info_error"><b>${i.t('setup.info_failed')}</b> <span class="mono small">${info.info_error}</span></div>`
        : ''
    }
    ${info.config_error ? html`<div class="attention"><b>${i.t('setup.bad_config')}</b> <span class="mono small">${info.config_error}</span></div>` : ''}
    ${
      UI.fatal
        ? html`<div class="attention" data-kind="app_error">
            <b>${i.t('err.app')}</b>
            <pre class="small pre">${UI.fatal}</pre>
          </div>`
        : ''
    }`;
  }

  const errBlock = (/** @type {string} */ what, /** @type {any} */ out, /** @type {number} */ had) =>
    html`${outcomeCard(i, what, out)}${had ? html`<p class="small muted" data-stale>${i.t('err.stale', { at: i.timeSec(had) })}</p>` : ''}`;

  /** The view as keyed regions: patch() replaces only the regions whose markup changed. */
  function viewMarkup() {
    const s = sched.state;
    const v = SCREENS[UI.view] || SCREENS.board;
    /** @type {[string, unknown][]} */
    const parts = [['setup', setupProblem()]];
    const out = () => str(parts.map(([k, m]) => html`<div data-region="${k}">${m}</div>`));
    if (!s.queue) {
      parts.push([
        'queue',
        html`<div class="card" data-empty="queue">
          <b>${i.t('setup.no_queue')}</b>
          <p class="small muted">${i.t('setup.no_queue_hint')}</p>
        </div>`,
      ]);
      return out();
    }
    // Every document the screen needs: its error (with the age of what is still shown), and
    // the screen waits until all are there.
    let missingDoc = false;
    for (const d of v.needs) {
      const err = s.err[d];
      if (err) parts.push(['err-' + d, errBlock(cmd({ info: UI.info }, 'orq ' + d + ' ' + s.queue + ' --json'), err, s[d] ? s.at[d] : 0)]);
      if (!s[d]) {
        missingDoc = true;
        if (!err) parts.push(['loading-' + d, html`<p class="muted" data-loading>${i.t('ui.reading', { cmd: cmd({ info: UI.info }, 'orq ' + d) })}</p>`]);
        else if (d === 'status' && v.report) parts.push(['needs-status', html`<p class="small muted">${i.t('err.report_needs_status')}</p>`]);
      }
    }
    if (missingDoc) return out();
    if (v.report) {
      for (const r of sched.reportErrors(UI.project))
        parts.push(['err-report-' + r.project, errBlock(cmd({ info: UI.info }, 'orq report ' + r.project + ' --json'), r.err, r.at)]);
      const rv = sched.reportView(UI.project);
      if (rv.noRuns.length) parts.push(['no-runs', html`<p class="small muted" data-no-runs>${i.t('ui.no_runs', { list: i.list(rv.noRuns) })}</p>`]);
      if (rv.list && rv.waiting.length)
        parts.push(['partial', html`<p class="small muted" data-partial>${i.t('ui.partial', { list: i.list(rv.waiting) })}</p>`]);
    }
    try {
      parts.push(['screen', v.render(ctx())]);
    } catch (e) {
      log('error', 'screen ' + UI.view + ': ' + errText(e));
      parts.push(['screen', screenError(i, e)]);
    }
    if (v.report) parts.push(['note', html`<p class="small muted mt12">${i.t('ui.report_note')}</p>`]);
    return out();
  }

  /** A composition (a dead key, an input method) is under way in the note: a redraw would break it. */
  let composing = false;

  // 2026-12-20: between pressing and releasing the mouse button on the view, nothing moves; the
  // redraw a read asked for in between comes right after the click.
  const press = { on: false, owed: false };
  /** A redraw that no click asked for (a read, a poll): held while a button is pressed. */
  function later() {
    if (press.on) press.owed = true;
    else render();
  }
  function pressEnd() {
    if (!press.on) return;
    // The click comes right after pointerup, in the same task: release after it.
    setTimeout(() => {
      press.on = false;
      if (press.owed) {
        press.owed = false;
        render();
      }
    }, 0);
  }
  document.addEventListener(
    'pointermove',
    (ev) => {
      Object.assign(POINTER, { x: ev.clientX, y: ev.clientY, in: true });
      if (press.on && ev.buttons === 0) pressEnd();
    },
    { passive: true, capture: true },
  );
  document.addEventListener(
    'pointerdown',
    (ev) => {
      Object.assign(POINTER, { x: ev.clientX, y: ev.clientY, in: true });
      const t = /** @type {HTMLElement | null} */ (ev.target);
      if (ev.button === 0 && t && t.closest && t.closest('#view')) press.on = true;
    },
    true,
  );
  document.documentElement.addEventListener('pointerleave', () => {
    POINTER.in = false;
    pressEnd();
  });
  for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, pressEnd, true);
  window.addEventListener('blur', pressEnd);

  /** The screen the last render drew: the card under the pointer is kept in place only on the same screen. */
  let drawn = '';
  function render() {
    if (composing) return;
    try {
      pruneSent(UI.notes, sched.state.queue, sched.state.pending, sched.state.status);
      const closed = pruneAsk();
      const inDialog = !!(closed && document.activeElement && document.activeElement.closest('[role="dialog"]'));
      renderNav();
      renderTop();
      renderFbar();
      const same = drawn === UI.view;
      drawn = UI.view;
      const draw = () => {
        // patch() keeps the scroll of the view and of the boards (sideways) before the anchor measures.
        patch($('view'), viewMarkup());
        const box = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('notetext'));
        if (box && UI.notes.open && box.value !== UI.notes.open.text) box.value = UI.notes.open.text;
        followEnd();
        if (closed && (inDialog || document.activeElement === document.body)) focusAfterAnswer(closed);
      };
      if (same) anchorKeep([() => $('view'), () => document.querySelector('#view .drawer')], draw);
      else draw();
    } catch (e) {
      log('error', 'render: ' + errText(e));
      forget($('view'));
      $('view').textContent = errText(e);
    }
  }

  const wantsReports = () => !!(SCREENS[UI.view] || SCREENS.board).report;
  function go(/** @type {string} */ view) {
    UI.view = SCREENS[view] ? view : 'board';
    UI.detail = null;
    UI.fOpen = null;
    stopWatch();
    $('view').scrollTop = 0;
    render();
    if (UI.view === 'board') refreshChecks();
    return sched.wantReports(wantsReports());
  }
  function setLocale(/** @type {string} */ l) {
    env.storage.set('locale', l);
    i = makeI18n(pickLocale(l, []), i18nOpts);
    document.documentElement.lang = i.locale;
    const draft = /** @type {HTMLInputElement | null} */ (document.getElementById('qf'));
    const keep = draft && draft.dataset.draft === 'yes' ? draft.value : null;
    $('top').innerHTML = '';
    const fbar = document.getElementById('fbar');
    if (fbar) fbar.innerHTML = '';
    render();
    if (keep != null) {
      const qf = /** @type {HTMLInputElement} */ ($('qf'));
      qf.value = keep;
      qf.dataset.draft = 'yes';
    }
    // The top bar was rebuilt: the selector the person used keeps the focus.
    $('lang').focus();
    sendNoticeConfig();
  }
  /** Opens a queue: it becomes the active one, the draft ends, and everything is read again. */
  function openQueue(/** @type {string} */ q) {
    env.storage.set('queue', q);
    UI.project = 'all';
    UI.ask = null;
    UI.lastAnswer = null;
    UI.answerLock = null;
    parkNote(UI.notes); // its draft waits for this queue to open again
    UI.answerSeq++; // an answer still running belongs to the old queue: its result is dropped
    UI.detail = null;
    stopWatch(); // its cursor and events belong to the old queue
    UI.liveHints.clear();
    UI.noWatch = false;
    UI.checks.clear(); // another queue's projects
    UI.noCheck = false;
    closeNewItem(false, true); // its projects belong to the old queue
    UI.newFiles.clear();
    UI.f = emptyFilter(); // another queue's areas and reasons mean nothing here
    UI.fOpen = null;
    const fq = /** @type {HTMLInputElement | null} */ (document.getElementById('fq'));
    if (fq) fq.value = '';
    const qf = /** @type {HTMLInputElement | null} */ (document.getElementById('qf'));
    if (qf) delete qf.dataset.draft;
    return sched.setQueue(q).then(() => sched.wantReports(wantsReports()));
  }

  /**
   * Opens a card's side panel, with the focus on its close button; `live` (the card's "ao
   * vivo"): on its "Ao vivo" section instead. Its item's orq watch starts reading.
   */
  function openDetail(/** @type {string} */ key, live = false) {
    UI.detail = key;
    startWatch(key);
    render();
    refreshChecks(); // its item's shipmaster item check, first
    watchTick(); // after the redraw: it reads only while the section is on screen
    const sec = live ? /** @type {HTMLElement | null} */ (document.getElementById('watch-sec')) : null;
    if (sec) {
      sec.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
      sec.focus({ preventScroll: true });
      return;
    }
    const close = /** @type {HTMLElement | null} */ (document.querySelector('.drawer [data-act="detail-close"]'));
    if (close) close.focus();
  }
  /** Closes it, with the focus back on the card that opened it. */
  function closeDetail() {
    const key = UI.detail;
    UI.detail = null;
    stopWatch();
    render();
    const card = key && /** @type {HTMLElement | null} */ (document.querySelector('[data-act="detail"][data-v="' + cssEsc(key) + '"]'));
    if (card) card.focus();
  }

  // ---- "Ao vivo" (orq watch, orq item 117): read while a card's panel is open.
  const reduceMotion = () => !!(globalThis.matchMedia && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches);
  /** @type {ReturnType<typeof setTimeout> | null} */
  let watchTimer = null;
  /** The read in flight, so two never overlap. */
  let watchReading = false;
  /** Splits a panel key: the item id is the part after the last "/" (an id has no "/"). */
  const splitKey = (/** @type {string} */ key) => {
    const n = key.lastIndexOf('/');
    return { project: key.slice(0, n), item: key.slice(n + 1) };
  };
  function startWatch(/** @type {string} */ key) {
    if (UI.watch && UI.watch.key === key) return;
    stopWatch();
    const { project, item } = splitKey(key);
    UI.watch = createWatch(project, item);
  }
  function stopWatch() {
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = null;
    UI.watch = null;
    say('');
  }
  /** One read of the open panel's item, then the next one in watchPollMs (until it closes, or orq has no watch). */
  async function watchTick() {
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = null;
    const w = UI.watch;
    if (!w || watchReading) return;
    const queue = sched.state.queue;
    // Read only while the section is on screen (a project filter or a new status can hide the panel).
    if (!document.hidden && queue && env.invoke && document.getElementById('watch-sec')) {
      const inv = env.invoke;
      watchReading = true;
      try {
        await pollWatch(w, (after, limit) => inv('orq_watch', { queue, project: w.project, item: w.item, after, limit }));
      } finally {
        watchReading = false;
      }
      // Closed, or another item opened meanwhile: that one's first read waited for this one.
      if (UI.watch !== w) {
        if (UI.watch) watchTick();
        return;
      }
      if (w.phase === 'unsupported') UI.noWatch = true;
      if (w.phase === 'ok') {
        UI.noWatch = false; // an orq with watch was installed meanwhile
        setHint(w.key, hasRunning(w.doc));
      }
      markSeen(w);
      later();
      say(liveSay(i, w, displayIdOf(itemOf(sched.state.status, w.project, w.item)) || w.project + ' ' + w.item));
    }
    if (UI.watch === w && w.phase !== 'unsupported' && watchPollMs > 0) {
      watchTimer = setTimeout(watchTick, watchPollMs);
      // Under Node (the tests) a panel left open must not keep the process alive; a page's timer has no unref.
      const t = /** @type {any} */ (watchTimer);
      if (t && typeof t.unref === 'function') t.unref();
    }
  }
  /** A card's "ao vivo" on or off. */
  function setHint(/** @type {string} */ key, /** @type {boolean} */ on) {
    if (on) UI.liveHints.add(key);
    else UI.liveHints.delete(key);
  }
  /** The hint reads in flight: one round at a time, never awaited by the status cycle. */
  let hinting = false;
  /**
   * Each running card of the last status: one small orq watch page (`--limit=1`, whatever the
   * page, `sessions[]` lists every session) says whether a session runs, for its "ao vivo". On
   * an orq without `watch`, none gets it and this stops. Cards no longer running lose it. The
   * open panel's item is skipped (its own reads set its hint), and so is every card while the
   * panel reads, since both use the backend's one watch slot.
   */
  function refreshHints() {
    if (hinting) return;
    hinting = true;
    readHints().finally(() => (hinting = false));
  }
  async function readHints() {
    const queue = sched.state.queue;
    if (!env.invoke || !queue || UI.noWatch || !sched.state.status) return;
    const inv = env.invoke;
    const running = arr(sched.state.status.entries)
      .map(obj)
      .filter((e) => e.state === 'running')
      .map((e) => ({ project: String(e.project), item: String(e.item) }));
    const keep = new Set(running.map((r) => r.project + '/' + r.item));
    let changed = false;
    for (const k of [...UI.liveHints]) if (!keep.has(k)) changed = UI.liveHints.delete(k) || changed;
    for (const r of running) {
      const key = r.project + '/' + r.item;
      if (watchReading || (UI.watch && UI.watch.key === key)) continue;
      let out;
      try {
        out = await inv('orq_watch', { queue, project: r.project, item: r.item, after: '0', limit: 1 });
      } catch {
        continue;
      }
      if (sched.state.queue !== queue) return; // another queue opened meanwhile
      if (!out) continue;
      if (out.kind === 'usage' && !out.refusal) {
        UI.noWatch = true;
        changed = UI.liveHints.size > 0 || changed;
        UI.liveHints.clear();
        break;
      }
      if (out.kind !== 'ok' || docProblem('watch', out.doc)) continue;
      const was = UI.liveHints.has(key);
      setHint(key, hasRunning(out.doc));
      changed = changed || was !== UI.liveHints.has(key);
    }
    if (changed) later();
  }
  // ---- shipmaster item check (shipmaster items 103 and 104): read only when the status has `ready`.
  /** The check round in flight: one at a time, never awaited by the status cycle. */
  let checking = false;
  /** Another round was asked while one ran (a panel opened): it runs right after. */
  let checkAgain = false;
  /** The items to check, the open panel's first: then each card of the board that wantsCheck (ready.js). */
  function checkTargets() {
    const status = sched.state.status;
    if (!status || !readyKnown(status) || UI.noCheck) return [];
    const projects = arr(obj(status).projects).map(obj);
    const pathOf = (/** @type {unknown} */ name) => {
      const p = projects.find((x) => x.name === name);
      return p && typeof p.path === 'string' ? p.path : null;
    };
    /** @type {{ key: string, project: string, item: string }[]} */
    const out = [];
    const add = (/** @type {Record<string, any>} */ e) => {
      const key = e.project + '/' + e.item;
      const path = pathOf(e.project);
      if (path && !out.some((t) => t.key === key)) out.push({ key, project: path, item: String(e.item) });
    };
    const entries = arr(obj(status).entries).map(obj);
    const open = UI.detail && entries.find((e) => e.project + '/' + e.item === UI.detail);
    if (open) add(open);
    // A file item new wrote, not in the status yet: its panel reads its check too.
    const wrote = !open && UI.detail ? UI.newFiles.get(UI.detail) : undefined;
    if (wrote && pathOf(wrote.project) === wrote.path) out.push({ key: UI.detail || '', project: wrote.path, item: wrote.item });
    if (UI.view === 'board') for (const e of entries) if (wantsCheck(e, itemOf(status, e.project, e.item))) add(e);
    return out;
  }
  // ---- shipmaster item new (shipmaster item 105): the probe, the form and its write.
  let probing = false;
  /**
   * When a key that changes the project select in place (an arrow, a letter, Home, End) was last
   * pressed on it. A change right after such a key keeps the focus there; any other change (the
   * native menu of macOS sends the page no pointer event) moves it to the id.
   */
  let niKeyAt = -Infinity;
  const NI_KEY_MS = 600;
  /** Asks once whether the installed shipmaster has `item new`; only once the status has `ready` (item 103 or later). */
  function probeNew() {
    const status = sched.state.status;
    if (UI.newOk !== null || probing || !env.invoke || !status || !readyKnown(status)) return;
    probing = true;
    const inv = env.invoke;
    Promise.resolve()
      .then(() => inv('orq_item_new_probe', {}))
      .then(
        (r) => {
          if (typeof r === 'boolean') {
            UI.newOk = r;
            if (r) later();
          }
        },
        () => {},
      )
      .finally(() => (probing = false));
  }
  /** Where the form lives: over the page, outside the screens, so a redraw never touches what is typed. */
  function niWrap() {
    let w = document.getElementById('niwrap');
    if (!w) {
      w = document.createElement('div');
      w.id = 'niwrap';
      document.body.append(w);
    }
    return w;
  }
  function openNewItem(/** @type {string} */ project) {
    if (!UI.newOk || !sched.state.status) return;
    // A queue with one project: that one is chosen.
    const named = arr(obj(sched.state.status).projects)
      .map(obj)
      .filter((p) => typeof p.name === 'string' && typeof p.path === 'string');
    const only = named.length === 1 ? String(named[0].name) : '';
    const chosen = project && projectPath(sched.state.status, project) ? project : only;
    UI.ni = { project: chosen, id: '', slug: '', busy: false, out: null };
    niWrap().innerHTML = str(newItemForm(ctx(), UI.ni));
    const f = document.getElementById(UI.ni.project ? 'ni-id' : 'ni-project');
    if (f) f.focus();
  }
  /** Closes the form, with the focus back on the button that opened it. */
  function closeNewItem(focus = true, force = false) {
    if (!UI.ni || (UI.ni.busy && !force)) return; // a write that runs ends first: its result is never lost
    const project = UI.ni.project;
    UI.ni = null;
    const w = document.getElementById('niwrap');
    if (w) w.remove();
    if (!focus) return;
    const b = /** @type {HTMLElement | null} */ (
      document.querySelector('[data-act="new-item"][data-v="' + cssEsc(project) + '"]') || document.querySelector('[data-act="new-item"]')
    );
    if (b) b.focus();
  }
  /** Rewrites only the form's parts that change, each only when it changes: the focus stays in the field. */
  function niLive() {
    const n = UI.ni;
    if (!n) return;
    const c = ctx();
    const set = (/** @type {string} */ id, /** @type {string} */ markup) => {
      const el = document.getElementById(id);
      if (el && el.dataset.was !== markup) {
        el.dataset.was = markup;
        el.innerHTML = markup;
      }
    };
    set('ni-live', str(formMsgs(c, n)));
    set('ni-info', str(formInfo(c, n)));
    const b = /** @type {HTMLButtonElement | null} */ (document.getElementById('ni-run'));
    if (b) {
      b.disabled = n.busy || !formReady(c.status, n);
      b.textContent = i.t(n.busy ? 'newitem.running' : 'newitem.run');
    }
  }
  /** Runs shipmaster item new for the form: on success, the new item's panel with its check. */
  async function runNewItem() {
    const n = UI.ni;
    const status = sched.state.status;
    if (!n || n.busy || !env.invoke || !formReady(status, n)) return;
    const path = projectPath(status, n.project);
    const queue = sched.state.queue;
    n.busy = true;
    n.out = null;
    niLive();
    for (const b of /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('#niwrap [data-act="new-item-close"]'))) b.disabled = true;
    let out;
    try {
      out = await env.invoke('orq_item_new', { project: path, item: n.id, slug: n.slug });
    } catch (err) {
      out = { kind: 'failed', exit: null, stderr: String(err) };
    }
    if (UI.ni !== n || sched.state.queue !== queue) return; // another queue opened: its projects are gone
    n.busy = false;
    const o = obj(out);
    const d = o.kind === 'ok' && !docProblem('item-new', o.doc) ? obj(o.doc) : null;
    if (!d) {
      n.out = out;
      niLive();
      const r = /** @type {HTMLElement | null} */ (document.querySelector('#ni-live [data-key="ni-refusal"], #ni-live [data-ni-outcome]'));
      const x = /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('#niwrap [data-act="new-item-close"]'));
      for (const b of x) b.disabled = false;
      if (r) r.focus();
      return;
    }
    const key = n.project + '/' + d.item;
    UI.newFiles.set(key, {
      project: n.project,
      path,
      item: String(d.item),
      file: String(d.file),
      title: typeof d.title === 'string' ? d.title : n.slug,
      text: typeof d.text === 'string' ? d.text : '',
    });
    UI.checks.delete(key); // an earlier file with this id may have been read
    closeNewItem(false);
    toast(i.t('newitem.done', { file: String(d.file) }));
    openDetail(key);
  }
  function refreshChecks() {
    if (checking) {
      checkAgain = true;
      return;
    }
    checking = true;
    readChecks().finally(() => {
      checking = false;
      if (checkAgain) {
        checkAgain = false;
        refreshChecks();
      }
    });
  }
  async function readChecks() {
    const queue = sched.state.queue;
    if (!env.invoke) return;
    const inv = env.invoke;
    const targets = checkTargets();
    // Cards no longer checked lose what they had, but for the open panel's.
    const keep = new Set(targets.map((t) => t.key));
    let changed = false;
    for (const k of [...UI.checks.keys()]) if (!keep.has(k)) changed = UI.checks.delete(k) || changed;
    const status = sched.state.status;
    for (const t of targets) {
      // Already read for this status (a panel opened on a card the board just checked).
      const had = UI.checks.get(t.key);
      if (had && had.of === status && had.kind !== 'busy') continue;
      let out;
      try {
        out = await inv('orq_item_check', { project: t.project, item: t.item });
      } catch (err) {
        out = { kind: 'failed', exit: null, stderr: String(err) };
      }
      if (sched.state.queue !== queue) return; // another queue opened meanwhile
      const o = obj(out);
      const kind = typeof o.kind === 'string' ? o.kind : 'bad_json';
      if (kind === 'usage') {
        // A shipmaster without `item check`: nothing to show, and no more calls.
        UI.noCheck = true;
        UI.checks.clear();
        changed = true;
        break;
      }
      if (kind === 'busy') continue;
      const doc = kind === 'ok' && !docProblem('item-check', o.doc) ? /** @type {Record<string, any>} */ (o.doc) : null;
      const before = UI.checks.get(t.key);
      UI.checks.set(t.key, { doc, kind: doc || kind !== 'ok' ? kind : 'bad_json', outcome: out, at: now(), of: status });
      changed = changed || !before || JSON.stringify(before.doc) !== JSON.stringify(doc) || before.kind !== kind;
    }
    if (changed) later();
  }
  /** The polite live region: written only when what it says changes (never each event). */
  let said = '';
  function say(/** @type {string} */ text) {
    if (text === said) return;
    said = text;
    const el = document.getElementById('wlive');
    if (el) el.textContent = text;
  }
  /** After each redraw: the list follows its end while the person is at the end. */
  function followEnd() {
    const el = document.getElementById('wlog');
    if (el && UI.watch && UI.watch.follow) el.scrollTop = el.scrollHeight;
  }
  /** The person scrolled the list: away from the end it stops following, back at the end it follows again. */
  document.addEventListener(
    'scroll',
    (ev) => {
      const el = /** @type {HTMLElement} */ (ev.target);
      const w = UI.watch;
      if (!w || !el || el.id !== 'wlog') return;
      const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      if (atEnd === w.follow) return;
      w.follow = atEnd;
      markSeen(w);
      const b = document.getElementById('wend');
      if (b) {
        b.hidden = atEnd;
        b.textContent = w.unseen ? i.t('live.to_end_n', { n: w.unseen }) : i.t('live.to_end');
      }
    },
    true,
  );

  document.addEventListener('click', (ev) => {
    const target = /** @type {HTMLElement} */ (ev.target);
    // A click outside an open filter menu closes it.
    if (UI.fOpen && !target.closest('.fdd')) {
      UI.fOpen = null;
      render();
    }
    const b = /** @type {HTMLElement | null} */ (target.closest('[data-act]'));
    if (!b || /** @type {HTMLButtonElement} */ (b).disabled) return;
    const v = b.dataset.v || '';
    if (b.dataset.act === 'f-me') {
      UI.f.me = !UI.f.me;
      filtered();
    } else if (b.dataset.act === 'board-by') {
      UI.boardBy = boardByOf(v);
      env.storage.set('board_by', UI.boardBy);
      render();
    } else if (b.dataset.act === 'more' || b.dataset.act === 'less') {
      if (b.dataset.act === 'more') UI.more[v] = (UI.more[v] || PAGE) + PAGE;
      else delete UI.more[v];
      render();
      // The button pressed may be gone (all shown, or back to the first ones): focus the one left.
      const row = document.querySelector('[data-more="' + cssEsc(v) + '"]');
      const next = /** @type {HTMLElement | null} */ (row && (row.querySelector('[data-act="' + b.dataset.act + '"]') || row.querySelector('button')));
      if (next) next.focus();
    } else if (b.dataset.act === 'f-card') {
      UI.f.cardOpen = !UI.f.cardOpen;
      filtered();
    } else if (b.dataset.act === 'f-ready') {
      UI.f.readyOpen = !UI.f.readyOpen;
      filtered();
    } else if (b.dataset.act === 'f-open') {
      UI.fOpen = UI.fOpen === v ? null : v;
      render();
    } else if (b.dataset.act === 'f-reset' && (v === 'areas' || v === 'reasons')) {
      UI.f[v] = [];
      filtered();
    } else if (b.dataset.act === 'f-clear') clearFilters();
    else if (b.dataset.act === 'f-qclear') {
      UI.f.q = '';
      /** @type {HTMLInputElement} */ ($('fq')).value = '';
      filtered();
      $('fq').focus();
    } else if (b.dataset.act === 'go') go(v);
    else if (b.dataset.act === 'detail') openDetail(v);
    else if (b.dataset.act === 'new-item') openNewItem(v);
    else if (b.dataset.act === 'new-item-close') closeNewItem();
    else if (b.dataset.act === 'new-item-run') runNewItem();
    else if (b.dataset.act === 'detail-live') openDetail(v, true);
    else if (b.dataset.act === 'detail-close') closeDetail();
    else if (b.dataset.act === 'watch-read' && UI.watch) watchTick();
    else if (b.dataset.act === 'watch-sess' && UI.watch) {
      UI.watch.sess = v;
      UI.watch.follow = true;
      UI.watch.seenSeq = null;
      UI.watch.trimStart = null;
      markSeen(UI.watch);
      render();
    } else if (b.dataset.act === 'watch-end' && UI.watch) {
      UI.watch.follow = true;
      markSeen(UI.watch);
      render();
      const log = document.getElementById('wlog');
      if (log) log.focus();
    } else if (b.dataset.act === 'project') {
      UI.project = v;
      $('view').scrollTop = 0;
      render();
      sched.wantReports(wantsReports());
    } else if (b.dataset.act === 'reload') {
      refreshInfo().then(render);
      if (wantsReports()) sched.wantReports(true, true);
      sched.refresh();
    } else if (b.dataset.act === 'answer') {
      if (answersLocked() || (UI.ask && UI.ask.phase === 'busy')) return;
      UI.ask = { id: b.dataset.id || '', choice: v, phase: 'confirm' };
      UI.lastAnswer = null;
      render();
      // Cancel first: a stray Enter must not send an answer.
      const no = /** @type {HTMLElement | null} */ (document.querySelector('[data-act="answer-cancel"]'));
      if (no) no.focus();
    } else if (b.dataset.act === 'answer-confirm') {
      sendAnswer(b.dataset.id || '', v);
    } else if (b.dataset.act === 'answer-cancel') {
      closeConfirm();
    } else if (b.dataset.act === 'answer-dismiss') {
      UI.lastAnswer = null;
      render();
    } else if (b.dataset.act === 'note-open') openNote(v);
    else if (b.dataset.act === 'note-reuse') {
      const e = arr(obj(/** @type {any} */ (sched.state.pending)).entries)
        .map(obj)
        .find((x) => x.id === v);
      if (e) openNote(v, noteAgain(UI.notes, sched.state.queue, sched.state.status, e));
    } else if (b.dataset.act === 'note-cancel') closeNote(false);
    else if (b.dataset.act === 'note-close') closeNote(true);
    else if (b.dataset.act === 'note-send') sendNote();
    else if (b.dataset.act === 'note-pick') {
      if (UI.notes.open && !(UI.ask && UI.ask.phase === 'busy')) UI.notes.open.choice = v;
      render();
    } else if (b.dataset.act === 'note-seen') {
      UI.notes.seen.add(v);
      env.storage.set(SEEN_KEY, JSON.stringify([...UI.notes.seen].slice(-SEEN_MAX)));
      render();
      $('view').focus();
    } else if (b.dataset.act === 'note-ask') {
      const e = arr(obj(/** @type {any} */ (sched.state.pending)).entries)
        .map(obj)
        .find((x) => x.id === v);
      if (e) copy(inbox.askAgent(ctx(), e, UI.notes.open ? noteText(UI.notes.open.text) : ''));
    } else if (b.dataset.act === 'notices') {
      env.storage.set('notices', noticesOn() ? 'off' : 'on');
      sendNoticeConfig();
      renderTop();
    } else if (b.dataset.act === 'copy') copy(v, b.dataset.toast === 'link' ? 'toast.link_copied' : 'toast.copied');
  });
  function copy(/** @type {string} */ text, done = 'toast.copied') {
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error(i.t('toast.no_clipboard')))).then(
      () => toast(i.t(done)),
      (err) => toast(i.t('toast.copy_failed', { why: err.message })),
    );
  }
  document.addEventListener('compositionstart', (ev) => {
    if (/** @type {HTMLElement} */ (ev.target).id === 'notetext') composing = true;
  });
  // The end may never come (the window loses the focus): leaving the field ends it too.
  for (const end of ['compositionend', 'focusout'])
    document.addEventListener(end, (ev) => {
      const el = /** @type {HTMLTextAreaElement} */ (ev.target);
      if (!composing || el.id !== 'notetext') return;
      composing = false;
      typedNote(el.value);
      render();
    });
  /** What the person typed, and what depends on it, without a redraw. @param {string} text */
  function typedNote(text) {
    const open = UI.notes.open;
    if (!open) return;
    const blank = !open.text.trim();
    open.text = text;
    const size = document.getElementById('notesize');
    const line = noteSize(i, text);
    if (size && size.textContent !== line) size.textContent = line;
    const mask = document.getElementById('notemask');
    if (mask) mask.hidden = !text.includes(MASKED);
    const send = /** @type {HTMLButtonElement | null} */ (document.getElementById('notesend'));
    if (send) send.disabled = send.dataset.off === 'yes' || !boxReady(open);
    // The command of a verdict says whether a note goes with it.
    if (open.mode === 'judge' && blank !== !text.trim()) render();
  }
  document.addEventListener('keydown', (ev) => {
    // Escape closes an answer's confirmation, never one being sent.
    // Only from inside the dialog (or with the focus nowhere): Escape in the queue field is the field's.
    const act = document.activeElement;
    const typing = !!(act && act.closest('input, select, textarea, [contenteditable]'));
    // The "Novo item" form: Escape closes it (never while it writes); Enter in a field runs it.
    if (act && act.id === 'ni-project' && (ev.key.length === 1 || /^(Arrow|Home$|End$|Page)/.test(ev.key))) niKeyAt = now();
    if (UI.ni && ev.key === ESCAPE && !UI.ni.busy) {
      ev.preventDefault();
      closeNewItem();
      return;
    }
    if (UI.ni && ev.key === ENTER && act && (act.id === 'ni-id' || act.id === 'ni-slug')) {
      ev.preventDefault();
      runNewItem();
      return;
    }
    // The search: Escape clears it, and with it empty lets the focus go. It never closes a panel.
    if (ev.key === ESCAPE && act && act.id === 'fq') {
      const fq = /** @type {HTMLInputElement} */ (act);
      if (fq.value) {
        fq.value = '';
        UI.f.q = '';
        filtered();
      } else fq.blur();
      return;
    }
    if (ev.key === ESCAPE && UI.fOpen) {
      const key = UI.fOpen;
      UI.fOpen = null;
      render();
      const btn = /** @type {HTMLElement | null} */ (document.querySelector('[data-key="f-open-' + key + '"]'));
      if (btn) btn.focus();
      return;
    }
    // "/" jumps to the search, from anywhere but a field.
    if (ev.key === '/' && !typing && !ev.metaKey && !ev.ctrlKey && FILTER_VIEWS.includes(UI.view) && document.getElementById('fq') && !$('fbar').hidden) {
      ev.preventDefault();
      $('fq').focus();
      return;
    }
    if (ev.key === ESCAPE && UI.ask && UI.ask.phase === 'confirm' && (!act || act === document.body || act.closest('[role="dialog"]'))) closeConfirm();
    // A card's panel: Escape closes it, unless the focus is in a field (the queue field's own Escape).
    else if (ev.key === ESCAPE && UI.detail && !(act && act.closest('input, select, textarea'))) closeDetail();
    // A card is a button: Enter or Space opens its panel.
    else if ((ev.key === ENTER || ev.key === SPACE) && act && act.getAttribute('data-act') === 'detail') {
      ev.preventDefault();
      openDetail(act.getAttribute('data-v') || '');
    }
  });
  document.addEventListener('input', (ev) => {
    const el = /** @type {HTMLInputElement} */ (ev.target);
    if (el.id === 'qf') el.dataset.draft = el.value.trim() && el.value !== sched.state.queue ? 'yes' : '';
    else if (el.id === 'notetext') typedNote(el.value);
    else if (UI.ni && (el.id === 'ni-id' || el.id === 'ni-slug')) {
      UI.ni[el.id === 'ni-id' ? 'id' : 'slug'] = el.value;
      if (!UI.ni.busy) UI.ni.out = null;
      niLive();
    } else if (el.id === 'fq') {
      UI.f.q = el.value;
      filtered();
    }
  });
  document.addEventListener('submit', (ev) => {
    const f = /** @type {HTMLElement} */ (ev.target);
    if (!f.matches('[data-form="queue"]')) return;
    ev.preventDefault();
    const q = /** @type {HTMLInputElement} */ ($('qf')).value.trim();
    if (q) openQueue(q);
  });
  document.addEventListener('change', (ev) => {
    const el = /** @type {HTMLElement} */ (ev.target);
    if (el.id === 'ni-project' && UI.ni) {
      const n = UI.ni;
      n.project = /** @type {HTMLSelectElement} */ (el).value;
      // The id and the slug stay as typed: the fields are never redrawn, and what they hold is read again here.
      for (const [id, k] of /** @type {const} */ ([
        ['ni-id', 'id'],
        ['ni-slug', 'slug'],
      ])) {
        const f = /** @type {HTMLInputElement | null} */ (document.getElementById(id));
        if (f) n[k] = f.value;
      }
      if (!n.busy) n.out = null;
      niLive();
      // Picked from the menu: the focus goes to the id (the slug when the id is filled), so what is
      // typed next lands there and not in the select's type-ahead. Not after an arrow or a letter.
      if (n.project && now() - niKeyAt > NI_KEY_MS) {
        const f = document.getElementById(n.id ? 'ni-slug' : 'ni-id');
        if (f) f.focus();
      }
      niKeyAt = -Infinity;
    } else if (el.id === 'lang') setLocale(/** @type {HTMLSelectElement} */ (el).value);
    else if (el.dataset.fkey === 'areas' || el.dataset.fkey === 'reasons') {
      const k = el.dataset.fkey;
      const v = /** @type {HTMLInputElement} */ (el).value;
      UI.f[k] = /** @type {HTMLInputElement} */ (el).checked ? [...UI.f[k].filter((x) => x !== v), v] : UI.f[k].filter((x) => x !== v);
      filtered();
    }
  });

  /**
   * One read cycle: the queue, then the due reports. A fatal banner clears after a whole cycle
   * with no new error that starts once the banner has been up for `fatalMs`.
   */
  /**
   * The cycle in flight. The window's focus and visibility fire in the same moment, for one
   * cycle: a call in the same tick as the cycle's start joins it. A call later on (the cycle is
   * reading reports, say) runs one more cycle after it, so it is never lost.
   * @type {Promise<void> | null}
   */
  let cycling = null;
  let justStarted = false;
  let cycleAgain = false;
  function cycle() {
    if (cycling) {
      if (!justStarted) cycleAgain = true;
      return cycling;
    }
    justStarted = true;
    setTimeout(() => (justStarted = false), 0);
    cycling = (async () => {
      do {
        cycleAgain = false;
        await runCycle();
      } while (cycleAgain);
    })().finally(() => (cycling = null));
    return cycling;
  }

  async function runCycle() {
    const n = ++UI.cycles;
    const old = UI.fatal != null && now() - UI.fatalAt >= fatalMs;
    // Cheap: the backend reads config.json again only when it changed, so a fixed config
    // clears its banner on the next cycle.
    await refreshInfo();
    if (UI.noticeConfig === 'failed') sendNoticeConfig();
    await sched.refresh();
    refreshHints();
    refreshChecks();
    probeNew();
    await sched.wantReports(wantsReports());
    if (old && UI.fatal && UI.fatalCycle < n) {
      UI.fatal = null;
      render();
    }
  }

  /** Reads app_info, picks the queue (saved, else the config's, else none) and reads it. */
  async function start() {
    document.documentElement.lang = i.locale;
    sendNoticeConfig();
    await refreshInfo();
    const queue = env.storage.get('queue') || (UI.info && UI.info.queue) || (env.invoke ? '' : '~/queues/queue.toml');
    if (queue) {
      await sched.setQueue(queue);
      refreshHints();
      refreshChecks();
      probeNew();
    } else render();
  }

  return {
    start,
    cycle,
    go,
    setLocale,
    openQueue,
    render,
    sched,
    ui: UI,
    /** One orq watch read of the open panel now (the timer calls it every watchPollMs). */
    watchTick,
    /** What the confirmation's Confirm button does (tests call it twice in one tick). */
    answer: sendAnswer,
    /** A notice was clicked (the backend runs this in the page): "Needs you", at once. */
    noticeClicked() {
      openNeedsYou();
      // Take the backend's click flag now, so a later cycle does not open the inbox again.
      refreshInfo();
    },
    noticeConfig,
    /** An uncaught error: a banner over the screen until a later clean cycle, and a log line. */
    fatal(/** @type {unknown} */ e) {
      UI.fatal = errText(e);
      UI.fatalAt = now();
      UI.fatalCycle = UI.cycles + 1;
      log('error', 'uncaught: ' + UI.fatal);
      render();
    },
  };
}
