// @ts-check
// "Tentar de novo com recado" on Precisa de você (orq item 145; Victor approved the screen on
// 2026-12-16): the box to write a note, its result when it did not go through, the notes already
// sent, and what an entry that came back says of its note. What became of a message comes from
// orq status (`message`, orq item 149; approved on 2026-12-17). Without it, a note is "sent",
// never "delivered". The same box decides about a reported test (orq item 146) and asks for a
// change on a PR that waits for the merge (item 147); both approved on 2026-12-17.
import { html, raw } from '../html.js';
import { VERDICTS, arr, obj, actionCode, changeLost, changeUnread, noTreeStop, prClosed, prMerged, prNewHead, secondPr, takesVerdict } from '../contract.js';
import { cmd, itemOf, titleOf, nameOf, quote, inScope } from '../ui.js';
import { pendingPasses } from '../filters.js';
import {
  MASKED,
  boxReady,
  changeAsked,
  changeChecking,
  changeMissed,
  changeOpen,
  cutShort,
  draftKey,
  fixStuck,
  kindOf,
  knowsMessages,
  messageOf,
  missedKey,
  modeOf,
  noteNow,
  noteSize,
  onItsWay,
  statusEntry,
  stoppedChange,
  takesNote,
  told,
} from '../notes.js';
import { outcomeCard } from './errors.js';

/** @typedef {import('../ui.js').Ctx} Ctx */
/** @typedef {import('../notes.js').Pe} Pe */
/** @typedef {import('../notes.js').SentNote} SentNote */
/** @typedef {import('../notes.js').Message} Message */
/** @typedef {import('../notes.js').StatusEntry} StatusEntry */

/** The command the app runs for a message; the text goes by standard input, not here. @param {string} file @param {string} id @param {string} choice @param {boolean} noted */
export const noteCommand = (file, id, choice, noted) => 'orq answer ' + quote(file) + ' ' + quote(id) + ' ' + choice + (noted ? ' --note' : '') + ' --json';

/** @typedef {import('../notes.js').Mode} Mode */
/** The end of the catalog keys of each kind of message. */
const SFX = /** @type {Record<Mode, string>} */ ({ retry: '', judge: '_judge', change: '_change' });
/** The kind of a message this app sent, before the status speaks of it. @param {{ choice: string }} m @returns {Mode} */
const sentKind = (m) => (VERDICTS.includes(m.choice) ? 'judge' : m.choice === 'change' ? 'change' : 'retry');

const queueOf = (/** @type {Ctx} */ c) => (c.answer ? c.answer.queue : '');
const fileOf = (/** @type {Ctx} */ c) => (typeof c.pending.file === 'string' ? c.pending.file : queueOf(c));
const sentOf = (/** @type {Ctx} */ c) => (c.notes ? c.notes.sent.filter((m) => m.queue === queueOf(c)) : []);

/** The box open on this entry, if any. @param {Ctx} c @param {Pe} pe */
export const openOn = (c, pe) => (c.notes && c.notes.open && c.notes.open.id === pe.id && c.notes.open.queue === queueOf(c) ? c.notes.open : null);

/** The button that opens the box, and the mark of a kept draft. @param {Ctx} c @param {Pe} pe */
export function noteButton(c, pe) {
  const { i } = c;
  const mode = modeOf(pe);
  if (!c.notes || !mode || openOn(c, pe)) return '';
  // Asking again starts from the last request, when there is one.
  const again = mode === 'retry' && stoppedChange(c.reports, pe);
  const st = c.answer;
  const off = !!(st && (st.session || st.locked || (st.ask && st.ask.phase === 'busy')));
  return html`<button
      class="btn sm ${mode === 'change' || changeUnread(pe) || prClosed(pe) || prNewHead(pe) || prMerged(pe) ? '' : 'primary'}"
      data-act="${again ? 'note-reuse' : 'note-open'}"
      data-v="${pe.id}"
      data-key="note-open-${pe.id}"
      ${off ? 'disabled' : ''}
      title="${st && st.session ? i.t('answer_reason.in_session') : ''}"
    >
      ${i.t(again ? 'note.open_again' : 'note.open' + SFX[mode])}</button
    >${c.notes.drafts.has(draftKey(queueOf(c), pe)) ? html`<span class="badge" data-draft>${i.t('note.draft')}</span>` : ''}`;
}

