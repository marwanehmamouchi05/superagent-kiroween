import { options, wireConversation } from './conversation.js';
const el = (id) => document.getElementById(id);
const values = (form) => Object.fromEntries(new FormData(form));

export function wireWorkspace({ action, transferFile, button, report, text, enabled, shell, onDots, openRun }) {
  const dotEditor = el('dot-editor');
  let dotPreview;
  let skillPreview;
  let inventory = [];
  let inventoryKey;
  const conversation = wireConversation({ action, transferFile, button, report, text, enabled, shell, refreshListing, openRun });

  async function refreshListing() {
    const snapshot = await action('workspace-list', {});
    if (!snapshot) return;
    await conversation.updateProjects(snapshot.projects);
    onDots(snapshot.dots);
    const mostRecent = new Map();
    for (const dot of snapshot.dots) if (!mostRecent.has(dot.id)) mostRecent.set(dot.id, dot);
    el('dot-list').replaceChildren(...[...mostRecent.values()].map((dot) => {
      const row = document.createElement('li');
      row.className = 'dot-row';
      row.append(text('strong', dot.title), text('span', 'Revision ' + dot.revision, 'muted'),
        button('Launch', async () => {
          const intent = conversation.currentIntent();
          const linked = conversation.projectId() === dot.request.input.project && intent;
          await action('dot-launch', { id: dot.id, revision: dot.revision, ...(linked ? { intentId: intent.id } : {}) });
        }),
        button('Revise', async () => {
          dotEditor.closest('details').open = true;
          const { input } = dot.request;
          if (!await conversation.openProject(input.project)) return;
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
  function updateOperations() {
    const pkg = inventory.find(({ ref }) => ref.digest === dotEditor.elements.package.value);
    options(dotEditor.elements.operation, Object.keys(pkg?.manifest.operations ?? {}).map((name) => [name, name]), 'Choose operation');
  }
  dotEditor.elements.package.addEventListener('change', updateOperations);
  dotEditor.addEventListener('input', () => { dotPreview = undefined; el('dot-review').hidden = true; });
  dotEditor.addEventListener('submit', async (event) => {
    event.preventDefault();
    const projectId = await conversation.requireProject();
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
      if (!result || conversation.projectId() !== projectId) return;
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
    const peers = state.profile.peers.length;
    el('workspace-peer-count').textContent = peers + (peers === 1 ? ' trusted peer' : ' trusted peers');
    conversation.updateModels(state.models ?? [], state.codexModels ?? [], state.kiroModels ?? []);
    conversation.updateStation(state);
    const next = state.packages.filter(({ manifest }) => manifest.role === 'agent');
    const key = JSON.stringify(next.map(({ ref }) => ref));
    if (key === inventoryKey) return;
    inventoryKey = key;
    inventory = next;
    options(dotEditor.elements.package, inventory.map(({ ref, manifest }) => [manifest.title + ' ' + ref.version, ref.digest]), 'Choose package');
    updateOperations();
  };
}
