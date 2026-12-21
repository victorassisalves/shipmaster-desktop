// @ts-check
// A new item file (shipmaster item 105), as the prototype validated it (its README, "2026-12-21,
// item 105"): "Novo item" on the Board and the Roadmap, a form for the project, the id and the
// slug with the exact command and the warning that it writes, and, once written, the item's panel
// with its item check. The status lists only the queue file, so the files the app wrote stay in a
// list "fora do queue.toml" while the window is open (Ctx.newFiles); the app never writes the
// queue file. Shown only when the installed shipmaster has `item new` (Ctx.newOk, a probe).
import { html } from '../html.js';
import { arr, obj, isItemId, isItemSlug, itemTitle } from '../contract.js';
import { cmd, quote, src } from '../ui.js';
import { outcomeCard } from './errors.js';
import { readySection } from './ready.js';

/** @typedef {import('../ui.js').Ctx} Ctx */
/** @typedef {import('../ui.js').I18n} I18n */
/** @typedef {import('../ui.js').NewFile} NewFile */
/** @typedef {import('../ui.js').NewItemForm} NewItemForm */

/** A project's path from the status, by name, or ''. @param {any} status @param {unknown} name */
export const pathOf = (status, name) => {
  const p = arr(obj(status).projects)
    .map(obj)
    .find((x) => x.name === name);
  return p && typeof p.path === 'string' ? p.path : '';
};
/** Whether the form can run: a project with a path, and an id and a slug shipmaster takes. @param {any} status @param {NewItemForm} n */
export const formReady = (status, n) => !!pathOf(status, n.project) && isItemId(n.id) && isItemSlug(n.slug);
/** The id and the slug as the command and the file name show them: `<id>` and `<slug>` until they are valid. @param {NewItemForm} n */
const shownId = (n) => (isItemId(n.id) ? n.id : '<id>');
/** @param {NewItemForm} n */
const shownSlug = (n) => (isItemSlug(n.slug) ? n.slug : '<slug>');
/** The command the form runs, as a person would type it. @param {Ctx} c @param {NewItemForm} n */
export const newItemCommand = (c, n) =>
  cmd(
    c,
    'orq item new ' +
      [pathOf(c.status, n.project) || '<project>', shownId(n), shownSlug(n)].map((a) => (/^<.+>$/.test(a) ? a : quote(a))).join(' ') +
      ' --json',
  );

/** "Novo item" (Board): for the project in scope, or chosen in the form. @param {Ctx} c @param {string} project */
export const newItemButton = (c, project) =>
  c.newOk
    ? html`<button class="btn sm" data-act="new-item" data-v="${project === 'all' ? '' : project}" data-key="new-item" title="${c.i.t('newitem.button_tip')}">
        ${c.i.t('newitem.button')}
      </button>`
    : '';

/** The files the app wrote that the status does not list yet: the key, and what item new said. @param {Ctx} c */
export function newFilesOut(c) {
  const listed = new Set(arr(c.status.entries).map((e) => obj(e).project + '/' + obj(e).item));
  return [...(c.newFiles || new Map())].filter(
    ([k, f]) => !listed.has(k) && pathOf(c.status, f.project) === f.path && (c.scope === 'all' || f.project === c.scope),
  );
}

/** "Escritos pelo Novo item, fora do queue.toml": each file opens its panel. @param {Ctx} c */
export function newFilesList(c) {
  const l = newFilesOut(c);
  if (!l.length) return '';
  const { i } = c;
  return html`<div class="card mt8" data-newfiles>
    <b class="small">${i.t('newitem.files', { n: l.length })}</b>
    ${l.map(
      ([k, f]) =>
        html`<div
          class="ri"
          data-act="detail"
          data-v="${k}"
          data-key="${'card ' + k}"
          data-anchor="${'card ' + k}"
          tabindex="0"
          role="button"
          aria-haspopup="dialog"
        >
          <span class="mono small nowrap">${f.project} ${f.item}</span><span class="ttl grow">- ${f.title}</span><span class="mono small muted">${f.file}</span>
        </div>`,
    )}
    <p class="small muted m0">${i.t('newitem.files_hint')}</p>
  </div>`;
}