/** The result of a note that did not go through, or may have. @param {Ctx} c @param {string} id */
export function noteResult(c, id) {
  const { i } = c;
  const last = c.answer && c.answer.last;
  if (!last || !last.note || last.id !== id) return '';
  const out = /** @type {{ kind?: unknown }} */ (obj(/** @type {Record<string, unknown>} */ (last.out)));
  const uncertain = out.kind === 'uncertain';
  const kind = SFX[sentKind(last)];
  return html`<div class="mt6" data-answer-result="${id}" data-note-result="${uncertain ? 'uncertain' : 'not_sent'}" data-key="note-result" tabindex="-1">
    <p class="small m0">
      <b>${i.t(uncertain ? 'note.uncertain' : 'note.not_sent' + kind)}</b> ${i.t(uncertain ? 'note.uncertain_do' + kind : 'note.still_here')}
    </p>
    ${outcomeCard(i, cmd(c, noteCommand(fileOf(c), id, last.choice, last.noted !== false)), last.out)}
    ${last.reread === 'ok' ? '' : html`<p class="small muted mt4" data-reread="${last.reread}">${i.t(last.reread === 'reading' ? 'answer.reread_reading' : 'answer.reread_failed')}</p>`}
  </div>`;
}

/**
 * The box. The textarea is drawn empty: app.js writes the typed text into it, so typing never
 * changes the markup and a redraw never takes the caret.
 * @param {Ctx} c @param {Pe} pe
 */
export function noteBox(c, pe) {
  const { i } = c;
  const o = openOn(c, pe);
  if (!o) return '';
  const st = c.answer;
  const busy = !!(st && st.ask && st.ask.phase === 'busy');
  const locked = !!(st && st.locked);
  // The entry may have stopped taking this message since the box opened: the text stays, the send is off.
  const takes = modeOf(pe) === o.mode;
  const judge = o.mode === 'judge';
  const kind = SFX[o.mode];
  const pr = actionCode(pe.action) === 'pr_stage' && o.mode === 'retry';
  const again = o.mode === 'retry' && stoppedChange(c.reports, pe);
  const stuck = fixStuck(c.status, c.reports, pe);
  const newer = knowsMessages(c.status);
  const retryWhat = again
    ? i.t('note.what_again')
    : stuck
      ? i.t('note.what_stuck') + (pr ? ' ' + i.t('note.what_green') : '')
      : i.t(!pr ? 'note.what' : newer ? 'note.what_new' : 'note.what_pr');
  const what = judge ? '' : o.mode === 'change' ? i.t('note.what_change') : retryWhat;
  const warn = [
    ...(judge && o.choice === 'test_wrong' ? [i.t('note.warn_code')] : []),
    ...(o.mode === 'change' ? [i.t('note.warn_change')] : []),
    ...(again ? [i.t('note.warn_again')] : []),
    // A change goes to a run that is alive: the lists do not hold it.
    ...(pe.list && pe.list !== 'now' && o.mode !== 'change' ? [i.t('note.warn_not_now' + kind)] : []),
    ...(pr ? [i.t(newer ? 'note.warn_green' : 'note.warn_pr')] : []),
    ...(takes ? [] : [i.t('note.warn_gone' + kind)]),
  ];
  const title = i.t(again ? 'note.open_again' : 'note.open' + kind);
  const ask = o.mode === 'retry';
  return html`<div class="card confirm mt6" role="group" aria-label="${title}" data-note="${pe.id}" data-mode="${o.mode}">
    ${
      judge
        ? html`<div class="row">
              <span class="small muted">${i.t('judge.choose')}</span>
              <span class="seg" role="group" aria-label="${i.t('judge.choose')}"
                >${VERDICTS.map(
                  (v) =>
                    html`<button
                      class="${o.choice === v ? 'on' : ''}"
                      data-act="note-pick"
                      data-v="${v}"
                      data-key="note-pick-${v}"
                      aria-pressed="${o.choice === v ? 'true' : 'false'}"
                      ${busy ? 'disabled' : ''}
                    >
                      ${i.t('judge.' + v)}
                    </button>`,
                )}</span
              >
            </div>
            ${o.choice ? html`<p class="small muted mt4" data-pick="${o.choice}">${i.t('judge.' + o.choice + '_do')}</p>` : ''}`
        : ''
    }
    <textarea
      id="notetext"
      data-key="note-text-${pe.id}"
      rows="4"
      aria-label="${i.t('note.label' + kind)}"
      aria-describedby="notesize"
      placeholder="${i.t('note.placeholder' + kind)}"
      ${busy ? 'readonly' : ''}
    ></textarea>
    <div class="small mt4" id="notesize" role="status">${noteSize(i, o.text)}</div>
    <p class="small muted mt4 mb0">${what} ${i.t('note.final' + kind)}</p>
    <p class="small mt4 mb0" id="notemask" ${o.text.includes(MASKED) ? '' : 'hidden'}><b>${i.t('note.attention')}</b> ${i.t('note.warn_masked')}</p>
    ${warn.map((w) => html`<p class="small mt4 mb0" data-warn><b>${i.t('note.attention')}</b> ${w}</p>`)}
    ${
      o.choice
        ? html`<details class="small mt4" data-key="note-cmd">
            <summary>${i.t('note.command')}</summary>
            <code class="mono break" data-note-command>${cmd(c, noteCommand(fileOf(c), String(pe.id), o.choice, !judge || !!o.text.trim()))}</code>
            <div class="muted">${i.t('note.stdin' + kind)}</div>
          </details>`
        : ''
    }
    ${noteResult(c, String(pe.id))}
    <div class="row mt6">
      <button class="btn sm" data-act="note-cancel" data-key="note-cancel" ${busy ? 'disabled' : ''}>${i.t('answer.cancel')}</button
      ><button
        class="btn sm primary"
        id="notesend"
        data-act="note-send"
        data-key="note-send"
        data-off="${busy || locked || !takes ? 'yes' : ''}"
        ${busy || locked || !takes || !boxReady(o) ? 'disabled' : ''}
        ${busy ? raw('aria-busy="true"') : ''}
      >
        ${i.t(busy ? 'note.sending' : 'note.send' + (again ? SFX.change : kind))}</button
      >${ask ? html`<button class="btn sm" data-act="note-ask" data-v="${pe.id}" data-key="note-ask">${i.t('note.copy_instead')}</button>` : ''}
    </div>
    ${locked && !(st && st.last) ? html`<p class="small muted mt4 mb0" data-locked>${i.t('answer.locked')}</p>` : ''}
  </div>`;
}

