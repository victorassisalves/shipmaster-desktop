// @ts-check
// Needs you: what waits for a person, from orq pending, in groups by who acts. A card says in
// plain words what happened and what to do; orq's own text, the command, the evidence and the
// item's notes are in its Details. And the app's first write: answering an entry with the choices its
// `answers` lists (orq answer --json, orq item 082). A click asks for confirmation in the app,
// showing the exact command; the backend checks the answer against the last pending again.
import { html } from '../html.js';
import {
  arr,
  obj,
  actionCode,
  changeLost,
  changeReopen,
  changeUnread,
  offeredAnswers,
  ownNext,
  prClosed,
  prMerged,
  prNewHead,
  noTreeStop,
  safeNext,
  refusalHead,
  safeUrl,
  secondPr,
  takesVerdict,
  unreadRefused,
  EVIDENCE_KEYS,
} from '../contract.js';
import { src, cmd, binOf, itemOf, titleOf, nameOf, quote, inScope, heading, off } from '../ui.js';
import { detailKey, detailPanel } from './detail.js';
import { outcomeCard } from './errors.js';
import { pendingPasses } from '../filters.js';
import { activeIn, emptyState } from './fbar.js';
import { fixStuck, knowsMessages, stoppedChange, takesChange, takesNote } from '../notes.js';
import {
  asked,
  noteAfter,
  noteBox,
  noteButton,
  cutSection,
  cutShown,
  justSent,
  lostNote,
  missedSection,
  openOn,
  sentCount,
  sentSection,
  whoOf,
} from './note.js';

/** @typedef {import('../ui.js').Ctx} Ctx */

/** @typedef {Partial<import('../docs.js').PendingEntry>} Pe */

/** The screen's groups, by who acts (Victor, 2026-12-16): each a title and a tip in the catalog. */
const WHO = /** @type {const} */ (['you', 'agent', 'delivered']);
const WHO_TEXT = /** @type {const} */ ({
  you: ['inbox.who_you', 'inbox.who_you_tip'],
  agent: ['inbox.who_agent', 'inbox.who_agent_tip'],
  delivered: ['inbox.who_delivered', 'inbox.who_delivered_tip'],
});
export { whoOf };

/** orq's `next` on a merged item checked out with no worktree of its own (item 138's frozen text). */
const STILL = /\bstill checked out\b/;
/** The folder a merged item is still checked out in; `close` refuses until it is gone. */
const checkoutOf = (/** @type {Pe} */ pe) => obj(pe.evidence).worktree || null;

/**
 * The command that records a delivery: orq's own when the action is `close`; else (a held entry
 * keeps its run command, and an agent's request names both) built as orq item 138 writes it.
 * @param {Ctx} c @param {Pe} pe
 */
function closeCommand(c, pe) {
  const own = obj(pe.command);
  if (pe.action === 'close' && own.text) return String(own.text);
  const program = arr(own.argv)[0] || binOf(c);
  return [program, 'close', c.pending.file, pe.project, pe.item].map((x) => quote(String(x))).join(' ') + ' --from-report';
}

