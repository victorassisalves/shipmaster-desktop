// @ts-check
// What the backend returns when there is no document: a refusal (exit 1), a usage error, a
// failure, a deadline, a missing orq, a bad document, a busy slot. A refusal comes from orq's
// orq-error document (orq item 082: a code and its args) or from its three lines on stderr
// (no code: read as `refused`); both show the same what, why and next.
import { html } from '../html.js';
import { arr, obj, refusalCode, isSelf } from '../contract.js';

/** orq's whole text (lines past the three parts included), folded. @param {import('../i18n.js').I18n} i @param {string} text */
const whole = (i, text, /** @type {string} */ what) =>
  html`<details class="mt6" data-key="${'refusal-text ' + what}">
    <summary class="small">${i.t('refusal.full_text')}</summary>
    <pre class="small pre" lang="en">${text}</pre>
  </details>`;

/** The rows of orq's own three parts. @param {import('../i18n.js').I18n} i @param {Refusal} r */
const parts = (i, r) =>
  html`<table class="small mt6">
    <tbody>
      <tr>
        <th scope="row" class="mono">${i.t('refusal.what')}</th>
        <td class="mono" lang="en" data-what>${r.what}</td>
      </tr>
      ${
        r.why
          ? html`<tr>
              <th scope="row" class="mono">${i.t('refusal.why')}</th>
              <td class="mono" lang="en" data-why>${r.why}</td>
            </tr>`
          : ''
      }${
        r.next
          ? html`<tr>
              <th scope="row" class="mono">${i.t('refusal.next')}</th>
              <td class="mono" lang="en" data-next>${r.next}</td>
            </tr>`
          : ''
      }
    </tbody>
  </table>`;

/**
 * The title of a refusal: the code's sentence with its args when orq gave a code the app
 * knows and the args it cites are there; else the generic one.
 * @param {import('../i18n.js').I18n} i @param {Refusal} r
 */
function refusalTitle(i, r) {
  const code = refusalCode(r.code);
  const args = obj(r.args);
  const key = 'refusal_code.' + code;
  const needs = REFUSAL_ARGS[/** @type {keyof typeof REFUSAL_ARGS} */ (code)] || [];
  // A choice is a code orq names (retry, hold): said in the person's language, as on the board.
  const shown = (/** @type {string} */ k) => (k === 'choice' ? i.label('choice', args[k]) : args[k]);
  if (code !== 'refused' && needs.every((k) => typeof args[k] === 'string')) return i.t(key, Object.fromEntries(needs.map((k) => [k, shown(k)])));
  return i.label('outcome', 'refused');
}

/** The args each code's sentence cites (the 082 table's last column, as far as the sentence uses them). */
/** Every code of CODES.refusal_code has an entry (tsc checks it), so a new code cannot be missed. */
/** @type {Record<import('../../../types/shapes.js').Code<'refusal_code'>, string[]>} */
const REFUSAL_ARGS = {
  argument_not_utf8: ['argument'],
  queue_file_missing: ['file'],
  queue_file_unreadable: ['file'],
  queue_file_invalid: ['file'],
  queue_file_inside_project: ['file'],
  git_missing: [],
  git_failed: [],
  journal_unreadable: [],
  journal_missing: [],
  report_item_unknown: ['item'],
  answer_in_agent_session: [],
  answers_unusable: [],
  answer_id_unknown: ['id'],
  answer_choice_not_taken: ['id', 'choice'],
  answer_note_invalid: [],
  answer_note_not_taken: ['id', 'choice'],
  answer_checkout_dirty: ['path'],
  answer_note_missing: ['id', 'choice'],
  answer_not_offered: ['id', 'choice'],
  command_deadline: [],
  watch_project_unknown: ['project', 'file'],
  events_unreadable: ['project', 'item'],
  project_not_found: ['path'],
  item_file_missing: ['path', 'item'],
  item_file_ambiguous: ['path', 'item', 'files'],
  item_in_agent_session: [],
  item_id_taken: ['path', 'item', 'files'],
  item_write_failed: ['path', 'file'],
  usage: [],
  // The generic code: its title is the generic one (refusalTitle).
  refused: [],
};

/** The app's own reasons for answer_not_offered (commands.rs NotOffered), in the catalog. */
const APP_REASON = {
  no_pending: 'answer_reason.no_pending',
  other_queue: 'answer_reason.other_queue',
  unknown_id: 'answer_reason.unknown_id',
  not_listed: 'answer_reason.not_listed',
  no_note: 'answer_reason.no_note',
};

/** `by` of a refusal the app makes itself (commands.rs APP): no "passed on by orq" note. */
const APP = 'orq-desktop';

/** @typedef {import('../../../types/shapes.js').Outcome} Outcome */
/** @typedef {import('../../../types/shapes.js').Refusal} Refusal */

/**
 * The keys of each outcome kind, as types/shapes.d.ts has them: tests/outcomes.test.js checks
 * them against fixtures/outcomes.json, which the Rust side writes from its own `Outcome`.
 * @type {Record<Outcome['kind'], string[]>}
 */
export const OUTCOME_KEYS = {
  ok: ['doc', 'ms'],
  refused: ['refusal', 'text'],
  usage: ['refusal', 'text'],
  failed: ['exit', 'stderr'],
  timeout: ['after_ms'],
  not_found: ['detail'],
  spawn_failed: ['detail'],
  wait_failed: ['detail'],
  bad_json: ['detail'],
  too_large: ['limit_bytes'],
  output_held: ['exit', 'stuck', 'after_ms'],
  busy: [],
  invalid_request: ['detail'],
  uncertain: ['reason', 'detail'],
};