/**
 * Who clears an entry: `you`, an `agent`, or nobody but the record (`delivered`). A change the PR
 * can no longer take comes before `merged` (orq item 138), which is filled on some of those too;
 * a verdict is the person's, whatever the action.
 * @param {Pe} pe @returns {'you' | 'agent' | 'delivered'}
 */
export const whoOf = (pe) =>
  changeLost(pe) || secondPr(pe) || prClosed(pe) || prNewHead(pe) || prMerged(pe) || noTreeStop(pe)
    ? 'you'
    : pe.merged
      ? 'delivered'
      : takesVerdict(pe)
        ? 'you'
        : pe.action === 'rerun' || pe.action === 'pr_stage'
          ? 'agent'
          : 'you';

/** The box's entry left the list while the person wrote (or while the note was sent): the text stays. @param {Ctx} c */
export function lostNote(c) {
  const { i } = c;
  const o = c.notes && c.notes.open;
  if (!o || o.queue !== queueOf(c) || arr(c.pending.entries).some((e) => obj(e).id === o.id)) return '';
  return html`<div class="card mb8" data-note-lost="${o.id}">
    <b>${i.t('note.lost')}</b> <span class="mono small">${o.id}</span>
    ${noteResult(c, o.id)} ${o.text.trim() ? html`<pre class="pre mt6" data-note-text>${o.text}</pre>` : ''}
    <div class="row mt6">
      ${o.text.trim() ? html`<button class="btn sm" data-act="copy" data-v="${o.text}" data-key="note-copy">${i.t('note.copy_text')}</button>` : ''}
      <button class="btn sm" data-act="note-close" data-key="note-close">${i.t('answer.dismiss')}</button>
    </div>
  </div>`;
}

