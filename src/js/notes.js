// @ts-check
// "Tentar de novo com recado" (orq item 145): the rules of a note, without the DOM. A note is
// text a person sends with a `retry`, with a verdict on a reported test (item 146, the note is
// optional) or as a change asked for before the merge (item 147). The note, its drafts and the notes already sent live in
// memory only: never in storage, never in the log. What became of a message is for orq status to
// say (`message`, orq item 149); without that key, the app knows only that it was sent.
import { VERDICTS, acceptsMessage, arr, changeLost, obj, prMerged, refusalHead, takesVerdict } from './contract.js';

/** Most bytes of UTF-8 a note has (orq item 145's frozen interface). */
export const NOTE_BYTES = 8192;
/** From here on the box shows the count. */
const NEAR = NOTE_BYTES * 0.8;

/**
 * The box open now. `text` is what the person typed; `mode` is what the box is for (modeOf), and
 * `choice` the answer it sends: for a verdict, empty until the person picks one.
 * @typedef {'retry' | 'judge' | 'change'} Mode
 * @typedef {{ queue: string, id: string, project: string, item: string | null, text: string, mode: Mode, choice: string }} OpenNote
 */
/**
 * A message orq took; `answered` is what orq said of it (the PR and the commit of a change). `before`/`beforeStatus`: the documents shown when it was sent, which say
 * nothing about it. `stopped`: the id of the entry the item came back with, once it did.
 * @typedef {{ queue: string, id: string, project: string, item: string | null, text: string, choice: string, answered: string, at: string, before: unknown, beforeStatus: unknown, stopped?: string }} SentNote
 */
/**
 * `texts`: the last whole note this app sent of each item (by draftKey), since orq status masks it.
 * `seen`: the requests nobody read (missedKey) the person already dismissed.
 * @typedef {{ open: OpenNote | null, drafts: Map<string, string>, sent: SentNote[], texts: Map<string, { at: string, text: string, answered: string }>, seen: Set<string> }} NoteState
 */

/** @returns {NoteState} */
export const emptyNotes = () => ({ open: null, drafts: new Map(), sent: [], texts: new Map(), seen: new Set() });

/** @typedef {Parameters<typeof acceptsMessage>[0]} Answerable */

/**
 * Whether an entry takes a note for the agent with a retry: only its `accepts` says so. A merged
 * entry takes none, as it takes no answer (contract.js offeredAnswers), nor one whose change the
 * PR can no longer take.
 * @param {Answerable | null | undefined} pe
 */
export const takesNote = (pe) => !!pe && !pe.merged && !changeLost(pe) && !takesVerdict(pe) && !prMerged(pe) && acceptsMessage(pe, 'retry');
/** Whether a change can be asked for on the PR that waits for the merge (orq item 147). @param {Answerable | null | undefined} pe */
export const takesChange = (pe) => !!pe && !pe.merged && !changeLost(pe) && acceptsMessage(pe, 'change');
/** What the box is for on this entry; null: it takes no message. @param {Answerable | null | undefined} pe @returns {Mode | null} */
export const modeOf = (pe) => (takesVerdict(pe) ? 'judge' : takesChange(pe) ? 'change' : takesNote(pe) ? 'retry' : null);

/** The text as it is sent: trimmed, and a broken surrogate pair replaced as UTF-8 does. @param {string} text */
export const noteText = (text) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(new TextEncoder().encode(text)).trim();
/** Its size in bytes, as orq counts it. @param {string} text */
export const noteBytes = (text) => new TextEncoder().encode(noteText(text)).length;
/** Whether orq would take the text: something left without its control characters, within the limit. @param {string} text */
export const noteReady = (text) => !/^[\p{Cc}\s]*$/u.test(text) && noteBytes(text) <= NOTE_BYTES;

/** Whether the box can be sent: a verdict needs its choice, and may go with no note. @param {OpenNote} o */
export const boxReady = (o) => (o.mode === 'judge' ? VERDICTS.includes(o.choice) && (!o.text.trim() || noteReady(o.text)) : noteReady(o.text));

