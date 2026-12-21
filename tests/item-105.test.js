// @ts-check
// shipmaster item 105 (after 0.51.0): `shipmaster item new <project> <id> <slug> --json`, the
// app's second write. "Novo item" on the Board and the Roadmap, a form with the exact command and
// the warning that it writes, the refusals with a Portuguese label and shipmaster's English text,
// and, once written, the item's panel with its item check, in a list "fora do queue.toml" while
// the window is open. Shown only when the probe says the installed shipmaster has `item new`; a
// 0.51.0 status (no `ready`) is never probed. The documents are the real program's
// (fixtures/shipmaster-105, SOURCE); the cases follow the prototype's checks item105.js
// (2026-12-21, version 38).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { readFileSync } from 'node:fs';
import { PT, EN, fx, fxText, clone, ROOT } from './helpers.js';
import { CODES, docProblem, isItemId, isItemSlug, itemTitle } from '../src/js/contract.js';
import { outcomeCard } from '../src/js/screens/errors.js';
import { str } from '../src/js/html.js';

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
const settle = async (n = 80) => {
  for (let k = 0; k < n; k++) await new Promise((r) => setImmediate(r));
};

const D = 'shipmaster-105/';
const NEW = (/** @type {string} */ name) => fx(D + name + '.json');
const STATUS = fx('shipmaster-103-104/status.json');
const PENDING = fx('pending-real-empty.json');
const OLD_STATUS = fx('shipmaster-1220/closed/status.json');
const OLD_PENDING = fx('shipmaster-1220/closed/pending.json');
const Q = '/fixture/queues/q.toml';
/** The refusal the backend makes of a shipmaster-error document (orq.rs parse_error_doc). @param {any} d */
const refusalOf = (d) => ({ what: d.what, why: d.why || null, next: d.next || null, code: d.code, by: d.by, args: d.args });
/** What the backend gives for a fixture: ok, refused (exit 1) or usage (exit 2). @param {string} name */
const outcome = (name) => {
  const d = NEW(name);
  if (d.schema === 'shipmaster-item-new') return { kind: 'ok', ms: 1, doc: d };
  return { kind: d.code === 'usage' ? 'usage' : 'refused', refusal: refusalOf(d), text: d.text };
};

/**
 * The app on a status. `probe` answers orq_item_new_probe, `item` orq_item_new, `check` orq_item_check.
 * @param {{ status?: any, pending?: any, probe?: any, item?: (a: any) => any, check?: (a: any) => any }} [o]
 */
async function boot(o = {}) {
  page();
  /** @type {[string, any][]} */
  const calls = [];
  const stored = new Map([
    ['queue', Q],
    ['locale', 'pt-BR'],
  ]);
  const status = o.status || STATUS;
  const pending = o.pending || PENDING;
  const app = createApp({
    invoke: async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === 'app_info') return { queue: null, orq: '/x/shipmaster', bin: 'shipmaster', front: 'x', platform: 'macos' };
      if (cmd === 'orq_item_new_probe') return 'probe' in o ? o.probe : true;
      if (cmd === 'orq_item_new') return o.item ? o.item(args) : outcome('new-ok');
      if (cmd === 'orq_item_check') return o.check ? o.check(args) : { kind: 'ok', ms: 1, doc: NEW('new-ok-check') };
      if (cmd === 'orq_watch') return { kind: 'usage', refusal: null, text: 'shipmaster: usage' };
      if (cmd !== 'orq_read') return null;
      const doc = /** @type {any} */ ({ status, pending })[String(args?.sub)];
      return doc ? { kind: 'ok', ms: 1, doc: clone(doc) } : { kind: 'failed', exit: 1, stderr: 'no report' };
    },
    storage: { get: (k) => stored.get(k) ?? null, set: (k, v) => void stored.set(k, v) },
    languages: ['pt-BR'],
    watchPollMs: 0,
    now: () => Date.parse('2026-12-21T12:00:00.000Z'),
  });
  await app.start();
  await app.go('board');
  await settle();
  const $ = (/** @type {string} */ s) => /** @type {any} */ (win.document.querySelector(s));
  const $$ = (/** @type {string} */ s) => /** @type {any[]} */ ([...win.document.querySelectorAll(s)]);
  const type = async (/** @type {string} */ id, /** @type {string} */ v) => {
    const el = $('#' + id);
    el.focus();
    el.value = v;
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
    await settle(4);
  };
  const key = async (/** @type {string} */ k) => {
    win.document.activeElement.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true }));
    await settle();
  };
  return { app, calls, $, $$, type, key, of: (/** @type {string} */ c) => calls.filter(([x]) => x === c).map(([, a]) => a) };
}