/** The person's message, as sent: a verdict says which one. @param {Ctx} c @param {{ at: string, text: string, choice: string }} m @param {Mode} [kind] */
const said = (c, m, kind = sentKind(m)) =>
  html`<div class="said mt6" data-said>
    <span class="small muted">${c.i.t('note.said' + SFX[kind], { at: c.i.time(m.at) })}</span>
    ${kind === 'judge' ? html`<div><b>${c.i.t('judge.' + m.choice)}</b></div>` : ''} ${m.text ? html`<div class="pre">${m.text}</div>` : ''}
  </div>`;

/** The button that opens the box with the last message's text. @param {Ctx} c @param {Pe} pe @param {Mode} kind */
const reuse = (c, pe, kind) =>
  c.notes && modeOf(pe) && !openOn(c, pe) && !(c.answer && c.answer.session)
    ? html`<button class="btn sm mt4" data-act="note-reuse" data-v="${pe.id}" data-key="note-reuse-${pe.id}">
        ${c.i.t(kind === 'change' ? 'note.reuse_change' : 'note.reuse')}
      </button>`
    : '';

/** What an entry that came back says of the message before: by orq status, else by what this app sent. @param {Ctx} c @param {Pe} pe */
export function noteAfter(c, pe) {
  const { i } = c;
  for (const m of sentOf(c)) {
    const now = noteNow(m, c.pending);
    if (!now.entry || now.entry.id !== pe.id || told(m, c.status)) continue;
    // The merge it waits for is not a stop: only the note is shown.
    const kind = sentKind(m);
    const what = kind !== 'retry' ? '' : now.is === 'kept' ? i.t('note.kept') : actionCode(pe.action) === 'merge' ? '' : i.t('note.stopped');
    return html`<div data-note-after="${now.is}">
      ${said(c, m)} ${what ? html`<p class="small mt4 mb0">${what}</p>` : ''} ${m.text ? reuse(c, pe, kind) : ''}
    </div>`;
  }
  const m = messageOf(statusEntry(c.status, pe));
  // A change no run is there to read: its entry stays the person's, and says so.
  if (m && m.choice === 'change' && m.state === 'queued' && !changeAsked(c.status, pe))
    return html`<div data-fate="queued">
      ${saidBy(c, m, 'change')}
      <p class="small mt4 mb0">${i.t('note.queued_change')}</p>
    </div>`;
  if (!m || m.state === 'queued' || m.state === 'working') return '';
  const kind = kindOf(c.reports, m, pe);
  // The card's own words already say what became of the change; its button asks again.
  if (changeLost(pe) || (kind === 'change' && stoppedChange(c.reports, pe))) return html`<div data-fate="${m.state}">${saidBy(c, m, kind)}</div>`;
  // Shipcraft's record says the PR was merged, not whether the change was in it.
  if (kind === 'change' && pe.merged && m.result === 'ok')
    return html`<div data-fate="${m.state}">
      ${saidBy(c, m, kind)}
      <p class="small mt4 mb0" data-left-out>
        <b>${i.t('note.attention')}</b> ${i.t('note.left_out')}${arr(pe.refusal).length ? ' ' + i.t('note.left_out_refusal') : ''}
      </p>
    </div>`;
  const made = kind === 'change' && actionCode(pe.action) === 'merge' && m.result === 'ok';
  return html`<div data-fate="${m.state}">
    ${saidBy(c, m, kind)} ${fate(c, pe, m, kind).map((x) => html`<p class="small mt4 mb0">${x}</p>`)}
    ${m.note == null || made || (kind === 'change' && changeUnread(pe)) ? '' : reuse(c, pe, kind)}
  </div>`;
}

/** The phase and the attempt that carried a message; a change is always a fix. @param {Ctx} c @param {Message} m @param {Mode} kind */
const tryOf = (c, m, kind) =>
  kind === 'change' ? c.i.t('note.try_change', { n: c.i.num(m.attempt) }) : c.i.t('note.try', { phase: c.i.label('phase', m.phase), n: c.i.num(m.attempt) });

