// @ts-check
// shipmaster items 157 and 158 (on orq main after 0.51.0, eefbcc9 and 5ba1730). Item 157: the
// resumed run's refusals for a PR merged, closed or at another commit (step 5) keep their first
// line and Why, and their Next line becomes a step that fits the PR's state and never sends the
// person to `shipcraft pr`. Item 158: an item stopped at the PR stage whose worktree was removed
// waits for a person, a pr_stage entry with `accepts` [] and the rerun command.
// The entries start from the real 0.51.0 ones (fixtures/shipmaster-1220); the Next lines are
// state_next's own words (crates/shipmaster-core/src/pr.rs on orq main, eefbcc9), filled in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { readFileSync } from 'node:fs';
import { PT, fx, clone } from './helpers.js';
import { noTreeStop, offeredAnswers, ownNext, prMerged, safeNext } from '../src/js/contract.js';
import { whoOf } from '../src/js/screens/note.js';
import { takesNote } from '../src/js/notes.js';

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
const at = (/** @type {string} */ name, /** @type {string} */ doc) => fx('shipmaster-1220/' + name + '/' + doc + '.json');
const H = '0123456789abcdef0123456789abcdef01234567';
const HEAD = 'ca350b3142bcb202fb1384f26d0f28b335679f13';
const B = 'item/901-w';
const CLOSE = "remove the item's worktree and end the item with shipmaster close <queue file> <project> 901 --pr=16";
/** state_next (pr.rs, item 157), for PR #16 of item 901 on item/901-w. */
const NEXT = {
  merged: `PR #16 was merged at ${H}: if you want the work of HEAD ${HEAD} that it did not take, keep it with git branch kept/901-${HEAD.slice(0, 12)} ${HEAD} for a new item; then ${CLOSE}; never run shipcraft pr on ${B} now: it would open a second PR`,
  closed: `decide whether the item goes on: to go on, reopen PR #16 (gh pr reopen 16) and run shipmaster run again; else start the item over as AGENTS.md says; never run shipcraft pr on ${B} now: it would open a second PR`,
  open: `look at PR #16 first: its head ${H} is not HEAD ${HEAD} of ${B}; if ${H} holds work that ${HEAD} does not, put the two together by hand; once PR #16 is merged, ${CLOSE}; never run shipcraft pr on ${B} now: it can overwrite ${H} or open a second PR`,
};
/** The real 0.51.0 entry of PR #16 closed (closed-again), with `what` and `next` swapped. @param {string} what @param {string | null} next */
function stop(what, next) {
  const d = at('closed-again', 'pending');
  const e = d.entries.find((/** @type {any} */ x) => x.project === 'pc');
  e.refusal[0] = 'shipmaster refused: ' + what;
  if (next != null) e.refusal[2] = 'Next: ' + next;
  return { doc: d, e };
}
/** The 0.51.0 Next line (choice 11's pr_next) the real fixture carries. */
const OLD_NEXT = at('closed-again', 'pending').entries.find((/** @type {any} */ x) => x.project === 'pc').refusal[2];

/** @param {any} pending */
async function boot(pending) {
  page();
  const stored = new Map([
    ['queue', '/fixture/queues/q.toml'],
    ['locale', 'pt-BR'],
  ]);
  const app = createApp({
    invoke: async (cmd, args) => {
      if (cmd === 'app_info') return { queue: null, orq: '/x/shipmaster', bin: 'shipmaster', front: 'x', platform: 'macos' };
      if (cmd !== 'orq_read') return null;
      const doc = /** @type {any} */ ({ status: at('closed-again', 'status'), pending })[args.sub];
      return doc ? { kind: 'ok', ms: 1, doc: clone(doc) } : { kind: 'failed', exit: 1, stderr: 'no report' };
    },
    storage: { get: (k) => stored.get(k) ?? null, set: (k, v) => void stored.set(k, v) },
    languages: ['pt-BR'],
    now: () => Date.parse('2026-12-23T13:00:00.000Z'),
  });
  await app.start();
  await app.go('inbox');
  await settle();
  const card = /** @type {any} */ (win.document.querySelector('[data-id="pc/901/ok_end/green-1"]'));
  assert.ok(card, 'no card');
  return { card, text: () => card.textContent.replace(/\s+/g, ' ').trim() };
}
const say = (/** @type {string} */ k, /** @type {any} */ v) => PT.t(k, v);

