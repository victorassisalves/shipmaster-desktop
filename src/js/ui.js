// @ts-check
// Small pieces every screen uses. Every text a person reads comes from the catalog.
import { html, raw } from './html.js';
import { arr, obj, quietWait } from './contract.js';

/** @typedef {import('./i18n.js').I18n} I18n */
/**
 * The last `shipmaster item check` of one item (shipmaster items 103 and 104), by panel key:
 * `doc` when it read, else the outcome's kind (`refused` keeps the whole outcome), when, and
 * the status document it was read for (a new status reads it again).
 * @typedef {{ doc: Record<string, any> | null, kind: string, outcome: unknown, at: number, of?: unknown }} ItemCheckRead
 */
/**
 * A file `shipmaster item new` wrote (shipmaster item 105), kept while the window is open: the
 * project's name and path, and what the command printed.
 * @typedef {{ project: string, path: string, item: string, file: string, title: string, text: string }} NewFile
 */
/**
 * The "Novo item" form: the project's name, the id, the slug, whether the write runs, and the
 * last outcome that was not a success.
 * @typedef {{ project: string, id: string, slug: string, busy: boolean, out: unknown }} NewItemForm
 */
/**
 * The app's first write, as the Inbox shows it: the queue answers go to, the answer being
 * confirmed or sent (`ask`), and the last one that did not go through (`last`).
 * `locked`: an answer may have reached orq, and no good pending read came since: buttons off.
 * `last.reread`: the pending read after it, under way, done or failed.
 * @typedef {{
 *   queue: string,
 *   ask: { id: string, choice: string, phase: 'confirm' | 'busy', note?: boolean } | null,
 *   last: { seq: number, queue: string, id: string, choice: string, out: unknown, reread: 'reading' | 'ok' | 'failed', reading: boolean, before: unknown, unusableTried: boolean, note?: boolean, noted?: boolean } | null,
 *   locked?: boolean,
 *   session?: boolean,
 * }} AnswerState
 */

/**
 * What a screen gets. The shell calls a screen only once the document it reads is there, so
 * `status` and `pending` are typed as present; `reports` is null while they are being read.
 * @typedef {{
 *   i: I18n, scope: string,
 *   status: import('./docs.js').StatusDoc, pending: import('./docs.js').PendingDoc,
 *   reports: { project: string, path: string, doc: import('./docs.js').ReportDoc }[] | null,
 *   answer?: AnswerState,
 *   notes?: import('./notes.js').NoteState, now?: number,
 *   detail?: string | null,
 *   watch?: import('./watch.js').WatchState | null,
 *   liveHints?: Set<string>,
 *   view?: string, filter?: import('./filters.js').Filter, fOpen?: string | null, boardBy?: string,
 *   more?: Record<string, number>,
 *   prSeen?: Map<string, { number: number, url: string | null }>,
 *   checks?: Map<string, ItemCheckRead>,
 *   noCheck?: boolean,
 *   newOk?: boolean,
 *   newFiles?: Map<string, NewFile>,
 *   info: any,
 * }} Ctx
 */

export const inScope = (/** @type {string} */ scope, /** @type {unknown} */ project) => scope === 'all' || project === scope;

/**
 * The binary the app found (app_info.bin, orq-desktop 1246c24): 'shipmaster' or 'orq'; when
 * none was found, or it has another name, the new name. Read from the context at draw time,
 * never kept from load: app_info is read again when the binary goes missing.
 * @param {{ info?: any } | null | undefined} c @returns {'shipmaster' | 'orq'}
 */
export const binOf = (c) => {
  const b = c && c.info && c.info.bin;
  return b === 'orq' || b === 'shipmaster' ? b : 'shipmaster';
};

/**
 * A command the app writes, as shown: each "orq" that starts a command (the first word, or
 * after "+ ") takes the found binary's name (prototype v9). Only for the commands the app
 * writes itself: the text the binary prints (`text`, `next`, `refusal`, the pending entry's
 * command) is shown as it arrives, and schemas, `by`, `.orq`, ORQ_* and project names stay.
 * @param {{ info?: any } | null | undefined} c @param {string} s
 */
export const cmd = (c, s) => s.replace(/(^|\+ )orq(?=[ :]|$)/g, (_, pre) => pre + binOf(c));

/** Where the data comes from: an orq command, shown as code. */
export const src = (/** @type {I18n} */ i, /** @type {string} */ cmd) => html`<span class="badge src" title="${i.t('ui.source')}">${cmd}</span>`;

/** The "no back yet" seal, with why in its tooltip. */
export const seal = (/** @type {I18n} */ i, /** @type {string} */ tipKey, /** @type {string} */ tagKey = '') =>
  html`<span class="badge seal" title="${i.t(tipKey)}">${i.t('ui.no_back')}${tagKey ? i.t('ui.seal_sep') + i.t(tagKey) : ''}</span>`;