/** The message as orq status has it: masked, or a plain retry. @param {Ctx} c @param {Message} m @param {Mode} kind */
const saidBy = (c, m, kind) =>
  m.note == null && kind !== 'judge'
    ? html`<div class="said mt6" data-said><span class="small muted">${c.i.t('note.said_plain', { at: c.i.time(m.at) })}</span></div>`
    : html`${said(c, { at: m.at, text: m.note || '', choice: m.choice }, kind)}${(m.note || '').includes(MASKED) ? html`<p class="small muted mt4 mb0" data-masked>${c.i.t('note.masked')}</p>` : ''}`;

/** The results that have a sentence, with a note and without. */
const FATE = ['ok', 'refused', 'failed', 'wrong_test', 'interrupted'];

/**
 * What became of the message, on the card of an entry that waits again. `ok` speaks of the
 * attempt, not of the item. @param {Ctx} c @param {Pe} pe @param {Message} m @param {Mode} as @returns {string[]}
 */
function fate(c, pe, m, as) {
  const { i } = c;
  const noted = m.note != null;
  const kind = as !== 'retry' ? SFX[as] : noted ? '' : '_plain';
  const merge = actionCode(pe.action) === 'merge';
  const stopped = !merge && !pe.merged;
  if (m.state === 'not_delivered' && as === 'judge')
    return [
      i.t('note.fate_none_judge') +
        (arr(pe.refusal).length ? ' ' + i.t('note.fate_see_plain') : '') +
        (takesVerdict(pe) ? ' ' + i.t('note.fate_read_again') : ''),
    ];
  if (m.state === 'not_delivered' && as === 'change') return [i.t('note.fate_none_change') + (takesNote(pe) ? ' ' + i.t('note.fate_ask_again_change') : '')];
  if (m.state === 'not_delivered') {
    if (merge && noted) return [i.t('note.fate_merge')];
    const see = stopped && arr(pe.refusal).length > 0;
    const out = [i.t('note.fate_none' + kind) + (see ? ' ' + i.t('note.fate_see' + kind) : '')];
    // The same id: no session started since, so orq still has the note, unless the item was held.
    if (noted && stopped && m.id === pe.id) {
      if (pe.held) out.push(i.t('note.kept_held'));
      else
        out.push(
          i.t(obj(pe.command).text ? 'note.kept_command' : 'note.kept_only') +
            ' ' +
            i.t('note.kept_drop') +
            (actionCode(pe.action) === 'pr_stage' && !knowsMessages(c.status) ? ' ' + i.t('note.kept_pr') : ''),
        );
    }
    return out;
  }
  if (m.result == null) return [i.t('note.fate_no_session')];
  if (as === 'change' && merge && m.result === 'ok') return [i.t('note.change_ok', { try: tryOf(c, m, as) })];
  if (as === 'change' && merge && (m.result === 'refused' || m.result === 'failed'))
    return [i.t(m.result === 'refused' ? 'note.change_nothing' : 'note.change_failed', { try: tryOf(c, m, as) })];
  const known = FATE.includes(String(m.result));
  const used = as === 'judge' && m.result === 'failed';
  return [
    i.t('fate.' + (known ? m.result : 'ended') + kind, { try: tryOf(c, m, as) }) +
      (m.result === 'ok' && stopped ? ' ' + i.t('note.fate_then') : '') +
      (m.result === 'failed' && noted && as === 'retry' ? ' ' + i.t('note.fate_unread') : '') +
      // Only the agent died: the verdict is not given again, and the entry takes a retry.
      (used ? ' ' + i.t('note.used') + (takesNote(pe) ? ' ' + i.t(m.choice === 'test_right' ? 'note.used_right' : 'note.used_wrong') : '') : ''),
  ];
}

/** Entries of a pending no read replaced since their note went: they are in "Respondidas", not in a group. @param {Ctx} c @param {Pe} pe */
export const justSent = (c, pe) => sentOf(c).some((m) => m.before === c.pending && m.id === pe.id);

/** Whether the PR of this entry has a change on its way, by orq status or just sent from here. @param {Ctx} c @param {Pe} pe */
export const asked = (c, pe) =>
  changeAsked(c.status, pe) ||
  (actionCode(pe.action) === 'merge' && sentOf(c).some((m) => m.choice === 'change' && m.project === pe.project && m.item === pe.item && !told(m, c.status)));

