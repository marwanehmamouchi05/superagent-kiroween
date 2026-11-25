const element = (id) => document.getElementById(id);

export function wirePlatform({ action, report, text }) {
  const picker = element('portable-package');
  const operations = element('portable-operation');
  const project = element('portable-launch').elements.project;
  let inventory = [];
  let policies = [];
  let inventoryText = '';
  let procedureText = '';
  const procedures = element('procedure-picker');
  const access = element('procedure-access');

  const selected = () => inventory.find(({ ref }) => ref.digest === picker.value);
  function updateOperations() {
    const previous = operations.value;
    const list = Object.keys(selected()?.manifest.operations ?? {});
    operations.replaceChildren(...list.map((name) => new Option(name, name)));
    if (list.includes(previous)) operations.value = previous;
  }
  function updateProjects() {
    const projects = [...new Set(policies.filter(({ ref, operations: approved }) =>
      ref.digest === picker.value && approved.includes(operations.value)).map((policy) => policy.project))];
    if (!projects.includes(project.value) && projects.length === 1) project.value = projects[0];
    describeScope(projects);
  }

  // Structured fields edit the same JSON textarea, so advanced JSON and existing automation keep working.
  const launchForm = element('portable-launch');
  const jsonInput = launchForm.elements.input;
  const fields = document.createElement('fieldset');
  fields.id = 'portable-fields';
  fields.hidden = true;
  const scope = document.createElement('p');
  scope.id = 'portable-scope';
  scope.className = 'muted';
  scope.setAttribute('aria-live', 'polite');
  (jsonInput.closest('label') ?? jsonInput).before(scope, fields);
  let fieldKey = '';
  let schema = null;
  const PRIMITIVE = new Set(['string', 'integer', 'boolean']);

  function describeScope(projects) {
    const name = operations.value;
    if (!selected() || !name) { scope.textContent = ''; return; }
    scope.textContent = projects.length
      ? 'Local approval covers operation ' + name + ' for project ' + projects.join(', ') + '.'
      : 'No local approval covers operation ' + name + '. The Station will refuse this launch until its owner approves it.';
  }
  function structuredSchema() {
    const candidate = selected()?.manifest.operations[operations.value]?.input;
    return candidate?.type === 'object' && Object.values(candidate.properties).every(({ type }) => PRIMITIVE.has(type)) ? candidate : null;
  }
  // Only the edited field is written, starting from the current JSON, so other keys and explicit values stay verbatim.
  // Invalid entries are written as typed so the Station's own validation reports them.
  function syncField(control) {
    if (!schema || fields.disabled) return;
    let parsed;
    try { parsed = jsonInput.value.trim() === '' ? {} : JSON.parse(jsonInput.value); } catch { return; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const { field, kind } = control.dataset;
    const raw = control.value;
    if (raw === '' && !(kind === 'string' && Object.hasOwn(parsed, field))) delete parsed[field];
    else if (kind === 'integer') parsed[field] = /^-?\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : raw;
    else if (kind === 'boolean') parsed[field] = raw === 'true';
    else parsed[field] = raw;
    jsonInput.value = JSON.stringify(parsed);
  }
  function fillFromJson() {
    if (!schema) return;
    let parsed;
    try { parsed = jsonInput.value.trim() === '' ? {} : JSON.parse(jsonInput.value); } catch { parsed = null; }
    const usable = parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
      Object.entries(parsed).every(([key, entry]) => Object.hasOwn(schema.properties, key) &&
        (schema.properties[key].type === 'integer' ? Number.isSafeInteger(entry) : typeof entry === schema.properties[key].type));
    fields.disabled = !usable;
    fields.title = usable ? '' : 'Advanced JSON is in use and will be sent as entered. Edit it directly.';
    if (!usable) return;
    for (const control of fields.querySelectorAll('[data-field]')) {
      const entry = parsed[control.dataset.field];
      control.value = entry === undefined ? '' : String(entry);
    }
  }
  function renderFields() {
    const key = picker.value + ':' + operations.value;
    if (key === fieldKey) return;
    fieldKey = key;
    schema = structuredSchema();
    fields.hidden = !schema;
    if (!schema) { fields.replaceChildren(); return; }
    const legend = document.createElement('legend');
    legend.textContent = 'Operation input · ' + operations.value;
    const rows = Object.entries(schema.properties).map(([field, spec]) => {
      const label = document.createElement('label');
      const required = schema.required.includes(field);
      let control;
      if (spec.type === 'boolean') {
        control = document.createElement('select');
        control.append(new Option(required ? 'Choose' : 'Not set', ''), new Option('True', 'true'), new Option('False', 'false'));
      } else {
        control = document.createElement('input');
        if (spec.type === 'integer') Object.assign(control, { type: 'number', step: '1', min: String(spec.min), max: String(spec.max) });
        else Object.assign(control, { type: 'text', maxLength: spec.maxLength });
      }
      Object.assign(control.dataset, { field, kind: spec.type });
      control.dataset.required = String(required);
      control.addEventListener('input', () => syncField(control));
      control.addEventListener('change', () => syncField(control));
      const hint = spec.type === 'integer' ? ' (' + spec.min + ' to ' + spec.max + ')'
        : spec.type === 'string' ? ' (up to ' + spec.maxLength + ' characters)' : '';
      label.append(field + (required ? '' : ' · optional') + hint, control);
      return label;
    });
    fields.replaceChildren(legend, ...rows);
    fillFromJson();
  }
  jsonInput.addEventListener('input', fillFromJson);
  picker.addEventListener('change', () => { updateOperations(); updateProjects(); renderFields(); });
  operations.addEventListener('change', () => { updateProjects(); renderFields(); });
  element('install-package').addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    try { void action('package-install', { record: JSON.parse(data.get('record')), publisherPin: data.get('pin') }); }
    catch { report('Enter a signed package record as JSON.', true); }
  });
  element('portable-launch').addEventListener('submit', (event) => {
    event.preventDefault();
    const pkg = selected();
    if (!pkg) return report('Install and approve a verified agent package first.', true);
    const data = new FormData(event.target);
    try {
      void action('launch', { kind: 'agent', protected: data.get('protected') === 'on', input: {
        ref: pkg.ref, operation: data.get('operation'), project: data.get('project'),
        input: JSON.parse(data.get('input')), initialState: JSON.parse(data.get('initialState')),
      } });
    } catch { report('Enter the operation input and initial state as JSON.', true); }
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
    updateProjects();
    renderFields();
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