/** The Roadmap's "Novo item" card: a button per project in scope, and the files written. @param {Ctx} c */
export function newItemCard(c) {
  const { i } = c;
  const ps = arr(c.status.projects)
    .map(obj)
    .filter((p) => typeof p.name === 'string' && (c.scope === 'all' || p.name === c.scope));
  return html`<div class="card mt12" data-newitem-card>
    <div class="row"><h3 class="grow m0">${i.t('newitem.card_title')} ${src(i, cmd(c, 'orq item new <project> <id> <slug> --json'))}</h3></div>
    <p class="small">${i.t('newitem.card_lead')}</p>
    <p class="small muted">${i.t('newitem.card_queue')}</p>
    ${newFilesList(c)}
    <div class="row">
      ${ps.map(
        (p) =>
          html`<button class="btn sm" data-act="new-item" data-v="${p.name}" data-key="${'new-item ' + p.name}">
            ${i.t('newitem.in_project', { project: p.name })}
          </button>`,
      )}
    </div>
  </div>`;
}

/**
 * The panel of a file the app wrote that the status does not list: what item new said, the list
 * it is in ("fora do queue.toml") and "Pronto para o RED" from its item check.
 * @param {Ctx} c @param {string} key
 */
export function newItemPanel(c, key) {
  const f = c.newFiles && c.newFiles.get(key);
  if (!f || pathOf(c.status, f.project) !== f.path || (c.scope !== 'all' && f.project !== c.scope)) return '';
  const { i } = c;
  const row = (/** @type {string} */ label, /** @type {unknown} */ value) =>
    html`<div class="drow">
      <dt>${i.t(label)}</dt>
      <dd>${value}</dd>
    </div>`;
  return html`<aside
    class="drawer"
    data-anchor-root
    role="dialog"
    aria-modal="false"
    aria-labelledby="drawer-title"
    data-detail="${key}"
    data-newfile
    data-key="detail-drawer"
  >
    <div class="row">
      <h2 id="drawer-title" class="grow"><span class="mono">${f.project} ${f.item}</span> - <span data-title>${f.title}</span></h2>
      <button class="btn sm" data-act="detail-close" data-key="detail-close" aria-label="${i.t('detail.close')}">${i.t('detail.close')}</button>
    </div>
    <dl class="dlist">
      ${row('detail.title', f.title)}
      ${row('ready.file', html`<span class="mono break">${f.file}</span> <span class="muted small">${i.t('newitem.no_commit')}</span>`)}
      ${row(
        'newitem.list',
        html`<span class="warn-text">${i.t('newitem.outside')}</span>
          <div class="small muted">${i.t('newitem.outside_hint')}</div>`,
      )}
      ${f.text ? row('board.orq_text', html`<span class="mono small" lang="en">${f.text}</span>`) : ''}
    </dl>
    ${readySection(c, { project: f.project, item: f.item, state: 'waits' })}
  </aside>`;
}

/** The label of each code item new answers with; another shows as "O shipmaster recusou". @type {Record<string, string>} */
const CODE_LABEL = {
  usage: 'newitem.code.usage',
  item_in_agent_session: 'newitem.code.item_in_agent_session',
  project_not_found: 'newitem.code.project_not_found',
  item_id_taken: 'newitem.code.item_id_taken',
  item_write_failed: 'newitem.code.item_write_failed',
};

/** Outcomes after which the file may be there: shipmaster ran and its reply was not read in full. */
const MAY_HAVE_WRITTEN = ['uncertain', 'timeout', 'failed', 'bad_json', 'too_large', 'output_held', 'wait_failed'];

