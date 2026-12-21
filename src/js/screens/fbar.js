// @ts-check
// The filter bar's changing part (its chips and menus), the filters' empty state and the "N of
// M" counts, for Quadro, Roadmap and Precisa de você. The rules are filters.js; app.js builds the
// search field once (so typing never loses the caret) and patches these chips on each redraw.
import { html } from '../html.js';
import { quietWait, readyKnown, obj } from '../contract.js';
import { itemOf, off, gapList, readyGapList } from '../ui.js';
import { passes, facet, areaFacet, baseOf, isActive, reasonOf, cardOpenOf, readyOpenOf, readyOn, meSet, NO_REASON } from '../filters.js';
import { boardByOf } from '../pipeline.js';

/** @typedef {import('../ui.js').Ctx} Ctx */
/** @typedef {import('../filters.js').Filter} Filter */

/** What matching needs, from the context. @param {Ctx} c @returns {import('../filters.js').Scope} */
export const scopeOf = (c) => ({
  f: c.filter || { q: '', me: false, areas: [], reasons: [], cardOpen: false, readyOpen: false },
  status: c.status,
  me: meSet(c.pending, c.status),
});
/** Whether the filters narrow this screen. @param {Ctx} c */
export const activeIn = (c) => !!c.filter && isActive(c.filter, c.view || '', c.status);
/** "3 of 7" while a filter narrows the screen, else the total. @param {Ctx} c @param {number} shown @param {number} total */
export const countOf = (c, shown, total) => (activeIn(c) ? c.i.t('filter.of', { shown: c.i.num(shown), total: c.i.num(total) }) : c.i.num(total));

const areaLabel = (/** @type {import('../i18n.js').I18n} */ i, /** @type {string} */ v) => (v === '*' ? i.t('filter.area_all') : v);
const reasonLabel = (/** @type {import('../i18n.js').I18n} */ i, /** @type {string} */ v) => (v === NO_REASON ? i.t('filter.no_reason') : i.label('reason', v));

/** What the filters are, one line each (for the empty state). @param {Ctx} c */
function summary(c) {
  const { i } = c;
  const f = /** @type {Filter} */ (c.filter);
  /** @type {string[]} */
  const out = [];
  if (f.q.trim()) out.push(i.t('filter.sum_q', { q: f.q.trim() }));
  if (c.view !== 'inbox') {
    if (f.me) out.push(i.t('filter.me'));
    if (f.areas.length) out.push(i.t('filter.sum_area', { list: f.areas.map((v) => areaLabel(i, v)).join(', ') }));
    if (f.reasons.length) out.push(i.t('filter.sum_reason', { list: f.reasons.map((v) => reasonLabel(i, v)).join(', ') }));
    if (f.cardOpen) out.push(i.t('filter.card'));
    if (readyOn(f, c.status)) out.push(i.t('filter.ready'));
  }
  return out;
}

/**
 * When the filters leave nothing: what they are and "Limpar filtros". Never the queue's own
 * empty texts ("A fila está vazia"), which speak of the queue, not of the filters.
 * @param {Ctx} c
 */
export function emptyState(c) {
  const { i } = c;
  const f = /** @type {Filter} */ (c.filter);
  const s = summary(c);
  const onlyQ = s.length === 1 && !!f.q.trim();
  const onlyMe = s.length === 1 && f.me && c.view !== 'inbox';
  const msg = onlyQ
    ? i.t('filter.empty_q', { q: f.q.trim() })
    : onlyMe
      ? c.scope === 'all'
        ? i.t('filter.empty_me')
        : i.t('filter.empty_me_project')
      : i.t('filter.empty');
  return html`<div class="card fempty" data-empty="filters">
    <b>${msg}</b>
    ${
      onlyQ || onlyMe
        ? ''
        : html`<ul class="small">
            ${s.map((x) => html`<li>${x}</li>`)}
          </ul>`
    }
    <button class="btn sm mt6" data-act="f-clear" data-key="f-clear-empty">${i.t('filter.clear')}</button>
  </div>`;
}

/**
 * A menu: its button (with what is chosen), a × that clears it, and, while open, one checkbox
 * per option with its count.
 * @param {Ctx} c @param {'areas' | 'reasons'} key @param {string} nameKey @param {{ v: string, n: number }[]} opts @param {(v: string) => string} lab
 */
function menu(c, key, nameKey, opts, lab) {
  const { i } = c;
  const sel = /** @type {Filter} */ (c.filter)[key];
  const open = c.fOpen === key;
  const name = i.t(nameKey);
  const text = sel.length
    ? name + ': ' + sel.slice(0, 2).map(lab).join(', ') + (sel.length > 2 ? ' ' + i.t('filter.more', { n: sel.length - 2 }) : '')
    : name + ' ▾';
  return html`<span class="fdd" data-menu="${key}"
    ><button
      class="btn sm fbtn${sel.length ? ' on' : ''}"
      data-act="f-open"
      data-v="${key}"
      data-key="${'f-open-' + key}"
      aria-expanded="${open ? 'true' : 'false'}"
    >
      ${text}</button
    >${
      sel.length
        ? html`<button class="btn sm ghost fx" data-act="f-reset" data-v="${key}" data-key="${'f-x-' + key}" aria-label="${i.t('filter.clear_one', { name })}">
            ×
          </button>`
        : ''
    }${
      open
        ? html`<div class="fmenu" role="group" aria-label="${name}" data-key="${'f-menu-' + key}">
            ${
              opts.length
                ? opts.map(
                    (o) =>
                      html`<label class="fopt"
                        ><input
                          type="checkbox"
                          data-fkey="${key}"
                          value="${o.v}"
                          data-key="${'f-opt-' + key + '-' + o.v}"
                          ${sel.includes(o.v) ? 'checked' : ''}
                        /><span class="grow">${lab(o.v)}</span><span class="n">${i.num(o.n)}</span></label
                      >`,
                  )
                : html`<p class="small muted m0">${i.t('filter.no_options')}</p>`
            }
            ${sel.length ? html`<button class="btn link sm" data-act="f-reset" data-v="${key}" data-key="${'f-reset-' + key}">${i.t('filter.reset')}</button>` : ''}
          </div>`
        : ''
    }</span
  >`;
}

