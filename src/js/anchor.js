// @ts-check
// The page does not jump (2026-12-20, the real window): when the screen is drawn again, the card the
// person is on stays at the same place on the screen. The card is the one under the pointer; else the
// one with an open confirmation or note box; else the one with the focus. A card is found again by
// its `data-anchor` (project/item, never the pending id, which changes across reads). If it is gone,
// lost its box (a closed group), moved to another column (its left changed) or to another group
// (both neighbours changed), the scroll stays as it was. The scroll is never animated, so it is the
// same with prefers-reduced-motion. The browser's own anchoring is off in the CSS (overflow-anchor).

/** Where the pointer is, for the anchor. Written by the app's pointer listeners. */
export const POINTER = { x: /** @type {number | null} */ (null), y: /** @type {number | null} */ (null), in: false };

/** @typedef {{ scrollTop: number, contains(el: unknown): boolean, querySelectorAll(s: string): Iterable<any>, querySelector(s: string): any }} Root */

/** Shown: has a box (a card in a closed `<details>` has none). @param {any} el */
const shown = (el) => !el.getClientRects || el.getClientRects().length > 0;

/** The root that owns an anchor: the nearest `[data-anchor-root]` above it, when the DOM says. @param {any} a */
const ownerOf = (a) => (a.parentElement && a.parentElement.closest ? a.parentElement.closest('[data-anchor-root]') : null);
/** Whether `a` is one of `root`'s anchors, not one of a nested root's (the item panel inside #view). @param {Root} root @param {any} a */
const owns = (root, a) => root.contains(a) && (ownerOf(a) || root) === root;

/** The anchors of a root, in its order. @param {Root} root */
const anchorsOf = (root) => [...root.querySelectorAll('[data-anchor]')].filter((a) => owns(root, a));

/**
 * The card to keep in place in `root`, or null.
 * @param {Root} root @param {any} doc
 */
export function anchorPick(root, doc) {
  const hit = POINTER.in && POINTER.x != null && POINTER.y != null && doc.elementFromPoint ? doc.elementFromPoint(POINTER.x, POINTER.y) : null;
  const box = doc.querySelector ? doc.querySelector('[data-confirm], #notetext') : null;
  for (const el of [hit, box, doc.activeElement]) {
    const a = el && el.closest ? el.closest('[data-anchor]') : null;
    if (a && owns(root, a) && shown(a)) return a;
  }
  return null;
}

/** The card's neighbours in the root's order (above, below). @param {Root} root @param {any} a @returns {[string | null, string | null]} */
function anchorNear(root, a) {
  const all = anchorsOf(root);
  const i = all.indexOf(a);
  return i < 0 ? [null, null] : [i > 0 ? all[i - 1].dataset.anchor : null, i < all.length - 1 ? all[i + 1].dataset.anchor : null];
}

/** @param {string} s */
const cssQuote = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&'));

/**
 * Runs `swap` (which redraws the roots) and keeps each root's card in place. `roots` are read
 * before and again after the swap, since a redraw may replace a root. Each root gets its scroll
 * from before; the swap restores the boards' sideways scroll itself (patch() does), before the
 * card is measured again.
 * Returns what it did, for the tests.
 * @param {(() => Root | null)[]} roots @param {() => void} swap @param {any} [doc]
 * @returns {{ key: string | null, moved: number, gone?: boolean }[]}
 */
export function anchorKeep(roots, swap, doc = document) {
  const before = roots.map((get) => {
    const root = get();
    if (!root) return null;
    const a = anchorPick(root, doc);
    const r = a ? a.getBoundingClientRect() : null;
    return {
      y: root.scrollTop,
      key: a ? String(a.dataset.anchor) : null,
      top: r ? r.top : 0,
      left: r ? r.left : 0,
      near: a ? anchorNear(root, a) : [null, null],
    };
  });
  swap();
  return before.map((k, n) => {
    const root = roots[n]();
    if (!k || !root) return { key: null, moved: 0 };
    // The scroll from before (patch() restores it too; a swap of another kind may not).
    root.scrollTop = k.y;
    if (!k.key) return { key: null, moved: 0 };
    const b = root.querySelector('[data-anchor="' + cssQuote(k.key) + '"]');
    if (!b || !owns(root, b) || !shown(b)) return { key: k.key, moved: 0, gone: true };
    const r = b.getBoundingClientRect();
    const near = anchorNear(root, b);
    if (Math.abs(r.left - k.left) > 1 || (near[0] !== k.near[0] && near[1] !== k.near[1])) return { key: k.key, moved: 0, gone: true };
    const dy = r.top - k.top;
    if (dy) root.scrollTop += dy;
    return { key: k.key, moved: dy };
  });
}
