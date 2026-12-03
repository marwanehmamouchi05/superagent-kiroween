const el = (id) => document.getElementById(id);

export function wireWorkspaceLayout({ action, shell, button, report, text }) {
  const overview = document.querySelector('[data-page="overview"]');
  const dashboard = text('section', '', 'personal-workspace');
  dashboard.hidden = true;
  overview.append(dashboard);

  const navigation = document.querySelector('.station-nav');
  const originalNavigation = [...navigation.children];
  const views = new Map(originalNavigation.filter((node) => node.dataset.view)
    .map((node) => [node.dataset.view, { node, label: node.textContent.trim(), icon: node.querySelector('svg') }]));
  const divider = originalNavigation.find((node) => !node.dataset.view);
  const editor = el('workspace-layout-dialog');
  const request = el('workspace-layout-request');
  const model = el('workspace-layout-model');
  const layoutJson = el('workspace-layout-json');
  const promptField = el('workspace-layout-prompt');
  const livePreview = el('workspace-layout-preview');
  const apply = el('workspace-layout-apply');
  const reset = el('workspace-layout-reset');
  const undo = el('workspace-layout-undo');
  const download = el('workspace-layout-download');
  const draft = el('workspace-layout-draft');
  let current = { revision: 0, layout: null, previous: null };
  let proposed = null;
  let latest = null;
  let modelKey = '';
  let generation = 0;

  function renderWorkspace(target, layout, interactive) {
    target.hidden = !layout;
    target.replaceChildren();
    if (!layout) return;
    target.dataset.tone = layout.theme.tone;
    target.style.setProperty('--workspace-accent', layout.theme.accent);
    const lead = text('header', '', 'personal-workspace-intro');
    lead.append(text('h2', layout.title), text('p', layout.description));
    const grid = text('div', '', 'personal-workspace-grid');
    grid.dataset.columns = String(layout.columns);
    for (const section of layout.sections) {
      const card = text('section', '', 'personal-workspace-section');
      card.dataset.span = String(section.span);
      card.append(text('h3', section.title), text('p', section.description, 'personal-workspace-muted'));
      if (section.widget !== 'links') {
        const widget = text('div', '', 'personal-workspace-live');
        widget.dataset.workspaceWidget = section.widget;
        card.append(widget);
      }
      if (section.actions.length) {
        const actions = text('div', '', 'personal-workspace-links');
        for (const link of section.actions) {
          actions.append(interactive ? button(link.label, () => shell.show(link.view), 'secondary')
            : text('span', link.label, 'preview-shortcut'));
        }
        card.append(actions);
      }
      grid.append(card);
    }
    target.append(lead, grid);
    renderWidgets(target);
  }

  function renderWidgets(target) {
    if (!latest || target.hidden) return;
    for (const widget of target.querySelectorAll('[data-workspace-widget]')) {
      const kind = widget.dataset.workspaceWidget;
      if (kind === 'missions') {
        if (!latest.runs?.length) widget.textContent = 'No missions yet.';
        else {
          const list = text('ul', '');
          for (const run of latest.runs.slice(0, 3)) {
            list.append(text('li', (run.title ?? run.kind ?? 'Mission') + ' · ' + run.state));
          }
          widget.replaceChildren(list);
        }
      } else if (kind === 'agents') widget.textContent = (latest.packages?.length ?? 0) + ' installed agents';
      else widget.textContent = (latest.profile?.peers?.length ?? 0) + ' trusted Stations';
    }
  }

  function renderNavigation(layout) {
    const priority = layout?.navigation ?? [];
    const order = priority.map(({ view }) => view);
    const labels = new Map(priority.map(({ view, label }) => [view, label]));
    for (const [view, item] of views) {
      item.node.replaceChildren(...(item.icon ? [item.icon] : []),
        document.createTextNode(labels.get(view) ?? item.label));
    }
    if (!order.length) navigation.replaceChildren(...originalNavigation);
    else navigation.replaceChildren(...order.map((view) => views.get(view).node), divider,
      ...[...views].filter(([view]) => !labels.has(view)).map(([, item]) => item.node));
  }

  function setCurrent(next) {
    current = next;
    overview.toggleAttribute('data-custom-workspace', Boolean(current.layout));
    renderWorkspace(dashboard, current.layout, true);
    renderNavigation(current.layout);
    reset.disabled = !current.layout;
    undo.disabled = current.revision === 0 || (!current.layout && !current.previous);
    download.disabled = !current.layout && !proposed;
  }

  function setProposed(layout) {
    proposed = layout;
    renderWorkspace(livePreview, proposed, false);
    apply.disabled = !layout;
    download.disabled = !current.layout && !proposed;
  }

  function clearProposal() {
    generation += 1;
    setProposed(null);
  }

  async function openEditor() {
    clearProposal();
    editor.showModal();
    const next = await action('layout-read', {}, { quiet: true });
    if (!next) return;
    setCurrent(next);
    layoutJson.value = current.layout ? JSON.stringify(current.layout, null, 2) : '';
    request.focus();
  }

  el('workspace-layout-open').addEventListener('click', () => { void openEditor(); });
  request.addEventListener('input', () => { promptField.hidden = true; clearProposal(); });
  model.addEventListener('change', () => {
    draft.disabled = !model.value;
    clearProposal();
  });
  layoutJson.addEventListener('input', clearProposal);

  el('workspace-layout-export-prompt').addEventListener('click', async () => {
    const result = await action('layout-draft-request', { request: request.value }, { quiet: true });
    if (!result) return;
    promptField.hidden = false;
    promptField.value = result.prompt;
    promptField.focus();
    promptField.select();
    try {
      await navigator.clipboard.writeText(result.prompt);
      report('Design request copied. Paste it into your assistant.');
    } catch {
      report('Copy the selected design request to your assistant.');
    }
  });

  draft.addEventListener('click', async () => {
    clearProposal();
    const active = generation;
    draft.disabled = true;
    try {
      const result = await action('layout-draft', {
        request: request.value, model: model.value, requestId: crypto.randomUUID(),
      }, { quiet: true });
      if (!result || generation !== active || !editor.open) return;
      layoutJson.value = JSON.stringify(result.layout, null, 2);
      setProposed(result.layout);
      report('Review the proposed workspace before applying it.');
    } finally {
      draft.disabled = !model.value;
    }
  });

  el('workspace-layout-preview-import').addEventListener('click', async () => {
    clearProposal();
    const active = generation;
    let layout;
    try {
      const pasted = layoutJson.value.trim();
      const fenced = pasted.match(/^\u0060{3}(?:json)?\s*([\s\S]*?)\s*\u0060{3}$/i);
      layout = JSON.parse(fenced?.[1] ?? pasted);
    } catch {
      report('Paste a complete layout object from your assistant.', true);
      return;
    }
    const result = await action('layout-preview', { layout }, { quiet: true });
    if (result && generation === active && editor.open) setProposed(result.layout);
  });

  async function save(actionName, layout) {
    const next = await action(actionName, { revision: current.revision, layout }, { quiet: true });
    if (!next) return;
    setCurrent(next);
    clearProposal();
    editor.close();
    shell.show('overview');
    report('Workspace updated on this Station.');
  }

  apply.addEventListener('click', async () => {
    if (!proposed) return;
    apply.disabled = true;
    try {
      await save('layout-apply', proposed);
    } finally {
      apply.disabled = !proposed;
    }
  });
  reset.addEventListener('click', () => { void save('layout-apply', null); });
  undo.addEventListener('click', () => { void save('layout-undo', null); });
  download.addEventListener('click', () => {
    const exported = proposed ?? current.layout;
    if (!exported) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' }));
    const link = text('a', '');
    link.href = url;
    link.download = 'superagent-workspace-layout.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  let loaded = false;
  return async (state) => {
    latest = state;
    renderWidgets(dashboard);
    renderWidgets(livePreview);
    const models = state.models ?? [];
    const key = JSON.stringify(models);
    if (key !== modelKey) {
      modelKey = key;
      const selected = model.value;
      model.replaceChildren(new Option('Choose a connected model', ''),
        ...models.map(({ id, model: name }) => new Option(name ?? id, id)));
      if (models.some(({ id }) => id === selected)) model.value = selected;
      draft.disabled = !model.value;
    }
    if (loaded) return;
    loaded = true;
    const next = await action('layout-read', {}, { quiet: true });
    if (next) setCurrent(next);
    else loaded = false;
  };
}
