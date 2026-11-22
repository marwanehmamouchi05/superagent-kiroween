const element = (id) => document.getElementById(id);

export function wirePlatform({ action, report, text }) {
  const picker = element('portable-package');
  const operations = element('portable-operation');
  let inventory = [];
  let inventoryText = '';

  const selected = () => inventory.find(({ ref }) => ref.digest === picker.value);
  function updateOperations() {
    const previous = operations.value;
    const list = Object.keys(selected()?.manifest.operations ?? {});
    operations.replaceChildren(...list.map((name) => new Option(name, name)));
    if (list.includes(previous)) operations.value = previous;
  }
  picker.addEventListener('change', updateOperations);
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
  return (state) => {
    element('platform-resources').textContent = JSON.stringify(state.resources, null, 2);
    const next = JSON.stringify([state.packages, state.profile.platform?.policies]);
    if (next === inventoryText) return;
    inventoryText = next;
    const prior = picker.value;
    inventory = state.packages;
    const agents = inventory.filter(({ manifest }) => manifest.role === 'agent');
    picker.replaceChildren(new Option('Choose an installed agent', ''), ...agents.map(({ ref, manifest }) =>
      new Option(manifest.title + ' · ' + ref.version, ref.digest)));
    if (agents.some(({ ref }) => ref.digest === prior)) picker.value = prior;
    updateOperations();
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