/** What happened and what to do, in plain words. @param {Ctx} c @param {Pe} pe @returns {[string, string]} */
function plainOf(c, pe) {
  const { i } = c;
  const project = String(pe.project);
  // Before `merged`: a PR merged without the change is not a delivery to record as it is (orq item 147).
  if (changeLost(pe)) {
    const head = refusalHead(pe);
    if (changeReopen(pe)) return [i.t('plain.change_closed'), i.t('plain.change_closed_do')];
    if (pe.merged && / is closed at /.test(head)) return [i.t('plain.change_left'), i.t('plain.change_left_closed_do')];
    return / is merged at .*does not hold the change/.test(head)
      ? [i.t('plain.change_left'), i.t('plain.change_left_do')]
      : [i.t('plain.change_moved'), i.t('plain.change_moved_do')];
  }
  // 2026-12-20 (the real window with shipmaster 0.51.0): stops told by the refusal's exact text.
  const sp = secondPr(pe);
  if (sp) return [i.t('plain.second_pr', sp), i.t('plain.second_pr_do', sp)];
  const pc = prClosed(pe);
  if (pc)
    return [
      i.t(pc.again ? 'plain.pr_closed_again' : 'plain.pr_closed', { pr: pc.n }),
      [
        i.t(changeUnread(pe) ? 'plain.pr_closed_do_change' : 'plain.pr_closed_do', { pr: pc.n }),
        i.t('plain.pr_closed_stops'),
        i.t(pc.again ? (safeNext(pe) ? 'plain.pr_closed_next_safe' : 'plain.pr_closed_next') : 'plain.pr_closed_first'),
      ].join(' '),
    ];
  const nh = prNewHead(pe);
  if (nh)
    return [
      i.t('plain.pr_new_head', { pr: nh.n }),
      i.t(nh.again && safeNext(pe) ? 'plain.pr_new_head_do_safe' : 'plain.pr_new_head_do', { commit: nh.x.slice(0, 12) }),
    ];
  // shipmaster item 157: the PR merged at another commit; a retry refuses again.
  const pm = prMerged(pe);
  if (pm) return [i.t('plain.pr_merged', { pr: pm.n }), i.t(safeNext(pe) ? 'plain.pr_merged_do_safe' : 'plain.pr_merged_do', { pr: pm.n })];
  // shipmaster item 158: the worktree was removed with the PR open; the command makes it again.
  if (noTreeStop(pe))
    return [
      i.t('plain.no_tree'),
      (changeUnread(pe) ? i.t('plain.change_unread_do') + ' ' : '') + i.t(changeUnread(pe) ? 'plain.no_tree_do_change' : 'plain.no_tree_do'),
    ];
  if (changeUnread(pe))
    return [
      i.t('plain.change_unread'),
      i.t('plain.change_unread_do') + ' ' + i.t(unreadRefused(pe) ? 'plain.change_unread_refusal' : 'plain.change_unread_retry'),
    ];
  if (pe.merged) {
    const pr = pe.merged.pr;
    const todo = checkoutOf(pe) ? 'plain.merged_folder_do' : STILL.test(String(pe.next)) ? 'plain.merged_checkout_do' : 'plain.merged_do';
    return [pr ? i.t('plain.merged_pr', { pr }) : i.t('plain.merged'), i.t(todo)];
  }
  // orq item 141: a wrong test comes with a command only once a person had it repaired.
  if (pe.action === 'judge_test' && obj(pe.command).text) return [i.t('plain.repaired'), i.t('plain.repaired_do')];
  const refused = arr(pe.refusal).length > 0;
  if (takesVerdict(pe))
    return pe.action === 'judge_test'
      ? [i.t('plain.judge_test'), i.t('plain.verdict_do')]
      : [i.t('plain.verdict_again'), i.t(refused ? 'plain.verdict_again_see' : 'plain.verdict_again_do')];
  if (pe.action === 'judge_test' && knowsMessages(c.status)) return [i.t('plain.judge_hand'), i.t('plain.judge_hand_do')];
  if (stoppedChange(c.reports, pe)) return [i.t('plain.change_stopped'), i.t('plain.change_stopped_do')];
  const stuck = fixStuck(c.status, c.reports, pe);
  if (stuck) return [i.t(stuck === 'cap' ? 'plain.cap' : 'plain.stuck'), i.t(refused ? 'plain.stuck_refusal' : 'plain.stuck_log')];
  const n = obj(pe.pr).number;
  const see = arr(pe.refusal).length ? 'plain.see_refusal' : obj(pe.evidence).log ? 'plain.see_log' : 'plain.see_cause';
  const step = (/** @type {string} */ key) => (pe.phase ? i.t(key + '_phase', { phase: i.label('phase', pe.phase) }) : i.t(key));
  switch (pe.action) {
    case 'merge':
      return [
        n ? i.t('plain.merge_pr', { pr: n }) : i.t('plain.merge'),
        i.t('plain.merge_do') + (takesChange(pe) ? ' ' + i.t('plain.merge_ask') : !pe.merged && knowsMessages(c.status) ? ' ' + i.t('plain.merge_no_ask') : ''),
      ];
    case 'judge_test':
    case 'pull':
    case 'fix_base':
    case 'fix_project':
    case 'clean_branch':
    case 'switch_back':
      return [i.t('plain.' + pe.action, { project }), i.t('plain.' + pe.action + '_do')];
    case 'pr_stage':
      return [i.t('plain.pr_stage'), i.t(see)];
  }
  if (pe.reason === 'refused') return [step('plain.refused'), i.t(see)];
  if (pe.reason === 'failed') return [step('plain.failed'), i.t(see)];
  if (pe.reason === 'two_interrupts') return [step('plain.two_interrupts'), i.t('plain.two_interrupts_do')];
  if (pe.reason === 'no_rows') return [i.t('plain.no_rows'), i.t('plain.no_rows_do')];
  return [i.label('reason', pe.reason), i.t('plain.other_do')];
}

