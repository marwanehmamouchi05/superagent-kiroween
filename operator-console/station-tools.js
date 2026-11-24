const el = (id) => document.getElementById(id);
const values = (form) => Object.fromEntries(new FormData(form));

export function options(control, choices, placeholder) {
  const selected = control.value;
  control.replaceChildren(new Option(placeholder, ''), ...choices.map(([label, value]) => new Option(label, value)));
  if ([...control.options].some(({ value }) => value === selected)) control.value = selected;
}

export function wireStationTools({ action, button, report, text, enabled, onDots }) {
  const dotEditor = el('dot-editor');
  const projects = el('station-project');
  const decision = el('station-project-decision');
  const search = el('station-project-context');
  let project;
  let dotPreview;
  let skillPreview;
  let inventory = [];
  let inventoryKey;

  function renderEvidence(entries) {
    el('station-project-evidence').replaceChildren(...entries.map((item) => {
      const entry = item.entry ?? item;
      const row = text('li', '', 'project-entry');
      row.append(text('strong', entry.kind + ' · revision ' + entry.revision), text('p', entry.text, 'muted'));
      if (entry.source?.kind === 'mission') row.append(text('code', entry.source.ref, 'evidence-origin'));
      return row;
    }));
  }

  async function openProject(id) {
    project = undefined;
    el('station-project-detail').textContent = id ? 'Loading evidence…' : 'Choose a project to inspect its saved context.';
    renderEvidence([]);
    const next = id && await action('project-read', { projectId: id }, { quiet: true });
    if (!next || projects.value !== id) return;
    project = next;
    el('station-project-detail').textContent = next.title + ' · Revision ' + next.revision;
    renderEvidence(next.entries.filter(({ kind, scope, links }) => scope.kind === 'project' &&
      ['decision', 'evidence', 'file'].includes(kind) && !links?.some((link) => link.startsWith('chat-'))).slice(-10).reverse());
  }

  async function refreshListing() {
    const snapshot = await action('workspace-list', {});
    if (!snapshot) return;
    const choices = snapshot.projects.map(({ id, title }) => [title, id]);
    options(projects, choices, 'Choose project');
    options(dotEditor.elements.project, choices, 'Choose project');
    if (project && !projects.value) await openProject('');
    onDots(snapshot.dots);
    const mostRecent = new Map();
    for (const dot of snapshot.dots) if (!mostRecent.has(dot.id)) mostRecent.set(dot.id, dot);
    el('dot-list').replaceChildren(...[...mostRecent.values()].map((dot) => {
      const row = document.createElement('li');
      row.className = 'dot-row';
      row.append(text('strong', dot.title), text('span', 'Revision ' + dot.revision, 'muted'),
        button('Launch', () => action('dot-launch', { id: dot.id, revision: dot.revision })),
        button('Revise', () => {
          dotEditor.closest('details').open = true;
          const { input } = dot.request;
          if (![...dotEditor.elements.project.options].some(({ value }) => value === input.project)) {
            dotEditor.elements.project.add(new Option(input.project, input.project));
          }
          for (const [field, value] of Object.entries({
            id: dot.id, title: dot.title, revision: dot.revision, package: input.ref.digest, project: input.project,
            input: JSON.stringify(input.input), initialState: JSON.stringify(input.initialState),
          })) dotEditor.elements[field].value = value;
          dotEditor.elements.protected.checked = dot.request.protected;
          updateOperations();
          dotEditor.elements.operation.value = input.operation;
          dotEditor.elements.title.focus();
        }));
      return row;
    }));
    if (!mostRecent.size) el('dot-list').append(text('li', 'Install an agent package to create your first Dot.', 'muted'));
    el('skill-list').replaceChildren(...(snapshot.skills ?? []).map(({ id, title, revision }) => {
      const row = document.createElement('li');
      row.className = 'dot-row';
      row.append(text('strong', title), text('span', 'Revision ' + revision, 'muted'),
        button('Launch', () => void action('skill-launch', { id, revision })));
      return row;
    }));
  }
  projects.addEventListener('change', () => { void openProject(projects.value); });
  el('station-project-create').addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = values(event.target).title.trim();
    const id = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 59) || 'project-' + crypto.randomUUID().slice(0, 8);
    if (await action('project-create', { title, id }, { quiet: true })) {
      event.target.reset();
      await refreshListing();
      projects.value = id;
      dotEditor.elements.project.value = id;
      await openProject(id);
    }
  });
  decision.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!project) return report('Choose a project before saving a decision.', true);
    const projectId = project.id;
    const entry = { id: 'decision-' + crypto.randomUUID(), kind: 'decision', text: values(decision).decision.trim(), scope: { kind: 'project' } };
    const saved = await action('project-entry', { projectId, expectedRevision: project.revision, entry }, { quiet: true });
    if (saved && projects.value === projectId) decision.reset();
    if (projects.value === projectId) await openProject(projectId);
  });
  search.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!project) return report('Choose a project before searching its evidence.', true);
    const projectId = project.id;
    const selection = { ...values(search), maxChars: 5000 };
    const found = await action('project-context', { projectId, selection }, { quiet: true });
    if (found && projects.value === projectId) {
      el('station-project-detail').textContent = found.entries.length + ' results · Revision ' + found.revision;
      renderEvidence(found.entries);
    }
  });
  function updateOperations() {
    const pkg = inventory.find(({ ref }) => ref.digest === dotEditor.elements.package.value);
    options(dotEditor.elements.operation, Object.keys(pkg?.manifest.operations ?? {}).map((name) => [name, name]), 'Choose operation');
  }
  dotEditor.elements.package.addEventListener('change', updateOperations);
  dotEditor.addEventListener('input', () => { dotPreview = undefined; el('dot-review').hidden = true; });
  dotEditor.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = values(event.target);
    const pkg = inventory.find(({ ref }) => ref.digest === data.package);
    if (!pkg) return report('Choose an installed agent package.', true);
    try {
      const result = await action('dot-preview', { id: data.id, title: data.title, revision: Number(data.revision), request: {
        kind: 'agent', protected: data.protected === 'on', input: {
          project: data.project, operation: data.operation, ref: pkg.ref,
          input: JSON.parse(data.input), initialState: JSON.parse(data.initialState),
        },
      } });
      if (!result || JSON.stringify(values(event.target)) !== JSON.stringify(data)) return;
      dotPreview = result;
      el('dot-access').textContent = JSON.stringify(result.payload.access, null, 2);
      el('dot-review').hidden = false;
    } catch { report('Enter valid JSON for the operation and starting state.', true); }
  });
  el('dot-approve').addEventListener('click', async () => {
    if (!dotPreview) return;
    const result = await action('dot-approve', { preview: dotPreview });
    if (result) { dotPreview = undefined; el('dot-review').hidden = true; await refreshListing(); }
  });
  el('skill-editor').addEventListener('input', () => { skillPreview = undefined; el('skill-review').hidden = true; });
  el('skill-editor').addEventListener('submit', async (event) => {
    event.preventDefault();
    const fields = values(event.target);
    const result = await action('skill-preview', { ...fields, revision: Number(fields.revision) });
    if (!result) return;
    skillPreview = result;
    el('skill-origin').textContent = 'Signed model-free run ' + result.payload.evidence.missionId;
    el('skill-review').hidden = false;
  });
  el('skill-approve').addEventListener('click', async () => {
    if (!skillPreview) return;
    const result = await action('skill-approve', { preview: skillPreview });
    if (result) { skillPreview = undefined; el('skill-review').hidden = true; await refreshListing(); }
  });
  if (enabled) void refreshListing();
  return { refreshListing, update(state) {
    const next = state.packages.filter(({ manifest }) => manifest.role === 'agent');
    const key = JSON.stringify(next.map(({ ref }) => ref));
    if (key === inventoryKey) return;
    inventoryKey = key;
    inventory = next;
    options(dotEditor.elements.package, inventory.map(({ ref, manifest }) => [manifest.title + ' ' + ref.version, ref.digest]), 'Choose package');
    updateOperations();
  } };
}
