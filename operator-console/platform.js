const element = (id) => document.getElementById(id);
const scalarTypes = new Set(['string', 'integer', 'boolean']);

function typedInput(container, json, title) {
  const fields = document.createElement('fieldset');
  fields.hidden = true;
  container.append(fields);
  let schema;

  function read() {
    try {
      const value = JSON.parse(json.value);
      return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch { return null; }
  }

  function populate() {
    if (!schema) return;
    const value = read();
    fields.disabled = !value || Object.entries(value).some(([name, entry]) => {
      const type = schema.properties[name]?.type;
      return type === 'integer' ? !Number.isSafeInteger(entry) : typeof entry !== type;
    });
    if (fields.disabled) return;
    for (const control of fields.querySelectorAll('[data-field]')) {
      const entry = value[control.dataset.field];
      control.value = entry === undefined ? '' : String(entry);
    }
  }

  json.addEventListener('input', populate);
  return (candidate) => {
    schema = candidate?.type === 'object' && Object.values(candidate.properties).every(({ type }) => scalarTypes.has(type))
      ? candidate : null;
    fields.hidden = !schema || !Object.keys(schema.properties).length;
    fields.replaceChildren();
    if (!schema || fields.hidden) return;
    const legend = document.createElement('legend');
    legend.textContent = title;
    fields.append(legend);
    for (const [name, spec] of Object.entries(schema.properties)) {
      const required = schema.required.includes(name);
      const label = document.createElement('label');
      const control = document.createElement(spec.type === 'boolean' ? 'select' : 'input');
      control.dataset.field = name;
      if (spec.type === 'boolean') {
        control.append(new Option('Choose', ''), new Option('True', 'true'), new Option('False', 'false'));
      } else if (spec.type === 'integer') {
        Object.assign(control, { type: 'number', step: '1', min: String(spec.min), max: String(spec.max) });
      } else {
        Object.assign(control, { type: 'text', maxLength: spec.maxLength });
      }
      control.addEventListener('input', () => {
        const value = read();
        if (!value || fields.disabled) return;
        const raw = control.value;
        if (raw === '' && spec.type !== 'string') delete value[name];
        else if (spec.type === 'integer') value[name] = /^-?\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : raw;
        else value[name] = spec.type === 'boolean' ? raw === 'true' : raw;
        json.value = JSON.stringify(value);
      });
      label.append(name + (required ? '' : ' · optional'), control);
      fields.append(label);
    }
    populate();
  };
}

const offerStatus = {
  eligible: 'Live offer accepted', APPROVAL_REQUIRED: 'Needs the Station owner’s approval',
  BRIDGE_OFFLINE: 'Bridge unavailable', RESOURCE: 'Incompatible or unavailable resources',
  RESOURCE_BUSY: 'Waiting for capacity', TRUST: 'Pair this Station at both ends',
};

export function wirePlatform({ action, report, text, onSend }) {
  const form = element('portable-launch');
  const picker = element('portable-package');
  const operations = element('portable-operation');
  const destination = element('portable-destination');
  const project = form.elements.project;
  const review = element('portable-review');
  const preview = element('portable-preview');
  const send = element('portable-send');
  const install = element('install-package');
  const procedures = element('procedure-picker');
  const access = element('procedure-access');
  const typed = typedInput(element('portable-inputs'), form.elements.input, 'Operation input');
  const typedState = typedInput(element('portable-inputs'), form.elements.initialState, 'Starting state');
  let inventory = [];
  let policies = [];
  let inventoryText = '';
  let procedureText = '';
  let destinationsText = '';
  let fieldKey;
  let approval;
  let edit = 0;
  let busy = false;

  const selected = () => inventory.find(({ ref }) => ref.digest === picker.value);
  function invalidate() {
    edit++;
    approval = undefined;
    review.hidden = true;
    send.hidden = true;
    preview.classList.remove('secondary');
  }

  function showOperation() {
    const pkg = selected();
    const approved = [...new Set(policies.filter(({ ref, operations: names }) =>
      ref.digest === picker.value && names.includes(operations.value)).map((policy) => policy.project))];
    if (!approved.includes(project.value) && approved.length === 1) project.value = approved[0];
    const key = [picker.value, operations.value].join(':');
    if (fieldKey === key) return;
    fieldKey = key;
    typed(pkg?.manifest.operations[operations.value]?.input);
    typedState(pkg?.manifest.state);
    const tools = pkg ? [
      ...Object.keys(pkg.manifest.commands).map((id) => 'App command · ' + id),
      ...Object.keys(pkg.manifest.delegates).map((id) => 'Delegated work · ' + id),
      ...(pkg.manifest.hosts.model ? ['Model · ' + pkg.manifest.hosts.model] : []),
    ] : [];
    element('portable-identity').textContent = pkg
      ? 'Verified package version ' + pkg.ref.version + ' · A Passport is issued for this run.'
      : 'Create or import an agent package to get started.';
    element('portable-kit').hidden = !pkg;
    element('portable-tools').replaceChildren(...(tools.length ? tools : ['Controller included']).map((tool) => text('li', tool)));
  }

  function updateOperations() {
    const previous = operations.value;
    const list = Object.keys(selected()?.manifest.operations ?? {});
    operations.replaceChildren(...list.map((name) => new Option(name, name)));
    if (list.includes(previous)) operations.value = previous;
    showOperation();
  }

  function request() {
    const pkg = selected();
    if (!pkg) throw new Error('Create or install an agent package first.');
    return { kind: 'agent', protected: form.elements.protected.checked, ...(destination.value ? { destination: destination.value } : {}),
      input: { ref: pkg.ref, operation: operations.value, project: project.value,
        input: JSON.parse(form.elements.input.value), initialState: JSON.parse(form.elements.initialState.value) } };
  }

  function showReview(result) {
    const scope = result.requested;
    const facts = text('dl', '');
    const rows = [
      ['Operation', scope.operation], ['Project', scope.project],
      ['App commands', scope.commands.join(', ') || 'None requested'],
      ['Delegation', scope.delegates.join(', ') || 'None requested'],
      ['Model', scope.model ?? 'None requested'],
      ['Possible result fields', result.outputs.join(', ') || 'None declared'],
    ];
    for (const [name, value] of rows) facts.append(text('dt', name), text('dd', value));
    const offers = text('ul', '', 'items');
    for (const offer of result.stations) {
      const label = offerStatus[offer.status] ?? 'Offer unavailable';
      offers.append(text('li', [offer.label, label, offer.pin === result.preferred ? 'Eligible destination' : ''].filter(Boolean).join(' · ')));
    }
    review.replaceChildren(text('h4', 'Visa request'), facts, offers, text('p', result.preferred
      ? 'The receiving Station issues its own signed Visa and may grant fewer rights.'
      : 'No eligible Station accepted the offer request. Check pairing, capability approval and capacity.', 'muted'));
    review.hidden = false;
  }

  picker.addEventListener('change', updateOperations);
  operations.addEventListener('change', showOperation);
  form.addEventListener('input', invalidate);
  form.addEventListener('change', invalidate);
  element('open-package-import').addEventListener('click', () => {
    element('portable-package-settings').open = true;
    element('portable-package-file').focus();
  });
  element('portable-package-file').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 180 * 1024) return report('Choose a signed package below 180 KiB.', true);
    try {
      const value = await file.text();
      if (event.target.files[0] === file) install.elements.record.value = value;
    } catch { report('The package file could not be read.', true); }
  });
  install.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(install);
    try { void action('package-install', { record: JSON.parse(data.get('record')), publisherPin: data.get('pin').trim() }); }
    catch { report('Enter a signed package record as JSON.', true); }
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    let data;
    try { data = request(); }
    catch (error) {
      element('portable-advanced').open = true;
      return report(error instanceof SyntaxError ? 'Enter valid JSON for the operation input and starting state.' : error.message, true);
    }
    const key = JSON.stringify(data);
    const sending = event.submitter === send;
    if (sending && approval !== key) return report('Review the current Visa request before sending.', true);
    const revision = edit;
    busy = preview.disabled = send.disabled = true;
    try {
      if (sending) {
        const launched = await action('launch', data, { inspect: false });
        if (launched) {
          invalidate();
          onSend?.(launched.id);
        }
      } else {
        invalidate();
        const result = await action('agent-travel-preview', data, { quiet: true });
        if (!result || revision + 1 !== edit) return;
        showReview(result);
        if (result.preferred) {
          approval = key;
          send.hidden = false;
          send.disabled = false;
          preview.classList.add('secondary');
          send.focus();
        }
      }
    } finally { busy = preview.disabled = send.disabled = false; }
  });
  procedures.addEventListener('change', () => { access.hidden = true; });
  element('procedure-launch').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!procedures.value) return report('Save a procedure before launching it.', true);
    const [id, revisionText] = procedures.value.split(':');
    const revision = Number(revisionText);
    const operation = event.submitter?.value ?? 'preview';
    if (operation === 'preview') {
      const result = await action('procedure-preview', { id, revision });
      if (result) {
        access.textContent = JSON.stringify(result.access, null, 2);
        access.hidden = false;
      }
      return;
    }
    const interval = Number(new FormData(event.target).get('interval'));
    if (operation === 'schedule' && (!Number.isInteger(interval) || interval < 60)) return report('Enter an interval in seconds.', true);
    await action(operation, { procedureId: id, revision, ...(operation === 'schedule' ? { interval } : {}) });
  });
  return (state) => {
    const peers = [state.identity, ...state.profile.peers];
    const destinations = JSON.stringify(peers.map(({ pin, label }) => [pin, label]));
    if (destinations !== destinationsText) {
      destinationsText = destinations;
      const prior = destination.value;
      destination.replaceChildren(new Option('Choose automatically', ''), ...peers.map(({ pin, label }) =>
        new Option(pin === state.identity.pin ? label + ' · this Station' : label, pin)));
      if (peers.some(({ pin }) => pin === prior)) destination.value = prior;
      invalidate();
    }
    element('platform-resources').textContent = JSON.stringify(state.resources, null, 2);
    const saved = Object.values(state.profile.procedures ?? {}).flatMap((history) => [...history].reverse());
    const serialized = JSON.stringify(saved);
    if (serialized !== procedureText) {
      procedureText = serialized;
      const keep = procedures.value;
      procedures.replaceChildren(new Option('Choose a procedure', ''), ...saved.map(({ id, title, revision }) =>
        new Option(title + ' · revision ' + revision, id + ':' + revision)));
      if (saved.some(({ id, revision }) => keep === id + ':' + revision)) procedures.value = keep;
    }
    const next = JSON.stringify([state.packages, state.profile.platform?.policies]);
    if (next === inventoryText) return;
    inventoryText = next;
    const prior = picker.value;
    inventory = state.packages;
    policies = (state.profile.platform?.policies ?? []).filter(({ owners }) => owners.includes(state.identity.pin));
    const agents = inventory.filter(({ manifest }) => manifest.role === 'agent');
    picker.replaceChildren(new Option('Choose an installed agent', ''), ...agents.map(({ ref, manifest }) =>
      new Option(manifest.title + ' · ' + ref.version, ref.digest)));
    if (agents.some(({ ref }) => ref.digest === prior)) picker.value = prior;
    updateOperations();
    invalidate();
    element('installed-packages').replaceChildren(...inventory.map(({ ref, publisherPin, manifest }) => {
      const row = text('li', '');
      const detail = document.createElement('details');
      const policies = (state.profile.platform?.policies ?? []).filter(({ ref: approved }) => approved.digest === ref.digest);
      detail.append(text('summary', manifest.title + ' · ' + ref.version), text('pre', JSON.stringify({ ref, publisherPin, manifest, policies }, null, 2)));
      row.append(detail);
      return row;
    }));
  };
}

export function renderPortable(run, label, text) {
  const node = element('portable-progress');
  const view = run.platform;
  node.hidden = !view;
  if (!view) return;
  const routes = document.createElement('ol');
  for (const record of view.routes) {
    const route = record.payload;
    routes.append(text('li', [route.event, label(route.detail.target), route.detail.reason ?? route.detail.code].filter(Boolean).join(' · ')));
  }
  const metrics = document.createElement('details');
  metrics.append(text('summary', 'Recorded usage'), text('pre', JSON.stringify(view.metrics, null, 2)));
  node.replaceChildren(text('p', 'Completed turns ' + view.turn), routes, metrics);
  if (view.current) node.append(text('p', 'Current action ' + [view.current.type, view.current.name].filter(Boolean).join(' · '), 'muted'));
  if (view.output !== null) node.append(text('pre', JSON.stringify(view.output, null, 2)));
}
