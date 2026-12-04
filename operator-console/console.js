import { wireMissionBuilder } from './mission-builder.js';
import { wireBatch } from './batch.js';
import { renderPortable, wirePlatform } from './platform.js';
import { wireStationTools } from './station-tools.js';
import { wireShell } from './shell.js';
import { wireCreator } from './creator.js';
import { wireWorkspaceLayout } from './workspace-layout.js';
import { wireAutomation } from './automation.js';
import { wireConnections } from './connections.js';
import { wireLibrary } from './library.js';
import { renderAgentJourney } from './agent-journey.js';

const element = (id) => document.getElementById(id);
const tokenKey = 'superagent-operator-secret';
if (/^#[a-f0-9]{64}$/.test(location.hash)) {
  sessionStorage.setItem(tokenKey, location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
}
const bearer = sessionStorage.getItem(tokenKey);
let snapshot;
let selected;
let updatePending = false;
let lastState;
let noticeTimer;
let findingRun;
let liveWorkKey;
const journeyKey = 'superagent-agent-journey';
let journeyRun = sessionStorage.getItem(journeyKey);
let journeySignature;
const inactiveStates = new Set(['verified', 'completed', 'cancelled', 'unverified', 'paused', 'standby-approved']);
const activeRuns = (state) => (state?.runs ?? []).filter((run) => !inactiveStates.has(run.state));

function text(tag, value, css) {
  const node = document.createElement(tag);
  node.textContent = value;
  if (css) node.className = css;
  return node;
}

async function api(route, message) {
  const headers = { Authorization: 'Bearer ' + bearer };
  const response = await fetch(route, message ? {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(message),
  } : { headers });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function report(message, failure = false) {
  clearTimeout(noticeTimer);
  const notice = element('notice');
  const dialogError = document.querySelector('dialog[open] .dialog-error');
  if (dialogError) {
    dialogError.textContent = failure ? message : '';
    dialogError.hidden = !failure;
  }
  notice.textContent = failure && dialogError ? '' : message;
  notice.classList.toggle('failure', failure);
  if (!failure && message) noticeTimer = setTimeout(() => { notice.textContent = ''; }, 4400);
}

function button(label, callback, type = 'secondary') {
  const control = text('button', label, type);
  control.type = 'button';
  control.addEventListener('click', callback);
  return control;
}

async function action(name, data, { quiet = false, inspect = true } = {}) {
  try {
    const result = await api('/api/action', { action: name, data });
    if (['launch', 'dot-launch', 'skill-launch'].includes(name)) {
      selected = result.id;
      if (inspect) shell.inspect(!matchMedia('(max-width: 55rem)').matches);
    }
    if (!['workspace-list', 'project-read', 'project-context', 'share-list', 'creator-advise', 'creator-draft-request', 'layout-read',
      'layout-preview', 'layout-draft-request', 'layout-draft', 'layout-apply', 'layout-undo'].includes(name)) {
      const message = ['launch', 'dot-launch', 'skill-launch'].includes(name) ? 'Mission queued.'
        : name === 'workspace-consult' ? 'Model response ready.'
          : name === 'project-handoff' ? 'Continuation ready.'
            : name.endsWith('preview') ? 'Preview ready.' : 'Station saved the request.';
      if (!quiet) report(message);
      await poll();
    }
    return result;
  } catch (error) {
    report(error.message, true);
  }
}

function label(pin) {
  if (!pin) return 'Awaiting signed custody';
  if (pin === snapshot.identity.pin) return snapshot.identity.label;
  return snapshot.profile.peers.find((peer) => peer.pin === pin)?.label ?? pin.slice(0, 12);
}

function formData(form) {
  return Object.fromEntries(new FormData(form));
}

function mission() {
  const data = formData(element('launch'));
  return {
    kind: data.kind,
    protected: data.protected === 'on',
    input: data.kind === 'search'
      ? { query: data.query, limit: Number(data.limit) }
      : { project: data.project, probe: { id: data.probeId, value: data.probeValue }, report: data.report },
  };
}

function setList(id, values, map) {
  element(id).replaceChildren(...values.map(map));
}

function renderLiveWork(state) {
  const active = activeRuns(state);
  const work = active.map((run) => {
    const ref = run.mission?.input?.ref;
    const installed = state.packages.find(({ ref: listed }) => listed.digest === ref?.digest);
    const title = run.workspace?.dot ?? installed?.manifest.title ?? ref?.id ?? run.planVersion?.definition.name ?? 'Mission';
    const station = run.holder ? label(run.holder) : 'Awaiting assignment';
    return { id: run.id, title, station, state: run.state, operation: run.platform?.current?.name, passport: run.agentId };
  });
  const key = JSON.stringify(work);
  if (key === liveWorkKey) return;
  liveWorkKey = key;
  element('live-work-empty').hidden = Boolean(active.length);
  setList('live-work-list', work, (job) => {
    const row = text('li', '', 'work-item');
    row.dataset.state = job.state;
    const details = text('div', '');
    const status = job.state.replaceAll('-', ' ');
    details.append(text('strong', job.title), text('p', [job.station, status, job.operation].filter(Boolean).join(' · '), 'muted'),
      text('p', job.passport ? 'Passport ' + job.passport : 'Awaiting Passport', 'work-passport'));
    const view = button('Open run', () => {
      selected = job.id;
      render(snapshot);
      shell.inspect();
    }, 'quiet-button');
    view.dataset.focusKey = 'live-' + job.id;
    row.append(text('span', '', 'work-dot'), details, view);
    return row;
  });
}

function currentRun() {
  return snapshot?.runs.find(({ id }) => id === selected);
}

function showJourney(id) {
  journeyRun = id;
  sessionStorage.setItem(journeyKey, id);
  if (journeySignature) element('agent-journey-mount').replaceChildren();
  journeySignature = undefined;
  shell.inspect(false);
  shell.show('airport');
  if (snapshot) updateJourney(snapshot);
}

function closeJourney() {
  journeyRun = null;
  sessionStorage.removeItem(journeyKey);
  updateJourney(snapshot);
  document.querySelector('[data-view="airport"][aria-current]')?.focus();
}

function updateJourney(state) {
  const mount = element('agent-journey-mount');
  const run = state?.runs.find(({ id }) => id === journeyRun);
  const signature = journeyRun ? JSON.stringify([run, state?.identity.label, state?.profile.peers.map(({ pin, label }) => [pin, label])]) : null;
  if (journeySignature === signature) return;
  journeySignature = signature;
  mount.hidden = !journeyRun;
  if (!journeyRun) { mount.replaceChildren(); return; }
  if (!run) { mount.replaceChildren(text('p', 'Waiting for the saved run to appear.', 'muted')); return; }
  renderAgentJourney(mount, { state, run, close: closeJourney, openRun: (id) => {
    selected = id;
    shell.show('activity');
    render(snapshot);
    element('run-heading').focus();
  } });
}

function signedDetails(id, values, render) {
  const wrapper = element(id);
  const existing = new Map([...wrapper.querySelectorAll(':scope > details[data-signature]')].map((node) => [node.dataset.signature, node]));
  const records = values.map((record) => {
    const fresh = render(record);
    const kept = existing.get(record.signature);
    if (!kept) {
      fresh.dataset.signature = record.signature;
      return fresh;
    }
    // Keep the same element so focus and the owner's open or closed choice survive a refresh.
    const summary = kept.querySelector(':scope > summary');
    const next = fresh.querySelector(':scope > summary');
    if (summary && next && summary.textContent !== next.textContent) summary.textContent = next.textContent;
    const body = [...fresh.childNodes].filter((node) => node !== next);
    const current = [...kept.childNodes].filter((node) => node !== summary);
    if (body.map((node) => node.outerHTML ?? node.textContent).join('') !== current.map((node) => node.outerHTML ?? node.textContent).join('')) {
      for (const node of current) node.remove();
      kept.append(...body);
    }
    kept.className = fresh.className;
    return kept;
  });
  const children = [...wrapper.children];
  if (children.length !== records.length || children.some((node, index) => node !== records[index])) wrapper.replaceChildren(...records);
  return records.length;
}

function when(iso) {
  const time = Date.parse(iso);
  return Number.isFinite(time) ? new Date(time).toLocaleString() : '';
}

function visaDetails(visa, run) {
  const pane = document.createElement('details');
  pane.className = 'visa-record';
  const terms = visa.payload.capability;
  const requested = run.planVersion?.definition.steps.find(({ id }) => id === terms.plan?.step)?.input.report ?? run.mission?.input.report;
  const narrowed = requested === 'record' && terms.input.report === 'checks';
  const pin = run.visaStations?.[visa.payload.receiverPublicKey];
  const receiver = pin ? label(pin) : 'Unverified destination';
  const agent = terms.id === 'agent.run.v1';
  const operation = agent ? terms.input.operation : terms.id;
  const expires = Date.parse(visa.payload.expiresAt);
  const expiry = (Number.isFinite(expires) && expires <= Date.now() ? 'Expired ' : 'Expires ') + when(visa.payload.expiresAt);
  const scope = agent ? ['Project ' + terms.input.project, terms.input.commands.length ? 'Commands ' + terms.input.commands.join(', ') : 'No commands',
    terms.input.model ? 'Model ' + terms.input.model : 'No model']
    : [terms.input.backupId, narrowed ? 'Narrowed to checks only' : terms.input.report].filter(Boolean);
  const returns = agent && Array.isArray(terms.input.returns)
    ? (terms.input.returns.length ? terms.input.returns.join(', ') : 'None') : null;
  pane.append(text('summary', ['Visa for ' + receiver, operation, expiry].join(' · ')));
  const facts = document.createElement('dl');
  for (const [key, value] of [['Destination', receiver], ['Allowed operation', operation], ['Expiry', expiry], ['Scope', scope.join(' · ')],
    ...(returns ? [['Return fields', returns]] : [])]) {
    facts.append(text('dt', key), text('dd', value));
  }
  pane.append(facts, text('pre', JSON.stringify(visa, null, 2)));
  return pane;
}

const stageText = {
  queued: 'Queued on this Station', routing: 'Running on this Station', visiting: 'Visiting another Station',
  'waiting-station': 'Waiting for a destination Station', 'waiting-authority': 'Waiting for Lighthouse authority',
  paused: 'Paused', completed: 'Completed', verified: 'Verified', unverified: 'Finished without verification',
  cancelled: 'Cancelled', 'standby-approved': 'Standby approved',
};

function missionStory(run) {
  const rows = [['Stage', run.cancellation ? 'Cancellation requested' : stageText[run.state] ?? run.state.replaceAll('-', ' ')]];
  const finished = ['verified', 'completed', 'unverified', 'cancelled'].includes(run.state);
  if (run.holder && finished) rows.push(['Authority', 'Recorded holder ' + label(run.holder)]);
  else if (run.holder) rows.push(['Authority', run.holder === snapshot.identity.pin ? 'Held by this Station' : 'Held by ' + label(run.holder) + '. This copy is suspended.']);
  else if (run.state === 'visiting') rows.push(['Authority', 'Awaiting signed custody from the destination']);
  const hops = run.custody ?? [];
  if (hops.length) rows.push(['Custody', hops.length + (hops.length === 1 ? ' signed handoff' : ' signed handoffs')]);
  const recovery = hops.find(({ payload }) => payload?.type === 'custody-recovery');
  if (recovery) rows.push(['Recovery', 'Lighthouse transferred authority at epoch ' + recovery.payload.epoch]);
  else if (run.recovered) rows.push(['Recovery', 'Standby copy of this mission']);
  if (run.platform) rows.push(['Progress', run.platform.turn + (run.platform.turn === 1 ? ' turn committed' : ' turns committed')]);
  else if (run.steps?.length) rows.push(['Progress', run.steps.filter(({ state }) => ['complete', 'skipped'].includes(state)).length + ' of ' + run.steps.length + ' steps']);
  if (run.stage?.committedAt) rows.push(['Checkpoint', 'Saved ' + when(run.stage.committedAt)]);
  if (run.pending) rows.push(['Active Visa', 'Expires ' + when(run.pending.visa.payload.expiresAt)]);
  return rows;
}

function nextAction(state) {
  const agents = state.packages.filter(({ manifest }) => manifest.role === 'agent');
  const attention = state.runs.find((run) => run.state === 'paused' || run.state.startsWith('waiting'));
  if (attention) return { copy: (stageText[attention.state] ?? 'A mission needs attention') + '.', label: 'Open mission', run: attention.id };
  const live = activeRuns(state)[0];
  if (live) return { copy: 'A mission is in progress. Follow its authority and route.', label: 'Open mission', run: live.id };
  if (!agents.length) return { copy: 'Build and install a signed agent package to begin.', label: 'Open Creator', view: 'creator' };
  if (!state.runs.length) return { copy: 'Launch an installed agent under its approved scope.', label: 'Launch an agent', view: 'library' };
  const done = state.runs.find((run) => run.downloadable);
  if (done) return { copy: 'Review signed evidence and download the run record.', label: 'Review result', run: done.id };
  return { copy: 'Launch another approved agent.', label: 'Launch an agent', view: 'library' };
}
let nextStep;

function findingDetails(receipt) {
  const pane = document.createElement('details');
  const result = receipt.payload.result;
  const heading = result.status === 'restored' ? 'SQLite opened and probe matched · ' + receipt.payload.terms.input.backupId
    : result.status ?? (result.matches ? result.matches.length + (result.matches.length === 1 ? ' library match' : ' library matches') : 'Catalog finding');
  pane.append(text('summary', heading));
  if (result.record) pane.append(text('p', result.record.id + ' = ' + result.record.value, 'probe'));
  if (result.matches?.length) pane.append(text('p', result.matches.map(({ path }) => path).join(', '), 'probe'));
  pane.append(text('pre', JSON.stringify(receipt, null, 2)));
  return pane;
}

function renderInspector(run, title, state, error) {
  element('inspection-empty').hidden = Boolean(run);
  element('inspection-run').hidden = !run;
  if (!run) return;
  element('inspection-title').textContent = title;
  const stateLabel = element('inspection-state');
  stateLabel.textContent = state[0].toUpperCase() + state.slice(1);
  stateLabel.dataset.runState = run.state;
  const facts = [['Holder', label(run.holder)], ['Mission', run.id], ['Passport', run.agentId]].filter(([, value]) => value);
  element('inspection-facts').replaceChildren(...facts.flatMap(([key, value]) => [text('dt', key), text('dd', value)]));
  element('inspection-error').textContent = error;
  const story = missionStory(run);
  element('inspection-story').replaceChildren(...story.flatMap(([key, value]) => [text('dt', key), text('dd', value)]));
  const portableRoute = (run.platform?.routes ?? []).map(({ payload }) =>
    [payload.event, payload.detail.target ? label(payload.detail.target) : '', payload.detail.reason ?? payload.detail.code]);
  const route = (portableRoute.length ? portableRoute : (run.attempts ?? []).map((step) =>
    [label(step.pin), step.status, step.code])).slice(-6);
  setList('inspection-route', route, (step) => text('li', step.filter(Boolean).join(' · ')));
  if (!route.length) element('inspection-route').append(text('li', 'No route recorded yet.', 'muted'));
  const visas = signedDetails('inspection-visas', run.visas ?? [], (visa) => visaDetails(visa, run));
  const findings = signedDetails('inspection-findings', run.findings ?? [], findingDetails);
  element('inspection-no-records').hidden = Boolean(visas || findings);
}

function renderRun(run) {
  const detail = element('run');
  detail.hidden = !run;
  if (!run) { renderInspector(); return; }
  if (run.state !== 'queued' && element('notice').textContent === 'Mission queued.') report('');
  element('run-heading').textContent = run.planVersion?.definition.name ?? (run.mission?.kind === 'agent'
    ? run.mission.input.ref.id + ' · ' + run.mission.input.ref.version : run.mission?.kind === 'restore'
      ? 'Restore mission' : run.mission?.kind === 'search' ? 'Library search mission' : 'Queued mission');
  const pairs = [
    ['State', run.cancellation ? 'Cancellation requested' : run.state],
    ['Mission ID', run.id],
    ['Passport ID', run.agentId],
    ['Authority holder', label(run.holder)],
    ['Epoch', run.authorityEpoch ?? 'Local'],
  ];
  if (run.planVersion) pairs.push(['Plan revision', run.planVersion.revision], ['Plan fingerprint', run.planVersion.digest]);
  if (run.workspace?.dot) pairs.push(['Dot revision', run.workspace.dot + ' ' + run.workspace.revision]);
  if (run.workspace?.skill) pairs.push(['Skill revision', run.workspace.skill + ' ' + run.workspace.revision]);
  if (run.pending) pairs.push(['Active Visa', run.pending.visa.payload.capability.id], ['Approved target', run.pending.target]);
  element('run-facts').replaceChildren(...pairs.flatMap(([key, value]) => [text('dt', key), text('dd', value)]));
  element('run-story').replaceChildren(...missionStory(run).flatMap(([key, value]) => [text('dt', key), text('dd', value)]));
  element('run-error').textContent = run.error ? run.error.code + '. ' + run.error.message : '';
  renderInspector(run, element('run-heading').textContent, pairs[0][1], element('run-error').textContent);
  element('retry').hidden = run.damaged || run.state !== 'paused';
  element('cancel').hidden = run.damaged || ['verified', 'completed', 'unverified', 'cancelled'].includes(run.state);
  element('download-record').hidden = !run.downloadable;
  element('run-journey-button').hidden = run.mission?.kind !== 'agent';
  element('save-finding').hidden = !run.downloadable || run.state !== 'completed' || run.mission?.kind !== 'agent' || !Object.keys(run.platform?.output ?? {}).length;
  renderPortable(run, label, text);
  setList('step-progress', run.steps ?? [], (step) => {
    const row = text('li', '', 'step');
    row.dataset.state = step.state;
    row.append(text('strong', step.id + ' · ' + step.state));
    if (step.outputs && Object.keys(step.outputs).length) {
      row.append(text('p', Object.entries(step.outputs).map(([name, value]) => name + ' = ' + value).join(' · ')));
    }
    if (step.state === 'skipped') row.append(text('p', 'The condition evaluated to false.', 'muted'));
    return row;
  });
  setList('route', run.attempts ?? [], (step) => text('li', [step.step, label(step.pin), step.target,
    step.status + ' (' + step.code + ')'].filter(Boolean).join(' · ')));
  signedDetails('visas', run.visas ?? [], (visa) => visaDetails(visa, run));
  const records = signedDetails('findings', run.findings ?? [], findingDetails);
  if (!records) element('findings').append(text('p', 'Findings appear after an approved visit returns.', 'muted'));
  renderOutcome(run);
}

const verifications = new Map();
const verifyKey = (run) => [run.id, run.state, run.findings?.length ?? 0, run.custody?.length ?? 0, run.downloadable].join(':');
const settledStates = ['verified', 'completed', 'unverified', 'cancelled'];

function stationOf(run, wire) {
  const pin = run.visaStations?.[wire];
  return pin ? label(pin) : 'an unpaired Station';
}

// Plain wording for recorded attempt statuses. Codes stay in expandable details.
const attemptText = {
  offline: 'Station was offline', declined: 'Station declined', returned: 'Returned a signed finding',
  'no-finding': 'Returned without a finding', reclaimed: 'Visit closed and reclaimed', superseded: 'Superseded after recovery',
};
const outcomeText = { verified: 'Verified restore', completed: 'Completed', unverified: 'Finished without a verified result', cancelled: 'Cancelled' };
const stepText = { complete: 'Completed', skipped: 'Skipped', running: 'Running', pending: 'Not started', blocked: 'Blocked', cancelled: 'Cancelled' };

function details(summary, value) {
  const pane = document.createElement('details');
  pane.append(text('summary', summary), text('pre', typeof value === 'string' ? value : JSON.stringify(value, null, 2)));
  return pane;
}

// Name a custody recipient from fields in the record: Visa receivers, then the Passport's standby.
function custodyTarget(run, wire) {
  if (run.visaStations?.[wire]) return label(run.visaStations[wire]);
  if (wire && wire === run.passport?.payload?.recovery?.standby?.payload?.receiver) return 'the approved standby Station';
  return 'a Station named only by key in this record';
}

// Custody hops carry an index but no time, so they are listed in signed order without times.
function custodyEvents(run) {
  return (run.custody ?? []).map(({ payload }) => payload?.type === 'custody-recovery'
    ? 'Hop ' + payload.index + ': the Lighthouse moved authority to ' + custodyTarget(run, payload.to) + ' (authority epoch ' + payload.epoch + ')'
    : 'Hop ' + payload?.index + ': signed handoff to ' + custodyTarget(run, payload?.to));
}

function timedEvents(run) {
  const events = [];
  if (run.createdAt) events.push([run.createdAt, 'Mission queued on ' + snapshot.identity.label]);
  if (run.stage?.committedAt) events.push([run.stage.committedAt, 'Destination saved its checkpoint']);
  for (const { payload } of run.findings ?? []) {
    events.push([payload.completedAt, 'Signed finding completed by ' + stationOf(run, payload.station)]);
  }
  return events.filter(([time]) => Number.isFinite(Date.parse(time))).sort(([a], [b]) => Date.parse(a) - Date.parse(b));
}

function timelineGroup(title, items, note) {
  const group = text('li', '', 'timeline-group');
  group.append(text('strong', title));
  if (note) group.append(text('p', note, 'muted'));
  const list = document.createElement('ol');
  list.append(...items.map((item) => item instanceof Node ? item : text('li', item)));
  group.append(list);
  return group;
}

function renderTimeline(run) {
  const groups = [];
  const timed = timedEvents(run);
  if (timed.length) {
    groups.push(timelineGroup('Timed events', timed.map(([time, copy]) => {
      const row = text('li', '');
      const stamp = text('time', when(time));
      stamp.dateTime = time;
      row.append(stamp, text('span', ' · ' + copy));
      return row;
    }), 'Ordered by the times saved in signed records.'));
  }
  const custody = custodyEvents(run);
  if (custody.length) groups.push(timelineGroup('Authority chain', custody, 'Signed hop order. Hops carry no time.'));
  const attempts = (run.attempts ?? []).map((step) => {
    const row = text('li', [step.step, label(step.pin) + ' for ' + step.target, attemptText[step.status] ?? 'Recorded'].filter(Boolean).join(' · '));
    row.append(details('Recorded code', step.code));
    return row;
  });
  if (run.pending) attempts.push(text('li', 'Current Visa: ' + label(run.pending.pin) + ' for ' + run.pending.target + ' (not yet settled)'));
  if (attempts.length) groups.push(timelineGroup('Visit attempts', attempts, 'Recorded order. Attempts carry no time.'));
  const routes = (run.platform?.routes ?? []).map(({ payload }) =>
    [payload.event, payload.detail?.target ? label(payload.detail.target) : ''].filter(Boolean).join(' · '));
  if (routes.length) groups.push(timelineGroup('Agent route', routes, 'Recorded order.'));
  element('run-timeline').replaceChildren(...groups);
  if (!groups.length) element('run-timeline').append(text('li', 'No events recorded yet.', 'muted'));
}

function verifiedFacts(result) {
  const recoveries = Number.isInteger(result.recoveryHops) ? result.recoveryHops : 0;
  const rows = [
    ['Mission', result.missionId ?? result.id],
    ['Passport', result.agentId],
    ['Result', outcomeText[result.outcome] ?? 'Recorded outcome'],
    ['Lighthouse recoveries', recoveries === 0 ? 'None' : recoveries === 1 ? 'Once' : recoveries + ' times'],
    ['Authority attestation', result.attested ? 'Lighthouse attestation included' : 'No Lighthouse attestation'],
  ];
  if (result.kind === 'agent') {
    rows.push(['Operation', result.operation], ['Committed turns', String(result.turns ?? 0)]);
  } else if (Array.isArray(result.steps)) {
    rows.push(['Permitted steps', result.steps.map(({ id, state }) => id + ': ' + (stepText[state] ?? 'Recorded')).join(' · ') || 'None']);
  }
  const facts = document.createElement('dl');
  for (const [key, value] of rows) facts.append(text('dt', key), text('dd', value ?? '—'));
  return facts;
}

function renderOutcome(run) {
  renderTimeline(run);
  const done = run.steps?.filter(({ state }) => ['complete', 'skipped'].includes(state)) ?? [];
  const last = run.attempts?.at(-1);
  const rows = [
    ['Result', run.cancellation ? 'Cancellation requested' : stageText[run.state] ?? 'Recorded'],
    ['Last recorded holder', run.holder ? label(run.holder) : 'No signed custody recorded'],
    ['Intended destination', run.pending ? label(run.pending.pin) + ' for ' + run.pending.target + ' (Visa active)'
      : last ? label(last.pin) + ' for ' + last.target + ' · ' + (attemptText[last.status] ?? 'Recorded') : 'None recorded'],
    ['Completed steps', run.platform ? run.platform.turn + (run.platform.turn === 1 ? ' committed turn' : ' committed turns')
      : run.steps?.length ? done.map(({ id }) => id).join(', ') || 'None yet' : (run.findings?.length ?? 0) + ' signed findings'],
  ];
  if (run.error) {
    rows.push(['Recoverable failure', run.error.message + (run.state === 'paused' && !run.damaged ? ' Retry is available.' : '')]);
  }
  const check = verifications.get(run.id);
  if (check && check.key !== verifyKey(run)) verifications.delete(run.id);
  const current = verifications.get(run.id);
  rows.push(['Signature check', current?.status === 'verified' ? 'Verified against this Station\'s pinned identities'
    : current?.status === 'pending' ? 'Checking' : current ? 'Not verified' : 'Not checked in this console']);
  element('run-outcome').replaceChildren(...rows.flatMap(([key, value]) => [text('dt', key), text('dd', value)]));
  const control = element('verify-mission-result');
  control.hidden = !run.downloadable;
  control.disabled = current?.status === 'pending';
  const region = element('verify-mission-status');
  const machine = [];
  if (run.error) machine.push(details('Recorded failure code', run.error.code));
  if (!current) return region.replaceChildren(...machine);
  if (current.status === 'pending') return region.replaceChildren(text('p', 'Checking the signed run record.'));
  if (current.status !== 'verified') {
    return region.replaceChildren(text('p', 'Not verified. ' + (current.message || 'The signature did not validate against a pinned identity.'), 'failure'), ...machine);
  }
  region.replaceChildren(text('p', 'Signature verified', 'verified-badge'), verifiedFacts(current.result),
    details('Verification facts (machine values)', current.result), ...machine);
}

async function verifyMission() {
  const run = currentRun();
  if (!run?.downloadable) return;
  const key = verifyKey(run);
  verifications.set(run.id, { key, status: 'pending' });
  renderOutcome(run);
  const result = await action('verify-result', { id: run.id }, { quiet: true });
  const message = result ? 'The Station did not confirm the signed record.' : element('notice').textContent;
  const passed = result?.verified === true;
  verifications.set(run.id, passed ? { key, status: 'verified', result } : { key, status: 'failed', message, result });
  const shown = currentRun();
  if (shown) renderOutcome(shown);
}

function render(state) {
  const focused = document.activeElement?.dataset?.focusKey;
  renderState(state);
  if (focused && document.activeElement === document.body) document.querySelector(`[data-focus-key="${CSS.escape(focused)}"]`)?.focus();
}

function renderState(state) {
  snapshot = state;
  nextStep = nextAction(state);
  element('overview-next').hidden = false;
  element('overview-next-text').textContent = nextStep.copy;
  element('overview-next-action').textContent = nextStep.label;
  updateBuilder(state.plans, state.stepOutputs);
  batchConsole.update(state);
  updatePlatform(state);
  updateJourney(state);
  element('station-name').textContent = state.identity.label;
  element('station-version').textContent = state.release;
  element('overview-station').textContent = state.identity.label + ' · ' + state.resources.platform + ' ' + state.resources.arch;
  element('overview-agents').textContent = state.packages.filter(({ manifest }) => manifest.role === 'agent').length;
  element('overview-runs').textContent = activeRuns(state).length;
  element('overview-peers').textContent = state.profile.peers.length;
  element('overview-capacity').textContent = state.resources.capacity;
  element('overview-network-empty').hidden = Boolean(state.profile.peers.length);
  setList('overview-network', [state.identity, ...state.profile.peers], ({ label: name, pin }) => {
    const row = text('li', '');
    const dot = text('span', '', 'network-dot' + (pin !== state.identity.pin ? ' peer' : ''));
    dot.setAttribute('aria-hidden', 'true');
    row.append(dot, text('span', name));
    return row;
  });
  element('overview-recent-empty').hidden = Boolean(state.runs.length);
  setList('overview-recent', state.runs.slice(0, 5), (run) => {
    const row = text('li', '');
    const copy = text('div', '');
    const status = text('span', run.state.replaceAll('-', ' '), 'muted');
    status.dataset.state = run.state;
    const title = run.planVersion?.definition.name ?? run.mission?.input?.ref?.id ?? run.mission?.kind ?? 'Mission';
    copy.append(text('strong', title), text('p', run.id, 'work-passport'));
    row.append(copy, status, Object.assign(button('Inspect', () => {
      selected = run.id;
      render(snapshot);
      shell.show('activity');
    }, 'quiet-button'), { title: 'Inspect ' + title }));
    row.lastChild.dataset.focusKey = 'recent-' + run.id;
    return row;
  });
  element('identity').textContent = JSON.stringify(state.identity, null, 2);
  setList('peers', state.profile.peers, (peer) => {
    const row = text('li', peer.label + ' · ' + peer.endpoint);
    row.append(button('Unpair', () => {
      if (window.confirm('Revoke trust for ' + peer.label + '?')) void action('unpair', { pin: peer.pin });
    }));
    return row;
  });
  setList('approvals', state.profile.approvals, (grant) => text('li', grant.id + ' · ' + grant.folder));
  setList('schedules', state.profile.schedules, (schedule) => {
    const plan = schedule.plan?.payload;
    const title = plan ? `${plan.definition.name} · revision ${plan.revision}` : schedule.kind;
    const row = text('li', title + ' every ' + schedule.interval / 60 + ' min ');
    row.append(button('Remove', () => action('unschedule', { id: schedule.id })));
    return row;
  });
  const recovery = state.profile.recovery;
  element('overview-recovery').textContent = recovery ? 'Recovery standby · ' + label(recovery.standby) : 'Recovery standby can be configured in Stations.';
  element('recovery').textContent = recovery
    ? 'Standby ' + label(recovery.standby) + ', Lighthouse ' + label(recovery.lighthouse) + ', lease ' + recovery.leaseSeconds + ' seconds.'
    : 'Choose paired Stations to protect a mission.';
  if (!currentRun()) selected = state.runs[0]?.id;
  setList('runs', state.runs, (run) => {
    const control = button([run.planVersion?.definition.name, run.id.slice(0, 8), run.state].filter(Boolean).join(' · '), () => {
      selected = run.id;
      render(snapshot);
    }, 'run-choice');
    if (selected === run.id) control.setAttribute('aria-current', 'true');
    control.dataset.focusKey = 'run-' + run.id;
    return control;
  });
  if (!state.runs.length) element('runs').append(text('p', 'Launch a mission to begin a run history.', 'muted'));
  renderRun(currentRun());
  updateSetup(state);
  renderLiveWork(state);
  setList('visits', state.visits, (visit) => {
    const card = document.createElement('article');
    card.className = 'visit';
    const fenced = visit.state === 'fenced';
    const visitState = { fenced: 'Fenced', returned: 'Returned', checkpointed: 'Checkpoint saved', reserved: 'Reserved' }[visit.state] ?? 'Recorded';
    card.dataset.state = visit.state;
    const badge = text('span', visitState, 'visit-status');
    badge.setAttribute('role', 'status');
    badge.setAttribute('aria-label', 'Visit status: ' + visitState);
    const heading = text('strong', visit.capability.id + ' · ');
    heading.append(badge);
    card.append(heading, text('p', 'Mission ' + visit.capability.missionId, 'muted'));
    if (visit.stage) card.append(text('p', 'Checkpoint saved at ' + when(visit.stage.committedAt)));
    if (fenced) {
      card.append(text('p', 'The Lighthouse moved authority for this mission to another Station' +
        (visit.error?.at ? ' (recorded ' + when(visit.error.at) + ')' : '') +
        '. This Station is retired from the visit and cannot continue it.', 'visit-fenced'));
    } else if (visit.error) {
      card.append(text('p', visit.error.message ?? 'The visit stopped with a recorded error.', 'failure'), details('Recorded error code', visit.error.code));
    }
    if (visit.retirement) {
      const receipt = document.createElement('details');
      receipt.append(text('summary', 'Signed retirement'), text('pre', JSON.stringify(visit.retirement, null, 2)));
      card.append(receipt);
    }
    if (visit.state === 'checkpointed') card.append(button('Continue verification', () => action('release-visit', { id: visit.id })));
    return card;
  });
  if (!state.visits.length) element('visits').append(text('p', 'Approved arrivals will appear here.', 'muted'));
}

async function refresh() {
  if (updatePending) return;
  if (!bearer) {
    element('connection').textContent = 'Sign in locally';
    return report('Open the private link in operator-link.txt.', true);
  }
  updatePending = true;
  try {
    const state = await api('/api/state');
    stationTools.update(state);
    updateCreator(state.models, state);
    void updateWorkspaceLayout(state);
    updateLibrary(state.packages);
    const serialized = JSON.stringify(state);
    if (serialized !== lastState) {
      lastState = serialized;
      render(state);
    }
    element('connection').textContent = 'Station online';
    element('connection').dataset.status = 'online';
  } catch (error) {
    element('connection').textContent = 'Disconnected';
    element('connection').dataset.status = 'offline';
    report(error.message, true);
  } finally {
    updatePending = false;
  }
}

element('kind').addEventListener('change', () => {
  const restoring = element('kind').value === 'restore';
  element('restore-fields').hidden = !restoring;
  element('search-fields').hidden = restoring;
});
element('launch').addEventListener('submit', (event) => { event.preventDefault(); void action('launch', mission()); });
element('schedule').addEventListener('click', () => action('schedule', { ...mission(), interval: Number(formData(element('launch')).interval) * 60 }));
element('pair').addEventListener('submit', (event) => {
  event.preventDefault();
  const data = formData(event.target);
  try { void action('pair', { peer: JSON.parse(data.record), verifiedPin: data.pin }); }
  catch { report('Enter the peer identity as JSON.', true); }
});
for (const form of document.querySelectorAll('form[data-action]')) {
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const formValues = formData(form);
    try { void action(form.dataset.action, formValues.record ? JSON.parse(formValues.record) : formValues); }
    catch { report('Enter the policy as JSON.', true); }
  });
}
for (const command of ['retry', 'cancel']) {
  element(command).addEventListener('click', () => {
    const run = currentRun();
    if (run) void action(command, { id: run.id, slot: run.slot });
  });
}
element('overview-next-action').addEventListener('click', () => {
  if (!nextStep) return;
  if (nextStep.run) {
    selected = nextStep.run;
    render(snapshot);
    shell.show('activity');
    element('run-heading').setAttribute('tabindex', '-1');
    element('run-heading').focus();
  } else {
    shell.show(nextStep.view);
    document.querySelector(`[data-page="${nextStep.view}"] h2`)?.setAttribute('tabindex', '-1');
    document.querySelector(`[data-page="${nextStep.view}"] h2`)?.focus();
  }
});
element('verify-mission-result').addEventListener('click', () => { void verifyMission(); });
async function downloadRecord(id) {
  try {
    const record = await api('/api/run-record/' + id);
    const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2) + '\n'], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'superagent-' + id + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    report(error.message, true);
  }
}
element('download-record').addEventListener('click', () => {
  const run = currentRun();
  if (run?.downloadable) void downloadRecord(run.id);
});
element('save-finding').addEventListener('click', () => {
  const run = currentRun();
  if (element('save-finding').hidden || !run) return;
  findingRun = { sourceRun: run.id, projectId: run.mission.input.project };
  element('finding-preview').reset();
  element('finding-project').textContent = findingRun.projectId;
  element('finding-memory-review').hidden = true;
  element('finding-memory-fields').replaceChildren(...Object.keys(run.platform.output).map((name) => {
    const label = text('label', name);
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox'; checkbox.name = 'field'; checkbox.value = name;
    label.prepend(checkbox);
    return label;
  }));
  element('finding-memory').showModal();
});
element('finding-preview').addEventListener('input', () => { element('finding-memory-review').hidden = true; });
element('finding-preview').addEventListener('submit', async (event) => {
  event.preventDefault();
  const current = findingRun;
  const form = event.target;
  const data = new FormData(form);
  const requested = JSON.stringify([...data]);
  const preview = await action('project-finding-preview', { ...current, scope: data.get('scope'), fields: data.getAll('field') });
  if (!preview || findingRun !== current || !element('finding-memory').open || requested !== JSON.stringify([...new FormData(form)])) return;
  const review = element('finding-memory-review');
  review.replaceChildren(text('pre', JSON.stringify(JSON.parse(preview.payload.entry.text), null, 2)),
    button('Save approved fields', async () => {
      if (await action('project-finding-approve', { projectId: current.projectId, preview })) {
        element('finding-memory').close();
        report('Finding saved to project context.');
      }
    }, 'primary'));
  review.hidden = false;
});
const updateBuilder = wireMissionBuilder({ api, action, button, report, refresh, text });
const updatePlatform = wirePlatform({ action, report, text, onSend: showJourney });
const shell = wireShell();
element('run-journey-button').addEventListener('click', () => {
  const run = currentRun();
  if (run) showJourney(run.id);
});
const updateWorkspaceLayout = wireWorkspaceLayout({ action, shell, button, report, text });
const updateCreator = wireCreator({ action, button, report, text, downloadRecord, onInstall: () => stationTools.refreshListing() });
const automation = wireAutomation({ request: (name, data) => api('/api/action', { action: name, data }),
  button, report, text, enabled: Boolean(bearer) });
