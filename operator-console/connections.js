const el = (id) => document.getElementById(id);

export function wireConnections({ request, button, report, text, enabled }) {
  if (!enabled) return;
  const page = document.querySelector('[data-page="connections"]');
  let loading = false;
  let last;
  const guideForm = el('connections-guide-form');
  const guideReview = el('connections-guide-review');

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
    const plugins = state.plugins.map((plugin) => {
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
    });
    const guides = state.guides.map((guide) => {
      const row = text('li', '', 'dot-row');
      row.append(text('strong', guide.id), text('p', `Kiro review guidance · ${guide.commit.slice(0, 8)} · ${guide.license}`, 'muted'));
      if (guide.enabled) row.append(button('Disable', async () => {
        try {
          await request('guide-disable', { id: guide.id, sha256: guide.sha256 });
          report('Review guidance disabled.');
          await refresh();
        } catch (error) { report(error.message, true); }
      }));
      else row.append(text('span', 'Disabled', 'muted'));
      return row;
    });
    el('connections-plugins').replaceChildren(...plugins, ...guides);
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

  guideForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const file = guideForm.elements.profile.files[0];
    const submit = guideForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    guideReview.hidden = true;
    try {
      if (!file?.size || file.size > 8192) throw new Error('Choose a repository guide profile JSON file up to 8 KiB.');
      const preview = await request('guide-preview', JSON.parse(await file.text()));
      if (guideForm.elements.profile.files[0] !== file) return;
      const guide = preview.payload.guide;
      const approve = button('Approve guidance', async () => {
        approve.disabled = true;
        try {
          await request('guide-approve', { preview });
          guideReview.hidden = true;
          guideForm.reset();
          report('Review guidance approved.');
          await refresh();
        } catch (error) { report(error.message, true); }
        finally { approve.disabled = false; }
      });
      guideReview.replaceChildren(text('strong', guide.id), text('p', `${guide.repository} · ${guide.license}`, 'muted'),
        text('p', `${guide.commit} · ${guide.file}`, 'muted'), text('p', guide.sha256, 'muted'), text('pre', guide.text), approve);
      guideReview.hidden = false;
    } catch (error) { report(error.message, true); }
    finally { submit.disabled = false; }
  });
  guideForm.addEventListener('change', () => { guideReview.hidden = true; });
  new MutationObserver(refresh).observe(page, { attributes: true, attributeFilter: ['hidden'] });
  setInterval(refresh, 2000);
}
