// @ts-check
// 2026-12-20, the cards after the real-window test of 7da8858 with shipmaster 0.51.0: a second PR,
// a PR closed without a merge, a new commit on the PR, the refusal's Next at the fix cap, and the
// page that does not jump. The documents are the real program's (fixtures/shipmaster-1220, SOURCE).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { readFileSync } from 'node:fs';
import { PT, fx, clone } from './helpers.js';
import { docProblem, ownNext, prClosed, prNewHead, secondPr } from '../src/js/contract.js';
import { anchorKeep, POINTER } from '../src/js/anchor.js';

const INDEX = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
const PAGE = /<body>([\s\S]*)<\/body>/.exec(INDEX)?.[1].replace(/<script[\s\S]*?<\/script>/g, '') || '';
/** @type {any} */
let win;
function page() {
  win = new Window({ url: 'http://localhost/' });
  win.document.body.innerHTML = PAGE;
  const g = /** @type {any} */ (globalThis);
  g.window = win;
  g.document = win.document;
  g.CSS = win.CSS;
  Object.defineProperty(g, 'navigator', { value: win.navigator, configurable: true });
}
page();
const { createApp } = await import('../src/js/app.js');
const settle = async (n = 60) => {
  for (let k = 0; k < n; k++) await new Promise((r) => setImmediate(r));
};
const MOMENTS = ['closed', 'closed-again', 'closed-reopened', 'new-head', 'new-head-again', 'second-pr', 'ci-cap'];
const at = (/** @type {string} */ name, /** @type {string} */ doc) => fx('shipmaster-1220/' + name + '/' + doc + '.json');
const moment = (/** @type {string} */ name) => ({ status: at(name, 'status'), pending: at(name, 'pending'), report: null });
/** The entry of `project` in a moment's pending. @param {string} name @param {string} project */
const entry = (name, project) => at(name, 'pending').entries.find((/** @type {any} */ e) => e.project === project);
const Q = '/fixture/queues/q.toml';
const say = (/** @type {string} */ k, /** @type {any} */ v) => PT.t(k, v);

/** @param {any} d */
async function boot(d) {
  page();
  const fake = { ...d };
  const stored = new Map([
    ['queue', Q],
    ['locale', 'pt-BR'],
  ]);
  const app = createApp({
    invoke: async (cmd, args) => {
      if (cmd === 'app_info') return { queue: null, orq: '/x/shipmaster', bin: 'shipmaster', front: 'x', platform: 'macos' };
      if (cmd !== 'orq_read') return null;
      const doc = fake[args.sub];
      return doc ? { kind: 'ok', ms: 1, doc: clone(doc) } : { kind: 'failed', exit: 1, stderr: 'no report' };
    },
    storage: { get: (k) => stored.get(k) ?? null, set: (k, v) => void stored.set(k, v) },
    languages: ['pt-BR'],
    answerBusyMs: 1,
    unusableWaitMs: 1,
    now: () => Date.parse('2026-12-20T13:00:00.000Z'),
  });
  const $ = (/** @type {string} */ s) => /** @type {any} */ (win.document.querySelector(s));
  const b = {
    $,
    n: (/** @type {string} */ s) => win.document.querySelectorAll(s).length,
    text: (s = '#view') => ($(s) ? $(s).textContent.replace(/\s+/g, ' ').trim() : ''),
    click: async (/** @type {string} */ s) => {
      assert.ok($(s), 'no ' + s);
      $(s).click();
      await settle();
    },
    cycle: async (/** @type {any} */ next = {}) => {
      Object.assign(fake, next);
      await app.cycle();
      await settle();
    },
  };
  await app.start();
  await app.go('inbox');
  await settle();
  return b;
}
const card = (/** @type {string} */ name, /** @type {string} */ project) => '[data-key="entry-' + entry(name, project).id + '"]';
const RETRY = '[data-answer="retry"]';
const NOTE = '[data-act="note-open"]';

test('the real documents read', () => {
  for (const name of MOMENTS) for (const doc of /** @type {const} */ (['status', 'pending'])) assert.equal(docProblem(doc, at(name, doc)), null, name);
});

