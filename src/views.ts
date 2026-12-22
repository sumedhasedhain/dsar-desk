import { type AuditRow, type Verification } from './audit.ts';
import { ROLES, type Role, type User } from './auth.ts';
import {
  answerDueOn,
  dueOn,
  humanDate,
  IDENTITY,
  KINDS,
  OUTCOMES,
  PAGE_SIZE,
  PLACEHOLDERS,
  REGULATIONS,
  STATES,
  TASK_STATUS,
  TRANSITIONS,
  TYPES,
  type Case,
  type CaseRow,
  type Filter,
  type Note,
  type Purgeable,
  type Response,
  type System,
  type Task,
  type Template,
} from './cases.ts';
import { addDays, daysBetween } from './deadlines.ts';
import { flag, html, Markup } from './html.ts';
import { NUMBER_FIELDS, type Settings } from './settings.ts';

export interface Viewer {
  name: string;
  role: Role | 'public';
  csrf: string;
}

export type Values = Record<string, string | undefined>;

const canWork = (v: Viewer) => v.role === 'admin' || v.role === 'handler';

const date = (iso: string) => html`<time datetime="${iso}">${humanDate(iso)}</time>`;
const stamp = (iso: string) =>
  html`<time datetime="${iso}">${humanDate(iso)}, ${iso.slice(11, 16)} UTC</time>`;
const plural = (n: number, word: string) => `${n} ${word}${Math.abs(n) === 1 ? '' : 's'}`;

function options(all: Record<string, string>, selected?: string, prompt?: string): Markup {
  return html`${prompt !== undefined && html`<option value="">${prompt}</option>`}${Object.entries(
    all,
  ).map(
    ([value, label]) =>
      html`<option value="${value}"${flag('selected', value === selected)}>${label}</option>`,
  )}`;
}

interface FieldOptions {
  hint?: string;
  required?: boolean;
  type?: string;
  max?: number;
  autocomplete?: string;
  rows?: number;
  id?: string;
}

/** Label, hint and control, tied together for assistive technology. */
function field(name: string, label: string, value = '', o: FieldOptions = {}): Markup {
  const id = o.id ?? name;
  const required = o.required ?? true;
  const described = o.hint && html` aria-describedby="${id}-hint"`;
  const max = o.max && html` maxlength="${o.max}"`;
  return html`<div class="field">
    <label for="${id}">${label}${!required && html` <span class="optional">(optional)</span>`}</label>
    ${o.hint && html`<p class="hint" id="${id}-hint">${o.hint}</p>`}
    ${
      o.rows
        ? html`<textarea id="${id}" name="${name}" rows="${o.rows}"${max}${described}${flag('required', required)}>
${value}</textarea>`
        : html`<input id="${id}" name="${name}" type="${o.type ?? 'text'}" value="${value}"${max}${described}${flag('required', required)}${o.autocomplete && html` autocomplete="${o.autocomplete}"`}>`
    }
  </div>`;
}

function select(
  name: string,
  label: string,
  choices: Record<string, string>,
  selected?: string,
  o: { prompt?: string; required?: boolean; id?: string } = {},
): Markup {
  const id = o.id ?? name;
  return html`<div class="field">
    <label for="${id}">${label}</label>
    <select id="${id}" name="${name}"${flag('required', o.required ?? true)}>${options(choices, selected, o.prompt)}</select>
  </div>`;
}

const form = (v: Viewer, action: string, body: Markup, label?: string) =>
  html`<form method="post" action="${action}"${label && html` aria-label="${label}"`}>
    <input type="hidden" name="csrf" value="${v.csrf}">${body}</form>`;

const errorBox = (message?: string) =>
  message && html`<div class="alert" role="alert"><strong>Not saved.</strong> ${message}</div>`;