/** A disabled control for a command the app does not run yet. */
export const off = (/** @type {I18n} */ i, /** @type {string} */ labelKey, /** @type {string} */ tipKey, /** @type {string} */ tagKey = '') =>
  html`<button class="btn sm" disabled title="${i.t(tipKey)}">${i.t(labelKey)}</button>${seal(i, tipKey, tagKey)}`;

/** "used of allowed" for a limit; `?` when orq does not know. */
export function usedOf(/** @type {I18n} */ i, /** @type {import('./docs.js').Limit} */ l) {
  const o = obj(l);
  return i.t('ui.used_of', { used: o.used == null ? '?' : o.used, allowed: o.allowed == null ? '?' : o.allowed });
}
export function isFull(/** @type {import('./docs.js').Limit} */ l) {
  const o = obj(l);
  return typeof o.used === 'number' && typeof o.allowed === 'number' && o.used >= o.allowed;
}
export const limitBadge = (/** @type {I18n} */ i, /** @type {string} */ nameKey, /** @type {import('./docs.js').Limit} */ l) =>
  html`<span class="badge ${isFull(l) ? 'warn' : 'info'}">${i.t(nameKey)} ${usedOf(i, l)}</span>`;

/** A bar; its width is set from data-w after render (the CSP allows no inline style). */
export const bar = (/** @type {number} */ pct, /** @type {boolean} */ top = false) =>
  html`<div class="track"><i class="${top ? 'top' : ''}" data-w="${Math.max(0, Math.min(100, Math.round(pct)))}"></i></div>`;

export const heading = (/** @type {I18n} */ i, /** @type {string} */ key, /** @type {string} */ scope, /** @type {unknown} */ right) =>
  html`<div class="row">
    <h1 class="grow">${i.t(key)}${scope === 'all' ? '' : i.t('ui.scope_sep') + scope}</h1>
    ${right}
  </div>`;

/** @param {any} doc @param {unknown} project @param {unknown} id */
export function itemOf(doc, project, id) {
  const p = arr(obj(doc).projects).find((p) => obj(p).name === project);
  return p ? obj(arr(p.items).find((it) => obj(it).id === id)) : {};
}

export function lastRowText(/** @type {I18n} */ i, /** @type {import('./docs.js').LastRow} */ row) {
  const r = obj(row);
  if (!r.phase) return '';
  return i.t('ui.last_row', {
    phase: i.label('phase', r.phase),
    attempt: r.attempt == null ? '' : r.attempt,
    result: r.kind === 'start' ? i.t('ui.started') : r.result ? i.label('result', r.result) : '',
    at: i.time(r.at),
  });
}

/**
 * Where a run is. A running item's `step` (orq item 098: what its `--queue` run recorded while it
 * holds the item lock) decides when it is one orq names; else the item's last journal row
 * (`last_row`) does. The journal's phases are draft, red, green and fix; there is no review
 * phase (the tests' review is inside the RED). After a GREEN that ended ok the journal has no
 * phase, so a running entry there is in PR, CI and merge (`pr`), inferred; any other entry keeps
 * its row's phase. A step only counts on a running entry: liveness is the state, never the step.
 */
export const STAGES = /** @type {const} */ (['spec', 'red', 'green', 'fix', 'pr', 'merge_wait', 'none']);
/** @typedef {typeof STAGES[number]} Stage */
const PHASE_STAGE = /** @type {Record<string, Stage>} */ ({ draft: 'spec', red: 'red', green: 'green', fix: 'fix' });
/** orq-status `step` (item 098) → stage; a value not here reads as null (v1 may add values). */
const STEP_STAGE = /** @type {Record<string, Stage>} */ ({ draft: 'spec', red: 'red', green: 'green', fix: 'fix', pr: 'pr', merge_wait: 'merge_wait' });
export function stageOf(
  /** @type {{ state?: unknown }} */ e,
  /** @type {import('./docs.js').LastRow | Record<string, any> | null | undefined} */ row,
  /** @type {unknown} */ step = null,
) {
  if (e.state === 'running' && typeof step === 'string' && Object.prototype.hasOwnProperty.call(STEP_STAGE, step)) return STEP_STAGE[step];
  const r = obj(row);
  const s = typeof r.phase === 'string' && Object.prototype.hasOwnProperty.call(PHASE_STAGE, r.phase) ? PHASE_STAGE[r.phase] : 'none';
  if (s === 'green' && e.state === 'running' && r.kind === 'end' && r.result === 'ok') return 'pr';
  return s;
}