/** The size line under the box: empty until the text nears the limit. @param {import('./i18n.js').I18n} i @param {string} text */
export function noteSize(i, text) {
  const n = noteBytes(text);
  if (n > NOTE_BYTES) return i.t('note.over', { n: n - NOTE_BYTES });
  return n > NEAR ? i.t('note.size', { used: i.num(n), max: i.num(NOTE_BYTES) }) : '';
}

/** A draft belongs to its item, not to the entry's id: the item can stop again under a new id. @param {string} queue @param {{ project?: unknown, item?: unknown }} pe */
export const draftKey = (queue, pe) => JSON.stringify([queue, pe.project, pe.item]);

/** Closes the box and keeps what was typed. @param {NoteState} s */
export function parkNote(s) {
  const o = s.open;
  s.open = null;
  if (o && o.text.trim()) s.drafts.set(draftKey(o.queue, o), o.text);
}

/** @typedef {Partial<import('./docs.js').PendingEntry>} Pe */
/** @param {unknown} pending @returns {Pe[]} */
const entriesOf = (pending) => arr(/** @type {any} */ (obj(/** @type {object} */ (pending))).entries).map((e) => obj(/** @type {Pe} */ (e)));
const sameItem = (/** @type {SentNote} */ m, /** @type {Pe} */ e) => e.project === m.project && e.item === m.item;

/**
 * What the pending read shows of a sent note:
 * - `sent`: the item is not listed (or no pending was read since);
 * - `kept`: the same id is back, so no session started and orq still keeps the note (but a
 *   change: its entry stays listed until a session starts, and comes back with the same id);
 * - `stopped`: the item is back under another id: it stopped again after the note.
 * Nothing here says the session got it: only orq status does (messageOf).
 * @param {SentNote} m @param {unknown} pending
 * @returns {{ is: 'sent' | 'kept' | 'stopped', entry: Pe | null }}
 */
export function noteNow(m, pending) {
  const entry = pending === m.before ? null : entriesOf(pending).find((e) => sameItem(m, e)) || null;
  if (entry && m.choice === 'change' && entry.id === m.id) return { is: 'sent', entry };
  return { is: !entry ? 'sent' : entry.id === m.id ? 'kept' : 'stopped', entry };
}

/** @typedef {Record<string, any>} StatusEntry an entry of orq status */
/**
 * The last message of an item, by orq status.
 * @typedef {{ at: string, attempt: unknown, choice: string, id: unknown, note: string | null, phase: unknown, result: unknown, state: string, to: string }} Message
 */

const MESSAGE_STATES = ['queued', 'working', 'done', 'not_delivered'];
const MESSAGE_CHOICES = ['retry', ...VERDICTS, 'change'];

/**
 * The message of a status entry. A missing key, null, and a message with a `choice`, `to` or
 * `state` this app does not know all read as none.
 * @param {StatusEntry | null | undefined} e @returns {Message | null}
 */
export function messageOf(e) {
  const m = /** @type {Record<string, any>} */ (obj(e && e.message));
  if (!MESSAGE_CHOICES.includes(m.choice) || m.to !== 'agent' || !MESSAGE_STATES.includes(m.state) || typeof m.at !== 'string') return null;
  return m.note == null || typeof m.note === 'string' ? /** @type {Message} */ ({ ...m, note: m.note ?? null }) : null;
}

/** The status entry of an item: the join is by project and item, since an entry of pending changes its id. @param {unknown} status @param {{ project?: unknown, item?: unknown }} of @returns {StatusEntry | null} */
export const statusEntry = (status, of) =>
  of.item == null
    ? null
    : arr(/** @type {any} */ (obj(/** @type {object} */ (status))).entries)
        .map(obj)
        .find((e) => e.project === of.project && e.item === of.item) || null;

/**
 * Whether this orq says what becomes of a message (item 149). No document has orq's version, so
 * it also stands for items 146, 147 and 150: they came after it, with no release in between.
 * @param {unknown} status
 */
export const knowsMessages = (status) => arr(/** @type {any} */ (obj(/** @type {object} */ (status))).entries).some((e) => 'message' in obj(e));

