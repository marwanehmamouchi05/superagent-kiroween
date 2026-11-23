const el = (id) => document.getElementById(id);

export function wireConnections({ request, button, report, text, enabled }) {
  if (!enabled) return;
  const page = document.querySelector('[data-page="connections"]');
  let loading = false;
  let last;

  async function tool(action, model) {
    try {
      await request(action, { id: model.id, digest: model.digest });
      report(action === 'model-test' ? 'Model connection verified.' : 'Model disconnected.');
      await refresh();
    } catch (error) { report(error.message, true); }
  }

  function show(state) {
    const models = new Map(state.models.map((model) => [model.id, model]));
    for (const model of state.active) if (!models.has(model.id)) models.set(model.id, { ...model, active: true });
    el('connections-models').replaceChildren(...[...models.values()].map((model) => {
      const row = text('li', '', 'dot-row');
      row.append(text('strong', model.id), text('span', model.model ?? 'This session', 'muted'));
      if (model.location) row.append(text('p', `${model.billing === 'local' ? 'Local inference' : 'Provider API'} · ${model.location}`, 'muted'));
      if (!model.active) row.append(text('p', 'Credential or model setup needed.', 'muted'));
      row.append(button('Test', () => void tool('model-test', model)), button('Disconnect', () => void tool('model-disconnect', model)));
      return row;
    }));
    const codex = text('li', '', 'dot-row');
    codex.append(text('strong', 'Codex'), text('p', state.codex?.status === 'connected'
      ? `${state.codex.auth === 'chatgpt' ? 'ChatGPT sign-in' : 'API key'} · ${state.codex.models.length} models discovered`
      : 'Verify the installed Codex CLI with codex-probe.', 'muted'));
    const kiro = text('li', '', 'dot-row');
    kiro.append(text('strong', 'Kiro'), text('p', state.kiro
      ? `${(state.kiro.confirmed / 100).toFixed(2)} credits used · ${(state.kiro.headroom / 100).toFixed(2)} available to reserve${state.kiro.fresh ? '' : ' · Reading needs refresh'}`
      : 'Verify the signed-in Kiro CLI with kiro-probe.', 'muted'));
    el('connections-coding').replaceChildren(codex, kiro);
    el('connections-plugins').replaceChildren(...state.plugins.map((plugin) => {
      const row = text('li', '', 'dot-row');
      row.append(text('strong', plugin.id), text('p', `${plugin.version} · ${plugin.project} · ${plugin.fields.length} approved files`, 'muted'),
        button(plugin.enabled ? 'Disable' : 'Enable', async () => {
          try {
            await request(plugin.enabled ? 'plugin-disable' : 'plugin-enable', { id: plugin.id, version: plugin.version });
            report(plugin.enabled ? 'Plugin disabled.' : 'Plugin approved for the next Station start.');
            await refresh();
          } catch (error) { report(error.message, true); }
        }));
      return row;
    }));
  }

  async function refresh() {
    if (loading || page.hidden) return;
    loading = true;
    try {
      const state = await request('connections-list', {});
      const serialized = JSON.stringify(state);
      if (serialized !== last) { last = serialized; show(state); }
    } catch { /* Station status is already visible in the workspace header. */ }
    finally { loading = false; }
  }

  new MutationObserver(refresh).observe(page, { attributes: true, attributeFilter: ['hidden'] });
  setInterval(refresh, 2000);
}