/** Whether the project chosen and the search show this item. @param {Ctx} c @param {{ id?: unknown, project?: any, item?: any }} x */
const shown = (c, x) => inScope(c.scope, x.project) && (!c.filter || pendingPasses(c.filter, c.status, /** @type {Pe} */ (x)));

/** The notes this app sent whose item is not back on the list, while orq status does not speak of them. @param {Ctx} c */
const inFlight = (c) =>
  sentOf(c).filter((m) => noteNow(m, c.pending).is === 'sent' && !told(m, c.status) && shown(c, { id: m.id, project: m.project, item: m.item }));

/**
 * The status entries `test` picks that no card of pending shows: a pending entry is never hidden
 * by a message (but a merge with a change on its way, which is not the person's), so the two
 * documents, read apart, never give one item two cards.
 * @param {Ctx} c @param {(e: StatusEntry) => boolean} test
 */
const byStatus = (c, test) =>
  arr(obj(c.status).entries)
    .map((e) => /** @type {StatusEntry} */ (obj(e)))
    .filter(
      (e) =>
        test(e) &&
        shown(c, { id: obj(messageOf(e)).id, project: e.project, item: e.item }) &&
        !arr(c.pending.entries)
          .map(obj)
          .some((p) => p.project === e.project && p.item === e.item && !justSent(c, p) && !asked(c, p)) &&
        // A note newer than this status: its own card says it was sent.
        !inFlight(c).some((m) => m.project === e.project && m.item === e.item),
    );

/** Whether a message is still with orq: on its way, or a change that CI and the review still judge. @param {Ctx} c */
const open = (c) => (/** @type {StatusEntry} */ e) => onItsWay(e) || changeChecking(c.reports, e);
/** How many cards "Respondidas" has. @param {Ctx} c */
export const sentCount = (c) => inFlight(c).length + byStatus(c, open(c)).length;
/** The items "Interrompidas depois da sua resposta" has. @param {Ctx} c */
export const cutShown = (c) => byStatus(c, cutShort);

/** Where the item is, by its status entry alone. @param {Ctx} c @param {StatusEntry | null} e */
function itemNow(c, e) {
  const { i } = c;
  if (!e) return '';
  if (e.state === 'running') {
    const step = itemOf(c.status, e.project, e.item).step;
    return typeof step === 'string' ? i.t('note.now_running_step', { step: i.label('step', step) }) : i.t('note.now_running');
  }
  if (e.state === 'can_start') return i.t('note.now_can_start');
  if (e.reason === 'not_in_now') return i.t('note.now_not_in_now');
  const state = i.label('state', e.state);
  return e.reason ? i.t('note.now_state_reason', { state, reason: i.label('reason', e.reason) }) : i.t('note.now_state', { state });
}

/** The state of a message on its way. `queued` promises no start: the item's own state goes beside it. @param {Ctx} c @param {StatusEntry} e @param {Message} m */
function wayText(c, e, m) {
  const { i } = c;
  const as = kindOf(c.reports, m, e);
  const kind = as !== 'retry' ? SFX[as] : m.note == null ? '_plain' : '';
  const step = itemOf(c.status, e.project, e.item).step;
  if (m.state === 'done') return i.t('note.checking', { try: tryOf(c, m, as) }) + ' ' + i.t(step == null ? 'note.checking_hand' : 'note.checking_wait');
  if (as === 'change' && m.state === 'queued' && e.state === 'running')
    return i.t(step === 'merge_wait' ? 'note.asked_wait' : 'note.asked_later') + ' ' + i.t('note.no_merge');
  if (m.state === 'queued') return i.t('note.queued' + kind) + ' ' + itemNow(c, e);
  const l = /** @type {{ used?: unknown, allowed?: unknown }} */ (obj(obj(obj(c.status).limits).sessions));
  const full = typeof l.used === 'number' && typeof l.allowed === 'number' && l.used >= l.allowed;
  const key = m.choice === 'test_wrong' ? 'note.working_wrong' : m.choice === 'test_right' ? 'note.working_right' : 'note.working' + kind;
  return i.t(key, { try: tryOf(c, m, as) }) + (as === 'change' ? ' ' + i.t('note.no_merge') : '') + (full ? ' ' + i.t('note.slots_full') : '');
}