/** @typedef {{ project: string, doc: any }[] | null | undefined} Reports */
/** A fix attempt of an item, by orq report; null while no report read has it. @param {Reports} reports @param {{ project?: unknown, item?: unknown }} of @param {unknown} n */
function fixAttempt(reports, of, n) {
  const doc = obj((reports || []).find((r) => r.project === of.project)?.doc);
  const it = arr(doc.items)
    .map(obj)
    .find((x) => x.item === of.item);
  return (
    arr(obj(it).attempts)
      .map(obj)
      .find((x) => x.phase === 'fix' && x.attempt === n) || null
  );
}
/** Whether a fix attempt made a change a person asked for, and not a CI or review fix. @param {Reports} reports @param {{ project?: unknown, item?: unknown }} of @param {unknown} n */
const ranForChange = (reports, of, n) => obj(fixAttempt(reports, of, n)).reason === 'change';

/**
 * What a message is: a `retry` with a note can become a change too (orq item 147), and only the
 * report says so. @param {Reports} reports @param {Message} m @param {{ project?: unknown, item?: unknown }} of @returns {Mode}
 */
export const kindOf = (reports, m, of) =>
  VERDICTS.includes(m.choice) ? 'judge' : m.choice === 'change' || (m.phase === 'fix' && ranForChange(reports, of, m.attempt)) ? 'change' : 'retry';

/** The Next of a change that stopped (item 147's frozen text): the sign when no report is read yet. */
const CHANGE_NEXT = /\btakes another change\b/;
/** A change that stopped before it reached the PR. @param {Reports} reports @param {Pe} pe */
export const stoppedChange = (reports, pe) =>
  pe.action === 'rerun' &&
  pe.phase === 'fix' &&
  !changeLost(pe) &&
  (arr(pe.refusal).some((l) => CHANGE_NEXT.test(String(l))) || ranForChange(reports, pe, pe.attempt));

const CAP = /reached its (CI|review) round cap/;
const SAME_HEAD = /fix attempt \d+ of item \S+ already ended/;
/**
 * The stops that a plain retry meets again and a note passes (orq item 150): `cap`, or a fix that
 * already stopped. No code tells them, only the refusal's text. Null for an orq before it.
 * @param {unknown} status @param {Reports} reports @param {Pe} pe @returns {'cap' | 'stuck' | null}
 */
export function fixStuck(status, reports, pe) {
  if (!knowsMessages(status) || !takesNote(pe) || stoppedChange(reports, pe)) return null;
  const head = refusalHead(pe);
  if (CAP.test(head)) return 'cap';
  return SAME_HEAD.test(head) || (pe.phase === 'fix' && (pe.reason === 'refused' || pe.reason === 'failed')) ? 'stuck' : null;
}

/**
 * The projects whose report has an answer this screen lacks: why a fix attempt ran. Empty for an
 * orq before item 149, so nothing more is read there.
 * @param {unknown} status @param {unknown} pending @param {Reports} reports @returns {string[]}
 */
export function reasonsWanted(status, pending, reports) {
  if (!knowsMessages(status)) return [];
  const out = new Set();
  for (const e of arr(/** @type {any} */ (obj(/** @type {object} */ (status))).entries).map(obj)) {
    const m = messageOf(e);
    if (m && m.choice === 'retry' && m.phase === 'fix' && e.state !== 'done' && !fixAttempt(reports, e, m.attempt)) out.add(String(e.project));
  }
  for (const pe of entriesOf(pending))
    if (pe.action === 'rerun' && pe.phase === 'fix' && !stoppedChange(reports, pe) && !fixAttempt(reports, pe, pe.attempt)) out.add(String(pe.project));
  return [...out];
}

/**
 * Whether the entry of a merge wait has a change on its way (orq item 147): it stays listed until
 * a session starts, but nothing waits for the person, who must not merge yet.
 * @param {unknown} status @param {Pe} pe
 */