export function layout(
  title: string,
  body: Markup,
  o: { viewer?: Viewer; path?: string; organisation: string; done?: string },
): string {
  const v = o.viewer;
  const link = (href: string, label: string) =>
    html`<li><a href="${href}"${o.path === href && html` aria-current="page"`}>${label}</a></li>`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ${o.organisation}</title>
<link rel="stylesheet" href="/style.css">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <p class="mark">${o.organisation} <span>Privacy desk</span></p>
  ${
    v && v.role !== 'public'
      ? html`<nav aria-label="Main"><ul>
    ${link('/cases', 'Register')}
    ${v.role === 'admin' && [link('/systems', 'Systems'), link('/templates', 'Templates'), link('/users', 'People'), link('/retention', 'Retention'), link('/audit', 'Audit log'), link('/settings', 'Settings')]}
    ${link('/account', v.name)}
    <li>${form(v, '/logout', html`<button class="link">Sign out</button>`)}</li>
  </ul></nav>`
      : ''
  }
</header>
<main id="main" tabindex="-1">
${o.done && html`<p class="flash" role="status">${o.done}</p>`}
${body}
</main>
</body>
</html>`.value;
}

/* ---------- public pages ---------- */

export const intakePage = (organisation: string, values: Values = {}, error?: string) => html`
<div class="narrow">
<h1>Make a request about your personal data</h1>
<p>Ask ${organisation} for a copy of the data it holds about you, or ask to have it deleted or corrected. It costs nothing. You will get a reference number and the date by which you can expect an answer.</p>
${errorBox(error)}
<form method="post" action="/request">
  <fieldset>
    <legend>Which law covers you?</legend>
    <label class="radio"><input type="radio" name="regulation" value="gdpr" required${flag('checked', values.regulation === 'gdpr')}> <span>GDPR <small>You are in the European Union or the wider European Economic Area</small></span></label>
    <label class="radio"><input type="radio" name="regulation" value="ccpa" required${flag('checked', values.regulation === 'ccpa')}> <span>CCPA/CPRA <small>You are a resident of California</small></span></label>
    <p class="hint">Not sure? Choose the closest one. We check it when we read your request.</p>
  </fieldset>
  ${select('type', 'What would you like us to do?', TYPES, values.type, { prompt: 'Choose one' })}
  ${field('requester', 'Your name', values.requester, { max: 200, autocomplete: 'name' })}
  ${field('contact', 'Email address', values.contact, { type: 'email', max: 254, autocomplete: 'email', hint: 'We answer to this address. Use the one we already know, if you can.' })}
  ${field('details', 'Anything that helps us find your data', values.details, { rows: 5, max: 5000, required: false, hint: 'For example a customer number, or the service you used. Do not send copies of identity documents or passwords.' })}
  <button>Send request</button>
</form>
</div>`;

export const receivedPage = (c: Case) => html`
<div class="narrow">
<h1>We have your request</h1>
<p>Write down this reference and quote it if you contact us.</p>
<p class="refbox">${c.ref}</p>
<dl class="facts">
  <div><dt>You asked us to</dt><dd>${TYPES[c.type]}</dd></div>
  <div><dt>Received</dt><dd>${date(c.received_on)}</dd></div>
  <div><dt>Answer due by</dt><dd>${date(c.first_due_on)}</dd></div>
</dl>
<p>We may first write to you to confirm that the request really comes from you. If your request is complex we may need more time. We would tell you so, and why, before the date above.</p>
</div>`;

export const loginPage = (name = '', error?: string) => html`
<div class="narrow">
<h1>Staff sign-in</h1>
${error && html`<div class="alert" role="alert">${error}</div>`}
<form method="post" action="/login">
  ${field('name', 'User name', name, { autocomplete: 'username', max: 40 })}
  ${field('password', 'Password', '', { type: 'password', autocomplete: 'current-password', max: 200 })}
  <button>Sign in</button>
</form>
<p><a href="/">Make a privacy request instead</a></p>
</div>`;

export const setupPage = (values: Values = {}, error?: string) => html`
<div class="narrow">
<h1>Set up the desk</h1>
<p>Create the first admin. The setup code is printed in the terminal where dsar-desk was started.</p>
${errorBox(error)}
<form method="post" action="/setup">
  ${field('code', 'Setup code', '', { autocomplete: 'off', max: 100 })}
  ${field('organisation', 'Organisation', values.organisation, { max: 120, hint: 'Shown to people who make a request.' })}
  ${field('timeZone', 'Time zone', values.timeZone ?? 'UTC', { max: 60, hint: 'Decides which calendar day a request arrives on. For example Europe/Dublin.' })}
  ${field('name', 'Your user name', values.name, { autocomplete: 'username', max: 40 })}
  ${field('password', 'Password', '', { type: 'password', autocomplete: 'new-password', max: 200, hint: 'At least 12 characters.' })}
  <button>Create admin</button>
</form>
</div>`;

export const errorPage = (heading: string, message: string, back?: string) => html`
<div class="narrow">
<h1>${heading}</h1>
<p role="alert">${message}</p>
<p><a href="${back ?? '/'}">Go back</a></p>
</div>`;

/* ---------- the register ---------- */

interface Clock {
  late: boolean;
  soon: boolean;
  words: string;
}

/** After closing, only the recorded answer says whether the deadline was met. */
function clock(c: Case, today: string): Clock {
  if (c.state === 'closed') {
    if (c.answered_on === null) {
      const words = c.outcome === 'withdrawn' ? 'Withdrawn' : 'Closed, no final answer recorded';
      return { late: false, soon: false, words };
    }
    const days = daysBetween(answerDueOn(c, c.outcome), c.answered_on);
    const words =
      days > 0 ? `Answer sent ${plural(days, 'day')} after the deadline` : 'Answer sent in time';
    return { late: days > 0, soon: false, words };
  }
  const left = daysBetween(today, dueOn(c));
  if (left < 0) return { late: true, soon: false, words: `${plural(-left, 'day')} overdue` };
  return {
    late: false,
    soon: left <= 7,
    words: left === 0 ? 'Due today' : `${plural(left, 'day')} left`,
  };
}

/** The clock of a case as a ruler: received at the left, latest possible date at the right. */
function rail(c: Case, today: string): Markup {
  const due = c.state === 'closed' ? answerDueOn(c, c.outcome) : dueOn(c);
  const now = c.answered_on ?? c.closed_on ?? today;
  const end = [addDays(c.extended_due_on, 2), now].sort().at(-1)!;
  const span = daysBetween(c.received_on, end);
  const x = (iso: string) => ((daysBetween(c.received_on, iso) / span) * 196 + 2).toFixed(1);
  const weeks = Array.from({ length: Math.min(60, Math.floor(span / 7) + 1) }, (_, i) =>
    x(addDays(c.received_on, i * 7)),
  );
  const { late } = clock(c, today);
  return html`<svg class="rail${late && ' late'}" viewBox="0 0 200 20" aria-hidden="true" focusable="false">
    ${weeks.map((w) => html`<line class="week" x1="${w}" x2="${w}" y1="12" y2="16"/>`)}
    <line class="base" x1="2" x2="198" y1="12" y2="12"/>
    <line class="run" x1="2" x2="${x(now)}" y1="12" y2="12"/>
    ${due !== c.extended_due_on && html`<line class="ext" x1="${x(c.extended_due_on)}" x2="${x(c.extended_due_on)}" y1="7" y2="17"/>`}
    <line class="due" x1="${x(due)}" x2="${x(due)}" y1="2" y2="18"/>
    <circle class="now" cx="${x(now)}" cy="12" r="3.2"/>
  </svg>`;
}

const FILTERS: Record<Filter, string> = {
  open: 'Open',
  mine: 'Assigned to me',
  overdue: 'Overdue',
  closed: 'Closed',
};
const NOTHING: Record<Filter, string> = {
  open: 'No open requests. New ones appear here as soon as someone uses the public form.',
  mine: 'No open request is assigned to you.',
  overdue: 'No open request is past its deadline.',
  closed: 'No request has been closed yet.',
};
export const isFilter = (value: string): value is Filter => Object.hasOwn(FILTERS, value);

export function registerPage(
  v: Viewer,
  filter: Filter,
  page: number,
  today: string,
  { rows, counts }: { rows: CaseRow[]; counts: Record<Filter, number> },
): Markup {
  const pages = Math.max(1, Math.ceil(counts[filter] / PAGE_SIZE));
  return html`
<div class="titlebar"><h1>Register</h1>
${canWork(v) && html`<a class="button" href="/cases/new">Register a request</a>`}</div>
<nav class="tabs" aria-label="Filter"><ul>${Object.entries(FILTERS).map(
    ([key, label]) =>
      html`<li><a href="/cases?show=${key}"${key === filter && html` aria-current="page"`}>${label} <span class="count">${counts[key as Filter]}</span></a></li>`,
  )}</ul></nav>
${
  rows.length === 0
    ? html`<p class="empty">${NOTHING[filter]}</p>`
    : html`<table class="register">
<caption class="sr">${FILTERS[filter]} requests, today is ${humanDate(today)}</caption>
<thead><tr><th scope="col">Reference</th><th scope="col">Request</th><th scope="col">State</th><th scope="col">Checklist</th><th scope="col">Deadline</th></tr></thead>
<tbody>${rows.map((c) => {
        const t = clock(c, today);
        return html`<tr>
  <th scope="row"><a href="/cases/${c.ref}">${c.ref}</a><span class="sub">${c.requester ?? 'Personal data purged'}</span></th>
  <td>${TYPES[c.type]}<span class="sub">${REGULATIONS[c.regulation]}</span></td>
  <td><span class="state ${c.state}">${STATES[c.state]}</span><span class="sub">${c.outcome ? OUTCOMES[c.outcome] : (c.assignee ?? 'Not assigned')}</span></td>
  <td data-label="Checklist">${c.purged_on ? '–' : c.tasks ? `${c.tasks - c.tasks_open} of ${c.tasks}` : 'Empty'}</td>
  <td class="deadline">${rail(c, today)}<span class="when${t.late && ' late'}${t.soon && ' soon'}">${t.words}</span> <span class="sub">${date(dueOn(c))}</span></td>
</tr>`;
      })}</tbody></table>`
}
${
  pages > 1 &&
  html`<nav class="pager" aria-label="Pages">${page > 1 && html`<a href="/cases?show=${filter}&amp;page=${page - 1}">Previous</a>`} <span>Page ${page} of ${pages}</span> ${page < pages && html`<a href="/cases?show=${filter}&amp;page=${page + 1}">Next</a>`}</nav>`
}`;
}

const intakeFields = (values: Values, prefix = '') => html`
  <div class="pair">
  ${select('regulation', 'Law', REGULATIONS, values.regulation, { prompt: 'Choose one', id: `${prefix}regulation` })}
  ${select('type', 'Request', TYPES, values.type, { prompt: 'Choose one', id: `${prefix}type` })}
  </div>
  ${field('receivedOn', 'Date received', values.receivedOn, { type: 'date', id: `${prefix}receivedOn`, hint: 'The day the request reached you, not the day you read it. The deadline counts from here.' })}
  ${field('requester', 'Name', values.requester, { max: 200, id: `${prefix}requester` })}
  ${field('contact', 'Contact', values.contact, { max: 300, id: `${prefix}contact`, hint: 'Email or postal address to answer to.' })}
  ${field('details', 'Details', values.details, { rows: 5, max: 5000, required: false, id: `${prefix}details` })}`;

export const newCasePage = (v: Viewer, values: Values, error?: string) => html`
<div class="narrow">
<h1>Register a request</h1>
<p>For requests that arrive by email, letter, telephone or in person.</p>
${errorBox(error)}
${form(v, '/cases', html`${intakeFields(values)}<button>Register request</button>`)}
</div>`;

/* ---------- one case ---------- */

export interface CaseView {
  c: Case;
  today: string;
  tasks: Task[];
  notes: Note[];
  responses: Response[];
  templates: Template[];
  audit: AuditRow[];
  assignees: User[];
}

export function casePage(v: Viewer, d: CaseView): Markup {
  const { c, today } = d;
  const t = clock(c, today);
  const base = `/cases/${c.ref}`;
  const working = canWork(v) && c.state !== 'closed';
  const ackOpen =
    c.ack_due_on &&
    c.state !== 'closed' &&
    !d.responses.some((m) => m.kind === 'acknowledgement' || m.kind === 'answer');
  const refusalEarlier = c.extended === 1 && c.regulation === 'gdpr' && c.state !== 'closed';
  return html`
<div class="casehead">
  <p class="crumb"><a href="/cases">Register</a></p>
  <h1>${c.ref} <span class="state ${c.state}">${STATES[c.state]}</span></h1>
  <p class="lead">${TYPES[c.type]}, ${REGULATIONS[c.regulation]}</p>
  <div class="clock">
    <p class="big${t.late && ' late'}${t.soon && ' soon'}">${t.words}</p>
    ${rail(c, today)}
    <dl class="dates">
      <div><dt>Received</dt><dd>${date(c.received_on)}</dd></div>
      ${ackOpen && html`<div class="${c.ack_due_on! < today && 'late'}"><dt>Confirm receipt by</dt><dd>${date(c.ack_due_on!)}</dd></div>`}
      <div><dt>${c.extended ? 'Extended deadline' : 'Deadline'}</dt><dd>${date(dueOn(c))}</dd></div>
      ${
        c.extended
          ? html`<div><dt>First deadline</dt><dd>${date(c.first_due_on)}</dd></div>`
          : c.state !== 'closed' &&
            html`<div><dt>If extended</dt><dd>${date(c.extended_due_on)}</dd></div>`
      }
      ${c.answered_on && html`<div><dt>Answer sent</dt><dd>${date(c.answered_on)}</dd></div>`}
      ${c.closed_on && html`<div><dt>Closed</dt><dd>${date(c.closed_on)}, ${OUTCOMES[c.outcome!]}</dd></div>`}
    </dl>
    ${refusalEarlier && html`<p class="hint">The extension does not cover a refusal: GDPR Article 12(4) asks you to tell the requester within one month of receipt, here by ${date(c.first_due_on)}.</p>`}
  </div>
</div>
${c.purged_on && html`<p class="notice">Personal data, notes, messages and the checklist were erased on ${date(c.purged_on)}. What remains is the minimum needed to show that the request was handled.</p>`}
<div class="columns">
<div>
  <section aria-labelledby="h-request"><h2 id="h-request">Request</h2>
  <dl class="facts">
    <div><dt>Name</dt><dd>${c.requester ?? 'Purged'}</dd></div>
    <div><dt>Contact</dt><dd>${c.contact ?? 'Purged'}</dd></div>
    <div><dt>Arrived by</dt><dd>${c.source === 'form' ? 'Public form' : 'Registered by staff'}</dd></div>
    <div><dt>Identity</dt><dd>${c.identity ? IDENTITY[c.identity] : 'Not confirmed yet'}</dd></div>
    ${c.details && html`<div><dt>Details</dt><dd class="pre">${c.details}</dd></div>`}
    ${c.extension_reason && html`<div><dt>Extension</dt><dd class="pre">${c.extension_reason}</dd></div>`}
    ${c.closing_note && html`<div><dt>Closing note</dt><dd class="pre">${c.closing_note}</dd></div>`}
  </dl>
  ${
    working &&
    html`<details><summary>Correct the request</summary>
    ${form(v, `${base}/intake`, html`${intakeFields({ regulation: c.regulation, type: c.type, receivedOn: c.received_on, requester: c.requester ?? '', contact: c.contact ?? '', details: c.details ?? '' }, 'fix-')}<button>Save correction</button>`)}</details>`
  }
  </section>

  ${!c.purged_on && checklist(v, d, working)}
  ${!c.purged_on && messages(d, working)}
  ${!c.purged_on && notes(v, d)}
  <section aria-labelledby="h-trail"><h2 id="h-trail">Trail</h2>
  <ol class="trail">${d.audit.map((a) => html`<li><span class="seq">${a.seq}</span> <span>${describe(a)} <span class="sub">${a.actor}, ${stamp(a.at)}</span></span></li>`)}</ol>
  </section>
</div>
<div class="side">
  ${working && nextStep(v, c)}
  ${working && assignment(v, d)}
  ${working && !c.extended && c.extended_due_on > c.first_due_on && extension(v, d)}
  ${
    v.role === 'admin' &&
    c.state === 'closed' &&
    !c.purged_on &&
    html`<section aria-labelledby="h-reopen"><h2 id="h-reopen">Reopen</h2><p>The deadline stays as it was.</p>${form(v, `${base}/reopen`, html`<button class="quiet">Reopen case</button>`)}</section>`
  }
  ${
    canWork(v) &&
    html`<section aria-labelledby="h-export"><h2 id="h-export">Case file</h2>
    <p>Everything recorded here, with its audit entries. For your archive or a regulator, not for the requester.</p>
    <div class="row">${form(v, `${base}/export.zip`, html`<button class="quiet">Download ZIP</button>`)}${form(v, `${base}/export.json`, html`<button class="quiet">Download JSON</button>`)}</div></section>`
  }
</div>
</div>`;
}

function checklist(v: Viewer, { c, tasks }: CaseView, working: boolean): Markup {
  const base = `/cases/${c.ref}`;
  const editable = working && c.state === 'in_progress';
  return html`<section aria-labelledby="h-tasks"><h2 id="h-tasks">Systems to check</h2>
  ${working && !editable && tasks.length > 0 && html`<p class="hint">Confirm the identity first. Then each system can be marked off.</p>`}
  ${
    tasks.length === 0
      ? html`<p class="empty">The checklist is empty. An admin can list your systems under Systems; then update it here.</p>`
      : html`<ul class="tasks">${tasks.map(
          (t) => html`<li class="${t.status}">
      <h3>${t.system_name} <span class="tick">${TASK_STATUS[t.status]}</span></h3>
      <p class="pre">${t.instructions}</p>
      ${t.note && html`<p class="pre tasknote">${t.note}</p>`}
      ${t.updated_by && html`<p class="sub">${t.updated_by}, ${stamp(t.updated_at!)}</p>`}
      ${
        editable &&
        form(
          v,
          `${base}/tasks/${t.id}`,
          html`<div class="taskform">${select('status', 'Status', TASK_STATUS, t.status, { id: `status-${t.id}` })}${field('note', 'What was done', t.note, { required: false, max: 1000, id: `note-${t.id}` })}<button class="quiet">Save</button></div>`,
          t.system_name,
        )
      }</li>`,
        )}</ul>`
  }
  ${working && form(v, `${base}/checklist`, html`<button class="link">Add systems that are missing</button>`)}
  </section>`;
}

const messages = ({ c, responses, templates }: CaseView, working: boolean) => html`
  <section aria-labelledby="h-messages"><h2 id="h-messages">Messages to the requester</h2>
  ${responses.length === 0 && html`<p class="empty">Nothing recorded yet.</p>`}
  ${responses.map((r) => html`<details><summary>${r.subject} <span class="sub">${KINDS[r.kind]} · Sent ${date(r.sent_on)}, recorded by ${r.author}</span></summary><p class="pre letter">${r.body}</p></details>`)}
  ${
    working &&
    html`<form method="get" action="/cases/${c.ref}/respond" class="inline">${select('template', 'Write a message from a template', Object.fromEntries(templates.map((t) => [t.id, t.name])), undefined, { required: false, prompt: 'Blank message' })}<button class="quiet">Write</button></form>`
  }
  </section>`;

const notes = (v: Viewer, { c, notes: list }: CaseView) => html`
  <section aria-labelledby="h-notes"><h2 id="h-notes">Internal notes</h2>
  ${list.length === 0 && html`<p class="empty">No notes yet.</p>`}
  ${list.map((n) => html`<article class="note"><p class="pre">${n.body}</p><p class="sub">${n.author}, ${stamp(n.at)}</p></article>`)}
  ${canWork(v) && form(v, `/cases/${c.ref}/notes`, html`${field('body', 'Add a note', '', { rows: 3, max: 5000 })}<button class="quiet">Add note</button>`)}
  </section>`;

function nextStep(v: Viewer, c: Case): Markup {
  const base = `/cases/${c.ref}`;
  const allowed = TRANSITIONS[c.state];
  return html`<section class="next" aria-labelledby="h-next"><h2 id="h-next">Next step</h2>
  ${allowed.includes('in_progress') && form(v, `${base}/start`, html`<p>Confirm who is asking before anyone looks up or deletes data.</p>${select('identity', 'How was the identity confirmed?', IDENTITY, undefined, { prompt: 'Choose one' })}<button>Start work</button>`)}
  ${allowed.includes('verifying') && form(v, `${base}/verify-identity`, html`<button class="quiet">${c.state === 'new' ? 'Ask for proof of identity' : 'Return to identity check'}</button>`)}
  <details${c.state === 'in_progress' && new Markup(' open')}><summary>Close the case</summary>
  ${form(v, `${base}/close`, html`${select('outcome', 'Outcome', OUTCOMES, undefined, { prompt: 'Choose one' })}${field('note', 'Closing note', '', { rows: 3, max: 2000, required: false, hint: 'For a refusal, write down the legal ground.' })}<button>Close case</button>`)}</details>
  </section>`;
}

const assignment = (v: Viewer, { c, assignees }: CaseView) => html`
  <section aria-labelledby="h-assign"><h2 id="h-assign">Assigned to</h2>
  ${form(v, `/cases/${c.ref}/assign`, html`<div class="inline">${select('user', 'Person', Object.fromEntries(assignees.map((u) => [u.id, u.name])), String(c.assignee_id ?? ''), { required: false, prompt: 'Nobody' })}<button class="quiet">Assign</button></div>`)}
  </section>`;

const extension = (v: Viewer, { c, responses }: CaseView) => html`
  <section aria-labelledby="h-extend"><h2 id="h-extend">Extend the deadline</h2>
  <details><summary>Move it to ${humanDate(c.extended_due_on)}</summary>
  <p>Allowed once, when it is necessary, and only if the requester was told by ${date(c.first_due_on)} with the reason.</p>
  ${
    responses.some((r) => r.kind === 'extension')
      ? form(
          v,
          `/cases/${c.ref}/extend`,
          html`${field('reason', 'Reason', '', { rows: 3, max: 1000 })}<button class="quiet">Extend deadline</button>`,
        )
      : html`<p>First send the extension notice and record it under Messages to the requester.</p>`
  }
  </details></section>`;

export const respondPage = (v: Viewer, c: Case, values: Values, error?: string) => html`
<div class="narrow">
<p class="crumb"><a href="/cases/${c.ref}">${c.ref}</a></p>
<h1>Message to the requester</h1>
<p>dsar-desk does not send email. Copy this text into your own mail program, send it to <strong>${c.contact ?? ''}</strong>, then record it here as evidence.</p>
${errorBox(error)}
${form(v, `/cases/${c.ref}/respond`, html`${select('kind', 'What this message is', KINDS, values.kind, { prompt: 'Choose one' })}<p class="hint">A case can be closed only after a final answer, and extended only after an extension notice. The desk relies on what you choose here.</p>${field('subject', 'Subject', values.subject, { max: 200 })}${field('body', 'Message', values.body, { rows: 16, max: 20000, hint: 'Replace every part in [square brackets].' })}${field('sentOn', 'Date sent', values.sentOn, { type: 'date' })}<button>Record as sent</button>`)}
</div>`;

/* ---------- audit ---------- */

const ACTIONS: Record<string, string> = {
  'case.received': 'Request received',
  'case.corrected': 'Request corrected',
  'case.assigned': 'Assigned',
  'case.state': 'State changed',
  'case.closed': 'Case closed',
  'case.reopened': 'Case reopened',
  'case.extended': 'Deadline extended',
  'case.checklist_updated': 'Checklist updated',
  'case.exported': 'Case file exported',
  'case.purged': 'Personal data purged',
  'task.updated': 'System checked',
  'note.added': 'Note added',
  'response.recorded': 'Message recorded',
  'system.added': 'System added',
  'system.updated': 'System changed',
  'template.added': 'Template added',
  'template.updated': 'Template changed',
  'settings.changed': 'Settings changed',
  'user.created': 'Person added',
  'user.updated': 'Person changed',
  'user.password_changed': 'Password changed',
  'login.succeeded': 'Signed in',
  'login.failed': 'Sign-in failed',
};

function describe(a: AuditRow): Markup {
  let detail: string;
  try {
    detail = Object.entries(JSON.parse(a.detail) as Record<string, unknown>)
      .filter(([, value]) => value !== null)
      .map(([key, value]) => `${key.replaceAll('_', ' ')}: ${String(value)}`)
      .join(' · ');
  } catch {
    detail = a.detail; // A tampered row must still be shown.
  }
  return html`<strong>${ACTIONS[a.action] ?? a.action}</strong>${detail && html` <span class="detail">${detail}</span>`}`;
}

export const auditPage = (
  check: Verification,
  rows: AuditRow[],
  page: number,
  pages: number,
) => html`
<h1>Audit log</h1>
${
  check.ok
    ? html`<div class="verdict ok"><p><strong>The chain is intact.</strong> ${plural(check.entries, 'entry').replace('entrys', 'entries')} checked just now.</p>`
    : html`<div class="verdict broken" role="alert"><p><strong>The chain is broken.</strong> ${check.problem} Compare the database with your last backup.</p>`
}
<p>Newest entry checked:</p><p class="hash">${check.head}</p>
<p class="hint">Keep a copy of this line somewhere else, for example in a dated email. Someone who can write to the database file could rebuild the whole chain or cut off its end, and only a copy kept elsewhere shows that.</p></div>
<table class="log"><caption class="sr">Audit entries, newest first</caption>
<thead><tr><th scope="col">No.</th><th scope="col">What</th><th scope="col">Case</th><th scope="col">Who</th><th scope="col">When</th></tr></thead>
<tbody>${rows.map((a) => html`<tr><td class="seq">${a.seq}</td><td>${describe(a)}</td><td>${a.case_ref && html`<a href="/cases/${a.case_ref}">${a.case_ref}</a>`}</td><td>${a.actor}</td><td>${stamp(a.at)}</td></tr>`)}</tbody></table>
<nav class="pager" aria-label="Pages">${page > 1 && html`<a href="/audit?page=${page - 1}">Newer</a>`} <span>Page ${page} of ${pages}</span> ${page < pages && html`<a href="/audit?page=${page + 1}">Older</a>`}</nav>`;

/* ---------- administration ---------- */

const systemFields = (s: Partial<System>, id: string) => html`
  ${field('name', 'System', s.name, { max: 100, id: `name-${id}` })}
  ${field('owner', 'Contact person or team', s.owner, { max: 100, id: `owner-${id}` })}
  ${field('instructions', 'What to do for a request', s.instructions, { rows: 3, max: 1000, id: `instructions-${id}` })}`;

export const systemsPage = (v: Viewer, systems: System[]) => html`
<h1>Systems</h1>
<p class="intro">Every place where you keep personal data. Each new case gets one task per system in use. Changes here do not alter the checklists of existing cases. The names go into the audit log for good, so do not use the name of a person.</p>
${systems.length === 0 && html`<p class="empty">No systems yet. Without them a case cannot be closed as fulfilled.</p>`}
<div class="columns even">
<div>${systems.map((s) => html`<details class="item"><summary>${s.name} <span class="sub">${s.owner}${!s.active && ' · not in use'}</span></summary>${form(v, `/systems/${s.id}`, html`${systemFields(s, String(s.id))}<label class="radio"><input type="checkbox" name="active" value="1"${flag('checked', s.active === 1)}> <span>In use</span></label><button class="quiet">Save</button>`, s.name)}</details>`)}</div>
<section aria-labelledby="h-add"><h2 id="h-add">Add a system</h2>${form(v, '/systems', html`${systemFields({}, 'new')}<button>Add system</button>`)}</section>
</div>`;

const templateFields = (t: Partial<Template>, id: string) => html`
  ${field('name', 'Name', t.name, { max: 100, id: `name-${id}` })}
  ${select('kind', 'What this message is', KINDS, t.kind, { prompt: 'Choose one', id: `kind-${id}` })}
  ${field('subject', 'Subject', t.subject, { max: 200, id: `subject-${id}` })}
  ${field('body', 'Text', t.body, { rows: 10, max: 10000, id: `body-${id}` })}`;

export const templatesPage = (v: Viewer, templates: Template[]) => html`
<h1>Templates</h1>
<p class="intro">Starting points for messages. Have them checked by someone who knows your legal position. Their names go into the audit log for good, so do not use the name of a person. Placeholders you can use: ${PLACEHOLDERS.map((p, i) => html`${i > 0 && ', '}<code>{{${p}}}</code>`)}.</p>
<div class="columns even">
<div>${templates.map((t) => html`<details class="item"><summary>${t.name}</summary>${form(v, `/templates/${t.id}`, html`${templateFields(t, String(t.id))}<button class="quiet">Save</button>`, t.name)}</details>`)}</div>
<section aria-labelledby="h-add"><h2 id="h-add">Add a template</h2>${form(v, '/templates', html`${templateFields({}, 'new')}<button>Add template</button>`)}</section>
</div>`;

const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin: everything, including people, settings and the audit log',
  handler: 'Handler: works on cases',
  viewer: 'Viewer: reads cases',
};
const roleChoices = Object.fromEntries(ROLES.map((r) => [r, ROLE_LABELS[r]]));

export const usersPage = (v: Viewer, users: User[]) => html`
<h1>People</h1>
<p class="intro">Changing a role, switching off access or setting a password signs that person out everywhere.</p>
<div class="columns even">
<div>${users.map(
  (
    u,
  ) => html`<details class="item"><summary>${u.name} <span class="sub">${u.role}${!u.active && ' · no access'}</span></summary>
  ${form(v, `/users/${u.id}`, html`${select('role', 'Role', roleChoices, u.role, { id: `role-${u.id}` })}<label class="radio"><input type="checkbox" name="active" value="1"${flag('checked', u.active === 1)}> <span>Can sign in</span></label><button class="quiet">Save</button>`, `Access for ${u.name}`)}
  ${form(v, `/users/${u.id}/password`, html`${field('password', 'New password', '', { type: 'password', autocomplete: 'new-password', max: 200, id: `password-${u.id}`, hint: 'At least 12 characters.' })}<button class="quiet">Set password</button>`, `Password for ${u.name}`)}</details>`,
)}</div>
<section aria-labelledby="h-add"><h2 id="h-add">Add a person</h2>${form(v, '/users', html`${field('name', 'User name', '', { max: 40, autocomplete: 'off' })}${select('role', 'Role', roleChoices, 'handler')}${field('password', 'Password', '', { type: 'password', autocomplete: 'new-password', max: 200, hint: 'At least 12 characters. They can change it under their name.' })}<button>Add person</button>`)}</section>
</div>`;

const retentionWarning = (tooShort: boolean) =>
  tooShort &&
  html`<p class="notice"><strong>Your retention period is under 24 months and you have CCPA cases.</strong> California Code of Regulations, title 11, section 7101 requires records of requests and responses for at least 24 months. A purge also erases the closing note with the ground of a refusal.</p>`;

export function settingsPage(
  v: Viewer,
  s: Settings,
  tooShort: boolean,
  values?: Values,
  error?: string,
): Markup {
  const number = (key: (typeof NUMBER_FIELDS)[number]['key']) =>
    key === 'retentionMonths' ? s.retentionMonths : s.rules[key];
  return html`
<div class="narrow">
<h1>Settings</h1>
${retentionWarning(tooShort)}
${errorBox(error)}
${form(
  v,
  '/settings',
  html`
  ${field('organisation', 'Organisation', values?.organisation ?? s.organisation, { max: 120 })}
  ${field('timeZone', 'Time zone', values?.timeZone ?? s.timeZone, { max: 60, hint: 'Decides which calendar day it is. For example Europe/Dublin.' })}
  <h2>Deadlines</h2>
  <p>The law sets the maximum. You can make a limit stricter here, never longer. A GDPR answer is always due one month after receipt. Changes apply to new cases. This is not legal advice.</p>
  ${NUMBER_FIELDS.map((f) => field(f.key, f.label, values?.[f.key] ?? String(number(f.key)), { type: 'number', hint: `From ${f.min} to ${f.max}.` }))}
  <label class="radio"><input type="checkbox" name="gdprRoll" value="1"${flag('checked', values ? values.gdprRoll === '1' : s.rules.gdprRoll)}> <span>When a GDPR deadline falls on a weekend or public holiday, move it to the next working day</span></label>
  ${field('holidays', 'Public holidays for the GDPR', values?.holidays ?? [...s.rules.holidays].join('\n'), { rows: 5, required: false, hint: 'One date per line, such as 2026-12-25. A missing holiday gives an earlier deadline, never a later one.' })}
  <label class="radio"><input type="checkbox" name="ccpaSaturdays" value="1"${flag('checked', values ? values.ccpaSaturdays === '1' : s.rules.ccpaSaturdays)}> <span>Count Saturdays as business days for the CCPA confirmation of receipt <small>California Civil Code sections 7 and 9 exclude Sundays and holidays, not Saturdays. Without this the date is later.</small></span></label>
  ${field('ccpaHolidays', 'Holidays for the CCPA', values?.ccpaHolidays ?? [...s.rules.ccpaHolidays].join('\n'), { rows: 5, required: false, hint: 'Used only for the confirmation of receipt. One date per line.' })}
  <button>Save settings</button>`,
)}
</div>`;
}

export interface RetentionView {
  months: number;
  tooShort: boolean;
  unfinished: boolean;
  due: Purgeable[];
}

export const retentionPage = (
  v: Viewer,
  { months, tooShort, unfinished, due }: RetentionView,
) => html`
<div class="narrow">
<h1>Retention</h1>
${retentionWarning(tooShort)}
<p>Closed cases keep their personal data for ${plural(months, 'month')}. You can change that under <a href="/settings">Settings</a>. A purge erases names, contact details, notes, messages and checklists, and rewrites the database file. It keeps the reference, the law, the kind of request, the dates, the outcome and the audit entries.</p>
${unfinished && html`<p class="alert" role="alert">The last purge could not rewrite the database file, which may still contain traces of erased data. Run it again.</p>`}
${due.length === 0 && !unfinished && html`<p class="empty">No closed case is old enough to purge.</p>`}
${
  due.length > 0 &&
  html`<h2>${plural(due.length, 'case')} ready to purge</h2>
<ul class="plain">${due.map((c) => html`<li><a href="/cases/${c.ref}">${c.ref}</a> closed ${date(c.closed_on!)}</li>`)}</ul>`
}
${(due.length > 0 || unfinished) && form(v, '/retention', html`<label class="radio"><input type="checkbox" name="confirm" value="1" required> <span>I understand that this cannot be undone</span></label><button class="danger">Erase personal data</button>`)}
<p class="hint">Backups made before a purge still contain the data. Delete them on the same schedule.</p>
</div>`;

export const accountPage = (v: Viewer, error?: string) => html`
<div class="narrow">
<h1>Your account</h1>
<p>Signed in as <strong>${v.name}</strong>, ${v.role}.</p>
<h2>Change password</h2>
${errorBox(error)}
${form(v, '/account', html`${field('current', 'Current password', '', { type: 'password', autocomplete: 'current-password', max: 200 })}${field('password', 'New password', '', { type: 'password', autocomplete: 'new-password', max: 200, hint: 'At least 12 characters. You will sign in again with it.' })}<button>Change password</button>`)}
</div>`;