wireConnections({ request: (name, data) => api('/api/action', { action: name, data }),
  button, report, text, enabled: Boolean(bearer) });
const updateLibrary = wireLibrary({ action, button, report, text, enabled: Boolean(bearer) });
const batchConsole = wireBatch({ action, button, report, text, openRun(id) {
  if (!snapshot?.runs.some((run) => run.id === id)) return report('Open this mission by ID through the CLI.');
  selected = id;
  render(snapshot);
  shell.show('activity');
} });
const stationTools = wireStationTools({ action, button, report, text, enabled: Boolean(bearer), onDots(dots) {
  batchConsole.setDots(dots);
  automation.setDots(dots);
} });

const modelSettings = element('model-connect');
function showModelFields() {
  const local = modelSettings.elements.provider.value === 'llama';
  element('model-local').hidden = !local;
  element('model-credential').hidden = local || modelSettings.elements.remember.checked;
  element('model-credential-reference').hidden = local || !modelSettings.elements.remember.checked;
  modelSettings.elements.apiKey.value = '';
}
modelSettings.elements.provider.addEventListener('change', showModelFields);
modelSettings.elements.remember.addEventListener('change', showModelFields);
modelSettings.addEventListener('submit', async (event) => {
  event.preventDefault();
  const { id, provider, model, endpoint, weights, apiKey, keyEnvironment, remember } = formData(modelSettings);
  modelSettings.elements.apiKey.value = '';
  const connection = { id, provider, model, ...(provider === 'llama'
    ? { endpoint, weights, chatTemplate: true } : remember ? { keyEnvironment } : { apiKey }) };
  if (await action(remember ? 'model-save' : 'model-connect', connection)) element('model-settings').close();
});
showModelFields();
// Load guided setup separately so the advanced console keeps working if it is unavailable.
let updateSetup = () => {};
import('./station-setup.js').then(({ wireStationSetup }) => {
  updateSetup = wireStationSetup({ action, text });
  if (snapshot) updateSetup(snapshot);
}).catch(() => { element('guided-setup-unavailable').hidden = false; });
let pollTimer;
let pollEpoch = 0;
async function poll() {
  clearTimeout(pollTimer);
  const epoch = ++pollEpoch;
  await refresh();
  if (bearer && epoch === pollEpoch) pollTimer = setTimeout(poll, document.hidden ? 18000 : activeRuns(snapshot).length ? 1300 : 6500);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && bearer) void poll(); });
void poll();
