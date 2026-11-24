import { wireKiroWorkbench } from './kiro-workbench.js';

const el = (id) => document.getElementById(id);

export function wireConnections({ request, button, report, text, enabled }) {
  if (!enabled) return;
  const page = document.querySelector('[data-page="connections"]');
  let loading = false;
  let last;
  let kiroBudget;
  const guideForm = el('connections-guide-form');
  const guideReview = el('connections-guide-review');
  const codexForm = el('connections-codex-form');
  const codexResult = el('connections-codex-result');
  const usageForm = el('connections-kiro-reading-form');
  const showKiroWorkbench = wireKiroWorkbench({ request, button, report, text, onSettled: refresh });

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
    if (state.codex?.auth === 'chatgpt' && !state.codex.review) {
      codex.append(text('p', 'Review native Codex instructions and enable text reviews with codex-probe.', 'muted'));
    }
    el('connections-codex-review').hidden = !state.codex?.review;
    if (state.codex?.review) {
      const field = codexForm.elements.model;
      const selected = field.value;
      field.replaceChildren(...state.codex.models.map(({ id }) => new Option(id, id)));
      if (state.codex.models.some(({ id }) => id === selected)) field.value = selected;
      else field.value = state.codex.models.find(({ isDefault }) => isDefault)?.id ?? field.options[0]?.value ?? '';
    }
    const kiro = text('li', '', 'dot-row');
    kiro.append(text('strong', 'Kiro'), text('p', state.kiro
      ? `${(state.kiro.confirmed / 100).toFixed(2)} credits used in this allocation · ${(state.kiro.headroom / 100).toFixed(2)} available to reserve${state.kiro.fresh ? '' : ' · Reading needs refresh'}`
      : 'Verify the signed-in Kiro CLI with kiro-probe.', 'muted'));
    el('connections-coding').replaceChildren(codex, kiro);
    kiroBudget = state.kiro;
    el('connections-kiro-reading').hidden = !kiroBudget;
    if (kiroBudget) {
      usageForm.elements.used.min = kiroBudget.observed / 100;
      usageForm.elements.used.placeholder = (kiroBudget.observed / 100).toFixed(2);
    }
    showKiroWorkbench(state.kiroConnection, state.kiro, state.guides);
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

  usageForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!kiroBudget) return;
    const submit = event.submitter;
    submit.disabled = true;
    try {
      await request('kiro-budget-update', { type: 'observe', bucket: kiroBudget.bucket,
        used: Math.round(Number(usageForm.elements.used.value) * 100) });
      usageForm.reset();
      report('Kiro usage recorded.');
      await refresh();
    } catch (error) { report(error.message, true); }
    finally { submit.disabled = false; }
  });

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
  codexForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = codexForm.querySelector('button[type="submit"]');
    const id = crypto.randomUUID();
    function showReview(record) {
      const { phase, result } = record.payload;
      codexResult.replaceChildren(text('p', `Review ${id}`, 'muted'));
      if (phase === 'completed') {
        codexResult.append(text('pre', result.output), text('p',
          `${result.inputTokens} input · ${result.cacheReadInputTokens} cached · ${result.outputTokens} output tokens`, 'muted'));
      } else {
        codexResult.append(text('p', phase === 'running' ? 'The review is running.' :
          record.payload.message ?? 'The review ended without a verified answer.'));
        if (phase === 'running') codexResult.append(check);
      }
    }
    const check = button('Check status', async () => {
      try { showReview(await request('codex-review-status', { id })); }
      catch (error) { report(error.message, true); }
    });
    submit.disabled = true;
    codexResult.hidden = false;
    codexResult.replaceChildren(text('p', `Running review ${id}`, 'muted'));
    try {
      const { model, brief } = Object.fromEntries(new FormData(codexForm));
      showReview(await request('codex-review', { id, model, brief }));
    } catch (error) {
      codexResult.append(check);
      report(error.message, true);
    } finally { submit.disabled = false; }
  });
  new MutationObserver(refresh).observe(page, { attributes: true, attributeFilter: ['hidden'] });
  setInterval(refresh, 2000);
}
