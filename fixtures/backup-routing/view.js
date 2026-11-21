const find = (id) => document.getElementById(id);
const nodes = new Map();
const phase = find('mission-status');
const current = find('current-station');
const log = find('events');
let mode;
let done = false;

function name(pin) {
  return nodes.get(pin)?.label ?? 'Station';
}

function stationState(pin, text, state) {
  const node = nodes.get(pin);
  if (!node) return;
  node.detail.textContent = text;
  node.element.dataset.state = state;
}

function stations(roster) {
  for (const { pin, label, role } of roster) {
    const element = document.createElement('li');
    const title = document.createElement('strong');
    const subtitle = document.createElement('span');
    const detail = document.createElement('span');
    title.textContent = label;
    subtitle.textContent = role;
    detail.className = 'station-state';
    detail.textContent = 'Waiting';
    element.append(title, subtitle, detail);
    find('stations').append(element);
    nodes.set(pin, { element, label, detail });
  }
}

function addEvent(title, text, tone) {
  const row = document.createElement('li');
  const label = document.createElement('strong');
  const message = document.createElement('p');
  row.dataset.tone = tone ?? '';
  label.textContent = title;
  message.textContent = text;
  row.append(label, message);
  log.append(row);
}

function custody(pin) {
  current.textContent = 'Current Station · ' + name(pin);
  for (const [key, node] of nodes) {
    if (key === pin) node.element.setAttribute('aria-current', 'true');
    else node.element.removeAttribute('aria-current');
    if (node.element.dataset.state === 'current') stationState(key, 'Visited', 'ready');
  }
  stationState(pin, 'Holds execution authority', 'current');
}

function showFinding(receipt, pin) {
  const { scope, matched } = receipt.payload;
  if (scope.operation !== 'verify') {
    addEvent(name(pin), 'Returned a signed catalog with ' + receipt.payload.backups.length + ' backup ID.', 'good');
    return;
  }
  const verdict = matched === true ? 'Checksum matched' : matched === false ? 'Checksum mismatch' : 'Copy could not be verified';
  find('verification').textContent = verdict;
  find('finding').dataset.verdict = matched === true ? 'match' : 'review';
  find('backup-id').textContent = scope.backupId;
  find('verifier').textContent = name(pin);
  find('visa-scope').textContent = scope.report === 'match-only' ? 'Verify one copy and return the match'
    : 'Verify one copy and return the match and digest';
  find('checksum').textContent = scope.expected;
  find('signed-record').textContent = JSON.stringify(receipt, null, 2);
  find('finding-data').hidden = false;
  find('signature-details').hidden = false;
  addEvent(name(pin), verdict + ' for ' + scope.backupId + '.', matched ? 'good' : 'warning');
}

const feed = new EventSource('/events');
feed.onmessage = ({ data }) => {
  const event = JSON.parse(data);
  switch (event.type) {
    case 'topology':
      mode = event.mode;
      stations(event.stations);
      break;
    case 'mission':
      find('passport').textContent = event.agentId;
      find('passport').title = event.passport;
      find('mission-id').textContent = event.missionId;
      phase.textContent = 'Discovering';
      if (event.station) custody(event.station);
      else current.textContent = 'Resolving custody';
      break;
    case 'discovered':
      for (const offer of event.offers) stationState(offer.pin, 'Signed offer', 'ready');
      for (const failure of event.unavailable) stationState(failure.pin, failure.status, 'warning');
      find('intervention').hidden = mode !== 'interactive';
      phase.textContent = 'Offers received';
      addEvent('Discovery', event.offers.length + ' signed offers received from trusted Stations.');
      break;
    case 'archive-offline':
      find('intervention').hidden = true;
      stationState(event.station, 'Offline', 'warning');
      addEvent(name(event.station), 'The demo stopped this Station after discovery.', 'warning');
      break;
    case 'route':
      phase.textContent = 'Routing';
      if (event.status === 'offline') stationState(event.pin, 'Offline', 'warning');
      if (event.status === 'declined') stationState(event.pin, 'Declined', 'warning');
      addEvent(name(event.pin), event.why, ['offline', 'declined', 'unavailable'].includes(event.status) ? 'warning' : '');
      break;
    case 'visa': {
      const scope = event.scope.operation === 'catalog' ? 'Read the project’s backup catalog.'
        : 'Verify ' + event.scope.backupId + ' locally and return ' +
          (event.scope.report === 'match-only' ? 'a signed match result.' : 'a signed match result and measured digest.');
      addEvent(event.decision === 'narrowed' ? 'Narrower Visa accepted' : 'Visa granted',
        name(event.station) + '. ' + scope, 'good');
      break;
    }
    case 'custody':
      custody(event.station);
      phase.textContent = event.arrival ? 'Visiting' : 'Returned';
      addEvent('Custody', name(event.station) + ' holds the original Passport.');
      break;
    case 'reconciling':
      for (const [pin, node] of nodes) {
        node.element.removeAttribute('aria-current');
        if (node.element.dataset.state === 'current') stationState(pin, 'Last confirmed holder', 'ready');
      }
      current.textContent = 'Reconciling custody with ' + name(event.station);
      phase.textContent = 'Handoff pending';
      addEvent('Handoff pending', 'The route is paused until the Bridge confirms custody.', 'warning');
      break;
    case 'finding':
      showFinding(event.receipt, event.station);
      break;
    case 'done':
      done = true;
      phase.textContent = event.status === 'verified' ? 'Verified' : event.status === 'paused' ? 'Paused' : 'No match';
      phase.dataset.finished = event.status;
      feed.close();
      break;
  }
};
feed.onerror = () => {
  if (!done) phase.textContent = 'View disconnected';
};