/**
 * The request a person hands to an agent. It names `close` too: an orq before item 138 cannot say
 * that the PR is merged, and its run command can start a paid session on merged work.
 * `request`: what the person had written as a note, when they copy instead of sending.
 * @param {Ctx} c @param {Pe} pe @param {string} [request]
 */
export function askAgent(c, pe, request = '') {
  const { i } = c;
  const ev = obj(pe.evidence);
  const refusal = arr(pe.refusal).filter((l) => typeof l === 'string');
  const run = obj(pe.command).text;
  return [
    i.t('ask.stopped', { item: nameOf(c, pe) }),
    i.t('ask.why', { why: pe.why }),
    ...(refusal.length ? [i.t('ask.refusal'), ...refusal] : []),
    ...(ev.item_file ? [i.t('ask.file', { path: ev.item_file })] : []),
    ...(ev.log ? [i.t('ask.log', { path: ev.log })] : []),
    ...(request ? [i.t('ask.request'), request] : []),
    i.t('ask.do'),
    ...(run ? [i.t('ask.resume'), run, i.t('ask.merged'), closeCommand(c, pe)] : []),
  ].join('\n');
}

/**
 * The PR a card shows: the entry's; else the one an earlier pending read showed for the item with
 * that number; else the number alone. @param {Ctx} c @param {Pe} pe @param {number} n
 */
function prKnown(c, pe, n) {
  const own = obj(pe.pr);
  if (own.number === n) return { number: n, url: safeUrl(own.url) };
  const seen = c.prSeen && c.prSeen.get(pe.project + '/' + pe.item);
  return seen && seen.number === n ? seen : { number: n, url: null };
}

/** Details: the PR (the new one and the old one, on a second PR). @param {Ctx} c @param {Pe} pe */
function prRows(c, pe) {
  const { i } = c;
  const row = (/** @type {unknown} */ n, /** @type {unknown} */ url, /** @type {string} */ note) =>
    html`<div class="mt4" data-pr="${n}">
      <b>${i.t('inbox.pr', { pr: n })}</b>${url ? html` <span class="mono muted">${url}</span>` : ''}${
        note ? html` <span class="muted" data-pr-note>${i.t('ui.paren_tight', { x: i.t(note) })}</span>` : ''
      }
    </div>`;
  const sp = secondPr(pe);
  if (sp) {
    const old = obj(pe.pr).number === sp.from ? obj(pe.pr).url : null;
    return html`${row(sp.to, sp.url, 'inbox.pr_new')}${row(sp.from, old, 'inbox.pr_old')}`;
  }
  if (pe.pr) return row(obj(pe.pr).number, obj(pe.pr).url, '');
  const pc = prClosed(pe) || prNewHead(pe) || prMerged(pe);
  if (!pc) return '';
  const k = prKnown(c, pe, pc.n);
  const url = k.url || ('url' in pc ? pc.url : null);
  return row(pc.n, url, url ? 'inbox.pr_seen' : 'inbox.pr_from_refusal');
}

