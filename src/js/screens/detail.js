// @ts-check
// A board or roadmap card, open: everything orq status says of one item, in a side panel. The
// card itself stays short (id, a badge, the reason); the panel opens on a click or Enter and
// closes on Esc or its button (app.js keeps which one is open: Ctx.detail).
import { html } from '../html.js';
import { arr, obj, CODES } from '../contract.js';
import { binOf, itemOf, entryTitle, gapList, lastRowText, areaChips, titleOf, displayIdOf, closureText } from '../ui.js';
import { liveSection } from './live.js';
import { readySection } from './ready.js';
import { newItemPanel } from './newitem.js';

/** @typedef {import('../ui.js').Ctx} Ctx */
/** @typedef {import('../ui.js').I18n} I18n */

/** The key the app keeps for an entry's card and panel. */
export const detailKey = (/** @type {Partial<import('../docs.js').StatusEntry>} */ e) => e.project + '/' + e.item;

/** The last journal row, readable: phase, attempt, started or ended, result, time. */
function rowLine(/** @type {I18n} */ i, /** @type {Record<string, any> | null | undefined} */ row) {
  const r = obj(row);
  if (!r.phase) return i.t('detail.no_row');
  const parts = [i.label('phase', r.phase)];
  if (typeof r.attempt === 'number') parts.push(i.t('ui.attempt', { n: r.attempt }));
  parts.push(r.kind === 'start' ? i.t('detail.started') : i.t('detail.ended'));
  if (r.kind !== 'start' && r.result) parts.push(i.label('result', r.result));
  const when = i.timeSec(r.at);
  if (when) parts.push(when + i.t('ui.paren', { x: i.ago(r.at) }));
  return parts.join(i.t('ui.badge_sep'));
}

/** A lock as orq reports it (pid, since, held, path); `null` is none. */
function lockLine(/** @type {I18n} */ i, /** @type {Record<string, any> | null | undefined} */ lock) {
  const l = obj(lock);
  if (!lock || !Object.keys(l).length) return html`<span class="muted">${i.t('common.none')}</span>`;
  const parts = [];
  if (l.pid != null) parts.push(i.t('detail.pid', { pid: String(l.pid) }));
  if (l.since) parts.push(i.t('detail.since', { since: i.timeSec(l.since) }));
  if (typeof l.held === 'boolean') parts.push(i.t(l.held ? 'detail.held' : 'detail.not_held'));
  return html`<span>${parts.join(i.t('ui.badge_sep'))}</span>${l.path ? html`<div class="mono small muted">${l.path}</div>` : ''}`;
}

/** The side panel of the open card, or nothing when none is open or it is not in this view. @param {Ctx} c */
export function detailPanel(c) {
  const { i } = c;
  if (!c.detail) return '';
  const e = arr(c.status.entries)
    .map(obj)
    .find((x) => detailKey(x) === c.detail && (c.scope === 'all' || x.project === c.scope));
  if (!e) return c.newOk ? newItemPanel(c, c.detail) : '';
  const it = itemOf(c.status, e.project, e.item);
  const card = obj(it.card);
  const none = html`<span class="muted">${i.t('common.none')}</span>`;
  const row = (/** @type {string} */ field, /** @type {string} */ label, /** @type {unknown} */ value) =>
    html`<div class="drow" data-field="${field}">
      <dt>${i.t(label)}</dt>
      <dd>${value}</dd>
    </div>`;
  const cardText =
    card.complete === true
      ? i.t('roadmap.card_ok', { n: card.criteria })
      : card.complete === false
        ? html`<span class="warn-text">${i.t('board.card_gaps', { gaps: gapList(i, card.gaps) })}</span
            >${card.text ? html`<div class="mono small" lang="en">${card.text}</div>` : ''}`
        : none;
  // "Ao vivo" (orq watch, orq item 117): right under the title while the item runs, after the fields otherwise.
  const w = c.watch && c.watch.key === detailKey(e) ? c.watch : null;
  const live = liveSection(i, w, binOf(c));
  const liveTop = e.state === 'running';
  return html`<aside
    class="drawer"
    data-anchor-root
    role="dialog"
    aria-modal="false"
    aria-labelledby="drawer-title"
    data-detail="${detailKey(e)}"
    data-key="detail-drawer"
  >
    <div class="row">
      ${
        displayIdOf(it)
          ? html`<h2 id="drawer-title" class="grow">
              <span class="mono" data-display-id>${displayIdOf(it)}</span>${titleOf(it) ? html` - <span data-title>${titleOf(it)}</span>` : ''}
            </h2>`
          : html`<h2 id="drawer-title" class="grow mono">${e.project} ${e.item}</h2>`
      }
      <button class="btn sm" data-act="detail-close" data-key="detail-close" aria-label="${i.t('detail.close')}">${i.t('detail.close')}</button>
    </div>
    ${liveTop ? live : ''}
    <dl class="dlist">
      ${row('title', 'detail.title', titleOf(it) || none)}
      ${
        displayIdOf(it)
          ? row(
              'display_id',
              'detail.display_id',
              html`<span class="mono">${displayIdOf(it)}</span> <span class="muted small">${i.t('detail.orq_id', { id: e.project + ' ' + e.item })}</span>`,
            )
          : ''
      }
      ${row('state', 'detail.state', entryTitle(i, e))} ${closureText(i, e) ? row('closure', 'detail.closure', closureText(i, e)) : ''}
      ${typeof it.step === 'string' && /** @type {readonly string[]} */ (CODES.step).includes(it.step) ? row('step', 'detail.step', i.label('step', it.step)) : ''}
      ${row('list', 'detail.list', e.state === 'done' ? i.t('lane.done') : i.label('list', e.list))}
      ${e.answer ? row('answer', 'detail.answer', i.t('board.answer', { choice: i.label('choice', e.answer) })) : ''}
      ${row('row', 'detail.row', html`<span title="${lastRowText(i, it.last_row)}">${rowLine(i, it.last_row)}</span>`)}
      ${row('areas', 'detail.areas', it.areas ? html`<span class="chips">${areaChips(it.areas)}</span>` : none)}
      ${row('lock', 'detail.lock', html`${lockLine(i, it.item_lock)}${it.item_lock_error ? html`<div class="warn-text small">${it.item_lock_error}</div>` : ''}`)}
      ${it.run_lock || it.run_lock_error ? row('run_lock', 'detail.run_lock', html`${lockLine(i, it.run_lock)}${it.run_lock_error ? html`<div class="warn-text small">${it.run_lock_error}</div>` : ''}`) : ''}
      ${row('worktree', 'detail.worktree', it.worktree ? html`<span class="mono">${it.worktree}</span>` : none)}
      ${row('branches', 'detail.branches', arr(it.branches).length ? html`<span class="mono">${i.list(arr(it.branches).map(String))}</span>` : none)}
      ${row('card', 'detail.card', html`${cardText}${it.item_file_error ? html`<div class="warn-text small">${i.t('board.item_file', { why: it.item_file_error })}</div>` : ''}`)}
      ${row('text', 'board.orq_text', html`<span class="mono small" lang="en">${e.text}</span>`)}
    </dl>
    ${readySection(c, e)}${liveTop ? '' : live}
  </aside>`;
}
