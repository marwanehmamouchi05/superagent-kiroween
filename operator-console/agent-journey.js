const SETTLED = new Set(['verified', 'completed', 'unverified', 'cancelled']);
const STATE_TEXT = {
  queued: 'Queued on the source Station', routing: 'In progress', visiting: 'Travelling to a Station',
  'waiting-station': 'Waiting for a destination Station', 'waiting-authority': 'Waiting for Lighthouse authority',
  paused: 'Paused', completed: 'Completed', verified: 'Verified', unverified: 'Finished without verification',
  cancelled: 'Cancelled', 'standby-approved': 'Standby approved',
};

function node(tag, value, css) {
  const el = document.createElement(tag);
  if (value !== undefined && value !== null) el.textContent = String(value);
  if (css) el.className = css;
  return el;
}

function when(iso) {
  const time = Date.parse(iso);
  return Number.isFinite(time) ? new Date(time).toLocaleString() : '';
}

function facts(rows) {
  const list = node('dl', '', 'aj-facts');
  for (const [key, value] of rows) {
    if (value === undefined || value === null || value === '') continue;
    const row = node('div', '', 'aj-fact');
    row.append(node('dt', key), node('dd', value));
    list.append(row);
  }
  return list;
}

function section(title, id) {
  const el = node('section', '', 'aj-section');
  const heading = node('h3', title);
  heading.id = id;
  el.setAttribute('aria-labelledby', id);
  el.append(heading);
  return el;
}

function pad(value, length) {
  return typeof value === 'string' && value.length > length ? value.slice(0, length) + '…' : value;
}

function visaSummary(visa, name) {
  const payload = visa?.payload;
  const terms = payload?.capability;
  if (!terms || typeof terms !== 'object') return null;
  const input = terms.input && typeof terms.input === 'object' ? terms.input : {};
  const agent = terms.id === 'agent.run.v1';
  const list = (value) => Array.isArray(value) ? (value.length ? value.join(', ') : 'None') : undefined;
  const expires = Date.parse(payload.expiresAt);
  const expired = Number.isFinite(expires) && expires <= Date.now();
  const rows = [
    ['Granting Station', name],
    ['Operation', agent ? (input.operation ?? terms.id) : terms.id],
    ['Expiry', Number.isFinite(expires) ? (expired ? 'Expired ' : 'Expires ') + when(payload.expiresAt) : undefined],
  ];
  if (agent) {
    rows.push(['Project', input.project], ['Commands', list(input.commands)], ['Delegation', list(input.delegates)],
      ['Model', input.model ? input.model : input.model === undefined ? undefined : 'None'],
      ['Output limits', input.returns === null ? 'Declared operation output'
        : Array.isArray(input.returns) ? (input.returns.length ? input.returns.join(', ') : 'No fields authorized') : undefined]);
  } else {
    rows.push(['Target', input.backupId], ['Report', input.report]);
  }
  return { rows, expired };
}