/** On the card: the link of the PR the person acts on (the new one, the one to reopen, the one with the commit). @param {Ctx} c @param {Pe} pe */
function prLink(c, pe) {
  const { i } = c;
  const sp = secondPr(pe);
  const pc = !sp && prClosed(pe);
  const nh = !sp && !pc && (prNewHead(pe) || prMerged(pe));
  const [n, url, label] = sp
    ? [sp.to, sp.url, 'inbox.copy_pr']
    : pc
      ? [pc.n, prKnown(c, pe, pc.n).url || pc.url, 'inbox.copy_pr_reopen']
      : nh
        ? [nh.n, prKnown(c, pe, nh.n).url, 'inbox.copy_pr']
        : [0, null, ''];
  return url
    ? html`<div class="row mt6" data-prlink="${n}">
        <button class="btn sm" data-act="copy" data-v="${url}" data-key="prlink-${pe.id}">${i.t(label, { pr: n })}</button>
      </div>`
    : '';
}

/** Details: the next step. Where the refusal's Next is the step, the general `next` comes below it, marked. @param {Ctx} c @param {Pe} pe @param {unknown} next */
function nextRows(c, pe, next) {
  const { i } = c;
  const own = ownNext(pe);
  if (!own) return next ? html`<div class="mt4" data-next><b>${i.t('inbox.next')}</b> <span class="mono" lang="en">${next}</span></div>` : '';
  const sp = secondPr(pe);
  return html`<div class="mt4" data-next="refusal">
      <b>${i.t(sp ? 'inbox.next_by_hand' : 'inbox.next_refusal')}</b> <span class="mono" lang="en">${own}</span>
    </div>
    <div class="mt4 muted" data-next="general">
      <b>${i.t('inbox.next_general')}</b>
      ${i.t('ui.paren_tight', {
        x: sp ? i.t('inbox.next_general_second', { pr: sp.from }) : prClosed(pe) ? i.t('inbox.next_general_reopen') : i.t('inbox.next_general_cap'),
      })}:
      <span class="mono" lang="en">${pe.next}</span>
    </div>`;
}