/** The form's messages (what is not valid, and a refusal), the part read aloud. @param {Ctx} c @param {NewItemForm} n */
export function formMsgs(c, n) {
  const { i } = c;
  const idBad = n.id !== '' && !isItemId(n.id);
  const slugBad = n.slug !== '' && !isItemSlug(n.slug);
  const o = /** @type {Record<string, any>} */ (obj(/** @type {any} */ (n.out)));
  const r = (o.kind === 'refused' || o.kind === 'usage') && o.refusal ? obj(o.refusal) : null;
  const code = r ? String(r.code) : '';
  const key = r && Object.hasOwn(CODE_LABEL, code) ? CODE_LABEL[code] : 'newitem.refused';
  const label = i.t(key);
  const files = r ? String(obj(r.args).files || '') : '';
  return html`${idBad ? html`<p class="small warn-text" data-ni-bad="id">${i.t('newitem.id_bad')}</p>` : ''}${
    slugBad ? html`<p class="small warn-text" data-ni-bad="slug">${i.t('newitem.slug_bad')}</p>` : ''
  }${
    r
      ? html`<div class="card mt8" data-ni-refusal="${code}">
          <b class="warn-text">${label}</b>
          ${code === 'item_id_taken' && files ? html`<p class="small m0">${i.t(files.includes(', ') ? 'newitem.taken_many' : 'newitem.taken_one', { files })}</p>` : ''}
          <pre class="mono small" lang="en" data-key="ni-refusal" tabindex="-1">${String(o.text || r.what || '')}</pre>
        </div>`
      : n.out
        ? html`<div class="mt8" data-ni-outcome tabindex="-1">
            ${o.kind === 'ok' ? html`<p class="small warn-text" data-ni-maybe>${i.t('newitem.bad_doc')}</p>` : ''}${
              MAY_HAVE_WRITTEN.includes(String(o.kind)) ? html`<p class="small warn-text" data-ni-maybe>${i.t('newitem.maybe_written')}</p>` : ''
            }${o.kind === 'ok' ? '' : outcomeCard(i, newItemCommand(c, n), n.out)}
          </div>`
        : ''
  }`;
}

/** The title that will come out, the exact command and the warning that it writes. @param {Ctx} c @param {NewItemForm} n */
export function formInfo(c, n) {
  const { i } = c;
  const file = 'docs/items/item-' + shownId(n) + '-' + shownSlug(n) + '.md';
  return html`${
      isItemSlug(n.slug)
        ? html`<p class="small" data-ni-title>
            ${i.t('newitem.title_line')} <b>${itemTitle(n.slug)}</b> <span class="muted">${i.t('newitem.title_hint')}</span>
          </p>`
        : ''
    }
    <p class="small m0">${i.t('newitem.will_run')}</p>
    <pre class="mono small" data-ni-cmd>${newItemCommand(c, n)}</pre>
    <div class="attention small" data-ni-confirm><b>${i.t('newitem.warn_title')}</b> ${i.t('newitem.warn', { file })}</div>`;
}

/** The whole form, drawn once when it opens; app.js rewrites its live parts as the person types. @param {Ctx} c @param {NewItemForm} n */
export function newItemForm(c, n) {
  const { i } = c;
  const ps = arr(c.status.projects)
    .map(obj)
    .filter((p) => typeof p.name === 'string' && typeof p.path === 'string');
  return html`<div class="nibox" role="dialog" aria-modal="true" aria-labelledby="ni-title">
    <div class="row">
      <h2 id="ni-title" class="grow m0">${i.t('newitem.card_title')}</h2>
      <button class="btn sm" data-act="new-item-close" ${n.busy ? 'disabled' : ''} aria-label="${i.t('newitem.close')}">✕</button>
    </div>
    <p class="small muted">${src(i, cmd(c, 'orq item new <project> <id> <slug> --json'))} ${i.t('newitem.form_lead')}</p>
    <label class="field"
      ><span>${i.t('newitem.project')}</span
      ><select id="ni-project">
        ${n.project ? '' : html`<option value="" selected>${i.t('newitem.choose')}</option>`}${ps.map(
          (p) => html`<option value="${p.name}" ${p.name === n.project ? 'selected' : ''}>${p.name} · ${p.path}</option>`,
        )}
      </select></label
    >
    <label class="field"
      ><span>${i.t('newitem.id')}</span
      ><input type="text" id="ni-id" value="${n.id}" autocomplete="off" spellcheck="false" placeholder="${i.t('newitem.id_ph')}" aria-describedby="ni-live"
    /></label>
    <label class="field"
      ><span>${i.t('newitem.slug')}</span
      ><input
        type="text"
        id="ni-slug"
        value="${n.slug}"
        autocomplete="off"
        spellcheck="false"
        placeholder="${i.t('newitem.slug_ph')}"
        aria-describedby="ni-live"
    /></label>
    <div id="ni-live" aria-live="polite">${formMsgs(c, n)}</div>
    <div id="ni-info">${formInfo(c, n)}</div>
    <div class="row mt12">
      <span class="grow"></span><button class="btn" data-act="new-item-close" ${n.busy ? 'disabled' : ''}>${i.t('newitem.cancel')}</button
      ><button class="btn primary" id="ni-run" data-act="new-item-run" ${formReady(c.status, n) && !n.busy ? '' : 'disabled'}>
        ${i.t(n.busy ? 'newitem.running' : 'newitem.run')}
      </button>
    </div>
  </div>`;
}