test('the signs read only the exact form of 0.51.0, and only before the merge', () => {
  const sp = entry('second-pr', 'ps');
  assert.deepEqual(secondPr(sp), { to: 18, from: 17, url: 'https://example.invalid/pull/18' });
  assert.deepEqual(prClosed(entry('closed', 'pc')), { n: 16, url: 'https://example.invalid/pull/16', again: false });
  assert.deepEqual(prClosed(entry('closed-again', 'pc')), { n: 16, url: null, again: true });
  const x = '0123456789abcdef0123456789abcdef01234567';
  assert.deepEqual(prNewHead(entry('new-head', 'ph')), { n: 20, x, again: false });
  assert.deepEqual(prNewHead(entry('new-head-again', 'ph')), { n: 20, x, again: true });
  // The refusal's Next is the step at the cap, on the second PR and on the new commit; never on the closed PR.
  for (const [name, p] of [
    ['ci-cap', 'pk'],
    ['second-pr', 'ps'],
    ['new-head', 'ph'],
  ])
    assert.equal(ownNext(entry(name, p)), entry(name, p).refusal[2].slice(6), name);
  assert.equal(ownNext(entry('closed', 'pc')), null);
  // Not the exact form (no URL in Next, another Why): as before.
  const loose = { ...sp, refusal: [sp.refusal[0], 'Why: PR #17 is gone', 'Next: check PR #18'] };
  assert.equal(secondPr(loose), null);
  assert.equal(ownNext(loose), null);
  // After the merge (`close`, or `merged`), the delivery card holds.
  for (const over of [{ action: 'close' }, { merged: { lock: 'l', pr: 21 } }])
    for (const [name, p] of [
      ['ci-cap', 'pk'],
      ['closed', 'pc'],
      ['new-head', 'ph'],
      ['second-pr', 'ps'],
    ]) {
      const e = { ...entry(name, p), ...over };
      assert.deepEqual([secondPr(e), prClosed(e), prNewHead(e), ownNext(e)], [null, null, null, null], name);
    }
  // Another program's name before " refused: " is fine; a line that is not a refusal is not.
  assert.ok(prClosed({ ...entry('closed', 'pc'), refusal: ['orq refused: PR #16 was closed without a merge', 'Why: x', 'Next: y'] }));
  assert.equal(prClosed({ ...entry('closed', 'pc'), refusal: ['PR #16 was closed without a merge'] }), null);
});

test('second PR: the change went to the new PR; Retry waits for its merge and is the main button', async () => {
  const b = await boot(moment('second-pr'));
  const c = card('second-pr', 'ps');
  assert.ok(b.$('[data-group="you"] ' + c));
  assert.equal(b.text(c + ' [data-what]'), say('plain.second_pr', { to: 18, from: 17 }));
  assert.equal(b.text(c + ' [data-todo]'), say('inbox.todo') + ' ' + say('plain.second_pr_do', { to: 18, from: 17 }));
  assert.ok(!/não mescle/i.test(b.text(c + ' [data-todo]')));
  assert.ok(b.$(c + ' ' + RETRY).classList.contains('primary'));
  assert.ok(!b.$(c + ' ' + NOTE).classList.contains('primary'));
  const link = b.$(c + ' [data-prlink="18"] [data-act="copy"]');
  assert.equal(link.dataset.v, 'https://example.invalid/pull/18');
  assert.equal(link.textContent.trim(), say('inbox.copy_pr', { pr: 18 }));
  // Details: the new PR and the old one; the refusal's Next as the way by hand, the general next marked.
  assert.ok(b.text(c + ' [data-pr="18"]').includes('https://example.invalid/pull/18'));
  assert.ok(b.text(c + ' [data-pr="18"]').includes(say('inbox.pr_new')));
  assert.ok(b.text(c + ' [data-pr="17"]').includes('https://example.invalid/pull/17'));
  assert.ok(b.text(c + ' [data-pr="17"]').includes(say('inbox.pr_old')));
  assert.ok(b.text(c + ' [data-next="refusal"]').startsWith(say('inbox.next_by_hand') + ' check PR #18 on https://example.invalid/pull/18'));
  assert.ok(b.text(c + ' [data-next="general"]').includes(say('inbox.next_general_second', { pr: 17 })));
  assert.ok(b.text(c + ' [data-next="general"]').includes('do not merge PR #17 yet'));
  assert.equal(b.n(c + ' [data-next=""]'), 0);
  await b.click(c + ' ' + RETRY);
  assert.equal(b.text(c + ' [data-warn="second-pr"]'), say('answer.retry_second_pr', { pr: 18 }));
});