/** @param {Ctx} c @param {Pe} pe */
function card(c, pe) {
  const { i } = c;
  const action = actionCode(pe.action);
  const who = whoOf(pe);
  const [what, todo] = plainOf(c, pe);
  const ev = obj(pe.evidence);
  const title = pe.item == null ? '' : titleOf(itemOf(c.status, pe.project, pe.item));
  const evidence = EVIDENCE_KEYS.filter((k) => typeof ev[/** @type {keyof typeof ev} */ (k)] === 'string' && ev[/** @type {keyof typeof ev} */ (k)]);
  const refusal = arr(pe.refusal).filter((l) => typeof l === 'string');
  const decisions = arr(pe.decisions).map(obj);
  const lost = changeLost(pe);
  // The whole refusal on the card when its Next is the step (orq items 147 and 151).
  const whole = lost || unreadRefused(pe);
  const verdict = takesVerdict(pe);
  // Never the run command on a merged entry: it can start a session on merged work. None where
  // the refusal alone says what to do.
  // shipmaster item 157: on a PR merged elsewhere the run command only refuses again; the refusal says the step.
  const command = lost || prMerged(pe) ? '' : pe.merged ? closeCommand(c, pe) : obj(pe.command).text;
  // A held merged entry keeps the `next` of its run command, which no longer applies. Since orq
  // item 151 the `next` of a change the PR did not take sends to the refusal: shown with it.
  const next = pe.merged && pe.action !== 'close' && !lost ? '' : pe.next;
  const copy = (/** @type {string} */ label, /** @type {unknown} */ text) =>
    html`<button class="btn sm" data-act="copy" data-v="${text}" data-key="${label}-${pe.id}">${i.t(label)}</button>`;
  const ans = obj(pe.answer);
  const answered = pe.answer
    ? html`<div class="small muted mt4">${i.t('inbox.answered', { choice: i.label('choice', ans.choice), at: i.time(ans.at) })}</div>`
    : '';
  const key = pe.project + '/' + pe.item; // detailKey of its status entry
  const inStatus = arr(obj(c.status).entries).some((e) => detailKey(obj(e)) === key);
  return html`<div
    class="card pend mb8"
    data-id="${pe.id}"
    data-who="${who}"
    data-action="${action}"
    data-key="entry-${pe.id}"
    data-anchor="${pe.item == null ? 'who ' + pe.project + ' ' + pe.id : 'who ' + pe.project + '/' + pe.item}"
    tabindex="-1"
  >
    <div><b class="mono">${nameOf(c, pe)}</b>${title ? html` - <b>${title}</b>` : ''}</div>
    <p class="mt4 mb0" data-what>${what}</p>
    <p class="small muted mt4 mb0" data-todo><b>${i.t('inbox.todo')}</b> ${todo}</p>
    ${prLink(c, pe)}
    ${
      verdict
        ? html`<div class="small mt6" data-judge>
              <b>${i.t('judge.test')}</b> ${pe.wrong_test ? html`<span class="mono break">${pe.wrong_test}</span>` : i.t('judge.test_unknown')}
            </div>
            ${
              ev.wrong_test_report
                ? html`<div class="small mt4">
                    <b>${i.t('judge.report')}</b>
                    <span class="mono break" data-report>${ev.wrong_test_report}</span> ${copy('judge.copy_report', ev.wrong_test_report)}
                  </div>`
                : ''
            }`
        : ''
    }
    ${pe.merged && checkoutOf(pe) ? html`<div class="small mt6" data-folder><b>${i.t('inbox.folder')}</b> <span class="mono break">${checkoutOf(pe)}</span></div>` : ''}
    ${
      whole
        ? html`<div class="small mt6" data-lost>
            <b>${i.t('inbox.refusal')}</b>
            <pre class="pre" lang="en">${refusal.join('\n')}</pre>
          </div>`
        : ''
    }
    ${refusal.length && !pe.merged && !whole ? html`<div class="small mt6"><b>${i.t('inbox.refusal')}</b> <span class="mono" lang="en">${refusal[0]}</span></div>` : ''}
    <div class="row mt6">
      ${noteButton(c, pe)}
      ${
        who === 'delivered'
          ? copy('inbox.copy_close', command)
          : who === 'agent'
            ? c.notes && takesNote(pe) && !(c.answer && c.answer.session)
              ? '' // the note's box has it, beside the send; inside an agent session no box opens
              : copy('inbox.copy_ask', askAgent(c, pe))
            : command && !verdict
              ? noTreeStop(pe)
                ? html`<button class="btn sm primary" data-act="copy" data-v="${command}" data-key="inbox.copy-${pe.id}" data-copy-main>
                    ${i.t('inbox.copy')}
                  </button>`
                : copy('inbox.copy', command)
              : ''
      }
      ${pe.item != null && inStatus ? html`<button class="btn sm" data-act="detail" data-v="${key}" data-key="open-${pe.id}">${i.t('inbox.open_item')}</button>` : ''}
    </div>
    ${noteAfter(c, pe)} ${openOn(c, pe) ? noteBox(c, pe) : answerControls(c, pe)} ${answered}
    <details class="small mt6" data-key="more-${pe.id}">
      <summary>${i.t('inbox.details')}</summary>
      <div class="row mt6">
        <span class="badge" title="${i.t('inbox.action_code', { code: pe.action })}">${i.label('action', action)}</span
        ><span class="badge">${i.label('reason', pe.reason)}</span>
      </div>
      <div class="mt6" title="${i.t('inbox.why_tip')}"><b>${i.t('inbox.why')}</b> <span class="mono" lang="en">${pe.why}</span></div>
      ${nextRows(c, pe, next)} ${prRows(c, pe)} ${refusal.length && !whole ? html`<pre class="pre mt6" lang="en" data-refusal>${refusal.join('\n')}</pre>` : ''}
      ${
        command
          ? html`<div class="row mt6"><code class="mono grow break" data-command>${command}</code>${who === 'agent' ? copy('inbox.copy', command) : ''}</div>`
          : action === 'merge' || lost || prMerged(pe)
            ? ''
            : html`<div class="muted mt4">${i.t('inbox.no_command')}</div>`
      }
      ${
        evidence.length || pe.wrong_test || arr(pe.branches).length
          ? html`<div class="muted mt6">
              ${i.t('inbox.evidence')}
              ${[
                ...evidence.map((k) => html`${i.t('evidence.' + k)} <span class="mono">${ev[/** @type {keyof typeof ev} */ (k)]}</span>`),
                ...(pe.wrong_test ? [html`${i.t('evidence.wrong_test')} <span class="mono">${pe.wrong_test}</span>`] : []),
                ...(arr(pe.branches).length ? [html`${i.t('evidence.branches')} <span class="mono">${i.list(arr(pe.branches).map(String))}</span>`] : []),
              ].map((x, n) => html`${n ? i.t('ui.dot_sep') : ''}${x}`)}
            </div>`
          : ''
      }
      ${
        decisions.length
          ? html`<div class="mt6">
              <b>${i.t('inbox.decisions')}</b> <span class="muted">${i.t('ui.paren_tight', { x: i.t('inbox.notes_tip') })}</span>
              <ul class="tight">
                ${decisions.map((d) => html`<li><b>${i.t('ui.paren_tight', { x: d.label })}</b> ${d.text}</li>`)}
              </ul>
            </div>`
          : ''
      }
      <div class="muted mono mt6">${pe.id}</div>
    </details>
  </div>`;
}