export function renderAgentJourney(container, { state, run, openRun, close } = {}) {
  const first = !container.querySelector('.agent-journey');
  const root = node('article', '', 'agent-journey');
  root.setAttribute('aria-labelledby', 'aj-title');
  container.replaceChildren(root);
  if (!state || !run) {
    root.append(node('p', 'No journey is selected.', 'aj-muted'));
    return;
  }

  const peers = Array.isArray(state.profile?.peers) ? state.profile.peers : [];
  const sourcePin = state.identity?.pin;
  const sourceName = state.identity?.label || 'This Station';
  const nameOf = (pin) => {
    if (!pin) return null;
    if (pin === sourcePin) return sourceName;
    const peer = peers.find((entry) => entry.pin === pin);
    return peer?.label ?? 'Unpaired Station ' + pad(pin, 12);
  };

  const hops = Array.isArray(run.custody) ? [...run.custody] : [];
  if (hops.every(({ payload }) => Number.isInteger(payload?.index))) hops.sort((a, b) => a.payload.index - b.payload.index);
  const settled = SETTLED.has(run.state);
  const atSource = Boolean(run.holder) && run.holder === sourcePin;
  const away = Boolean(run.holder) && !atSource;
  const recovered = hops.some(({ payload }) => payload?.type === 'custody-recovery');
  const waiting = typeof run.state === 'string' && run.state.startsWith('waiting');
  const travelling = run.state === 'visiting' && !run.holder;
  // The source only exposes a visiting holder after a signed delivery receipt.
  const admitted = run.state === 'visiting' && away;
  const pendingPin = run.pending?.pin;
  const intended = run.destination;
  const routes = run.platform?.routes ?? [];
  const lastMove = routes.findLast(({ payload }) => payload?.event === 'move')?.payload.detail?.target;
  const agent = (state.packages ?? []).find(({ ref }) => ref.digest === run.mission?.input?.ref?.digest)?.manifest.title;

  // Header.
  const head = node('header', '', 'aj-head');
  const title = node('h2', agent ? agent + ' · Journey' : 'Agent journey', 'aj-title');
  title.id = 'aj-title';
  title.tabIndex = -1;
  const status = node('p', admitted ? 'Admitted at ' + nameOf(run.holder)
    : STATE_TEXT[run.state] ?? String(run.state ?? '').replaceAll('-', ' '), 'aj-state');
  status.dataset.state = run.state;
  const actions = node('div', '', 'aj-actions');
  const open = node('button', 'Open run details');
  open.type = 'button';
  open.dataset.focusKey = 'journey-run-' + run.id;
  open.addEventListener('click', () => openRun?.(run.id));
  const closer = node('button', 'Close journey', 'aj-secondary');
  closer.type = 'button';
  closer.dataset.focusKey = 'journey-close-' + run.id;
  closer.addEventListener('click', () => close?.());
  actions.append(open, closer);
  head.append(node('div', '', 'aj-titles'), actions);
  head.firstChild.append(title, status);
  root.append(head);

  // Distinct waiting or paused notice.
  if (run.error || waiting || run.state === 'paused') {
    const notice = node('div', '', 'aj-notice');
    notice.setAttribute('role', 'status');
    notice.dataset.kind = waiting ? 'waiting' : 'paused';
    notice.append(node('strong', waiting ? 'Waiting' : 'Paused'));
    const detail = [run.error?.code, run.error?.message].filter(Boolean).join('. ');
    notice.append(node('span', detail || (waiting ? STATE_TEXT[run.state] : 'The run is paused. Open run details to review it.')));
    root.append(notice);
  }

  // Outcome summary that separates local completion, re-return, and travelling.
  let where;
  if (travelling) where = 'Waiting for the destination’s signed Bridge receipt.';
  else if (admitted) where = nameOf(run.holder) + ' confirmed arrival. The source copies remain suspended during the visit.';
  else if (settled && !hops.length && atSource) where = 'Local run on ' + sourceName + '.';
  else if (settled && hops.length > 0 && atSource) where = 'Returned to ' + sourceName + ' after ' + hops.length + ' confirmed ' + (hops.length === 1 ? 'hop' : 'hops') + '.';
  else if (settled && run.holder) where = 'Finished. Last recorded holder: ' + nameOf(run.holder) + '.';
  else if (settled) where = 'Finished. No holder is recorded.';
  else if (atSource && hops.length > 0) where = 'Back on ' + sourceName + '.';
  else if (atSource) where = 'Held by ' + sourceName + ' while its next action is prepared.';
  else if (run.state === 'queued') where = 'Waiting for the source Station to start the mission.';
  else where = 'No holder is recorded.';
  const summary = node('p', where, 'aj-summary');
  summary.dataset.mode = travelling ? 'travelling' : settled ? 'settled' : 'resting';
  root.append(summary);

  // Stations: source, intended, holder.
  const stations = section('Stations', 'aj-stations-h');
  const route = node('ol', '', 'aj-route');
  const addStation = (name, badges, kind) => {
    const item = node('li', '', 'aj-station');
    item.dataset.kind = kind;
    item.append(node('span', name, 'aj-name'));
    const tags = node('span', '', 'aj-tags');
    for (const badge of badges) tags.append(node('span', badge, 'aj-tag'));
    item.append(tags);
    route.append(item);
    return item;
  };
  const sourceBadges = ['Source'];
  if (atSource) sourceBadges.push('Current holder');
  addStation(sourceName, sourceBadges, 'source');

  const line = node('li', '', 'aj-bridge');
  line.setAttribute('aria-label', 'Bridge');
  line.append(node('span', '', 'aj-bridge-line'));
  const bridgeText = travelling ? 'Bridge · waiting for receipt' : admitted ? 'Bridge · arrival confirmed'
    : hops.length ? 'Bridge · ' + hops.length + ' confirmed ' + (hops.length === 1 ? 'handoff' : 'handoffs')
    : intended || pendingPin ? 'Bridge · no confirmed handoff' : 'Bridge';
  line.append(node('span', bridgeText, 'aj-bridge-text'));
  route.append(line);

  const shown = new Set([sourcePin]);
  const others = [];
  for (const pin of [intended, run.holder, pendingPin, lastMove]) if (pin && !shown.has(pin)) { shown.add(pin); others.push(pin); }
  if (!others.length) {
    const empty = node('li', atSource ? 'This Station' : 'Automatic placement is pending.', 'aj-station aj-empty');
    route.append(empty);
  }
  for (const pin of others) {
    const badges = [];
    if (pin === intended) badges.push('Selected destination');
    if (pin === run.holder) badges.push('Current holder');
    if (pin === pendingPin && pin !== run.holder) badges.push('Awaiting admission');
    if (!peers.some((peer) => peer.pin === pin)) badges.push('Not in paired list');
    addStation(nameOf(pin), badges, pin === run.holder ? 'holder' : 'planned');
  }
  stations.append(route);
  const holderRow = run.holder ? nameOf(run.holder)
    : (travelling ? 'Awaiting signed custody' : atSource ? sourceName : 'No holder recorded');
  stations.append(facts([
    ['Source', sourceName],
    ['Selected destination', intended ? nameOf(intended) : 'None selected'],
    ['Current holder', holderRow],
    ['Pending admission', pendingPin && pendingPin !== run.holder ? nameOf(pendingPin) : undefined],
  ]));
  const others2 = peers.filter((peer) => !shown.has(peer.pin));
  if (others2.length) {
    const paired = node('p', 'Other paired Stations: ' + others2.map((peer) => peer.label ?? pad(peer.pin, 12)).join(', '), 'aj-muted');
    stations.append(paired);
  }
  root.append(stations);

  // Custody.
  const custody = section('Confirmed custody', 'aj-custody-h');
  const standbyKey = run.passport?.payload?.recovery?.standby?.payload?.receiver;
  const target = (wire) => {
    const pin = run.visaStations?.[wire];
    if (pin) return nameOf(pin);
    if (wire && wire === run.passport?.payload?.issuerPublicKey) return sourceName;
    if (wire && wire === standbyKey) return 'the approved standby Station';
    return 'a Station named only by key';
  };
  if (hops.length) {
    const list = node('ol', '', 'aj-custody');
    hops.forEach(({ payload }, position) => {
      const item = node('li');
      const recovery = payload?.type === 'custody-recovery';
      item.dataset.kind = recovery ? 'recovery' : 'handoff';
      const text = recovery
        ? 'Lighthouse recovery moved authority to ' + target(payload.to) + (payload.epoch !== undefined ? ' (epoch ' + payload.epoch + ')' : '')
        : 'Signed handoff to ' + target(payload?.to);
      item.append(node('span', position + 1, 'aj-step'), node('span', text));
      list.append(item);
    });
    custody.append(list);
  } else {
    custody.append(node('p', admitted ? 'The Bridge recorded admission. The complete custody chain appears when the checkpoint returns.'
      : pendingPin || intended ? 'The custody chain will appear as transfers are confirmed.'
      : 'No custody handoff recorded.', 'aj-muted'));
  }
  root.append(custody);

  // Identity.
  const identity = section('Passport and mission', 'aj-id-h');
  identity.append(facts([['Passport', run.agentId], ['Mission ID', run.id]]));
  root.append(identity);

  // Latest applicable granted Visa.
  const visaSection = section('Granted Visa', 'aj-visa-h');
  const visas = Array.isArray(run.visas) ? run.visas : [];
  const focus = run.holder && run.holder !== sourcePin ? run.holder : pendingPin ?? intended;
  const applicable = visas.filter((visa) => {
    const pin = run.visaStations?.[visa?.payload?.receiverPublicKey];
    return focus ? pin === focus : Boolean(pin);
  });
  const latest = applicable.at(-1) ?? visas.at(-1);
  const summaryVisa = latest && visaSummary(latest, nameOf(run.visaStations[latest.payload.receiverPublicKey]));
  if (summaryVisa) {
    visaSection.append(facts(summaryVisa.rows));
    if (summaryVisa.expired) visaSection.append(node('p', 'This Visa has expired.', 'aj-warn'));
  } else {
    visaSection.append(node('p', focus ? 'No granted Visa from ' + nameOf(focus) + ' is recorded yet.' : 'No granted Visa is recorded yet.', 'aj-muted'));
  }
  root.append(visaSection);

  // Recorded route evidence from the platform, when present.
  const events = routes.slice(-4);
  if (events.length) {
    const evidence = section('Recent route events', 'aj-events-h');
    const list = node('ul', '', 'aj-events');
    for (const { payload } of events) {
      const detail = payload?.detail ?? {};
      list.append(node('li', [payload?.event, detail.target ? nameOf(detail.target) : '', detail.reason ?? detail.code].filter(Boolean).join(' · ')));
    }
    evidence.append(list);
    root.append(evidence);
  }

  if (recovered) root.dataset.recovered = 'true';
  if (first) title.focus({ preventScroll: false });
}
