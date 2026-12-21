// @ts-check
// What an item's card still needs before its RED (shipmaster item 103) and whether it can be
// marked ready (item 104), as the prototype validated it (its README, "2026-12-21, item 103" and
// "item 104"): the board's marks and the panel's "Pronto para o RED". The status gives `ready`;
// the rest comes from `shipmaster item check <project> <id> --json`, which app.js reads for the
// open panel and for each complete card of the board (Ctx.checks). Before 0.51.0's successor
// the status has no `ready`, and nothing here shows.
import { html } from '../html.js';
import { arr, obj, safeUrl, readyKnown, readyOf, projectUnread, mainOnlyBlocks, hasMark, markState, docProblem } from '../contract.js';
import { itemOf, readyLabel, readyGapList, cmd, quote } from '../ui.js';
import { outcomeCard } from './errors.js';

/** @typedef {import('../ui.js').Ctx} Ctx */
/** @typedef {import('../ui.js').I18n} I18n */

const keyOf = (/** @type {Partial<import('../docs.js').StatusEntry>} */ e) => e.project + '/' + e.item;
/** A block's or note's label; a code the app does not know shows by its text. */
const markLabel = (/** @type {I18n} */ i, /** @type {unknown} */ code, /** @type {unknown} */ text) =>
  typeof code === 'string' && i.has('mark_block.' + code) ? i.label('mark_block', code) : typeof text === 'string' && text ? text : String(code);
/** A project of the status, by name. @param {Ctx} c @param {unknown} project */
const projectOf = (c, project) =>
  arr(c.status.projects)
    .map(obj)
    .find((x) => x.name === project) || {};
/** A project's `problem` from the status. @param {Ctx} c @param {unknown} project */
const problemOf = (c, project) => {
  const p = projectOf(c, project);
  return typeof p.problem === 'string' ? p.problem : '';
};
/** The call the app made, as the refusal card names it. @param {Ctx} c @param {Partial<import('../docs.js').StatusEntry>} e */
export const checkCommand = (c, e) => cmd(c, 'orq item check ' + quote(String(projectOf(c, e.project).path ?? '')) + ' ' + quote(String(e.item)) + ' --json');

/**
 * The card's mark: how many parts it still needs before its RED ("faltam N"), "ficha ilegível",
 * or "projeto ilegível" when the status did not read the project (item 103 L8). None in Done.
 * @param {Ctx} c @param {Partial<import('../docs.js').StatusEntry>} e @param {Record<string, any>} it
 */
export function readyMark(c, e, it) {
  const r = readyOf(it);
  if (!r || r.complete !== false || e.state === 'done') return '';
  const { i } = c;
  const gaps = arr(r.gaps);
  if (projectUnread(it)) {
    const pb = problemOf(c, e.project);
    return html`<span
      class="badge warn"
      data-ready="project"
      title="${pb ? i.t('board.ready_project_tip', { problem: pb }) : i.t('board.ready_project_tip_none')}"
      >${i.t('board.ready_project')}</span
    >`;
  }
  const unread = gaps.includes('unread');
  return html`<span class="badge warn" data-ready="${unread ? 'unread' : 'gaps'}" title="${i.t('board.ready_tip', { list: readyGapList(i, gaps) })}"
    >${unread ? i.t('board.ready_unread') : i.t('board.ready_n', { n: gaps.length })}</span
  >`;
}

/** Whether the board asks for a card's item check: a complete card in Now that has not started. @param {Partial<import('../docs.js').StatusEntry>} e @param {Record<string, any>} it */
export const wantsCheck = (e, it) => e.list === 'now' && e.state === 'waits' && obj(readyOf(it)).complete === true;

/**
 * "pronto, falta o main": a complete card that only main keeps from being marked ready (item 104),
 * with the blocks in its tip. Only for a card the board checked (wantsCheck) and still complete.
 * @param {Ctx} c @param {Partial<import('../docs.js').StatusEntry>} e @param {Record<string, any>} it
 */
export function mainMark(c, e, it) {
  if (!wantsCheck(e, it)) return '';
  const read = c.checks && c.checks.get(keyOf(e));
  const bl = read && read.doc ? mainOnlyBlocks(read.doc) : null;
  if (!bl) return '';
  const { i } = c;
  const tip = [i.t('board.main_mark_tip'), ...bl.map((b) => markLabel(i, b.code, b.text) + ': ' + String(b.text ?? ''))].join('\n');
  return html`<span class="badge warn" data-mainmark title="${tip}">${i.t('board.main_mark')}</span>`;
}