test("157: a PR merged at another commit is the person's, with no retry, no message box and no run command", async () => {
  for (const next of [OLD_NEXT.slice(6), NEXT.merged]) {
    const { doc, e } = stop('PR #16 for item/901-w is merged, not open', next);
    assert.deepEqual(prMerged(e), { n: 16, again: true });
    assert.equal(whoOf(e), 'you');
    assert.deepEqual(offeredAnswers(e), ['hold']);
    assert.equal(takesNote(e), false);
    const safe = next === NEXT.merged;
    assert.equal(safeNext(e), safe);
    assert.equal(ownNext(e), safe ? NEXT.merged : null);
    const { card, text } = await boot(doc);
    assert.equal(card.dataset.who, 'you');
    assert.ok(!card.querySelector('[data-answer="retry"]'));
    assert.ok(card.querySelector('[data-answer="hold"]'));
    assert.ok(!card.querySelector('textarea'));
    assert.ok(!card.querySelector('[data-command]'), 'no run command');
    assert.ok(!text().includes(e.command.text));
    assert.ok(text().includes(say('plain.pr_merged', { pr: 16 })));
    assert.ok(text().includes(say(safe ? 'plain.pr_merged_do_safe' : 'plain.pr_merged_do', { pr: 16 })));
    assert.ok(text().includes('PR #16'), 'the PR from the refusal');
    const step = card.querySelector('[data-next="refusal"]');
    assert.equal(!!step, safe);
    if (safe) assert.ok(step.textContent.includes(NEXT.merged));
  }
});

test("157: a PR still closed with the safe Next says how to start over and shows the refusal's step; 0.51.0 keeps its text", async () => {
  const safe = stop('PR #16 for item/901-w is closed, not open', NEXT.closed);
  assert.equal(ownNext(safe.e), NEXT.closed);
  const a = await boot(safe.doc);
  assert.ok(a.text().includes(say('plain.pr_closed_next_safe')));
  assert.ok(!a.text().includes(say('plain.pr_closed_next')));
  assert.ok(a.card.querySelector('[data-next="refusal"]').textContent.includes(NEXT.closed));
  assert.ok(a.card.querySelector('[data-next="general"]').textContent.includes(say('inbox.next_general_reopen')));
  assert.ok(a.card.querySelector('[data-answer="retry"]').classList.contains('primary'), 'retry after reopening');
  const old = at('closed-again', 'pending');
  const oe = old.entries.find((/** @type {any} */ x) => x.project === 'pc');
  assert.equal(ownNext(oe), null);
  const b = await boot(old);
  assert.ok(b.text().includes(say('plain.pr_closed_next')));
  assert.ok(!b.card.querySelector('[data-next="refusal"]'));
});

test('157: a PR at another commit with the safe Next drops the shipcraft pr advice', async () => {
  const { doc } = stop(`PR #16 head ${H} is not HEAD ${HEAD} of ${B}`, NEXT.open);
  const a = await boot(doc);
  assert.ok(a.text().includes(say('plain.pr_new_head_do_safe', { commit: H.slice(0, 12) })));
  assert.ok(!a.text().includes('rode o shipcraft pr na branch'));
  assert.ok(a.card.querySelector('[data-next="refusal"]').textContent.includes(NEXT.open));
  const old = stop(`PR #16 head ${H} is not HEAD ${HEAD} of ${B}`, null);
  const b = await boot(old.doc);
  assert.ok(b.text().includes(say('plain.pr_new_head_do', { commit: H.slice(0, 12) })));
});

test('158: a PR stage whose worktree was removed hides Retry, says why, and makes Copiar comando the step', async () => {
  const d = at('closed-again', 'pending');
  const e = d.entries.find((/** @type {any} */ x) => x.project === 'pc');
  e.refusal = null;
  e.evidence.worktree = null;
  e.accepts = [];
  assert.equal(noTreeStop(e), true);
  assert.equal(whoOf(e), 'you');
  assert.deepEqual(offeredAnswers(e), ['hold']);
  const { card, text } = await boot(d);
  assert.equal(card.dataset.who, 'you');
  assert.ok(!card.querySelector('[data-answer="retry"]'));
  assert.ok(card.querySelector('[data-noretry]'));
  assert.ok(text().includes(say('plain.no_tree')));
  assert.ok(text().includes(say('plain.no_tree_do')));
  assert.ok(!text().includes(say('plain.change_unread_retry')));
  const main = card.querySelector('[data-copy-main]');
  assert.ok(main && main.classList.contains('primary'));
  assert.equal(main.dataset.v, e.command.text);
  assert.ok(!card.querySelector('textarea'));
  // With a worktree (0.51.0 and every other stop), nothing changes: Retry stays.
  const w = at('closed-again', 'pending');
  const we = w.entries.find((/** @type {any} */ x) => x.project === 'pc');
  we.refusal = null;
  assert.equal(noTreeStop(we), false);
  const b = await boot(w);
  assert.ok(b.card.querySelector('[data-answer="retry"]'));
  assert.ok(!b.card.querySelector('[data-noretry]'));
});