/** Opens the form and fills loja, 1, a. @param {Awaited<ReturnType<typeof boot>>} b */
async function fill(b) {
  b.$('[data-act="new-item"]').click();
  await settle(4);
  const sel = b.$('#ni-project');
  sel.value = 'loja';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await b.type('ni-id', '1');
  await b.type('ni-slug', 'a');
}

test('every item new document is real shipmaster output that the contract takes; the codes have labels and args in both languages', () => {
  const ok = NEW('new-ok');
  assert.equal(docProblem('item-new', ok), null);
  assert.equal(ok.file, 'docs/items/item-160-a-person-starts-a-card.md');
  assert.equal(ok.title, 'A person starts a card');
  assert.equal(ok.check_command, 'shipmaster item check <root>/loja 160');
  assert.ok(docProblem('item-new', { ...ok, file: 3 }));
  // The file it wrote: the core template, 38 lines, 5 <fill: markers, the title from the slug.
  const md = fxText(D + 'new-ok.md');
  assert.equal(md.split('\n').length - 1, 38);
  assert.equal((md.match(/<fill:/g) || []).length, 5);
  assert.ok(md.startsWith('# Item 160: A person starts a card\n'));
  // Its check: 14 gaps in this order, and not_on_main.
  const ck = NEW('new-ok-check');
  assert.equal(docProblem('item-check', ck), null);
  assert.deepEqual(ck.ready.gaps, [
    'lane',
    'area',
    'problem',
    'signal',
    'process',
    'criteria',
    'choices',
    'frozen_interface',
    'placeholders',
    'gate_anchor',
    'gate_result',
    'gate_lines',
    'gate_cases',
    'adversarial',
  ]);
  assert.deepEqual(
    ck.blocked_by.map((/** @type {any} */ b) => b.code),
    ['not_ready', 'not_on_main'],
  );
  const codes = ['item_in_agent_session', 'project_not_found', 'item_id_taken', 'item_write_failed', 'usage'];
  for (const c of codes) assert.ok(CODES.refusal_code.includes(c), c);
  // The refusal card's title fills each code's args.
  const card = (/** @type {string} */ n) => str(outcomeCard(PT, 'shipmaster item new', outcome(n)));
  assert.ok(card('taken-many').includes('O item 161 já tem arquivo em &lt;root&gt;/loja: docs/items/item-161-a.md, docs/items/item-161-b.md'));
  assert.ok(card('write-failed').includes('Não deu para escrever docs/items/item-173-x.md em &lt;root&gt;/loja'));
  assert.ok(card('session').includes('O shipmaster item new não roda dentro de uma sessão de agente'));
  for (const i of [PT, EN]) for (const c of codes) assert.ok(i.has('newitem.code.' + c) && i.has('refusal_code.' + c), i.locale + ' ' + c);
  const names = { session: 'item_in_agent_session', 'not-found': 'project_not_found', 'taken-one': 'item_id_taken', 'taken-many': 'item_id_taken' };
  for (const [f, code] of Object.entries(names)) assert.equal(NEW(f).code, code);
  assert.equal(NEW('write-failed').code, 'item_write_failed');
  assert.equal(NEW('not-inside').code, 'item_write_failed');
  assert.equal(NEW('bad-slug').code, 'usage');
});

test('the form checks the id and the slug as shipmaster does, and the title comes from the slug', () => {
  for (const id of ['160', 'a', 'a_1', 'x'.repeat(40)]) assert.ok(isItemId(id), id);
  for (const id of ['', '_1', 'A', '1-2', 'x'.repeat(41), 'é']) assert.ok(!isItemId(id), id);
  for (const s of ['a', 'a-person-starts-a-card', 'a1-b2', 'x'.repeat(60)]) assert.ok(isItemSlug(s), s);
  for (const s of ['', '-a', 'a-', 'a--b', 'A', 'a b', 'á', 'a_b', 'x'.repeat(61)]) assert.ok(!isItemSlug(s), s);
  assert.equal(itemTitle('a-person-starts-a-card'), 'A person starts a card');
  assert.equal(itemTitle('160'), '160');
});

