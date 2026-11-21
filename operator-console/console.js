const element = (id) => document.getElementById(id);
const tokenKey = 'superagent-operator-secret';
if (/^#[a-f0-9]{64}$/.test(location.hash)) {
  sessionStorage.setItem(tokenKey, location.hash.slice(1));
  history.replaceState(null, '', '/');
}
const bearer = sessionStorage.getItem(tokenKey);
let snapshot;
let selected;
let updatePending = false;
let lastState;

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
  element('notice').textContent = message;
  element('notice').classList.toggle('failure', failure);
}

function button(label, callback, type = 'secondary') {
  const control = text('button', label, type);
  control.type = 'button';
  control.addEventListener('click', callback);
  return control;
}

async function action(name, data) {
  try {
    const result = await api('/api/action', { action: name, data });
    if (name === 'launch') selected = result.id;
    report(name === 'launch' ? 'Mission queued.' : 'Station saved the request.');
    await refresh();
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

function currentRun() {
  return snapshot?.runs.find(({ id }) => id === selected);
}

function renderRun(run) {
  const detail = element('run');
  detail.hidden = !run;
  if (!run) return;
  element('run-heading').textContent = run.mission?.kind === 'restore' ? 'Verified restore mission' : run.mission?.kind === 'search' ? 'Library search mission' : 'Queued mission';
  const pairs = [
    ['State', run.cancellation ? 'Cancellation requested' : run.state],
    ['Mission ID', run.id],
    ['Passport ID', run.agentId],
    ['Authority holder', label(run.holder)],
    ['Epoch', run.authorityEpoch ?? 'Local'],
  ];
  if (run.pending) pairs.push(['Active Visa', run.pending.visa.payload.capability.id], ['Approved target', run.pending.target]);
  element('run-facts').replaceChildren(...pairs.flatMap(([key, value]) => [text('dt', key), text('dd', value)]));
  element('run-error').textContent = run.error ? run.error.code + '. ' + run.error.message : '';
  element('retry').hidden = run.state !== 'paused';
  element('cancel').hidden = ['verified', 'completed', 'unverified', 'cancelled'].includes(run.state);
  setList('route', run.attempts ?? [], (step) => text('li', label(step.pin) + ' · ' + step.target + ' · ' + step.status + ' (' + step.code + ')'));
  const records = (run.findings ?? []).map((receipt) => {
    const pane = document.createElement('details');
    const result = receipt.payload.result;
    const heading = result.status === 'restored' ? 'SQLite opened and probe matched'
      : result.status ?? (result.matches ? result.matches.length + ' library matches' : 'Catalog finding');
    const visa = run.visas?.find((item) => item.payload.capability.id === receipt.payload.terms.id &&
      JSON.stringify(item.payload.capability.input) === JSON.stringify(receipt.payload.terms.input));
    pane.append(text('summary', heading), text('pre', JSON.stringify({ receipt, visa }, null, 2)));
    if (result.record) pane.prepend(text('p', result.record.id + ' = ' + result.record.value, 'probe'));
    return pane;
  });
  element('findings').replaceChildren(...(records.length ? records : [text('p', 'Findings appear after an approved visit returns.', 'muted')]));
}

function render(state) {
  snapshot = state;
  element('station-name').textContent = state.identity.label;
  element('identity').textContent = JSON.stringify(state.identity, null, 2);
  setList('peers', state.profile.peers, (peer) => text('li', peer.label + ' · ' + peer.endpoint));
  setList('approvals', state.profile.approvals, (grant) => text('li', grant.id + ' · ' + grant.folder));
  setList('schedules', state.profile.schedules, (schedule) => {
    const row = text('li', schedule.kind + ' every ' + schedule.interval / 60 + ' min ');
    row.append(button('Remove', () => action('unschedule', { id: schedule.id })));
    return row;
  });
  const recovery = state.profile.recovery;
  element('recovery').textContent = recovery
    ? 'Standby ' + label(recovery.standby) + ', Lighthouse ' + label(recovery.lighthouse) + ', lease ' + recovery.leaseSeconds + ' seconds.'
    : 'Choose paired Stations to protect a mission.';
  if (!currentRun()) selected = state.runs[0]?.id;
  setList('runs', state.runs, (run) => {
    const control = button(run.id.slice(0, 8) + ' · ' + run.state, () => {
      selected = run.id;
      render(snapshot);
    }, 'run-choice');
    if (selected === run.id) control.setAttribute('aria-current', 'true');
    return control;
  });
  if (!state.runs.length) element('runs').append(text('p', 'Launch a mission to begin a run history.', 'muted'));
  renderRun(currentRun());
  setList('visits', state.visits, (visit) => {
    const card = document.createElement('article');
    card.className = 'visit';
    card.append(text('strong', visit.capability.id + ' · ' + visit.state),
      text('p', 'Mission ' + visit.capability.missionId, 'muted'));
    if (visit.stage) card.append(text('p', 'Checkpoint saved at ' + visit.stage.committedAt));
    if (visit.error) card.append(text('p', visit.error.code, 'failure'));
    if (visit.state === 'checkpointed') card.append(button('Continue verification', () => action('release-visit', { id: visit.id })));
    return card;
  });
  if (!state.visits.length) element('visits').append(text('p', 'Approved arrivals will appear here.', 'muted'));
}

async function refresh() {
  if (updatePending) return;
  if (!bearer) return report('Open the private link in operator-link.txt.', true);
  updatePending = true;
  try {
    const state = await api('/api/state');
    const serialized = JSON.stringify(state);
    if (serialized !== lastState) {
      lastState = serialized;
      render(state);
    }
    element('connection').textContent = 'Station online';
  } catch (error) {
    element('connection').textContent = 'Disconnected';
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
void refresh();
if (bearer) setInterval(refresh, 1300);