/** The card's phase badge, short: "GREEN", "PR e CI"; nothing without a row (phaseMeta has the rest). */
export function phaseBadge(
  /** @type {I18n} */ i,
  /** @type {{ state?: unknown }} */ e,
  /** @type {import('./docs.js').LastRow | Record<string, any> | null | undefined} */ row,
  /** @type {unknown} */ step = null,
) {
  const r = obj(row);
  const stage = stageOf(e, r, step);
  if (stage === 'none') return '';
  return html`<span class="phase ph-${stage}" data-phase="${stage}" title="${lastRowText(i, r)}">${i.t('stage.' + stage)}</span>`;
}

/** Under the phase badge, small: "tentativa 1 · há 7 min." (and the result of an attempt that did not end ok). */
export function phaseMeta(
  /** @type {I18n} */ i,
  /** @type {{ state?: unknown }} */ e,
  /** @type {import('./docs.js').LastRow | Record<string, any> | null | undefined} */ row,
  /** @type {unknown} */ step = null,
) {
  const r = obj(row);
  if (e.state !== 'running' || stageOf(e, r, step) === 'none') return '';
  const parts = [];
  if (typeof r.attempt === 'number') parts.push(i.t('ui.attempt', { n: r.attempt }));
  if (r.kind === 'end' && r.result && r.result !== 'ok') parts.push(i.label('result', r.result));
  const ago = i.ago(r.at, true);
  if (ago) parts.push(ago);
  return parts.length ? html`<div class="small muted phase-meta" data-phase-meta>${parts.join(i.t('ui.badge_sep'))}</div>` : '';
}

/** The state as a badge: "Espera", "Pode começar (nova)". orq's own line is in the card's panel. */
export function stateBadge(/** @type {I18n} */ i, /** @type {Partial<import('./docs.js').StatusEntry>} */ e) {
  const cls = e.state === 'done' ? 'good' : e.state === 'waits_for_person' ? 'crit' : e.state === 'running' ? 'info' : quietWait(e) ? '' : 'warn';
  let s = i.label('state', e.state);
  if (e.state === 'can_start' && e.start) s += i.t('ui.paren', { x: i.label('start', e.start) });
  return html`<span class="badge ${cls}">${s}</span>`;
}

/** The card's badge: the phase while it runs (when the journal has one), else the state. */
export const cardBadge = (
  /** @type {I18n} */ i,
  /** @type {Partial<import('./docs.js').StatusEntry>} */ e,
  /** @type {any} */ row,
  /** @type {unknown} */ step = null,
) => (e.state === 'running' && phaseBadge(i, e, row, step)) || stateBadge(i, e);

/** Characters a title is drawn without: controls and the invisible ones that reorder or hide text (orq does not clean them). */
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
/** An item's title (orq item 098), ready to draw; '' when orq gave none, null or empty. */
export const titleOf = (/** @type {Record<string, any> | null | undefined} */ it) => {
  const t = obj(it).title;
  return typeof t === 'string' ? t.replace(HIDDEN, '').trim() : '';
};

/** An item's display id (orq item 119, "SM-099"), ready to draw; '' when orq gave none, null or empty. */
export const displayIdOf = (/** @type {Record<string, any> | null | undefined} */ it) => {
  const d = obj(it).display_id;
  return typeof d === 'string' ? d.replace(HIDDEN, '').trim() : '';
};

/** "SM-099", or the project and the number without a display id. @param {Ctx} c @param {{ project?: unknown, item?: unknown }} pe */
export const nameOf = (c, pe) =>
  pe.item == null
    ? String(pe.project)
    : displayIdOf(itemOf(c.status, /** @type {string} */ (pe.project), /** @type {string} */ (pe.item))) || pe.project + ' ' + pe.item;