const MET = /** @type {const} */ ({ met: 'good', gap: 'warn', na: '', unjudged: '' });
/** A part's state: met, missing, does not apply (`applies` false), or not judged (`met` null). @param {Record<string, any>} q */
const metOf = (q) => (q.met === true ? 'met' : q.met === false ? 'gap' : q.applies === false ? 'na' : 'unjudged');

/**
 * "Pronto para o RED" in the open panel: the 23 parts of the item check, who fills them and their
 * state, the gap's text in a fixed font, the file, the lane and the origin (copied: the app opens
 * no links); then "Marcar como pronto" when the check has item 104's keys. Until the check reads,
 * or when it cannot, the status's `ready` stands in.
 * @param {Ctx} c @param {Partial<import('../docs.js').StatusEntry>} e
 */
export function readySection(c, e) {
  if (!readyKnown(c.status)) return '';
  const { i } = c;
  const it = itemOf(c.status, e.project, e.item);
  const st = readyOf(it);
  const read = c.checks && c.checks.get(keyOf(e));
  const head = html`<div class="row"><h3 class="grow m0">${i.t('ready.title')}</h3></div>`;
  const summary = st
    ? html`<p class="small" data-ready-summary>${st.complete === true ? i.t('ready.all') : i.t('ready.missing_list', { list: readyGapList(i, st.gaps) })}</p>
        ${st.text ? html`<div class="mono small gaptext" lang="en">${st.text}</div>` : ''}`
    : '';
  let body;
  if (read && read.doc && !docProblem('item-check', read.doc)) body = checked(c, e, it, read.doc);
  else if (read && read.kind === 'refused') body = html`${summary}${outcomeCard(i, checkCommand(c, e), read.outcome)}`;
  else if (read)
    body = html`${summary}
      <p class="small muted" data-check-failed>${i.t('ready.check_failed', { why: i.label('outcome', read.kind) })}</p>`;
  // Nothing read yet: "Lendo…" only while a check will come (a shipmaster with `item check`, a project with a path).
  else if (!c.noCheck && typeof projectOf(c, e.project).path === 'string')
    body = html`${summary}
      <p class="small muted" data-check-reading>${i.t('ready.reading')}</p>`;
  else body = summary;
  return html`<section class="readycard mt12" data-ready-section data-key="ready-section">${head}${body}</section>`;
}

/** The section from a check that read. @param {Ctx} c @param {Partial<import('../docs.js').StatusEntry>} e @param {Record<string, any>} it @param {Record<string, any>} d */
function checked(c, e, it, d) {
  const { i } = c;
  const none = html`<span class="muted">${i.t('common.none')}</span>`;
  const row = (/** @type {string} */ label, /** @type {unknown} */ value) =>
    html`<div class="drow">
      <dt>${i.t(label)}</dt>
      <dd>${value}</dd>
    </div>`;
  const r = obj(d.ready);
  const gaps = arr(r.gaps);
  const src = d.source && typeof d.source === 'object' ? obj(d.source) : null;
  const url = src && safeUrl(src.url);
  const lane =
    typeof d.lane === 'string' && d.lane
      ? html`<span class="mono">${d.lane}</span>`
      : d.item_file_error
        ? none
        : html`${i.t('ready.no_lane')} <span class="muted small">${i.t('ready.no_lane_tip')}</span>`;
  const pb = problemOf(c, e.project);
  const owners = arr(r.owners).map((o) => i.label('gap_owner', o));
  return html`${
      projectUnread(it)
        ? html`<p class="small warn-text" data-project-unread>${i.t('ready.project_unread')}${pb ? html`<span class="mono break small"> ${pb}</span>` : ''}</p>`
        : ''
    }
    <p class="small" data-ready-summary>
      ${r.complete === true ? i.t('ready.all') : html`${i.t('ready.missing_n', { n: gaps.length })} ${owners.length ? i.t('ready.owners', { list: i.list(owners) }) : ''}`}
    </p>
    <dl class="dlist">
      ${row('ready.file', typeof d.file === 'string' && d.file ? html`<span class="mono break">${d.file}</span>` : none)} ${row('ready.lane', lane)}
      ${row(
        'ready.source',
        src
          ? html`${src.label ? html`<b>${src.label}</b> ` : ''}<span class="mono break small">${src.url}</span>${
                url
                  ? html` <button class="btn sm" data-act="copy" data-v="${url}" data-toast="link" data-key="ready-source">${i.t('ready.copy_source')}</button>`
                  : ''
              }`
          : none,
      )}
      ${d.item_file_error ? row('ready.unreadable', html`<span class="warn-text mono small break">${d.item_file_error}</span>`) : ''}
    </dl>
    <ul class="readylist small">
      ${arr(d.requirements)
        .map(obj)
        .map((q) => {
          const m = metOf(q);
          return html`<li data-code="${q.code}" data-met="${m}">
            <span class="badge${MET[m] ? ' ' + MET[m] : ''}">${i.t('ready.' + m)}</span> ${readyLabel(i, q.code, q.gap)}
            <span class="muted">· ${i.label('gap_owner', q.owner)} · <span class="mono">${q.code}</span></span>
            ${q.met === false && q.gap ? html`<div class="mono small gaptext" lang="en">${q.gap}</div>` : ''}
          </li>`;
        })}
    </ul>
    ${hasMark(d) ? markSection(i, d) : ''}
    <div class="mono small muted break" lang="en">${d.text}</div>`;
}