/**
 * The chips: on Quadro and Roadmap, "Precisa de mim", Área, Motivo, "Ficha incompleta" and the
 * two filters orq has no field for yet; on every screen, "Limpar filtros" while one applies.
 * @param {Ctx} c
 */
export function chips(c) {
  const { i } = c;
  const f = /** @type {Filter} */ (c.filter);
  const view = c.view || '';
  let out = html``;
  if (view !== 'inbox' && c.status) {
    const s = scopeOf(c);
    const ready = readyKnown(c.status);
    const base = baseOf(c.status, c.scope, view);
    const meN = base.filter((e) => passes(s, e, 'me') && s.me.has(e.project + '/' + e.item)).length;
    const cards = base.filter((e) => passes(s, e, 'cardOpen') && cardOpenOf(c.status, e));
    const gaps = cards.map((e) => e.project + ' ' + e.item + ': ' + gapList(i, itemOf(c.status, e.project, e.item).card?.gaps)).join('\n');
    const areas = areaFacet(s, base).sort((a, b) => areaLabel(i, a.v).localeCompare(areaLabel(i, b.v)));
    const reasons = facet(s, base, 'reasons', (e) => (quietWait(e) ? [] : [reasonOf(e)])).sort((a, b) =>
      reasonLabel(i, a.v).localeCompare(reasonLabel(i, b.v)),
    );
    out = html`<button
        class="btn sm fchip${f.me ? ' on' : ''}"
        data-act="f-me"
        data-key="f-me"
        aria-pressed="${f.me ? 'true' : 'false'}"
        title="${c.pending ? i.t('filter.me_tip') : i.t('filter.me_no_pending')}"
        ${c.pending || f.me ? '' : 'disabled'}
      >
        ${i.t('filter.me_n', { n: i.num(meN) })}</button
      >${menu(c, 'areas', 'filter.area', areas, (v) => areaLabel(i, v))}${menu(c, 'reasons', 'filter.reason', reasons, (v) => reasonLabel(i, v))}<button
        class="btn sm fchip${f.cardOpen ? ' on' : ''}"
        data-act="f-card"
        data-key="f-card"
        aria-pressed="${f.cardOpen ? 'true' : 'false'}"
        title="${gaps || i.t('filter.card_none')}"
      >
        ${i.t('filter.card_n', { n: i.num(cards.length) })}</button
      >${readyChip(c, s, base)}<span class="flater"
        >${off(i, 'filter.readiness', ready ? 'filter.readiness_tip_ready' : 'filter.readiness_tip', 'tag.no_field')}${off(
          i,
          'filter.feature',
          ready ? 'filter.feature_tip_ready' : 'filter.feature_tip',
          'tag.no_field',
        )}</span
      >`;
  }
  return html`${view === 'board' ? columns(c) : ''}${out}${
    activeIn(c) ? html`<button class="btn link sm" data-act="f-clear" data-key="f-clear">${i.t('filter.clear')}</button>` : ''
  }`;
}

/**
 * "Não pronto (n)", next to "Ficha incompleta" and like it (shipmaster item 103): the cards whose
 * `ready.complete` is false. Only when the status has `ready` (none before it).
 * @param {Ctx} c @param {import('../filters.js').Scope} s @param {import('../filters.js').Entry[]} base
 */
function readyChip(c, s, base) {
  if (!readyKnown(c.status)) return '';
  const { i } = c;
  const on = readyOn(s.f, c.status);
  const l = base.filter((e) => passes(s, e, 'readyOpen') && readyOpenOf(c.status, e));
  const tip = l.map((e) => e.project + ' ' + e.item + ': ' + readyGapList(i, obj(itemOf(c.status, e.project, e.item).ready).gaps)).join('\n');
  return html`<button
    class="btn sm fchip${on ? ' on' : ''}"
    data-act="f-ready"
    data-key="f-ready"
    aria-pressed="${on ? 'true' : 'false'}"
    title="${tip || i.t('filter.ready_none')}"
  >
    ${i.t('filter.ready_n', { n: i.num(l.length) })}
  </button>`;
}

/**
 * The Board's "Colunas: Por estado | Por fase", first in the bar. A preference, not a filter:
 * kept like the language, never counted as an active filter, never cleared with them.
 * @param {Ctx} c
 */
function columns(c) {
  const { i } = c;
  const by = boardByOf(c.boardBy);
  const opt = (/** @type {'state' | 'phase'} */ v, /** @type {string} */ name) =>
    html`<button class="${by === v ? 'on' : ''}" data-act="board-by" data-v="${v}" data-key="${'board-by-' + v}" aria-pressed="${by === v ? 'true' : 'false'}">
      ${name}
    </button>`;
  return html`<span class="row gap6 fcols"
    ><span class="small muted" id="fcols-l">${i.t('board.cols')}</span
    ><span class="seg" role="group" aria-labelledby="fcols-l">${opt('state', i.t('board.cols_state'))}${opt('phase', i.t('board.cols_phase'))}</span></span
  >`;
}
