const el = (id) => document.getElementById(id);
const values = (form) => Object.fromEntries(new FormData(form));

export function wireWorkspace({ action, button, report, text, enabled }) {
  const projectPicker = el('project-picker');
  const intentEditor = el('intent-editor');
  const dotEditor = el('dot-editor');
  const connect = el('model-connect');
  const consult = el('workspace-consult');
  let project;
  let intentPreview;
  let dotPreview;
  let skillPreview;
  let handoff;
  let inventory = [];
  let inventoryKey;
  let modelKey;
  let consultId;

  function options(select, items, empty) {
    const previous = select.value;
    select.replaceChildren(new Option(empty, ''), ...items.map(([label, value]) => new Option(label, value)));
    if (items.some(([, value]) => value === previous)) select.value = previous;
  }
  function currentIntent() {
    const intents = project?.entries.filter(({ kind }) => kind === 'intent') ?? [];
    return intents.at(-1);
  }
  function updateProject(next) {
    project = next;
    intentPreview = undefined;
    dotPreview = undefined;
    handoff = undefined;
    el('intent-review').hidden = true;
    el('dot-review').hidden = true;
    el('use-handoff').hidden = true;
    el('handoff-summary').textContent = '';
    el('handoff-context').replaceChildren();
    const intent = currentIntent();
    el('approved-intent').hidden = !intent;
    el('approved-intent').textContent = intent
      ? 'Approved ' + intent.brief.mode + ' intent · ' + intent.brief.objective : '';
    el('project-revision').textContent = next ? 'Context revision ' + next.revision : '';
    const byId = new Map((next?.entries ?? []).map((entry) => [entry.id, entry]));
    el('chat-history').replaceChildren(...(next?.entries ?? []).filter(({ id, source }) =>
      id.startsWith('answer-') && source.kind === 'tool' && source.ref.startsWith('model:')).slice(-5).reverse().map((entry) => {
      const row = document.createElement('li');
      const answer = document.createElement('details');
      answer.append(text('summary', byId.get(entry.links?.[0])?.text ?? entry.source.ref), text('p', entry.text));
      row.append(answer);
      return row;
    }));
    options(el('intent-prior'), (next?.entries ?? []).filter(({ kind }) => kind === 'intent')
      .map(({ id, revision, text }) => [revision + ' · ' + text.slice(0, 70), id]), 'New intent');
  }
  async function loadProject(id) {
    if (!id) { updateProject(); return; }
    const next = await action('project-read', { projectId: id });
    if (next && projectPicker.value === id) updateProject(next);
  }
  async function refreshListing() {
    const snapshot = await action('workspace-list', {});
    if (!snapshot) return;
    options(projectPicker, snapshot.projects.map(({ id, title }) => [title, id]), 'Choose a project');
    const mostRecent = new Map();
    for (const dot of snapshot.dots) if (!mostRecent.has(dot.id)) mostRecent.set(dot.id, dot);
    el('dot-list').replaceChildren(...[...mostRecent.values()].map((dot) => {
      const row = document.createElement('li');
      row.className = 'dot-row';
      row.append(text('strong', dot.title), text('span', 'Revision ' + dot.revision, 'muted'),
        button('Launch', async () => {
          const intent = currentIntent();
          const linked = project?.id === dot.request.input.project && intent;
          await action('dot-launch', { id: dot.id, revision: dot.revision, ...(linked ? { intentId: intent.id } : {}) });
        }),
        button('Revise', () => {
          dotEditor.closest('details').open = true;
          const { input } = dot.request;
          projectPicker.value = input.project;
          void loadProject(input.project);
          for (const [field, value] of Object.entries({
            id: dot.id, title: dot.title, revision: dot.revision, package: input.ref.digest,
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
  function requireProject() {
    if (project && project.id === projectPicker.value) return project.id;
    report('Choose or create a project first.', true);
  }
  projectPicker.addEventListener('change', () => void loadProject(projectPicker.value));
  el('project-create').addEventListener('submit', async (event) => {
    event.preventDefault();
    const result = await action('project-create', values(event.target));
    if (!result) return;
    event.target.reset();
    await refreshListing();
    projectPicker.value = result.id;
    updateProject(result);
  });
  intentEditor.addEventListener('input', () => { intentPreview = undefined; el('intent-review').hidden = true; });
  intentEditor.addEventListener('submit', async (event) => {
    event.preventDefault();
    const projectId = requireProject();
    if (!projectId) return;
    const { request, mode, supersedes, objective, deliverable, acceptance, constraints, assumptions } = values(event.target);
    const list = (value) => value.split('\n').map((line) => line.trim()).filter(Boolean);
    const result = await action('intent-preview', { projectId, intent: { request, ...(mode ? { mode } : {}),
      ...(objective.trim() ? { objective } : {}), ...(deliverable.trim() ? { deliverable } : {}),
      acceptance: list(acceptance), constraints: list(constraints), assumptions: list(assumptions) }, supersedes });
    if (!result || projectPicker.value !== projectId) return;
    intentPreview = result;
    const brief = result.payload.brief;
    const fields = [['Work type', brief.mode], ['Objective', brief.objective], ['Deliverable', brief.deliverable],
      ['Acceptance checks', brief.acceptance.join(' · ')], ['Constraints', brief.constraints.join(' · ')],
      ['Assumptions', brief.assumptions.join(' · ')]].filter(([, value]) => value);
    el('intent-details').replaceChildren(...fields.flatMap(([label, value]) => [text('dt', label), text('dd', value)]));
    el('intent-review').hidden = false;
  });
  el('intent-approve').addEventListener('click', async () => {
    if (!intentPreview) return;
    const approved = await action('intent-approve', { preview: intentPreview });
    if (approved) await loadProject(projectPicker.value);
  });
  el('project-decision').addEventListener('submit', async (event) => {
    event.preventDefault();
    const projectId = requireProject();
    if (!projectId) return;
    const result = await action('project-entry', { projectId, expectedRevision: project.revision, entry: {
      id: 'decision-' + crypto.randomUUID(), kind: 'decision', text: values(event.target).text,
      scope: { kind: 'project' },
    } });
    if (result) { event.target.reset(); await loadProject(projectId); }
  });
  el('project-handoff').addEventListener('submit', async (event) => {
    event.preventDefault();
    const projectId = requireProject();
    if (!projectId) return;
    handoff = await action('project-handoff', { projectId, selection: { task: values(event.target).task } });
    if (!handoff || projectPicker.value !== projectId) return;
    el('handoff-summary').textContent = 'Project revision ' + handoff.revision + ' · ' + handoff.task;
    el('handoff-context').replaceChildren(...handoff.context.entries.map((entry) => {
      const record = entry.entry ?? entry;
      return text('li', record.kind + ' · ' + record.text);
    }));
    el('use-handoff').hidden = false;
  });
  el('use-handoff').addEventListener('click', async () => {
    if (!handoff || handoff.projectId !== project?.id) return;
    const result = await action('project-continue', { projectId: project.id, record: handoff.record });
    if (!result) return;
    await loadProject(result.projectId);
    intentEditor.elements.request.value = result.task;
    intentEditor.elements.request.focus();
    report('Continuation opened at project revision ' + result.fromRevision + '.');
  });
  connect.elements.provider.addEventListener('change', () => {
    const local = connect.elements.provider.value === 'llama';
    el('model-local').hidden = !local;
    el('model-credential').hidden = local;
    connect.elements.apiKey.value = '';
  });
  connect.addEventListener('submit', async (event) => {
    event.preventDefault();
    const { provider, id, model, endpoint, weights, apiKey } = values(connect);
    connect.elements.apiKey.value = '';
    await action('model-connect', { id, provider, model, ...(provider === 'llama'
      ? { endpoint, weights, chatTemplate: true } : apiKey ? { apiKey } : {}) });
  });
  consult.addEventListener('submit', async (event) => {
    event.preventDefault();
    const { question, model, includeContext, saveContext } = values(consult);
    if ((includeContext || saveContext) && !requireProject()) return;
    const projectId = project?.id;
    consultId ??= crypto.randomUUID();
    const submitter = event.submitter;
    if (submitter) submitter.disabled = true;
    const result = await action('workspace-consult', { id: consultId, question, model,
      ...(includeContext || saveContext ? { projectId, projectRevision: project.revision } : {}),
      ...(includeContext ? { includeContext: true } : {}), ...(saveContext ? { saveContext: true } : {}) });
    if (submitter) submitter.disabled = false;
    if (!result) return;
    consultId = undefined;
    if (result.saved && projectPicker.value === projectId) await loadProject(projectId);
    el('chat-answer').textContent = typeof result.output === 'string' ? result.output : JSON.stringify(result.output, null, 2);
    el('chat-usage').textContent = result.model + ' · ' + result.inputTokens + ' input tokens · ' + result.outputTokens + ' output tokens';
    el('chat-output').hidden = false;
  });
  consult.addEventListener('input', () => { consultId = undefined; });
  function updateOperations() {
    const pkg = inventory.find(({ ref }) => ref.digest === dotEditor.elements.package.value);
    options(dotEditor.elements.operation, Object.keys(pkg?.manifest.operations ?? {}).map((name) => [name, name]), 'Choose operation');
  }
  dotEditor.elements.package.addEventListener('change', updateOperations);
  dotEditor.addEventListener('input', () => { dotPreview = undefined; el('dot-review').hidden = true; });
  dotEditor.addEventListener('submit', async (event) => {
    event.preventDefault();
    const projectId = requireProject();
    if (!projectId) return;
    const data = values(event.target);
    const pkg = inventory.find(({ ref }) => ref.digest === data.package);
    if (!pkg) return report('Choose an installed agent package.', true);
    try {
      const result = await action('dot-preview', { id: data.id, title: data.title, revision: Number(data.revision), request: {
        kind: 'agent', protected: data.protected === 'on', input: {
          project: projectId, operation: data.operation, ref: pkg.ref,
          input: JSON.parse(data.input), initialState: JSON.parse(data.initialState),
        },
      } });
      if (!result || projectPicker.value !== projectId) return;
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
  return (state) => {
    el('workspace-airport').textContent = state.identity.label;
    el('workspace-peer-count').textContent = String(state.profile.peers.length);
    const activeModels = JSON.stringify(state.models ?? []);
    if (activeModels !== modelKey) {
      modelKey = activeModels;
      options(consult.elements.model, (state.models ?? []).map(({ id }) => [id, id]), 'Choose a connected model');
    }
    const next = state.packages.filter(({ manifest }) => manifest.role === 'agent');
    const key = JSON.stringify(next.map(({ ref }) => ref));
    if (key === inventoryKey) return;
    inventoryKey = key;
    inventory = next;
    options(dotEditor.elements.package, inventory.map(({ ref, manifest }) => [manifest.title + ' ' + ref.version, ref.digest]), 'Choose package');
    updateOperations();
  };
}