/** The button label of a choice; a message's choice has only its name. @param {string} ch */
export const answerLabel = (ch) => (ch === 'retry' ? 'inbox.answer_retry' : ch === 'hold' ? 'inbox.answer_hold' : 'choice.' + ch);

/**
 * The exact command the backend runs for an answer: on the queue file `orq pending` printed
 * (canonical, never `~`), as commands.rs builds it. @param {string} file @param {string} id @param {string} choice
 */
export const answerCommand = (file, id, choice) => 'orq answer ' + quote(file) + ' ' + quote(id) + ' ' + choice + ' --json';

/**
 * The entry's answer buttons, from its own `answers`; the confirmation (a dialog with the exact
 * command, Cancel first); "answering…" while the call runs; buttons off after an answer until
 * a good pending read; and the last answer that did not go through. An orq before 082 lists no
 * `answers`: disabled buttons.
 * @param {Ctx} c @param {Partial<import('../docs.js').PendingEntry>} pe
 */
function answerControls(c, pe) {
  const { i } = c;
  const st = c.answer;
  const id = String(pe.id);
  const offered = offeredAnswers(pe);
  if (offered === null)
    return html`<div class="row mt6">${off(i, 'inbox.answer_retry', 'inbox.answer_old_orq')}${off(i, 'inbox.answer_hold', 'inbox.answer_old_orq')}</div>`;
  // Inside an agent session the backend refuses every answer: the buttons are off, with why.
  if (st && st.session)
    return offered.length
      ? html`<div class="row mt6" data-answers data-in-session>
            ${offered.map((ch) => html`<button class="btn sm" disabled data-answer="${ch}" title="${i.t('answer_reason.in_session')}">${i.t(answerLabel(ch))}</button>`)}
          </div>
          <p class="small muted mt4">${i.t('answer_reason.in_session')}</p>`
      : '';
  const ask = st && st.ask && st.ask.id === id ? st.ask : null;
  const anyBusy = !!(st && st.ask && st.ask.phase === 'busy');
  const locked = !!(st && st.locked);
  const label = (/** @type {string} */ ch) => i.t(answerLabel(ch));
  // orq item 151: a retry is the way to push a change that may not be on the PR; on a second PR
  // it waits for the new one's merge, and on a reopened PR it waits again.
  const main = (/** @type {string} */ ch) => (ch === 'retry' && ((changeUnread(pe) && !unreadRefused(pe)) || secondPr(pe) || prClosed(pe)) ? 'primary' : '');
  const sp = secondPr(pe);
  const pc = prClosed(pe);
  const button = (/** @type {string} */ ch) =>
    ask && ask.phase === 'busy' && ask.choice === ch
      ? html`<button class="btn sm" disabled aria-busy="true" data-answer="${ch}" data-key="answer-${id}-${ch}" data-busy>${i.t('answer.busy')}</button>`
      : anyBusy || locked || (ask && ask.phase === 'confirm')
        ? html`<button class="btn sm" disabled data-answer="${ch}" data-key="answer-${id}-${ch}" title="${locked ? i.t('answer.locked') : ''}">
            ${label(ch)}
          </button>`
        : html`<button class="btn sm ${main(ch)}" data-act="answer" data-id="${id}" data-v="${ch}" data-answer="${ch}" data-key="answer-${id}-${ch}">
            ${label(ch)}
          </button>`;
  const file = typeof c.pending.file === 'string' ? c.pending.file : st ? st.queue : '';
  const titleId = 'confirm-' + id;
  const confirm =
    ask && ask.phase === 'confirm'
      ? html`<div
          class="card confirm mt6"
          data-confirm="${ask.choice}"
          role="dialog"
          aria-modal="false"
          aria-labelledby="${titleId}"
          aria-describedby="${titleId}-lead"
        >
          <h3 class="m0" id="${titleId}">${i.t('answer.confirm_title')}</h3>
          <p class="small m0" id="${titleId}-lead">${i.t('answer.confirm_lead', { choice: label(ask.choice) })}</p>
          <code class="mono small break" data-answer-command>${cmd(c, answerCommand(file, id, ask.choice))}</code>
          ${
            ask.choice === 'retry' && fixStuck(c.status, c.reports, pe)
              ? html`<p class="small mt4 mb0" data-warn><b>${i.t('note.attention')}</b> ${i.t('note.warn_plain')}</p>`
              : ''
          }
          ${ask.choice === 'retry' && sp ? html`<p class="small mt4 mb0" data-warn="second-pr">${i.t('answer.retry_second_pr', { pr: sp.to })}</p>` : ''}
          ${
            ask.choice === 'retry' && pc
              ? html`<p class="small mt4 mb0" data-warn="pr-closed">
                  <b>${i.t('answer.retry_pr_closed_before')}</b> ${i.t('answer.retry_pr_closed', { pr: pc.n })}
                </p>`
              : ''
          }
          <div class="row mt6">
            <button class="btn sm" data-act="answer-cancel" data-key="answer-cancel-${id}">${i.t('answer.cancel')}</button
            ><button class="btn sm primary" data-act="answer-confirm" data-id="${id}" data-v="${ask.choice}" data-key="answer-confirm-${id}">
              ${i.t('answer.confirm', { choice: label(ask.choice) })}
            </button>
          </div>
        </div>`
      : '';
  const last = st && st.last && !st.last.note && st.last.id === id ? lastAnswer(c, st.last, file) : '';
  const lockNote = locked && !last ? html`<p class="small muted mt4" data-locked>${i.t('answer.locked')}</p>` : '';
  // shipmaster item 158: the pending offers a retry, but the queue never starts an item without its folder.
  const why = noTreeStop(pe) && arr(pe.answers).includes('retry') ? html`<p class="small muted mt4" data-noretry>${i.t('inbox.no_retry_tree')}</p>` : '';
  return html`${offered.length ? html`<div class="row mt6" data-answers>${offered.map(button)}</div>` : ''}${why}${confirm}${last}${lockNote}`;
}