/** A shell-safe word, for a command shown (the app itself runs no shell). */
export const quote = (/** @type {string} */ s) => (/^[\w./@%+=:,-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'");

/** The id and title as one plain line, "SM-099 - Title" (orq item 119); '' without a display id. */
export const idTitle = (/** @type {Record<string, any> | null | undefined} */ it) => {
  const d = displayIdOf(it);
  const t = titleOf(it);
  return d ? (t ? d + ' - ' + t : d) : '';
};

/**
 * How a done entry was closed (orq item 133): "fechado à mão · PR 22"; '' without a closure
 * or on an entry that is not done. An unknown `source` shows as orq wrote it. `closure.at` is
 * never drawn: it is when `close` closed the entry, not when the item was delivered.
 */
export function closureText(/** @type {I18n} */ i, /** @type {Partial<import('./docs.js').StatusEntry>} */ e) {
  if (e.state !== 'done' || !e.closure) return '';
  const clean = (/** @type {unknown} */ v) => (typeof v === 'string' ? v.replace(HIDDEN, '').trim() : '');
  const ev = obj(e.closure.evidence);
  const source = clean(ev.source);
  const ref = clean(ev.ref);
  const proof =
    source === 'pr' && ref
      ? i.t('closure.pr', { ref })
      : source === 'shipcraft-report' && ref
        ? i.t('closure.lock', { ref })
        : [source, ref].filter(Boolean).join(' ');
  return [e.closure.by === 'migration' ? i.t('closure.migration') : i.t('closure.other'), proof].filter(Boolean).join(i.t('ui.badge_sep'));
}

/** An item's areas (orq writes them joined by commas) as chips that wrap. */
export const areaChips = (/** @type {unknown} */ areas) =>
  typeof areas === 'string' && areas
    ? areas
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean)
        .map((a) => html`<span class="chip" title="${a}">${a}</span>`)
    : '';

/** "Waits: same area", "Can start (fresh)": from state, reason and start. */
export function entryTitle(/** @type {I18n} */ i, /** @type {Partial<import('./docs.js').StatusEntry>} */ e) {
  let s = i.label('state', e.state);
  if (e.reason) s += i.t('ui.colon') + i.label('reason', e.reason);
  if (e.state === 'can_start' && e.start) s += i.t('ui.paren', { x: i.label('start', e.start) });
  return s;
}

/** The newest `started` of an item's attempts, for "latest N" across projects. */
export function latestStart(/** @type {Partial<import('./docs.js').ReportItem> | null | undefined} */ item) {
  let best = '';
  for (const a of arr(obj(item).attempts)) {
    const s = obj(a).started;
    if (typeof s === 'string' && s > best) best = s;
  }
  return best;
}

/** The gaps of an item card, labeled and joined for the language. */
export const gapList = (/** @type {I18n} */ i, /** @type {unknown} */ gaps) =>
  i.list((Array.isArray(gaps) ? gaps : []).map((/** @type {unknown} */ g) => i.label('gap', g)));

/** A ready part's label (shipmaster item 103); a code the app does not know shows by its gap's text. */
export const readyLabel = (/** @type {I18n} */ i, /** @type {unknown} */ code, /** @type {unknown} */ gap = null) =>
  typeof code === 'string' && i.has('ready_gap.' + code) ? i.label('ready_gap', code) : typeof gap === 'string' && gap ? gap : String(code);
/** The parts a card still needs before its RED, labeled and joined for the language. */
export const readyGapList = (/** @type {I18n} */ i, /** @type {unknown} */ gaps) =>
  i.list((Array.isArray(gaps) ? gaps : []).map((/** @type {unknown} */ g) => readyLabel(i, g)));

/** A project's base: how far behind (with orq's detail as a tip), or its state. */
export const baseBadge = (/** @type {I18n} */ i, /** @type {Partial<import('./docs.js').StatusProject>} */ p) =>
  p.stale_base_behind
    ? html`<span class="badge warn" title="${p.stale_base_detail}">${i.t('board.behind', { n: p.stale_base_behind })}</span>`
    : html`<span class="badge">${i.t('proj.base', { base: i.label('base', p.stale_base) })}</span>`;

/** A sort comparator for ISO times, newest first; equal (or both missing) is 0. */
export const byNewest = (/** @type {string} */ a, /** @type {string} */ b) => (a < b ? 1 : a > b ? -1 : 0);

export function median(/** @type {unknown[]} */ xs) {
  const v = /** @type {number[]} */ (xs.filter((x) => typeof x === 'number' && isFinite(x))).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/**
 * The median outside wait across projects, by orq's own rule (shipmaster-core outside_waits.rs,
 * outside_median): only items with a merge, no open wait and no merge wait Shipcraft could not
 * date are counted; an even count takes the two middle values' mean, rounded down to a whole ms.
 * @param {{ open?: number | null, waited_ms?: number | null, merge_waits_unknown?: number | null, outside_actions?: { merges?: number | null } | null }[]} items
 */
export function outsideMedian(items) {
  const v = items
    .filter((e) => (e.outside_actions?.merges || 0) > 0 && !e.open && !e.merge_waits_unknown && typeof e.waited_ms === 'number')
    .map((e) => /** @type {number} */ (e.waited_ms))
    .sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : Math.floor((v[m - 1] + v[m]) / 2);
}

/** A "reading orq report" line, never a zero. */
export const loading = (/** @type {I18n} */ i) => html`<span class="muted" data-loading>${i.t('ui.reading_report')}</span>`;

/** A tile: value, label and detail; `wait` shows "…" until the report arrives. */
export const tile = (
  /** @type {string} */ key,
  /** @type {unknown} */ v,
  /** @type {string} */ label,
  /** @type {string} */ detail,
  /** @type {boolean} */ wait = false,
) =>
  html`<div class="card tile" data-tile="${key}" ${wait ? raw(' data-loading') : ''}>
    <div class="v">${wait ? html`<span class="muted">…</span>` : v}</div>
    <div class="l">${label}</div>
    <div class="d">${detail}</div>
  </div>`;
