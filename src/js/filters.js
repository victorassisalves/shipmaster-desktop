// @ts-check
// The filter bar of Quadro, Roadmap and Precisa de você, as the prototype validated it (its
// README, "2026-12-12, fiel ao app e proposta de filtros"): a search by title or number, "Precisa
// de mim", Área and Motivo menus with counts, and "Ficha incompleta". The filters combine with
// the sidebar's project and with each other by AND; within a menu, one value is enough (OR).
// On Precisa de você only the search applies. The state lives in memory: it survives switching
// screens, never the app. No DOM here; the bar is screens/fbar.js, and app.js holds the state.
import { arr, obj, readyKnown } from './contract.js';
import { needsYou } from './notes.js';
import { inScope, itemOf, titleOf, displayIdOf } from './ui.js';

/** The screens with the bar. */
export const FILTER_VIEWS = ['board', 'roadmap', 'inbox'];
/** The value of Motivo for an entry with no reason. */
export const NO_REASON = '_none';

/**
 * @typedef {{ q: string, me: boolean, areas: string[], reasons: string[], cardOpen: boolean, readyOpen: boolean }} Filter
 * @typedef {'q' | 'me' | 'areas' | 'reasons' | 'cardOpen' | 'readyOpen'} FilterKey
 * @typedef {Partial<import('./docs.js').StatusEntry>} Entry
 * What matching needs: the filter, the status document (titles, areas, cards), and the items
 * orq pending lists for the person (project/item, not held).
 * @typedef {{ f: Filter, status: any, me: Set<string> }} Scope
 */

/** @returns {Filter} */
export const emptyFilter = () => ({ q: '', me: false, areas: [], reasons: [], cardOpen: false, readyOpen: false });

/** Lower case, without accents: "Ação" and "acao" match. */
export const norm = (/** @type {unknown} */ s) =>
  String(s == null ? '' : s)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
/** The search's words; every one must match. */
export const words = (/** @type {string} */ q) => norm(q).split(/\s+/).filter(Boolean);
const matches = (/** @type {unknown[]} */ hay, /** @type {string[]} */ ws) => {
  const h = norm(hay.filter((x) => x != null).join('\n'));
  return ws.every((w) => h.includes(w));
};

const keyOf = (/** @type {unknown} */ project, /** @type {unknown} */ item) => project + '/' + item;
/** What the search looks in for a status entry: the display id, the title, the number and the project. */
const entryHay = (/** @type {any} */ status, /** @type {Entry} */ e) => {
  const it = itemOf(status, e.project, e.item);
  return [displayIdOf(it), titleOf(it), e.item, e.project + ' ' + e.item, keyOf(e.project, e.item)];
};
/** For an orq pending entry: the same, plus its id and why. */
const pendingHay = (/** @type {any} */ status, /** @type {Partial<import('./docs.js').PendingEntry>} */ pe) => {
  const it = pe.item != null ? itemOf(status, pe.project, pe.item) : {};
  const item = pe.item == null ? '' : pe.item;
  return [displayIdOf(it), titleOf(it), item, pe.project, pe.project + ' ' + item, keyOf(pe.project, item), pe.id, pe.why];
};

/** An entry's areas, from its item in orq status ("*" is kept as written: see passes and areaFacet). */
export const areasOf = (/** @type {any} */ status, /** @type {Entry} */ e) => {
  const a = itemOf(status, e.project, e.item).areas;
  return typeof a === 'string'
    ? a
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : [];
};
/** Its Motivo value: orq's reason, or NO_REASON. */
export const reasonOf = (/** @type {Entry} */ e) => (typeof e.reason === 'string' && e.reason ? e.reason : NO_REASON);
/** A card orq reads as incomplete (`complete` false). */
export const cardOpenOf = (/** @type {any} */ status, /** @type {Entry} */ e) => obj(itemOf(status, e.project, e.item).card).complete === false;
/** A card the status reads as not ready for its RED (`ready.complete` false, shipmaster item 103). */
export const readyOpenOf = (/** @type {any} */ status, /** @type {Entry} */ e) => obj(itemOf(status, e.project, e.item).ready).complete === false;
/** "Não pronto" counts only when the status has item 103's `ready` (none before it: the filter does nothing). @param {Filter} f @param {any} status */
export const readyOn = (f, status) => !!f.readyOpen && readyKnown(status);
/** The items orq pending lists for the person: held ones left out, and a merge with a change on its way. */
export const meSet = (/** @type {any} */ pending, /** @type {any} */ status = null) =>
  new Set(
    arr(obj(pending).entries)
      .map(obj)
      .filter((x) => x.item != null && needsYou(status, x))
      .map((x) => keyOf(x.project, x.item)),
  );

