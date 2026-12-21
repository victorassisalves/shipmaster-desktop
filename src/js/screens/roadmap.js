// @ts-check
// Roadmap: Now, Next and Later, the queue file's lists in the file's order, and Done, every done item
// wherever its line is (filters.js doneOf), all read from orq status. A list orq adds later shows in
// "other" instead of vanishing. The unfinished items outside the queue file (orq item 135) have a
// list of their own, since they may hold a slot and orq pending does not list them.
import { html } from '../html.js';
import { LISTS, isListed, quietWait } from '../contract.js';
import { src, cmd, heading, itemOf, off, cardBadge, phaseMeta, titleOf, displayIdOf, closureText } from '../ui.js';
import { detailKey, detailPanel } from './detail.js';
import { passes, baseOf, doneOf, doneShown } from '../filters.js';
import { paged } from './paged.js';
import { scopeOf, activeIn, emptyState } from './fbar.js';
import { newItemCard } from './newitem.js';

/** @typedef {import('../ui.js').Ctx} Ctx */

/** @param {Ctx} c */
export function render(c) {
  const { i, status: doc, scope } = c;
  const entries = baseOf(doc, scope, 'roadmap');
  const doneAll = doneOf(doc, scope);
  const unlisted = entries.filter((e) => !isListed(e));
  const others = entries.filter((e) => isListed(e) && !(/** @type {readonly unknown[]} */ (LISTS).includes(e.list)));
  // The filters narrow every list; each list says how many of its own they left.
  const fs = scopeOf(c);
  const fa = activeIn(c);
  const done = fa ? doneShown(fs, doneAll) : doneAll;
  const shownAll = entries.filter((e) => passes(fs, e)).length + done.length;
  const lane = (/** @type {string} */ id, /** @type {Partial<import('../docs.js').StatusEntry>[]} */ all) => {
    const isDone = id === 'done';
    const l = isDone ? done : fa ? all.filter((e) => passes(fs, e)) : all;
    const cards = (/** @type {any} */ draw) => (isDone ? paged(c, 'roadmap-done', l, (_c, e) => draw(e)) : l.map(draw));
    return html`<section class="lane" data-lane="${id}">
      <div class="row">
        <b class="grow">${i.t('lane.' + id)}</b
        ><span class="muted small"
          >${fa ? i.t('filter.of', { shown: i.num(l.length), total: i.t('roadmap.n_items', { n: all.length }) }) : i.t('roadmap.n_items', { n: all.length })}</span
        >
      </div>
      <div class="muted small">${i.t('lane.' + id + '.hint')}</div>
      ${cards((/** @type {Partial<import('../docs.js').StatusEntry>} */ e) => {
        const n = all.indexOf(e); // the queue file's position, filters or not
        const it = itemOf(doc, e.project, e.item);
        const k = detailKey(e);
        return html`<div
          class="ri"
          data-entry="${k}"
          data-act="detail"
          data-v="${k}"
          data-key="${'card ' + k}"
          data-anchor="${'card ' + k}"
          tabindex="0"
          role="button"
          aria-haspopup="dialog"
        >
          ${isDone ? '' : html`<span class="muted small">${n + 1}</span>`}${
            displayIdOf(it)
              ? html`<span class="mono small nowrap" data-display-id>${displayIdOf(it)}</span>`
              : html`<span class="mono small nowrap">${e.project} ${e.item}</span>`
          }${titleOf(it) ? html`<span class="ttl grow" title="${titleOf(it)}" data-title>${titleOf(it)}</span>` : html`<span class="grow"></span>`}${
            e.reason && !quietWait(e) ? html`<span class="small muted" data-reason>${i.label('reason', e.reason)}</span>` : ''
          }${closureText(i, e) ? html`<span class="small muted" data-closure>${closureText(i, e)}</span>` : ''}${isDone ? '' : html`${cardBadge(i, e, it.last_row, it.step)}${phaseMeta(i, e, it.last_row, it.step)}`}
        </div>`;
      })}${l.length ? '' : html`<p class="muted small mt8">${fa && all.length ? i.t('filter.lane_none') : i.t('roadmap.none')}</p>`}
    </section>`;
  };
  return html`${heading(i, 'roadmap.title', scope, src(i, cmd(c, 'orq status --json')))}
    <p class="lead">${i.t('roadmap.lead')}</p>
    ${fa && (entries.length || doneAll.length) && !shownAll ? emptyState(c) : ''}
    <div class="lanes four">
      ${LISTS.slice().map((id) =>
        lane(
          id,
          entries.filter((e) => isListed(e) && e.list === id),
        ),
      )}${lane('done', doneAll)}
    </div>
    ${unlisted.length ? html`<div class="lanes one mt12">${lane('unlisted', unlisted)}</div>` : ''}
    ${others.length ? html`<div class="lanes one mt12">${lane('other', others)}</div>` : ''}
    <div class="row mt12">${off(i, 'roadmap.move', 'roadmap.move_tip')}${c.newOk ? '' : off(i, 'roadmap.new_item', 'roadmap.new_item_tip', 'tag.control')}</div>
    ${c.newOk ? newItemCard(c) : ''}${detailPanel(c)}`;
}