/** What the pending read after an answer found. */
const REREAD = { reading: 'answer.reread_reading', ok: 'answer.reread_ok', failed: 'answer.reread_failed' };

/**
 * The last answer that did not go through: orq's (or the app's) refusal, or an uncertain
 * result (orq may have written it); then what the pending read after it found.
 * @param {Ctx} c @param {NonNullable<import('../ui.js').AnswerState['last']>} last @param {string} file
 */
export function lastAnswer(c, last, file) {
  const { i } = c;
  const out = /** @type {{ kind?: unknown, refusal?: { code?: unknown } | null }} */ (obj(/** @type {Record<string, unknown>} */ (last.out)));
  const code = out.refusal && typeof out.refusal.code === 'string' ? out.refusal.code : '';
  const uncertain = out.kind === 'uncertain' ? html`<p class="small mt6" data-uncertain>${i.t('answer.uncertain')}</p>` : '';
  const reread = html`<p class="small mt6" data-reread="${last.reread}">${i.t(REREAD[last.reread])}</p>`;
  const tried = code === 'answers_unusable' && last.unusableTried ? html`<p class="small mt6" data-tried-again>${i.t('answer.tried_again')}</p>` : '';
  // No role="alert" here: a re-render replaces this node and would announce it again; the
  // app announces the result once, in the page's #announce region.
  return html`<div class="mt6" data-answer-result="${last.id}" data-key="answer-result-${last.id}" tabindex="-1">
    ${outcomeCard(i, cmd(c, answerCommand(file, last.id, last.choice)), last.out)}${uncertain}${tried}${reread}
    <div class="row mt6"><button class="btn sm" data-act="answer-dismiss" data-key="answer-dismiss-${last.id}">${i.t('answer.dismiss')}</button></div>
  </div>`;
}

