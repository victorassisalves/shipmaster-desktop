// @ts-check
// Precisa de você in groups by who acts (Victor, 2026-12-16), and orq item 138's `merged` and
// `close`. fixtures/shipmaster-138/ holds orq's real goldens, where every `merged` is null; the
// filled entries follow the item's contract ("For the desktop app") and its two frozen texts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { docProblem, offeredAnswers, actionCode } from '../src/js/contract.js';
import { emptyFilter } from '../src/js/filters.js';
import { whoOf } from '../src/js/screens/inbox.js';
import { html, str } from '../src/js/html.js';
import { SCREENS, PT, EN, ctx, clone, fx, fxText, count } from './helpers.js';

const GOLDEN = fx('shipmaster-138/shipmaster-pending.json');
const STATUS = fx('shipmaster-138/shipmaster-status.json');
const OLD = fx('shipmaster-135/shipmaster-pending.json');
const LOJA = fx('loja-pending.json');
const FILE = '/fixture/queues/q.toml';
const CLOSE = 'shipmaster close ' + FILE + ' p1 901 --from-report';
const OPEN_NEXT =
  "PR #21 is already merged, by Shipcraft's record on this machine; the item is still checked out: check that checkout for unmerged work, remove the worktree yourself, or switch the project checkout back to main, then run the command, which closes the item on that record and refuses until then; do not run the item again, since that can start a new session";
const CLOSE_NEXT =
  "PR #21 is already merged, by Shipcraft's record on this machine; run the command, which closes the item on that record; do not run the item again, since with no worktree it can start over with a new RED";

const entry = (/** @type {Record<string, any>} */ over = {}) => ({
  id: 'p1/901/refused/fix-1',
  project: 'p1',
  item: '901',
  list: 'now',
  reason: 'refused',
  action: 'rerun',
  phase: 'fix',
  attempt: 1,
  why: 'waits for a person: fix ended refused',
  next: 'read the evidence below',
  held: false,
  wrong_test: null,
  branches: [],
  refusal: null,
  command: {
    argv: ['shipmaster', 'run', '/fixture/p1', '901', '--worktree', '--queue=' + FILE],
    text: 'shipmaster run /fixture/p1 901 --worktree --queue=' + FILE,
  },
  evidence: { item_file: '/fixture/p1/docs/items/item-901-x.md', journal: null, log: '/fixture/logs/p1-901.log', worktree: null, wrong_test_report: null },
  pr: null,
  decisions: [],
  answer: null,
  answers: ['retry', 'hold'],
  merged: null,
  ...over,
});
const merged = (/** @type {Record<string, any>} */ over = {}) =>
  entry({
    action: 'close',
    answers: [],
    next: CLOSE_NEXT,
    merged: { lock: '4defac81cc18', pr: 21 },
    command: { argv: ['shipmaster', 'close', FILE, 'p1', '901', '--from-report'], text: CLOSE },
    ...over,
  });