test('with 0.51.0 (no ready) nothing is probed and the Board and the Roadmap keep their old buttons; a probe that says no shows no button', async () => {
  const old = await boot({ status: OLD_STATUS, pending: OLD_PENDING });
  assert.equal(old.of('orq_item_new_probe').length, 0);
  assert.ok(!old.$('[data-act="new-item"]'));
  await old.app.go('roadmap');
  await settle();
  assert.ok(!old.$('[data-newitem-card]'));
  assert.ok(old.$('#view').innerHTML.includes(PT.t('roadmap.new_item_tip')));
  const no = await boot({ probe: false });
  assert.equal(no.of('orq_item_new_probe').length, 1);
  assert.ok(!no.$('[data-act="new-item"]'));
  await no.app.go('roadmap');
  await settle();
  assert.ok(!no.$('[data-newitem-card]'));
  assert.ok(no.$('#view').innerHTML.includes(PT.t('roadmap.new_item_tip')));
  // A probe that could not tell (null) is asked again on the next cycle.
  const unsure = await boot({ probe: null });
  await unsure.app.cycle();
  await settle();
  assert.equal(unsure.of('orq_item_new_probe').length, 2);
  assert.equal(unsure.of('orq_item_new').length, 0);
});

test('Novo item on the Board and the Roadmap opens the form; it shows the command, the title and the warning, and runs only when valid', async () => {
  const b = await boot();
  const btn = b.$('[data-act="new-item"]');
  assert.ok(btn);
  assert.equal(btn.textContent.trim(), 'Novo item');
  btn.click();
  await settle(4);
  assert.ok(b.$('#niwrap [role="dialog"][aria-modal="true"]'));
  assert.equal(win.document.activeElement.id, 'ni-project'); // no project chosen yet
  assert.ok(b.$('#ni-run').disabled);
  assert.equal(b.$('[data-ni-cmd]').textContent, 'shipmaster item new <project> <id> <slug> --json');
  // The warning names the one file and says what it never does.
  const warn = b.$('[data-ni-confirm]').textContent;
  for (const w of ['escreve no seu projeto', 'docs/items/item-<id>-<slug>.md', 'Nunca sobrescreve', 'nunca faz commit', 'não mexe no queue.toml'])
    assert.ok(warn.includes(w), w);
  const sel = b.$('#ni-project');
  sel.value = 'loja';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await b.type('ni-id', '_x');
  assert.ok(b.$('[data-ni-bad="id"]'));
  await b.type('ni-id', '160');
  assert.ok(!b.$('[data-ni-bad="id"]'));
  await b.type('ni-slug', 'Bad slug');
  assert.ok(b.$('[data-ni-bad="slug"]'));
  assert.ok(!b.$('[data-ni-title]'));
  assert.ok(b.$('#ni-run').disabled);
  await b.type('ni-slug', 'a-person-starts-a-card');
  assert.equal(b.$('[data-ni-title] b').textContent, 'A person starts a card');
  assert.equal(b.$('[data-ni-cmd]').textContent, "shipmaster item new '<root>/loja' 160 a-person-starts-a-card --json");
  assert.ok(b.$('[data-ni-confirm]').textContent.includes('docs/items/item-160-a-person-starts-a-card.md'));
  assert.equal(b.$('#ni-run').disabled, false);
  assert.equal(win.document.activeElement.id, 'ni-slug', 'typing keeps the focus in the field');
  // Escape closes it, with the focus back on the button; nothing was run.
  await b.key('Escape');
  assert.ok(!b.$('#niwrap'));
  assert.equal(win.document.activeElement.dataset.act, 'new-item');
  assert.equal(b.of('orq_item_new').length, 0);
  // The Roadmap: one button per project, and no "ainda sem back" button left.
  await b.app.go('roadmap');
  await settle();
  const card = b.$('[data-newitem-card]');
  assert.ok(card);
  assert.deepEqual(
    [...card.querySelectorAll('[data-act="new-item"]')].map((x) => x.dataset.v),
    ['loja', 'solta', 'tronco'],
  );
  assert.ok(!b.$('#view').innerHTML.includes(PT.t('roadmap.new_item_tip')));
  card.querySelector('[data-v="tronco"]').click();
  await settle(4);
  assert.equal(b.$('#ni-project option[selected]').value, 'tronco');
  assert.equal(win.document.activeElement.id, 'ni-id');
});