export function changeAsked(status, pe) {
  if (pe.action !== 'merge') return false;
  const e = statusEntry(status, pe);
  return !!e && changeOpen(e);
}
/** Whether a status entry has a change nobody ended yet, with its run alive: with no run, no one reads it. @param {StatusEntry} e */
export function changeOpen(e) {
  const m = messageOf(e);
  return !!m && m.choice === 'change' && e.state === 'running' && onItsWay(e);
}
/** Whether an entry waits for the person: not held, and with no change on its way. @param {unknown} status @param {Pe} pe */
export const needsYou = (status, pe) => pe.held !== true && !changeAsked(status, pe);
/** Whether the change was made and CI or the review still runs: its entry is not back yet. @param {Reports} reports @param {StatusEntry} e */
export function changeChecking(reports, e) {
  const m = messageOf(e);
  return !!m && m.state === 'done' && m.result === 'ok' && e.state === 'running' && kindOf(reports, m, e) === 'change';
}
/** Whether the PR was merged before anyone read the request: only the status says so. @param {StatusEntry} e */
export function changeMissed(e) {
  const m = messageOf(e);
  return !!m && e.state === 'done' && m.choice === 'change' && m.state === 'not_delivered';
}
/** What a dismissed one is remembered by: never its text. @param {string} queue @param {StatusEntry} e */
export const missedKey = (queue, e) => JSON.stringify([queue, e.project, e.item, obj(messageOf(e)).at]);

/** Whether time `a` is `b` or after it. @param {string} a @param {string} b */
const since = (a, b) => Date.parse(a) >= Date.parse(b);

/** Whether orq status already speaks of this sent note, or of a later message: a status read before the send does not. @param {SentNote} m @param {unknown} status */
export function told(m, status) {
  const now = messageOf(statusEntry(status, m));
  return !!now && since(now.at, m.at);
}

/** Whether the item's message is still on its way. @param {StatusEntry} e */
export function onItsWay(e) {
  const m = messageOf(e);
  return !!m && e.state !== 'done' && (m.state === 'queued' || m.state === 'working');
}
/** Whether the session of the item's message was interrupted, with the item not done. @param {StatusEntry} e */
export function cutShort(e) {
  const m = messageOf(e);
  return !!m && e.state !== 'done' && m.state === 'done' && m.result === 'interrupted';
}

/** orq's mark in place of what looks like a secret. */
export const MASKED = '[masked]';

/**
 * The text to write again from an item's last note: whole when this app sent it and still runs,
 * else as orq status gives it, masked.
 * @param {NoteState} s @param {string} queue @param {unknown} status @param {Pe} pe
 */
export function noteAgain(s, queue, status, pe) {
  const own = s.texts.get(draftKey(queue, pe));
  const m = messageOf(statusEntry(status, pe));
  return own && (!m || since(own.at, m.at)) ? own.text : (m && m.note) || '';
}

/**
 * Drops the sent notes there is nothing more to say about: the item is done or merged, a later
 * answer replaced the note (a `hold`, or a retry sent elsewhere), or the item moved on from
 * the stop that came after it.
 * @param {NoteState} s @param {string} queue @param {unknown} pending @param {unknown} status
 */
export function pruneSent(s, queue, pending, status) {
  s.sent = s.sent.filter((m) => {
    if (m.queue !== queue) return true;
    // A change ends with the status that speaks of it, not with its entry.
    if (m.choice === 'change' && told(m, status)) return false;
    const { is, entry } = noteNow(m, pending);
    if (entry && (entry.merged || (is === 'kept' && (entry.held || (entry.answer && entry.answer.at !== m.at))))) return false;
    if (m.stopped && (!entry || entry.id !== m.stopped)) return false;
    if (is === 'stopped' && entry) m.stopped = String(entry.id);
    if (status === m.beforeStatus) return true;
    const st = statusEntry(status, m);
    return !(st && st.state === 'done');
  });
  // A done item takes no other note: its text goes too.
  for (const e of arr(/** @type {any} */ (obj(/** @type {object} */ (status))).entries).map(obj))
    if (e.state === 'done') {
      const own = s.texts.get(draftKey(queue, e));
      const m = messageOf(e);
      if (own && m && since(m.at, own.at)) s.texts.delete(draftKey(queue, e));
    }
}