/**
 * Whether a status entry passes every filter but `skip` (a menu's own count leaves its own
 * filter out).
 * @param {Scope} s @param {Entry} e @param {FilterKey | ''} [skip]
 */
export function passes(s, e, skip = '') {
  const { f } = s;
  if (skip !== 'q' && f.q.trim() && !matches(entryHay(s.status, e), words(f.q))) return false;
  if (skip !== 'me' && f.me && !s.me.has(keyOf(e.project, e.item))) return false;
  // An item with area "*" touches every area: it passes whatever areas are chosen (Victor, 2026-12-13).
  if (skip !== 'areas' && f.areas.length && !areasOf(s.status, e).some((a) => a === '*' || f.areas.includes(a))) return false;
  if (skip !== 'reasons' && f.reasons.length && !f.reasons.includes(reasonOf(e))) return false;
  if (skip !== 'cardOpen' && f.cardOpen && !cardOpenOf(s.status, e)) return false;
  if (skip !== 'readyOpen' && readyOn(f, s.status) && !readyOpenOf(s.status, e)) return false;
  return true;
}
/** On Precisa de você only the search applies. @param {Filter} f @param {any} status @param {Partial<import('./docs.js').PendingEntry>} pe */
export const pendingPasses = (f, status, pe) => !f.q.trim() || matches(pendingHay(status, pe), words(f.q));

/** Whether a filter narrows this screen (on Precisa de você, only the search counts). */
export const isActive = (/** @type {Filter} */ f, /** @type {string} */ view, /** @type {any} */ status = null) =>
  !!f.q.trim() || (view !== 'inbox' && (f.me || f.areas.length > 0 || f.reasons.length > 0 || f.cardOpen || readyOn(f, status)));

/** The unfinished entries the screen filters and its menus count: Quadro, Now only; Roadmap, every list. */
export const baseOf = (/** @type {any} */ status, /** @type {string} */ scope, /** @type {string} */ view) =>
  /** @type {Entry[]} */ (
    arr(obj(status).entries)
      .map(obj)
      .filter((e) => inScope(scope, e.project) && e.state !== 'done' && (view !== 'board' || e.list === 'now'))
  );

/**
 * Done: every done entry, in the queue file or not (Victor, 2026-12-15), by project, and in each from the highest number to the lowest, since orq status gives no merge time.
 */
export const doneOf = (/** @type {any} */ status, /** @type {string} */ scope) =>
  /** @type {Entry[]} */ (
    arr(obj(status).entries)
      .map(obj)
      .filter((e) => e.state === 'done' && inScope(scope, e.project))
      .sort((a, b) => String(a.project).localeCompare(String(b.project)) || String(b.item).localeCompare(String(a.item), 'en', { numeric: true }))
  );
/** Of those, what the bar leaves: only the search applies to them, and any other filter hides them all. @param {Scope} s @param {Entry[]} l */
export const doneShown = (s, l) =>
  s.f.me || s.f.areas.length || s.f.reasons.length || s.f.cardOpen || readyOn(s.f, s.status) ? [] : l.filter((e) => passes(s, e));

/**
 * A menu's options with their counts, each counted without the menu's own filter; a chosen
 * value stays listed even at 0.
 * @param {Scope} s @param {Entry[]} base @param {'areas' | 'reasons'} key @param {(e: Entry) => string[]} valuesOf
 * @returns {{ v: string, n: number }[]}
 */
export function facet(s, base, key, valuesOf) {
  /** @type {Map<string, number>} */
  const n = new Map();
  for (const e of base) if (passes(s, e, key)) for (const v of valuesOf(e)) n.set(v, (n.get(v) || 0) + 1);
  for (const v of s.f[key]) if (!n.has(v)) n.set(v, 0);
  return [...n].map(([v, c]) => ({ v, n: c }));
}

/**
 * Área's options with their counts: like facet, but an item with area "*" also counts under
 * every other area (once, even if it lists that area too), since it passes any of them; "todas
 * (*)" counts only the "*" items.
 * @param {Scope} s @param {Entry[]} base
 * @returns {{ v: string, n: number }[]}
 */
export function areaFacet(s, base) {
  const rows = base.filter((e) => passes(s, e, 'areas')).map((e) => areasOf(s.status, e));
  const opts = new Set([...rows.flat(), ...s.f.areas]);
  return [...opts].map((v) => ({ v, n: rows.filter((a) => a.includes(v) || (v !== '*' && a.includes('*'))).length }));
}