test('a write opens the new item panel with its item check, and keeps the file in a list "fora do queue.toml"', async () => {
  const b = await boot();
  b.$('[data-act="new-item"]').click();
  await settle(4);
  const sel = b.$('#ni-project');
  sel.value = 'loja';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await b.type('ni-id', '160');
  await b.type('ni-slug', 'a-person-starts-a-card');
  await b.key('Enter');
  assert.deepEqual(b.of('orq_item_new'), [{ project: '<root>/loja', item: '160', slug: 'a-person-starts-a-card' }]);
  assert.ok(!b.$('#niwrap'));
  const drawer = b.$('.drawer[data-newfile]');
  assert.ok(drawer, 'the new item panel');
  assert.equal(drawer.dataset.detail, 'loja/160');
  assert.ok(drawer.textContent.includes('A person starts a card'));
  assert.ok(drawer.textContent.includes('docs/items/item-160-a-person-starts-a-card.md'));
  assert.ok(drawer.textContent.includes('fora do queue.toml'));
  // Its check, read for the project's path: the 14 parts missing.
  assert.ok(b.of('orq_item_check').some((a) => a.project === '<root>/loja' && a.item === '160'));
  assert.ok(drawer.querySelector('[data-ready-section]'));
  assert.equal(drawer.querySelectorAll('[data-met="gap"]').length, 14);
  assert.ok(win.document.querySelector('.toast, [role="status"]').textContent.includes('docs/items/item-160-a-person-starts-a-card.md'));
  // Closed, the Board lists it outside the queue file; the Roadmap card too. It opens again.
  b.$('[data-act="detail-close"]').click();
  await settle();
  const list = b.$('[data-newfiles]');
  assert.ok(list.textContent.includes('Escrito pelo Novo item, fora do queue.toml: 1 arquivo'));
  await b.app.go('roadmap');
  await settle();
  assert.ok(b.$('[data-newitem-card] [data-newfiles]'));
  b.$('[data-newfiles] [data-act="detail"]').click();
  await settle();
  assert.ok(b.$('.drawer[data-newfile]'));
  // The app never wrote anything else: only the one item new.
  assert.equal(b.of('orq_item_new').length, 1);
  assert.ok(!b.calls.some(([c]) => c === 'orq_answer'));
});