test('PR closed without a merge: reopen it first, then Retry (the main button); the general next stays the step', async () => {
  const b = await boot(moment('closed'));
  const c = card('closed', 'pc');
  assert.ok(b.$('[data-group="you"] ' + c));
  assert.equal(b.text(c + ' [data-what]'), say('plain.pr_closed', { pr: 16 }));
  const todo = b.text(c + ' [data-todo]');
  assert.equal(todo, say('inbox.todo') + ' ' + [say('plain.pr_closed_do', { pr: 16 }), say('plain.pr_closed_stops'), say('plain.pr_closed_first')].join(' '));
  assert.ok(todo.includes('sem enviar nada') && todo.includes('Não rode o shipcraft pr com o PR fechado'));
  assert.ok(b.$(c + ' ' + RETRY).classList.contains('primary'));
  assert.ok(!b.$(c + ' ' + NOTE).classList.contains('primary'));
  assert.equal(b.$(c + ' [data-prlink="16"] [data-act="copy"]').textContent.trim(), say('inbox.copy_pr_reopen', { pr: 16 }));
  assert.equal(b.$(c + ' [data-prlink="16"] [data-act="copy"]').dataset.v, 'https://example.invalid/pull/16');
  // The Next lines of the refusal never become the step: the general next is it.
  assert.equal(b.n(c + ' [data-next="refusal"]'), 0);
  assert.ok(b.text(c + ' [data-next]').startsWith(say('inbox.next') + ' the PR stage stopped; merge PR #16'));
  await b.click(c + ' ' + RETRY);
  assert.equal(b.text(c + ' [data-warn="pr-closed"]'), say('answer.retry_pr_closed_before') + ' ' + say('answer.retry_pr_closed', { pr: 16 }));
});

test('PR still closed after a retry: the entry lost its pr; the card shows the one read before, else the number', async () => {
  const b = await boot(moment('closed'));
  await b.cycle(moment('closed-again'));
  const c = card('closed-again', 'pc');
  assert.equal(b.text(c + ' [data-what]'), say('plain.pr_closed_again', { pr: 16 }));
  assert.ok(b.text(c + ' [data-todo]').endsWith(say('plain.pr_closed_next')));
  assert.ok(!b.text(c + ' [data-todo]').includes('não retoma'));
  assert.ok(b.$(c + ' ' + RETRY).classList.contains('primary'));
  assert.equal(b.$(c + ' [data-prlink="16"] [data-act="copy"]').dataset.v, 'https://example.invalid/pull/16');
  assert.ok(b.text(c + ' [data-pr="16"]').includes('https://example.invalid/pull/16'));
  assert.ok(b.text(c + ' [data-pr="16"]').includes(say('inbox.pr_seen')));
  assert.equal(b.n(c + ' [data-next="refusal"]'), 0);
  // Opened straight on the second refusal: nothing read before, so the number from the refusal and no link.
  const fresh = await boot(moment('closed-again'));
  assert.equal(fresh.n(c + ' [data-prlink]'), 0);
  assert.ok(fresh.text(c + ' [data-pr="16"]').includes(say('inbox.pr_from_refusal')));
  assert.ok(!fresh.text(c + ' [data-pr="16"]').includes('https://'));
  // Reopened and retried: back to the merge wait, as before.
  await b.cycle(moment('closed-reopened'));
  const w = card('closed-reopened', 'pc');
  assert.equal(b.text(w + ' [data-what]'), say('plain.merge_pr', { pr: 16 }));
  assert.equal(b.n(w + ' [data-prlink]'), 0);
});

test('a closed PR with a change that may not be on it: Retry sends the change; never "sem enviar nada"', async () => {
  const d = moment('closed');
  const e = d.pending.entries.find((/** @type {any} */ x) => x.project === 'pc');
  e.next = entry('second-pr', 'ps').next;
  const b = await boot(d);
  const todo = b.text(card('closed', 'pc') + ' [data-todo]');
  assert.ok(todo.includes(say('plain.pr_closed_do_change', { pr: 16 })));
  assert.ok(!todo.includes('sem enviar nada'));
});