/** The line under the title that only some kinds have. @param {import('../i18n.js').I18n} i @param {Outcome} out */
function extra(i, out) {
  switch (out.kind) {
    case 'not_found':
    case 'spawn_failed':
    case 'wait_failed':
    case 'bad_json':
    case 'invalid_request':
      return html`<p class="small mono mt6">${out.detail}</p>`;
    case 'timeout':
      return html`<p class="small mt6">${i.t('outcome.timeout_after', { d: i.dur(out.after_ms) })}</p>`;
    case 'output_held':
      return html`<p class="small mt6">${i.t('outcome.output_held_detail', { pipes: i.list(arr(out.stuck)) })}</p>`;
    case 'too_large':
      return html`<p class="small mt6">${i.t('outcome.too_large_limit', { mb: i.num(Math.round((out.limit_bytes || 0) / 1048576)) })}</p>`;
    case 'failed':
      return html`${out.stderr ? html`<pre class="small pre" lang="en">${out.stderr}</pre>` : ''}
        <p class="small mt6">${out.exit == null ? i.t('outcome.by_signal') : i.t('outcome.exit', { code: out.exit })}</p>`;
    case 'uncertain':
      return html`<p class="small mt6" data-uncertain-reason="${String(out.reason)}">
          ${i.t('outcome.uncertain_detail', { reason: uncertainReason(i, out.reason) })}
        </p>
        <p class="small mono mt4" lang="en">${out.detail}</p>`;
    default:
      return '';
  }
}

/** A refusal or usage error: orq's parts (or its text), the hint, who refused, the whole text. @param {import('../i18n.js').I18n} i @param {Refusal | null} r @param {string} text @param {string} what the call, which keys the card's folded text */
function refusalBody(i, r, text, what) {
  if (!r) return text ? html`<pre class="small pre" lang="en">${text}</pre>` : '';
  const code = refusalCode(r.code);
  const hint = i.has('refusal_hint.' + code) ? html`<p class="small mt6" data-hint>${i.t('refusal_hint.' + code)}</p>` : '';
  const by = r.by && !isSelf(r.by) && r.by !== APP ? html`<p class="small muted mt4" data-by>${i.t('refusal.by', { by: r.by })}</p>` : '';
  // The app's own refusal: its reason in the person's language, not the English parts.
  if (r.by === APP) {
    const reason = r.args && typeof r.args.reason === 'string' && i.has('answer_reason.' + r.args.reason) ? r.args.reason : '';
    const why =
      code === 'answer_in_agent_session' ? i.t('answer_reason.in_session') : reason ? i.t(APP_REASON[/** @type {keyof typeof APP_REASON} */ (reason)]) : '';
    return html`${why ? html`<p class="small mt6" data-app-reason="${reason || 'in_session'}">${why}</p>` : ''}${hint}`;
  }
  return html`${by}${parts(i, r)}${hint}${text ? whole(i, text, what) : ''}`;
}

/** Why an answer's result is uncertain, by the backend's reason (commands.rs, orq.rs). */
const UNCERTAIN_REASON = {
  mismatch: 'uncertain_reason.mismatch',
  timeout: 'uncertain_reason.timeout',
  failed: 'uncertain_reason.failed',
  bad_json: 'uncertain_reason.bad_json',
  too_large: 'uncertain_reason.too_large',
  output_held: 'uncertain_reason.output_held',
  wait_failed: 'uncertain_reason.wait_failed',
  refused_without_document: 'uncertain_reason.refused_without_document',
  join_failed: 'uncertain_reason.join_failed',
  ipc_failed: 'uncertain_reason.ipc_failed',
};
/** Every reason the backend sends, for the tests. */
export const UNCERTAIN_REASONS = Object.keys(UNCERTAIN_REASON);
/** @param {import('../i18n.js').I18n} i @param {unknown} r */
const uncertainReason = (i, r) => {
  const k = typeof r === 'string' && Object.hasOwn(UNCERTAIN_REASON, r) ? UNCERTAIN_REASON[/** @type {keyof typeof UNCERTAIN_REASON} */ (r)] : null;
  return k ? i.t(k) : i.t('uncertain_reason.other', { code: String(r) });
};

/**
 * The card for a call that gave no document. The backend's value is checked for a `kind`; the
 * rest is read as types/shapes.d.ts's `Outcome` (fixtures/outcomes.json ties it to the Rust side).
 * @param {import('../i18n.js').I18n} i @param {string} what @param {unknown} outcome
 */
export function outcomeCard(i, what, outcome) {
  const raw = obj(/** @type {Record<string, unknown>} */ (outcome));
  const out = /** @type {Outcome} */ (typeof raw.kind === 'string' ? raw : { kind: 'bad_json', detail: String(outcome) });
  const withRefusal = out.kind === 'refused' || out.kind === 'usage' ? out : null;
  const r = withRefusal && withRefusal.refusal ? /** @type {Refusal} */ ({ ...withRefusal.refusal, args: withRefusal.refusal.args || {} }) : null;
  const code = r ? refusalCode(r.code) : '';
  const title = r ? refusalTitle(i, r) : i.label('outcome', out.kind);
  return html`<div class="card refusal" data-kind="${out.kind}" data-code="${code}">
    <div class="row"><b class="grow">${title}</b><span class="mono small">${what}</span></div>
    ${withRefusal ? refusalBody(i, r, withRefusal.text || '', what) : extra(i, out)}
  </div>`;
}

/** A screen that threw: the error in a card, never a blank screen. */
export const screenError = (/** @type {import('../i18n.js').I18n} */ i, /** @type {unknown} */ err) =>
  html`<div class="card refusal" data-kind="screen_error">
    <b>${i.t('err.screen')}</b>
    <pre class="small pre">${err instanceof Error ? err.stack || err.message : String(err)}</pre>
  </div>`;