/**
 * "Marcar como pronto" (item 104): whether the card can be marked ready, the state, each block and
 * note (a label, and shipmaster's text in a fixed font), the file on main, main's error and the
 * anchor on main. No button: no command writes yet (shipmaster item 106).
 * @param {I18n} i @param {Record<string, any>} d
 */
function markSection(i, d) {
  const none = html`<span class="muted">${i.t('common.none')}</span>`;
  const row = (/** @type {string} */ label, /** @type {unknown} */ value) =>
    html`<div class="drow">
      <dt>${label}</dt>
      <dd>${value}</dd>
    </div>`;
  const blocks = arr(d.blocked_by).map(obj);
  const notes = arr(d.notes).map(obj);
  const st = markState(d.state, blocks);
  const stCls = st === 'ready' ? 'good' : st === 'started' || st === 'finished' ? 'info' : 'warn';
  const m = obj(d.main);
  const rc = obj(d.record);
  const item = (/** @type {'block' | 'note'} */ kind, /** @type {Record<string, any>} */ b) =>
    html`<li data-${kind}="${b.code}">
      <span class="badge ${kind === 'block' ? 'warn' : 'info'}">${i.t(kind === 'block' ? 'mark.block' : 'mark.note')}</span> ${markLabel(i, b.code, b.text)}
      <span class="muted">· <span class="mono">${b.code}</span></span>
      <div class="mono small gaptext" lang="en">${b.text}</div>
    </li>`;
  const behind = typeof rc.anchor_behind === 'number' ? rc.anchor_behind : 0;
  const anchor =
    rc.anchor_on_main === true
      ? i.t('mark.anchor_on', { n: behind })
      : rc.anchor_on_main === false
        ? html`<span class="warn-text">${i.t('mark.anchor_off')}</span>`
        : rc.anchor
          ? html`${i.t('mark.anchor_unchecked')} <span class="muted small">${i.t('mark.anchor_unchecked_tip')}</span>`
          : none;
  const onMain =
    typeof m.file === 'string' && m.file
      ? i.label('main_file', m.file)
      : d.item_file_error
        ? html`${i.t('mark.not_looked')} <span class="muted small">${i.t('mark.not_looked_tip')}</span>`
        : none;
  return html`<div class="markready mt8" data-mark-section>
    <h3 class="m0">${i.t('mark.title')}</h3>
    <p class="small">
      <span class="badge ${d.can_mark_ready ? 'good' : 'warn'}" data-can="${d.can_mark_ready ? 'true' : 'false'}"
        >${i.t(d.can_mark_ready ? 'mark.can' : 'mark.cannot')}</span
      >
      <span class="badge ${stCls}" data-state="${st}" title="${'state: ' + String(d.state)}">${i.label('mark_state', st)}</span>
    </p>
    ${
      blocks.length
        ? html`<ul class="readylist small">
            ${blocks.map((b) => item('block', b))}
          </ul>`
        : ''
    }
    ${
      notes.length
        ? html`<ul class="readylist small">
            ${notes.map((b) => item('note', b))}
          </ul>`
        : ''
    }
    <dl class="dlist">
      ${row(i.t('mark.on_base', { base: typeof m.base === 'string' && m.base ? m.base : 'main' }), onMain)}
      ${m.error ? row(i.t('mark.main_error'), html`<span class="warn-text mono small break" lang="en">${m.error}</span>`) : ''}
      ${row(i.t('mark.anchor'), anchor)}
    </dl>
    <p class="small muted">${i.t('mark.foot')}</p>
  </div>`;
}