test('a new commit on the PR: follow the refusal’s Next; Retry is not the main button', async () => {
  const b = await boot(moment('new-head'));
  const c = card('new-head', 'ph');
  assert.ok(b.$('[data-group="you"] ' + c));
  assert.equal(b.text(c + ' [data-what]'), say('plain.pr_new_head', { pr: 20 }));
  assert.equal(b.text(c + ' [data-todo]'), say('inbox.todo') + ' ' + say('plain.pr_new_head_do', { commit: '0123456789ab' }));
  assert.ok(!b.$(c + ' ' + RETRY).classList.contains('primary'));
  assert.ok(!b.$(c + ' ' + NOTE).classList.contains('primary'));
  assert.equal(b.$(c + ' [data-prlink="20"] [data-act="copy"]').textContent.trim(), say('inbox.copy_pr', { pr: 20 }));
  assert.ok(b.text(c + ' [data-next="refusal"]').startsWith(say('inbox.next_refusal') + ' run shipcraft pr on item/901-w'));
  assert.ok(b.text(c + ' [data-next="general"]').includes(say('inbox.next_general_cap')));
  await b.cycle(moment('new-head-again'));
  const a = card('new-head-again', 'ph');
  assert.equal(b.text(a + ' [data-what]'), say('plain.pr_new_head', { pr: 20 }));
  assert.ok(b.text(a + ' [data-pr="20"]').includes(say('inbox.pr_seen')));
  assert.ok(b.text(a + ' [data-next="refusal"]').includes('run shipcraft pr on item/901-w again'));
});

test('the fix cap: the face as before; Details take the refusal’s Next, and the general next comes marked', async () => {
  const b = await boot(moment('ci-cap'));
  const c = card('ci-cap', 'pk');
  assert.ok(b.$('[data-group="agent"] ' + c));
  assert.equal(b.text(c + ' [data-what]'), say('plain.cap'));
  assert.equal(b.n(c + ' [data-prlink]'), 0);
  const next = entry('ci-cap', 'pk').refusal[2].slice(6);
  assert.equal(b.text(c + ' [data-next="refusal"]'), say('inbox.next_refusal') + ' ' + next);
  assert.ok(b.text(c + ' [data-next="general"]').startsWith(say('inbox.next_general') + ' (' + say('inbox.next_general_cap') + '):'));
  assert.ok(b.text(c + ' [data-next="general"]').includes('the PR stage stopped; merge PR #21'));
  assert.ok(b.text(c + ' [data-pr="21"]').includes('https://example.invalid/pull/21'));
  // After the merge (`close`, with a new next), Details go back to the plain next.
  const d = moment('ci-cap');
  const e = d.pending.entries.find((/** @type {any} */ x) => x.project === 'pk');
  Object.assign(e, { action: 'close', next: "PR #21 is already merged, by Shipcraft's record on this machine; x" });
  const m = await boot(d);
  assert.equal(m.n(c + ' [data-next="refusal"]'), 0);
  assert.equal(m.n(c + ' [data-next="general"]'), 0);
});

test('every other entry stays as before: no PR link, the plain next', async () => {
  for (const name of MOMENTS) {
    const b = await boot(moment(name));
    for (const e of at(name, 'pending').entries) {
      const c = '[data-key="entry-' + e.id + '"]';
      if (secondPr(e) || prClosed(e) || prNewHead(e) || ownNext(e)) continue;
      assert.equal(b.n(c + ' [data-prlink]'), 0, e.id);
      assert.equal(b.n(c + ' [data-next="refusal"]'), 0, e.id);
    }
  }
});

test('the cards carry their anchor: project/item on the inbox, the board and the roadmap', async () => {
  const b = await boot(moment('ci-cap'));
  assert.ok(b.$('[data-anchor="who pk/901"]'));
  assert.ok(b.$('#view[data-anchor-root]'));
});

// ---- The anchor, with elements of its own (happy-dom has no layout).
/** @param {string} key @param {number} top @param {number} [left] */
const mk = (key, top, left = 0) => ({
  dataset: { anchor: key },
  top,
  left,
  box: true,
  getBoundingClientRect() {
    return { top: this.top, left: this.left };
  },
  getClientRects() {
    return this.box ? [1] : [];
  },
  closest() {
    return this;
  },
});
/** @param {any[]} els @param {number} y */
const root = (els, y) => ({
  scrollTop: y,
  els,
  contains(/** @type {any} */ el) {
    return this.els.includes(el);
  },
  querySelectorAll() {
    return this.els;
  },
  querySelector(/** @type {string} */ s) {
    // The selector is CSS-escaped, as the page's querySelector reads it.
    const q = /data-anchor="(.*)"/.exec(s)?.[1].replace(/\\(.)/g, '$1');
    return this.els.find((el) => el.dataset.anchor === q) || null;
  },
});
/** @param {any} hit @param {any} active @param {any} [box] */
const doc = (hit, active, box) => ({ elementFromPoint: () => hit, activeElement: active, querySelector: () => box || null });
const keep = (/** @type {any} */ R, /** @type {() => void} */ swap, /** @type {any} */ d) => anchorKeep([() => R], swap, d)[0];