/** @param {Ctx} c */
export function render(c) {
  const { i, pending: doc, scope } = c;
  // A merge with a change on its way waits for nobody yet: it is in "Respondidas" (orq item 147).
  const listed = arr(doc.entries).map(obj);
  const open = listed.filter((e) => !asked(c, e));
  const all = open.filter((e) => inScope(scope, e.project));
  // Only the search applies here.
  const fa = activeIn(c);
  const mine = (fa && c.filter ? all.filter((e) => pendingPasses(/** @type {import('../filters.js').Filter} */ (c.filter), c.status, e)) : all).filter(
    (e) => !justSent(c, e),
  );
  const sent = sentCount(c);
  // The merge an `orq run` waits for is never a held one (it takes no answer).
  const isHeld = (/** @type {Pe} */ e) => e.held === true && actionCode(e.action) !== 'merge';
  const held = mine.filter(isHeld);
  // "Looks already delivered" only when the document has the key (orq item 138): before, nobody knows.
  const groups = WHO.filter((w) => w !== 'delivered' || arr(doc.entries).some((e) => 'merged' in obj(e)));
  // With a project chosen or the search on, the numbers are the list's; under "all", orq's own.
  const count = scope === 'all' && !fa && typeof doc.count === 'number' ? doc.count - (listed.length - open.length) : mine.length;
  const heldN = scope === 'all' && !fa && typeof doc.held === 'number' ? doc.held : held.length;
  // A section the search emptied says so, never "nothing here" (something is).
  const section = (/** @type {typeof WHO[number]} */ who) => {
    const of = (/** @type {Pe[]} */ l) => l.filter((e) => !isHeld(e) && whoOf(e) === who);
    const list = of(mine);
    const hidden = fa && of(all).length > 0;
    return html`<section data-group="${who}">
      <h2>${i.t(WHO_TEXT[who][0], { n: list.length })}</h2>
      <p class="small muted">${i.t(WHO_TEXT[who][1])}</p>
      ${list.length ? list.map((e) => card(c, e)) : html`<p class="muted" ${hidden ? 'data-filtered' : ''}>${i.t(hidden ? 'filter.section_none' : 'inbox.none')}</p>`}
    </section>`;
  };
  // The last answer's refusal for an id pending no longer lists (answer_id_unknown): on top.
  const st = c.answer;
  const gone =
    st && st.last && !st.last.note && !all.some((e) => e.id === st.last?.id) ? lastAnswer(c, st.last, typeof doc.file === 'string' ? doc.file : st.queue) : '';
  return html`${heading(i, 'inbox.title', scope, src(i, cmd(c, 'orq pending --json')))}
    <p class="lead">${i.t('inbox.lead')}</p>
    ${gone}
    <div class="row mb8">
      <span class="badge ${count ? 'crit' : fa && all.length ? '' : 'good'}" data-count="${count}">${i.t('inbox.count', { n: count })}</span
      ><span class="badge" data-held="${heldN}">${i.t('inbox.held_count', { n: heldN })}</span>
      ${sent ? html`<span class="badge" data-sent-count="${sent}">${i.t('note.sent_count', { n: sent })}</span>` : ''}
    </div>
    ${missedSection(c)} ${lostNote(c)} ${fa && all.length && !mine.length && !sent && !cutShown(c).length ? emptyState(c) : ''} ${cutSection(c)}
    ${sentSection(c)} ${groups.map(section)}
    ${
      held.length
        ? html`<details class="card" data-key="held" open>
            <summary><b>${i.t('inbox.held', { n: held.length })}</b></summary>
            ${held.map((e) => card(c, e))}
          </details>`
        : ''
    }
    ${c.status ? detailPanel(c) : ''}`;
}