test('each refusal shows its Portuguese label and shipmaster text in English, and the form stays open', async () => {
  const cases = [
    ['session', 'Este comando não roda dentro de uma sessão de agente'],
    ['not-found', 'O projeto não é uma pasta'],
    ['taken-one', 'Este id já tem um arquivo em docs/items'],
    ['taken-many', 'Este id já tem um arquivo em docs/items'],
    ['write-failed', 'Não deu para escrever o arquivo'],
    ['not-inside', 'Não deu para escrever o arquivo'],
    ['bad-slug', 'O id ou o slug não vale (linha de uso)'],
  ];
  for (const [name, label] of cases) {
    const b = await boot({ item: () => outcome(name) });
    b.$('[data-act="new-item"]').click();
    await settle(4);
    const sel = b.$('#ni-project');
    sel.value = 'loja';
    sel.dispatchEvent(new win.Event('change', { bubbles: true }));
    await b.type('ni-id', '161');
    await b.type('ni-slug', 'c');
    b.$('#ni-run').click();
    await settle();
    const r = b.$('[data-ni-refusal]');
    assert.ok(r, name);
    assert.equal(r.querySelector('b').textContent, label, name);
    const pre = r.querySelector('pre');
    assert.equal(pre.getAttribute('lang'), 'en');
    assert.equal(pre.textContent, NEW(name).text, name);
    assert.equal(win.document.activeElement, pre, name);
    if (name === 'taken-one') assert.ok(r.textContent.includes('Já existe: docs/items/item-160-a-person-starts-a-card.md. Edite esse arquivo'));
    if (name === 'taken-many') assert.ok(r.textContent.includes('Já existem: docs/items/item-161-a.md, docs/items/item-161-b.md. Edite um desses arquivos'));
    assert.ok(!b.$('.drawer'), name);
    // Typing again clears the refusal.
    await b.type('ni-id', '162');
    assert.ok(!b.$('[data-ni-refusal]'), name);
  }
  // An unknown code: "O shipmaster recusou", with its text.
  const odd = await boot({
    item: () => ({
      kind: 'refused',
      refusal: { what: 'x', why: null, next: null, code: 'constructor', by: 'shipmaster', args: {} },
      text: 'shipmaster refused: <b>x</b>',
    }),
  });
  odd.$('[data-act="new-item"]').click();
  await settle(4);
  odd.$('#ni-project').value = 'loja';
  odd.$('#ni-project').dispatchEvent(new win.Event('change', { bubbles: true }));
  await odd.type('ni-id', '1');
  await odd.type('ni-slug', 'a');
  odd.$('#ni-run').click();
  await settle();
  assert.equal(odd.$('[data-ni-refusal] b').textContent, 'O shipmaster recusou');
  assert.ok(odd.$('[data-ni-refusal]').innerHTML.includes('&lt;b&gt;x&lt;/b&gt;'));
  // A reply that may have written: the outcome card and the line that the file may be there.
  for (const out of [
    { kind: 'uncertain', reason: 'join_failed', detail: 'x' },
    { kind: 'timeout', after_ms: 20000 },
    { kind: 'failed', exit: 101, stderr: 'boom' },
    { kind: 'ok', ms: 1, doc: { schema: 'shipmaster-item-new', version: 1 } },
  ]) {
    const u = await boot({ item: () => out });
    await fill(u);
    u.$('#ni-run').click();
    await settle();
    assert.ok(u.$('[data-ni-outcome]'), out.kind);
    assert.ok(u.$('[data-ni-maybe]'), out.kind);
    assert.ok(u.$('[data-ni-maybe]').textContent.includes('pode ter sido escrito'), out.kind);
    assert.ok(!u.$('.drawer'), out.kind);
    assert.equal(u.$('[data-act="new-item-close"]').disabled, false, out.kind);
  }
  // A call the app stopped before shipmaster ran: no line about a file.
  const busy = await boot({ item: () => ({ kind: 'busy' }) });
  await fill(busy);
  busy.$('#ni-run').click();
  await settle();
  assert.ok(busy.$('[data-ni-outcome]'));
  assert.ok(!busy.$('[data-ni-maybe]'));
});

test('the backend registers orq_item_new and its probe in the manifest, the capability and their permissions', () => {
  const read = (/** @type {string} */ f) => readFileSync(ROOT + '/src-tauri/' + f, 'utf8');
  const perms = JSON.parse(read('capabilities/default.json')).permissions;
  for (const [cmd, perm] of [
    ['orq_item_new', 'allow-orq-item-new'],
    ['orq_item_new_probe', 'allow-orq-item-new-probe'],
  ]) {
    assert.ok(read('build.rs').includes('"' + cmd + '"'), cmd);
    assert.ok(perms.includes(perm), perm);
    assert.ok(read('permissions/autogenerated/' + cmd + '.toml').includes('commands.allow = ["' + cmd + '"]'), cmd);
    assert.ok(read('src/lib.rs').includes(cmd + ','), cmd);
  }
});