/** A card of "Respondidas" or of the interrupted ones. @param {Ctx} c @param {{ id: unknown, project: any, item: any }} of @param {'sent' | 'cut'} kind @param {unknown} state @param {unknown} body @param {unknown} [button] */
function itemCard(c, of, kind, state, body, button = '') {
  const it = itemOf(c.status, of.project, of.item);
  const title = titleOf(it);
  return html`<div
    class="card pend mb8"
    ${raw(kind === 'sent' ? 'data-sent' : 'data-cut')}="${of.id}"
    data-key="${kind}-${of.id}"
    data-anchor="${kind + ' ' + of.id}"
    tabindex="-1"
  >
    <div><b class="mono">${nameOf(c, of)}</b>${title ? html` - <b>${title}</b>` : ''}</div>
    <p class="mt4 mb0" data-state>${state}</p>
    ${body}
    ${
      obj(it).id || button
        ? html`<div class="row mt6">
            ${button}${obj(it).id ? html`<button class="btn sm" data-act="detail" data-v="${of.project + '/' + of.item}" data-key="open-${of.id}">${c.i.t('inbox.open_item')}</button>` : ''}
          </div>`
        : ''
    }
  </div>`;
}

/** How long a change waits for the run to read it before the screen says why it may not (it reads every 30 s). */
const LATE_MS = 60_000;

/** What a change adds to its card: why it takes long, orq's answer (the PR and the commit), and the box that replaces it. @param {Ctx} c @param {StatusEntry} e @param {Message} m */
function changeMore(c, e, m) {
  const { i } = c;
  const own = c.notes && c.notes.texts.get(draftKey(queueOf(c), e));
  const late = changeOpen(e) && m.state === 'queued' && itemOf(c.status, e.project, e.item).step === 'merge_wait' && (c.now ?? 0) - Date.parse(m.at) > LATE_MS;
  const pe = askedEntry(c, e);
  return html`${late ? html`<p class="small mt4 mb0" data-late><b>${i.t('note.late')}</b> ${i.t('note.late_why')}</p>` : ''}${
    own && own.at === m.at ? answerText(c, own.answered, m.at) : ''
  }${pe ? noteBox(c, pe) : ''}`;
}
/** @param {Ctx} c @param {string} text @param {string} at */
const answerText = (c, text, at) =>
  text
    ? html`<details class="small mt4" data-key="answered-${at}">
        <summary>${c.i.t('note.answer_text')}</summary>
        <div class="mono break mt4" lang="en" data-answered>${text}</div>
      </details>`
    : '';
/** The merge entry of an item with a change on its way. @param {Ctx} c @param {{ project?: unknown, item?: unknown }} e */
const askedEntry = (c, e) =>
  arr(c.pending.entries)
    .map((p) => /** @type {Pe} */ (obj(p)))
    .find((p) => p.project === e.project && p.item === e.item && asked(c, p)) || null;
/** The button that writes another request in place of one no session has. @param {Ctx} c @param {StatusEntry} e @param {Message} m */
function replace(c, e, m) {
  const pe = m.state === 'queued' ? askedEntry(c, e) : null;
  return pe && c.notes && modeOf(pe) && !openOn(c, pe) && !(c.answer && (c.answer.session || c.answer.locked))
    ? html`<button class="btn sm" data-act="note-reuse" data-v="${pe.id}" data-key="note-open-${pe.id}" title="${c.i.t('note.replace_tip')}">
        ${c.i.t('note.replace')}
      </button>`
    : '';
}

/** The requests for a change that nobody read: the PR was merged first, and only orq status says so. @param {Ctx} c */
export function missedSection(c) {
  const { i, notes } = c;
  if (!notes) return '';
  return arr(obj(c.status).entries)
    .map((e) => /** @type {StatusEntry} */ (obj(e)))
    .filter((e) => changeMissed(e) && !notes.seen.has(missedKey(queueOf(c), e)) && shown(c, { project: e.project, item: e.item }))
    .map((e) => {
      const m = /** @type {Message} */ (messageOf(e));
      const key = missedKey(queueOf(c), e);
      return html`<div class="card pend mb8" data-missed="${e.project + '/' + e.item}" data-anchor="${'missed ' + e.project + '/' + e.item}">
        <div><b class="mono">${nameOf(c, { project: e.project, item: e.item })}</b> - <b>${titleOf(itemOf(c.status, e.project, e.item))}</b></div>
        <p class="mt4 mb0">${i.t('note.missed')}</p>
        ${saidBy(c, m, 'change')}
        <div class="row mt6">
          <button class="btn sm" data-act="note-seen" data-v="${key}" data-key="note-seen-${e.project}-${e.item}">${i.t('note.missed_ok')}</button>
        </div>
      </div>`;
    });
}

