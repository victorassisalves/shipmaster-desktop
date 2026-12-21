// @ts-check
// shipmaster items 103 and 104 (after 0.51.0): `shipmaster item check <project> <id> --json`, and
// `ready` and `source` in the status. The board's "faltam N", "pronto, falta o main" and "Não
// pronto (n)"; the panel's "Pronto para o RED" and "Marcar como pronto". With 0.51.0 (no `ready`,
// no `item check`) the screens stay as they were and no check is asked. The documents are the real
// program's (fixtures/shipmaster-103-104, SOURCE); the cases follow the prototype's checks
// item103.js and item104.js (2026-12-21, version 37).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { readFileSync, readdirSync } from 'node:fs';
import { PT, fx, clone, ROOT } from './helpers.js';
import { CODES, docProblem, readyKnown, markState, mainOnlyBlocks, MAIN_ONLY } from '../src/js/contract.js';
import { passes, isActive, doneShown, emptyFilter } from '../src/js/filters.js';
import { readyLabel } from '../src/js/ui.js';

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

const DIR = 'shipmaster-103-104/';
const STATUS = fx(DIR + 'status.json');
const CHECK = (/** @type {string} */ name) => fx(DIR + 'item-check/' + name + '.json');
const PENDING = fx('pending-real-empty.json');
const OLD_STATUS = fx('shipmaster-1220/closed/status.json');
const OLD_PENDING = fx('shipmaster-1220/closed/pending.json');
const Q = '/fixture/queues/q.toml';
const esc = (/** @type {string} */ s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** The refusal the backend makes of a shipmaster-error document (orq.rs parse_error_doc). @param {any} d */
const refusalOf = (d) => ({ what: d.what, why: d.why, next: d.next, code: d.code, by: d.by, args: d.args });

/**
 * The app on a status, with `check(project, item)` answering orq_item_check.
 * @param {{ status?: any, pending?: any, check?: (project: string, item: string) => any }} [o]
 */
async function boot(o = {}) {
  page();
  const status = o.status || STATUS;
  const pending = o.pending || PENDING;
  /** @type {[string, any][]} */
  const calls = [];
  /** @type {string[]} */
  const copied = [];
  Object.defineProperty(win.navigator, 'clipboard', { value: { writeText: async (/** @type {string} */ t) => void copied.push(t) }, configurable: true });
  const check =
    o.check || ((/** @type {string} */ project, /** @type {string} */ item) => ({ kind: 'ok', ms: 1, doc: CHECK(project.split('/').pop() + '-' + item) }));
  const stored = new Map([
    ['queue', Q],
    ['locale', 'pt-BR'],
  ]);
  const app = createApp({
    invoke: async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === 'app_info') return { queue: null, orq: '/x/shipmaster', bin: 'shipmaster', front: 'x', platform: 'macos' };
      if (cmd === 'orq_item_check') return check(String(args?.project), String(args?.item));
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
  const card = (/** @type {string} */ key) => $('[data-act="detail"][data-v="' + key + '"]');
  return {
    app,
    calls,
    copied,
    $,
    card,
    checks: () => calls.filter(([c]) => c === 'orq_item_check').map(([, a]) => a.project.split('/').pop() + ' ' + a.item),
    open: async (/** @type {string} */ key) => {
      assert.ok(card(key), 'no card ' + key);
      card(key).click();
      await settle();
      return /** @type {string} */ ($('.drawer').outerHTML);
    },
    close: async () => {
      $('[data-act="detail-close"]').click();
      await settle();
    },
    chips: () => /** @type {string} */ ($('#fbar') ? $('#fbar').innerHTML : ''),
  };
}

test('every item check document is real shipmaster output that the contract takes, and the 23 parts follow ReadyGap::ALL', () => {
  const files = readdirSync(new URL('../fixtures/' + DIR + 'item-check/', import.meta.url)).filter((f) => !/^(project_not_found|item_file_|usage)/.test(f));
  assert.equal(files.length, 11);
  for (const f of [...files.map((x) => 'item-check/' + x), 'golden-item-check.json']) {
    const d = fx(DIR + f);
    assert.equal(docProblem('item-check', d), null, f);
    assert.deepEqual(
      d.requirements.map((/** @type {any} */ q) => q.code),
      CODES.ready_gap,
      f,
    );
    assert.equal(typeof d.can_mark_ready, 'boolean', f);
    for (const b of [...d.blocked_by, ...d.notes]) assert.ok(CODES.mark_block.includes(b.code), f + ' ' + b.code);
  }
  assert.equal(docProblem('status', STATUS), null);
  assert.ok(readyKnown(STATUS));
  // The status's ready is the item check's.
  for (const p of STATUS.projects)
    for (const it of p.items) if (p.name !== 'solta') assert.deepEqual(it.ready, CHECK(p.name + '-' + it.id).ready, p.name + ' ' + it.id);
  // Every status the app has from 0.51.0 and before has no ready.
  const old = [];
  const walk = (/** @type {string} */ d) => {
    for (const x of readdirSync(ROOT + '/fixtures/' + d, { withFileTypes: true }))
      if (x.isDirectory()) walk(d + x.name + '/');
      else if (/status.*\.json$/.test(x.name) && !d.startsWith(DIR)) old.push(d + x.name);
  };
  walk('');
  assert.ok(old.length > 40);
  for (const f of old) assert.equal(readyKnown(fx(f)), false, f);
  // The refusals and the usage are shipmaster-error documents with their args.
  for (const [code, args] of /** @type {const} */ ([
    ['project_not_found', ['path']],
    ['item_file_missing', ['item', 'path']],
    ['item_file_ambiguous', ['files', 'item', 'path']],
  ])) {
    const d = CHECK(code);
    assert.equal(d.schema, 'shipmaster-error');
    assert.equal(d.code, code);
    assert.equal(d.command, 'item check');
    assert.deepEqual(Object.keys(d.args).sort(), args);
    assert.ok(CODES.refusal_code.includes(code));
  }
});

test('with 0.51.0 (no ready, no item check) the board, the bar and the panels stay as they were, and no check is asked', async () => {
  const b = await boot({ status: OLD_STATUS, pending: OLD_PENDING });
  const NEW = /data-ready|data-mainmark|f-ready|Não pronto|readycard|data-mark-section|Pronto para o RED/;
  assert.ok(!NEW.test(b.$('#view').innerHTML + b.chips()));
  for (const el of [...win.document.querySelectorAll('[data-act="detail"]')]) {
    const h = await b.open(el.getAttribute('data-v'));
    assert.ok(!NEW.test(h), el.getAttribute('data-v'));
    await b.close();
  }
  await b.app.cycle();
  await settle();
  assert.deepEqual(b.checks(), []);
  // A "Não pronto" left on does nothing without ready.
  const f = { ...emptyFilter(), readyOpen: true };
  const s = { f, status: OLD_STATUS, me: new Set() };
  assert.equal(isActive(f, 'board', OLD_STATUS), false);
  for (const e of OLD_STATUS.entries) assert.ok(passes(s, e));
  assert.ok(doneShown(s, OLD_STATUS.entries).length > 0);
});

test('a shipmaster that answers item check with its usage line: no more checks, and the panel keeps the status ready, with no error', async () => {
  const b = await boot({ check: () => ({ kind: 'usage', refusal: null, text: 'shipmaster: usage: shipmaster run <project> <item>' }) });
  assert.equal(b.checks().length, 1, 'one call, then none');
  const h = await b.open('loja/206');
  assert.ok(h.includes('data-ready-section') && h.includes('data-ready-summary'));
  assert.ok(!h.includes('class="card refusal"') && !h.includes('data-mark-section') && !h.includes('data-check-failed'));
  assert.ok(!h.includes('data-check-reading'), 'no "Lendo…" that never ends');
  await b.app.cycle();
  await settle();
  assert.equal(b.checks().length, 1);
  assert.equal(win.document.querySelectorAll('[data-mainmark]').length, 0);
});

test('board: "faltam N", "ficha ilegível" and "projeto ilegível" from the status; none in Done; "Não pronto (n)" next to "Ficha incompleta"', async () => {
  const b = await boot();
  const mark = (/** @type {string} */ k) => b.card(k).querySelector('[data-ready]');
  assert.equal(mark('loja/206').textContent.trim(), 'faltam 8');
  assert.ok(mark('loja/206').getAttribute('title').startsWith('Antes do RED falta: sinal de sucesso, processo'));
  assert.equal(mark('loja/207').textContent.trim(), 'ficha ilegível');
  assert.equal(mark('solta/401').textContent.trim(), 'projeto ilegível');
  assert.ok(mark('solta/401').getAttribute('title').includes('is not the top folder of a git checkout'));
  for (const k of ['loja/201', 'loja/203', 'loja/208', 'tronco/301']) assert.equal(mark(k), null, k);
  assert.ok(!win.document.querySelector('[data-entry="loja/209"] [data-ready]'), 'Done has no mark');
  const chips = b.chips();
  assert.ok(chips.indexOf('data-act="f-card"') < chips.indexOf('data-act="f-ready"'));
  assert.match(chips, /data-act="f-ready"[^>]*aria-pressed="false"[\s\S]*?Não pronto \(3\)/);
  assert.ok(chips.includes('O shipmaster status já tem ready e source'));
  b.$('[data-act="f-ready"]').click();
  await settle();
  const shown = [...win.document.querySelectorAll('#view [data-act="detail"]')].map((x) => x.getAttribute('data-v')).sort();
  assert.deepEqual(shown, ['loja/206', 'loja/207', 'solta/401']);
  assert.ok(b.chips().includes('aria-pressed="true"') && b.chips().includes('data-act="f-clear"'));
});

test('board: one check per complete card that waits in Now, and "pronto, falta o main" only where main alone blocks', async () => {
  const b = await boot();
  assert.deepEqual(b.checks().sort(), ['loja 201', 'loja 202', 'loja 203', 'loja 204', 'loja 205', 'tronco 301']);
  const main = (/** @type {string} */ k) => b.card(k).querySelector('[data-mainmark]');
  for (const k of ['loja/203', 'loja/204', 'loja/205', 'tronco/301']) {
    assert.ok(main(k), k);
    assert.equal(main(k).textContent.trim(), 'pronto, falta o main');
  }
  assert.ok(main('loja/204').getAttribute('title').includes('O arquivo do checkout é diferente do arquivo no main: '));
  for (const k of ['loja/201', 'loja/202', 'loja/206', 'loja/207', 'loja/208', 'solta/401']) assert.equal(main(k), null, k);
  // Each status read checks again; another view asks none.
  await b.app.cycle();
  await settle();
  assert.equal(b.checks().length, 12);
  await b.app.go('roadmap');
  await settle();
  await b.app.cycle();
  await settle();
  assert.equal(b.checks().length, 12);
});

test('panel: the 23 parts, who fills them, the gap texts, the file, the lane and the origin to copy', async () => {
  const b = await boot();
  const d = CHECK('loja-206');
  const h = await b.open('loja/206');
  assert.ok(b.checks().includes('loja 206'), 'the open panel is checked');
  assert.ok(h.includes('Pronto para o RED'));
  assert.equal((h.match(/<li data-code="/g) || []).length, 23);
  for (const q of d.requirements.filter((/** @type {any} */ q) => q.met === false)) assert.ok(h.includes(esc(q.gap)), q.code);
  assert.ok(h.includes('Faltam ' + d.ready.gaps.length + ' partes.'));
  assert.ok(h.includes('Quem preenche: dono, PM e preparo.'));
  assert.ok(h.includes('<span class="mono">mechanical</span>'));
  assert.ok(h.includes('data-met="na"') && h.includes('não se aplica'));
  assert.ok(h.includes('data-act="copy" data-v="https://example.invalid/c/6"') && h.includes('Copiar o link da origem'));
  assert.ok(!/undefined|NaN|\[object/.test(h));
  b.$('[data-key="ready-source"]').click();
  await settle();
  assert.deepEqual(b.copied, ['https://example.invalid/c/6']);
  assert.ok(win.document.getElementById('toasts').textContent.includes('Link copiado'));
  await b.close();
  const h1 = await b.open('loja/201');
  assert.ok(h1.includes('A ficha tem todas as partes.') && h1.includes('<b>Board</b>'));
  assert.ok(!h1.includes('<div class="mono small gaptext" lang="en">'), 'no gap text on a complete card');
  await b.close();
  const h7 = await b.open('loja/207');
  assert.ok(h7.includes('Arquivo ilegível') && h7.includes('stream did not contain valid UTF-8'));
  assert.ok(h7.includes('não procurado'));
});

test('panel: "Marcar como pronto" with the state, the blocks and notes, the file on main and the anchor; never a button to mark', async () => {
  const b = await boot();
  /** @type {[string, boolean, string, string[], string[], string][]} */
  const cases = [
    ['loja/201', true, 'pronto', [], [], 'nenhum commit depois dela fora de docs/'],
    ['loja/202', true, 'pronto', [], ['anchor_behind'], 'o main tem 1 commit depois dela fora de docs/'],
    ['loja/203', false, 'fora do main', ['not_on_main'], [], 'é um commit do main'],
    ['loja/204', false, 'fora do main', ['differs_from_main'], [], 'é um commit do main'],
    ['loja/205', false, 'bloqueado', ['anchor_not_on_main'], [], 'não é um commit do main'],
    ['loja/206', false, 'ficha incompleta', ['not_ready'], [], '—'],
    ['loja/208', false, 'começou', ['item_started'], [], 'é um commit do main'],
    ['loja/209', false, 'terminou', ['item_finished'], [], 'é um commit do main'],
    ['tronco/301', false, 'bloqueado', ['main_unread'], [], 'não conferida'],
    ['solta/401', false, 'bloqueado', ['state_unknown', 'main_unread'], [], 'não conferida'],
  ];
  for (const [key, can, state, blocks, notes, anchor] of cases) {
    const h = await b.open(key);
    const d = CHECK(key.replace('/', '-'));
    assert.ok(h.includes('data-mark-section') && h.includes('Marcar como pronto'), key);
    assert.equal(h.includes('>Pode marcar como pronto<'), can, key);
    assert.equal(h.includes('>Ainda não pode marcar como pronto<'), !can, key);
    assert.ok(new RegExp('data-state="[a-z]+"[^>]*>' + state + '<').test(h), key + ' ' + state);
    assert.deepEqual(
      [...h.matchAll(/<li data-block="([^"]+)"/g)].map((m) => m[1]),
      blocks,
      key,
    );
    assert.deepEqual(
      [...h.matchAll(/<li data-note="([^"]+)"/g)].map((m) => m[1]),
      notes,
      key,
    );
    for (const x of [...d.blocked_by, ...d.notes]) assert.ok(h.includes(esc(x.text)), key + ' ' + x.code);
    if (d.main.error) assert.ok(h.includes(esc(d.main.error)), key);
    assert.ok(h.includes(anchor), key + ' anchor');
    assert.ok(!/data-act="mark|>Marcar como pronto<\/button>/.test(h), key + ': no mark button');
    assert.ok(!/undefined|NaN|\[object/.test(h), key);
    await b.close();
  }
  const h = await b.open('solta/401');
  assert.ok(h.includes('data-project-unread') && h.includes('is not the top folder of a git checkout'));
});

test("panel: item check's refusals show as refusals; a busy or failed check keeps the status ready", async () => {
  for (const code of ['project_not_found', 'item_file_missing', 'item_file_ambiguous']) {
    const d = CHECK(code);
    const b = await boot({ check: () => ({ kind: 'refused', refusal: refusalOf(d), text: d.what }) });
    const h = await b.open('loja/206');
    assert.ok(h.includes('class="card refusal" data-kind="refused" data-code="' + code + '"'), code);
    const title = PT.t('refusal_code.' + code, d.args);
    assert.ok(!title.startsWith('refusal_code.') && h.includes(esc(title)), code + ': ' + title);
    assert.ok(h.includes('shipmaster item check'), code);
    assert.ok(h.includes('data-ready-summary'));
  }
  const b = await boot({ check: () => ({ kind: 'failed', exit: 101, stderr: 'boom' }) });
  const h = await b.open('loja/206');
  assert.ok(h.includes('data-check-failed') && h.includes('Falta: sinal de sucesso') && !h.includes('class="card refusal"'));
  assert.equal(win.document.querySelectorAll('[data-mainmark]').length, 0);
});

test('codes and states the app does not know, or that name the object prototype, show by their text or as blocked; hostile text is escaped', async () => {
  assert.equal(readyLabel(PT, 'codigo_novo', 'some new gap text'), 'some new gap text');
  assert.equal(readyLabel(PT, 'codigo_novo', null), 'codigo_novo');
  for (const k of ['constructor', 'toString', '__proto__']) assert.equal(readyLabel(PT, k, 'T'), 'T');
  for (const s of ['estado_novo', 'toString', 'constructor', 'hasOwnProperty', 'finished', null]) assert.equal(markState(s, []), 'blocked', String(s));
  assert.equal(markState('started', [{ code: 'item_finished', text: 'x' }]), 'finished');
  assert.equal(markState('started', [{ code: 'item_started', text: 'x' }]), 'started');
  assert.equal(markState('ready', []), 'ready');
  assert.deepEqual(MAIN_ONLY, ['main_unread', 'not_on_main', 'differs_from_main', 'anchor_not_on_main']);
  assert.equal(mainOnlyBlocks(CHECK('loja-201')), null);
  assert.equal(mainOnlyBlocks(CHECK('loja-208')), null);
  assert.equal(mainOnlyBlocks(CHECK('solta-401')), null, 'state_unknown is not main');
  assert.deepEqual(
    mainOnlyBlocks(CHECK('tronco-301'))?.map((x) => x.code),
    ['main_unread'],
  );
  const H = '<b>"x"&\'';
  const hostile = clone(CHECK('loja-205'));
  hostile.state = 'toString';
  hostile.blocked_by = [
    { code: 'constructor', text: H },
    { code: '__proto__', text: 'P' },
  ];
  hostile.notes = [{ code: 'toString', text: H }];
  hostile.requirements[0] = { ...hostile.requirements[0], code: 'codigo_novo', gap: H, met: false };
  hostile.main.error = H;
  hostile.source = { url: 'javascript:alert(1)', label: H };
  const b = await boot({ check: () => ({ kind: 'ok', ms: 1, doc: hostile }) });
  const h = await b.open('loja/205');
  assert.ok(!h.includes('<b>"x"'), 'hostile text unescaped');
  assert.ok(!/function Object|native code|undefined|NaN/.test(h));
  assert.ok(h.includes('data-block="constructor"') && h.includes('>bloqueado<'));
  assert.ok(!h.includes('data-key="ready-source"'), 'no copy button for a link that is not https');
  assert.ok(h.includes('&lt;b&gt;'));
});

test('an item check without item 104\'s keys: the 23 parts, but no "Marcar como pronto" and no main mark', async () => {
  const strip = (/** @type {any} */ d) => {
    const x = clone(d);
    for (const k of ['state', 'can_mark_ready', 'blocked_by', 'notes', 'main']) delete x[k];
    delete x.record.anchor_on_main;
    delete x.record.anchor_behind;
    return x;
  };
  const b = await boot({ check: (p, item) => ({ kind: 'ok', ms: 1, doc: strip(CHECK(p.split('/').pop() + '-' + item)) }) });
  assert.equal(win.document.querySelectorAll('[data-mainmark]').length, 0);
  const h = await b.open('loja/205');
  assert.equal((h.match(/<li data-code="/g) || []).length, 23);
  assert.ok(!h.includes('data-mark-section'));
});

test('the backend registers orq_item_check in the manifest, the capability and its permission, and the app only asks for it when the status has ready', async () => {
  const read = (/** @type {string} */ f) => readFileSync(ROOT + '/src-tauri/' + f, 'utf8');
  assert.ok(read('build.rs').includes('"orq_item_check"'));
  assert.ok(JSON.parse(read('capabilities/default.json')).permissions.includes('allow-orq-item-check'));
  assert.ok(read('permissions/autogenerated/orq_item_check.toml').includes('commands.allow = ["orq_item_check"]'));
  assert.ok(read('src/lib.rs').includes('orq_item_check,'));
  const b = await boot();
  assert.deepEqual([...new Set(b.calls.map(([c]) => c))].sort(), ['app_info', 'notices_config', 'orq_item_check', 'orq_item_new_probe', 'orq_read']); // the probe of item new: item 105
});