test('the form cannot close while it writes, and the write still opens its panel; another queue drops the files of the old one', async () => {
  /** @type {(v: any) => void} */
  let done = () => {};
  const b = await boot({ item: () => new Promise((r) => (done = r)) });
  await fill(b);
  b.$('#ni-run').click();
  await settle(4);
  assert.ok(b.$('#ni-run').disabled);
  for (const x of b.$$('[data-act="new-item-close"]')) assert.ok(x.disabled);
  await b.key('Escape');
  assert.ok(b.$('#niwrap'), 'Escape does not close it while it writes');
  done({ kind: 'ok', ms: 1, doc: { ...NEW('new-ok'), item: '1', file: 'docs/items/item-1-a.md', title: 'A' } });
  await settle();
  assert.ok(!b.$('#niwrap'));
  assert.equal(b.$('.drawer[data-newfile]').dataset.detail, 'loja/1');
  b.$('[data-act="detail-close"]').click();
  await settle();
  assert.ok(b.$('[data-newfiles]'));
  // Another queue: the list is gone.
  await b.app.openQueue('/fixture/queues/other.toml');
  await settle();
  assert.ok(!b.$('[data-newfiles]'));
});

test('a file whose project has another path in the status is not shown', async () => {
  const b = await boot();
  await fill(b);
  await b.key('Enter');
  b.$('[data-act="detail-close"]').click();
  await settle();
  assert.ok(b.$('[data-newfiles]'));
  const moved = clone(STATUS);
  moved.projects.find((/** @type {any} */ p) => p.name === 'loja').path = '<root>/loja-2';
  const c = await boot({ status: moved });
  assert.ok(!c.$('[data-newfiles]'));
});

test('the form keeps the id and the slug when the project changes, shows <id> and <slug> while they are invalid, and picks the only project', async () => {
  const b = await boot();
  b.$('[data-act="new-item"]').click();
  await settle(4);
  await b.type('ni-id', '001');
  await b.type('ni-slug', 'Outro Pedido');
  // Invalid slug: the command and the file name keep <slug>, as before typing.
  assert.equal(b.$('[data-ni-cmd]').textContent, 'shipmaster item new <project> 001 <slug> --json');
  assert.ok(b.$('[data-ni-confirm]').textContent.includes('docs/items/item-001-<slug>.md'));
  assert.ok(!b.$('[data-ni-confirm]').textContent.includes('Outro Pedido'));
  await b.type('ni-id', '_1');
  assert.ok(b.$('[data-ni-confirm]').textContent.includes('docs/items/item-<id>-<slug>.md'));
  await b.type('ni-id', '001');
  // The project picked with the pointer: id and slug stay, and the focus goes to the slug (the id is filled).
  const sel = b.$('#ni-project');
  // No pointer event: the native menu of macOS sends none to the page.
  sel.focus();
  sel.value = 'tronco';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await settle(4);
  assert.equal(b.$('#ni-id').value, '001');
  assert.equal(b.$('#ni-slug').value, 'Outro Pedido');
  assert.equal(win.document.activeElement.id, 'ni-slug');
  await b.type('ni-slug', 'outro-pedido');
  assert.equal(b.$('[data-ni-cmd]').textContent, "shipmaster item new '<root>/tronco' 001 outro-pedido --json");
  // With the keyboard the focus stays on the select.
  sel.focus();
  sel.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  sel.value = 'loja';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await settle(4);
  assert.equal(win.document.activeElement.id, 'ni-project');
  assert.equal(b.$('#ni-id').value, '001');
  // A queue with one project: it starts chosen, and the focus is on the id.
  const one = clone(STATUS);
  one.projects = one.projects.filter((/** @type {any} */ p) => p.name === 'loja');
  one.entries = one.entries.filter((/** @type {any} */ e) => e.project === 'loja');
  const c = await boot({ status: one });
  c.$('[data-act="new-item"]').click();
  await settle(4);
  assert.equal(c.$('#ni-project option[selected]').value, 'loja');
  assert.ok(!c.$('#ni-project').textContent.includes('Escolher'));
  assert.equal(win.document.activeElement.id, 'ni-id');
});

test('a project picked from the native menu (no pointer event, no key) moves the focus to the empty id, so typing lands there', async () => {
  const b = await boot();
  b.$('[data-act="new-item"]').click();
  await settle(4);
  const sel = b.$('#ni-project');
  assert.equal(win.document.activeElement, sel);
  sel.value = 'tronco';
  sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await settle(4);
  assert.equal(win.document.activeElement.id, 'ni-id');
  await b.type('ni-id', '007');
  assert.equal(b.$('#ni-id').value, '007');
  assert.equal(b.$('[data-ni-cmd]').textContent, "shipmaster item new '<root>/tronco' 007 <slug> --json");
});