/** "Respondidas": the messages on their way, by orq status, and the notes it does not know yet. @param {Ctx} c */
export function sentSection(c) {
  const { i } = c;
  const mine = inFlight(c);
  const way = byStatus(c, open(c));
  if (!mine.length && !way.length) return '';
  // Only a note orq status never speaks of is gone when the app closes.
  const knows = arr(obj(c.status).entries).some((e) => 'message' in obj(e));
  return html`<section data-group="sent">
    <h2>${i.t('note.sent_title', { n: mine.length + way.length })}</h2>
    <p class="small muted">${i.t('note.sent_tip')}${knows ? '' : ' ' + i.t('note.sent_tip_memory')}</p>
    ${way.map((e) => {
      const m = /** @type {Message} */ (messageOf(e));
      return itemCard(
        c,
        { id: m.id, project: e.project, item: e.item },
        'sent',
        wayText(c, e, m),
        html`${saidBy(c, m, kindOf(c.reports, m, e))}${m.choice === 'change' ? changeMore(c, e, m) : ''}`,
        m.choice === 'change' ? replace(c, e, m) : '',
      );
    })}
    ${mine.map((m) => {
      const kind = sentKind(m);
      const now = c.status !== m.beforeStatus ? itemNow(c, statusEntry(c.status, m)) : '';
      const state = i.t('note.sent' + SFX[kind]) + ' ' + (kind === 'change' ? i.t('note.no_merge') : now);
      return itemCard(c, m, 'sent', state, html`${said(c, m)}${kind === 'change' ? answerText(c, m.answered, m.at) : ''}`);
    })}
  </section>`;
}

/** The item's log, as shipmaster names it: `<file>.orq/logs/<project>-<item>.log`. @param {Ctx} c @param {StatusEntry} e */
function logOf(c, e) {
  const file = obj(c.status).file;
  if (typeof file !== 'string') return '';
  const sep = file.includes('\\') && !file.includes('/') ? '\\' : '/';
  return file + '.orq' + sep + 'logs' + sep + e.project + '-' + e.item + '.log';
}

/**
 * "Interrompidas depois da sua resposta": pending does not list them, and no one else would say
 * it. The message is kept, so nothing here offers to send it again. @param {Ctx} c
 */
export function cutSection(c) {
  const { i } = c;
  const list = cutShown(c);
  if (!list.length) return '';
  return html`<section data-group="cut">
    <h2>${i.t('note.cut_title', { n: list.length })}</h2>
    <p class="small muted">${i.t('note.cut_tip')}</p>
    ${list.map((e) => {
      const m = /** @type {Message} */ (messageOf(e));
      const as = kindOf(c.reports, m, e);
      const kind = as !== 'retry' ? SFX[as] : m.note == null ? '_plain' : '';
      const can = e.state === 'can_start';
      const log = logOf(c, e);
      const todo = can
        ? html`<p class="small mt4 mb0" data-todo><b>${i.t('inbox.todo')}</b> ${i.t('note.cut_do')} ${i.t('note.cut_kept' + kind)}</p>
            <details class="small mt4" data-key="cut-more-${m.id}">
              <summary>${i.t('note.cut_more')}</summary>
              <div class="mt4">${i.t('note.cut_why')}</div>
              ${log ? html`<div class="mono break mt4" data-log>${log}</div>` : ''}
            </details>`
        : '';
      return itemCard(
        c,
        { id: m.id, project: e.project, item: e.item },
        'cut',
        i.t('note.cut' + kind, { try: tryOf(c, m, as) }) + (can ? '' : ' ' + itemNow(c, e)),
        html`${todo}${saidBy(c, m, as)}`,
      );
    })}
  </section>`;
}