const doc = (/** @type {any[]} */ ...entries) => ({
  schema: 'shipmaster-pending',
  version: 1,
  file: FILE,
  count: entries.filter((e) => !e.held).length,
  held: entries.filter((e) => e.held).length,
  entries,
});
const draw = (/** @type {any} */ pending, over = {}) => {
  assert.equal(docProblem('pending', pending), null);
  return str(SCREENS.inbox.render(ctx(/** @type {any} */ ({ status: STATUS, pending, ...over }))));
};
const unescape = (/** @type {string} */ s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
/** The groups on screen, each with the ids in it. */
const groups = (/** @type {string} */ h) =>
  [...h.matchAll(/<section data-group="(\w+)">([\s\S]*?)<\/section>/g)].map((m) => [
    m[1],
    [...m[2].matchAll(/data-id="([^"]+)"\s+data-who/g)].map((x) => x[1]),
  ]);
/** What a card shows before its Detalhes. */
const face = (/** @type {string} */ h) => h.slice(h.indexOf('data-who='), h.indexOf('<details class="small'));
const copies = (/** @type {string} */ h) => [...h.matchAll(/data-act="copy"\s+data-v="([^"]*)"/g)].map((m) => unescape(m[1]));

test('the real goldens of item 138 differ from 0.48.0’s only by merged: null, and read', () => {
  assert.match(fxText('shipmaster-138/SOURCE'), /^commit [0-9a-f]{40}/);
  const without = clone(GOLDEN);
  for (const e of without.entries) {
    assert.equal(e.merged, null);
    delete e.merged;
  }
  assert.deepEqual(without, OLD);
  for (const i of [PT, EN]) {
    const a = draw(GOLDEN, { i });
    assert.deepEqual(groups(a).slice(0, 2), groups(draw(OLD, { i })), 'the same cards in the same groups');
    assert.doesNotMatch(a, /não mesclado|não foi mesclado|not merged/i);
  }
});

test('each action goes to the group of who acts; merged wins; an unknown action is yours', () => {
  for (const a of ['merge', 'judge_test', 'pull', 'clean_branch', 'switch_back', 'fix_base', 'fix_project', 'read_status', 'new_action'])
    assert.equal(whoOf(/** @type {any} */ ({ action: a })), 'you', a);
  for (const a of ['rerun', 'pr_stage']) assert.equal(whoOf(/** @type {any} */ ({ action: a, merged: null })), 'agent', a);
  assert.equal(whoOf(/** @type {any} */ (merged())), 'delivered');
  assert.equal(actionCode('close'), 'close');
  const h = draw(
    doc(
      entry(),
      entry({ id: 'p1/902/merge_wait', item: '902', action: 'merge', reason: 'merge_wait', command: null, answers: [], pr: { number: 7, url: 'u' } }),
      merged({ id: 'p1/903/failed/red-1', item: '903' }),
      entry({ id: 'p1/904/refused/red-1', item: '904', held: true }),
    ),
  );
  assert.deepEqual(groups(h), [
    ['you', ['p1/902/merge_wait']],
    ['agent', ['p1/901/refused/fix-1']],
    ['delivered', ['p1/903/failed/red-1']],
  ]);
  const held = h.split('data-key="held"')[1];
  assert.ok(held.includes('data-id="p1/904/refused/red-1"'), 'held apart');
  assert.equal(count(h, 'data-id="p1/904/refused/red-1"'), 1 + count(h, 'data-act="answer" data-id="p1/904/refused/red-1"'));
});

test('"Parece já entregue" shows only when the document has the merged key (0.48.0 has none)', () => {
  const names = (/** @type {any} */ p) => groups(draw(p)).map(([g]) => g);
  assert.deepEqual(names(OLD), ['you', 'agent']);
  assert.deepEqual(names(doc()), ['you', 'agent'], 'no entry: nobody knows');
  assert.deepEqual(names(LOJA), ['you', 'agent']);
  assert.deepEqual(names(GOLDEN), ['you', 'agent', 'delivered']);
  assert.deepEqual(names(doc(entry())), ['you', 'agent', 'delivered']);
});

test('a merged entry offers no answer, only the command that records it, whatever its answers say', () => {
  for (const i of [PT, EN]) {
    const h = draw(doc(merged()), { i });
    assert.deepEqual(copies(h), [CLOSE]);
    assert.doesNotMatch(h, /data-answer=/);
    assert.ok(face(h).includes(i.t('plain.merged_pr', { pr: 21 })) && face(h).includes(i.t('plain.merged_do')));
    assert.ok(!face(h).includes('data-folder'));
  }
  assert.ok(face(draw(doc(merged({ merged: { lock: 'l', pr: null } })))).includes(PT.t('plain.merged')), 'no number');
  assert.deepEqual(offeredAnswers(merged({ answers: ['retry', 'hold'] })), []);
  assert.deepEqual(offeredAnswers(entry()), ['retry', 'hold'], 'null is not known: the answers stay');
  const unknown = entry();
  delete unknown.merged;
  assert.deepEqual(offeredAnswers(unknown), ['retry', 'hold']);
});

test('while a merged item is checked out, the card says the command refuses until it is gone', () => {
  const tree = '/fixture/p1.orq/item-901';
  const h = draw(doc(merged({ next: OPEN_NEXT, evidence: { ...entry().evidence, worktree: tree } })));
  assert.ok(face(h).includes(PT.t('plain.merged_folder_do')));
  assert.match(face(h), new RegExp('data-folder>.*' + tree));
  // Checked out in the project checkout or in another worktree: only `next` says so.
  const other = face(draw(doc(merged({ next: OPEN_NEXT }))));
  assert.ok(other.includes(PT.t('plain.merged_checkout_do')) && !other.includes('data-folder'));
});

test('a held merged entry stays held, says it is merged, and never shows its run command or next', () => {
  const pe = entry({
    held: true,
    merged: { lock: 'l', pr: 21 },
    answer: { choice: 'hold', at: '2026-12-16T12:00:00.000Z' },
    next: 'run the command, which resumes',
  });
  const h = draw(doc(pe));
  assert.deepEqual(groups(h), [
    ['you', []],
    ['agent', []],
    ['delivered', []],
  ]);
  assert.ok(h.split('data-key="held"')[1].includes(PT.t('plain.merged_pr', { pr: 21 })));
  assert.deepEqual(copies(h), [CLOSE], 'the close command, built on the program of the entry');
  assert.ok(!h.includes('shipmaster run ') && !h.includes('data-next'));
  assert.doesNotMatch(h, /data-answer=/);
  const odd = draw({ ...doc({ ...pe, project: "a b'c" }), file: '/q s.toml' });
  assert.deepEqual(copies(odd), ["shipmaster close '/q s.toml' 'a b'\\''c' 901 --from-report"], 'quoted for the shell');
});

test('the request for an agent has the reason, the refusal, the files, the command, and what to do if it is merged', () => {
  const pe = entry({ refusal: ['shipmaster refused: x <y>', 'Why: z', 'Next: w'] });
  for (const i of [PT, EN]) {
    const h = draw(doc(pe), { i });
    const ask = copies(h)[0];
    const at = [pe.why, ...pe.refusal, pe.evidence.item_file, pe.evidence.log, i.t('ask.do'), pe.command.text, i.t('ask.merged'), CLOSE].map((x) =>
      ask.indexOf(x),
    );
    assert.ok(
      at.every((n, k) => n >= 0 && (!k || n > at[k - 1])),
      ask,
    );
    assert.ok(face(h).includes(i.t('inbox.copy_ask')));
  }
  assert.equal(copies(draw(doc(merged()))).length, 1, 'no request for a merged one');
  const pull = entry({
    id: 'p1/stale_base',
    item: null,
    action: 'pull',
    reason: 'stale_base',
    phase: null,
    answers: [],
    command: { argv: [], text: 'git pull' },
  });
  assert.deepEqual(copies(draw(doc(pull))), ['git pull'], 'yours: the command alone');
});

test('the face of a card is plain words; orq’s text, the command, the evidence and the notes are in Detalhes', () => {
  const pe = entry({ decisions: [{ label: 'a', text: 'a note' }], refusal: ['r1', 'r2'] });
  const h = draw(doc(pe));
  const f = face(h);
  for (const hidden of ['r2', 'a note', 'data-command', 'data-next', '/fixture/logs', '<span class="mono" lang="en">waits for a person'])
    assert.ok(!f.replace(/data-v="[^"]*"/g, '').includes(hidden), hidden);
  assert.ok(f.includes('A etapa conserto terminou, mas o shipmaster recusou o resultado.') && f.includes(PT.t('plain.see_refusal')) && f.includes('>r1<'));
  const more = h.slice(h.indexOf('<details class="small'));
  for (const s of ['r2', 'a note', 'data-command>' + pe.command.text, pe.next, pe.why, '/fixture/logs', pe.id]) assert.ok(more.includes(s), s);
});

test('every reason and action has its words, with and without a phase, a refusal and a log', () => {
  const cases = [
    ['rerun', 'refused'],
    ['rerun', 'failed'],
    ['rerun', 'two_interrupts'],
    ['rerun', 'no_rows'],
    ['pr_stage', 'ok_end'],
    ['judge_test', 'wrong_test'],
    ['merge', 'merge_wait'],
    ['clean_branch', 'branch_exists'],
    ['switch_back', 'old_layout'],
    ['pull', 'stale_base'],
    ['fix_base', 'stale_base'],
    ['fix_project', 'project_unread'],
    ['read_status', 'unknown'],
  ];
  for (const i of [PT, EN])
    for (const [action, reason] of cases)
      for (const bare of [false, true]) {
        const h = draw(doc(entry({ action, reason, ...(bare ? { phase: null, evidence: {}, command: null } : { refusal: ['r'] }) })), { i });
        assert.doesNotMatch(h, /plain\.|\{\w+\}|undefined|null/, i.locale + ' ' + action + ' ' + reason);
        assert.match(h, /data-what>[^<]+<[\s\S]*data-todo>/);
      }
});

test('a wrong test already repaired (0.49.0, real output) says so and gives the command; without one, all as before', () => {
  const real = fx('shipmaster-141/shipmaster-pending.json');
  assert.deepEqual(Object.keys(real.entries[0]), Object.keys(GOLDEN.entries[0]), 'no new key');
  const [repaired, toJudge, held] = real.entries;
  assert.deepEqual([!!repaired.command, !!toJudge.command, !!held.command, held.held], [true, false, true, true]);
  for (const i of [PT, EN]) {
    const h = draw(real, { i });
    assert.deepEqual(groups(h)[0], ['you', [repaired.id, toJudge.id]]);
    for (const e of real.entries) {
      const one = draw(doc(e), { i });
      const f = face(one);
      const has = (/** @type {string} */ key) => f.includes(str(html`${i.t(key)}`));
      assert.deepEqual([has('plain.repaired'), has('plain.repaired_do')], [!!e.command, !!e.command], e.id);
      assert.deepEqual([has('plain.judge_test'), has('plain.judge_test_do')], [!e.command, !e.command], e.id);
      assert.deepEqual(copies(one), e.command ? [e.command.text] : []);
      assert.ok(unescape(one.split('data-next')[1]).includes(e.next), 'the steps are in Detalhes');
      assert.deepEqual(
        [...one.matchAll(/data-act="answer"[^>]*data-answer="(\w+)"/g)].map((m) => m[1]),
        ['hold'],
      );
    }
  }
  // 0.48.0: no `merged`, and a wrong test never has a command.
  const old = clone(toJudge);
  delete old.merged;
  assert.ok(face(draw(doc(old))).includes(PT.t('plain.judge_test_do')));
});

test('"Abrir o item" opens the panel on this screen, for an item orq status lists', () => {
  const e = STATUS.entries[0];
  const key = e.project + '/' + e.item;
  const p = doc(entry({ project: e.project, item: e.item }), entry({ id: 'x/1', project: 'x', item: '1' }));
  const h = draw(p);
  assert.deepEqual(
    [...h.matchAll(/data-act="detail"\s+data-v="([^"]+)"/g)].map((m) => m[1]),
    [key],
  );
  assert.ok(!h.includes('data-detail='));
  assert.ok(draw(p, { detail: key }).includes('data-detail="' + key + '"'));
  assert.ok(draw(p, { status: null }).includes('data-group="agent"'), 'pending read before status');
});

test('a group the search emptied says so; one with nothing says nothing is here', () => {
  const filter = { ...emptyFilter(), q: 'zzz' };
  const h = draw(doc(entry(), merged({ id: 'm', item: '905' })), { filter });
  const part = (/** @type {string} */ g) => h.split('data-group="' + g + '"')[1].split('</section>')[0];
  assert.ok(part('agent').includes('data-filtered') && part('delivered').includes('data-filtered'));
  assert.ok(!part('you').includes('data-filtered') && part('you').includes(PT.t('inbox.none')));
});