test('anchor: the card under the pointer stays in place when a card above it grew', () => {
  Object.assign(POINTER, { x: 10, y: 310, in: true });
  const A = mk('who orq/066', 300),
    B = mk('who orq/012', 500),
    R = root([A, B], 1000);
  const r = keep(
    R,
    () => {
      A.top = 420;
      B.top = 620;
    },
    doc(A, B),
  );
  assert.deepEqual(r, { key: 'who orq/066', moved: 120 });
  assert.equal(R.scrollTop, 1120);
});

test('anchor: with no pointer, the open box comes before the focus; a card that left keeps the scroll', () => {
  POINTER.in = false;
  const A = mk('a', 100),
    B = mk('b', 200);
  let R = root([A, B], 50);
  assert.deepEqual(
    keep(
      R,
      () => {
        A.top = 90;
        B.top = 260;
      },
      doc(null, A, B),
    ),
    { key: 'b', moved: 60 },
  );
  assert.equal(R.scrollTop, 110);
  R = root([A], 70);
  const r = keep(
    R,
    () => {
      R.els = [];
      R.scrollTop = 0;
    },
    doc(null, A),
  );
  assert.ok(r.gone);
  assert.equal(R.scrollTop, 70);
});

test('anchor: nothing to anchor keeps the scroll; each root is anchored by itself; a missing root is skipped', () => {
  POINTER.in = false;
  const R = root([], 33),
    B = mk('b', 200),
    R2 = root([B], 5);
  anchorKeep(
    [() => R, () => R2, () => null],
    () => {
      R.scrollTop = 0;
      B.top = 210;
    },
    doc(null, B),
  );
  assert.deepEqual([R.scrollTop, R2.scrollTop], [33, 15]);
});

test('anchor: another column, another group or a closed group keeps the scroll; the card above leaving does not', () => {
  POINTER.in = true;
  let X = mk('x', 300, 10),
    Y = mk('y', 400, 10),
    R = root([X, Y], 200);
  assert.ok(
    keep(
      R,
      () => {
        X.left = 300;
        X.top = 100;
      },
      doc(X, null),
    ).gone,
  );
  assert.equal(R.scrollTop, 200);
  let W = mk('w', 100),
    Z = mk('z', 500);
  X = mk('x', 300);
  Y = mk('y', 400);
  R = root([W, X, Y], 200);
  assert.ok(
    keep(
      R,
      () => {
        R.els = [Y, Z, X];
        X.top = 900;
      },
      doc(X, null),
    ).gone,
  );
  assert.equal(R.scrollTop, 200);
  W = mk('w', 100);
  X = mk('x', 300);
  Y = mk('y', 400);
  R = root([W, X, Y], 200);
  assert.deepEqual(
    keep(
      R,
      () => {
        R.els = [X, Y];
        X.top = 120;
      },
      doc(X, null),
    ),
    { key: 'x', moved: -180 },
  );
  assert.equal(R.scrollTop, 20);
  X = mk('x', 300);
  R = root([X], 200);
  assert.ok(
    keep(
      R,
      () => {
        X.box = false;
        X.top = 0;
      },
      doc(X, null),
    ).gone,
  );
  assert.equal(R.scrollTop, 200);
});

test('anchor: a redraw that replaces the root is measured on the new one', () => {
  POINTER.in = true;
  const A = mk('a', 300),
    B = mk('a', 340);
  const R1 = root([A], 10),
    R2 = root([B], 10);
  let cur = R1;
  const r = anchorKeep(
    [() => cur],
    () => {
      cur = R2;
    },
    doc(A, null),
  )[0];
  assert.deepEqual(r, { key: 'a', moved: 40 });
  assert.equal(R2.scrollTop, 50);
});

test('nothing moves between pressing and releasing the mouse button; the redraw it held comes after the click', async () => {
  const b = await boot(moment('closed'));
  const c = card('closed', 'pc');
  const target = b.$(c + ' [data-what]');
  target.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 5, clientY: 5 }));
  await b.cycle(moment('closed-again'));
  assert.equal(b.text(c + ' [data-what]'), say('plain.pr_closed', { pr: 16 }), 'held while pressed');
  target.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 5, clientY: 5 }));
  await new Promise((r) => setTimeout(r, 5));
  await settle();
  assert.equal(b.text(c + ' [data-what]'), say('plain.pr_closed_again', { pr: 16 }), 'drawn after the click');
});
