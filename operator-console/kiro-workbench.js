const el = (id) => document.getElementById(id);

export function wireKiroWorkbench({ request, button, report, text, onSettled }) {
  const panel = el('connections-kiro-workbench');
  const form = el('connections-kiro-form');
  const preview = el('connections-kiro-preview');
  const inspect = el('connections-kiro-inspect');
  const result = el('connections-kiro-result');
  const submit = form.querySelector('button[type="submit"]');
  let guides = [];
  let fresh = false;
  let working = false;
  let activeId;
  const updateButton = () => { submit.disabled = working || !fresh; };

  function showResult({ payload }) {
    result.hidden = false;
    inspect.elements.id.value = payload.id;
    result.replaceChildren(text('strong', `Kiro ${payload.phase}`), text('p', `${payload.model} · ${payload.id}`, 'muted'));
    if (payload.output) result.append(text('pre', payload.output));
    if (payload.error) result.append(text('p', `Review ended with ${payload.error}. Inspect this work ID before retrying.`, 'muted'));
    if (payload.phase === 'running') {
      const chunks = payload.progress?.agent_message_chunk ?? 0;
      result.append(text('p', `${chunks} response updates`, 'muted'), button('Cancel Kiro review', async () => {
        try {
          await request('kiro-review-cancel', { id: payload.id });
          report('Kiro cancellation requested.');
        } catch (error) { report(error.message, true); }
      }));
    }
  }

  async function run(approval) {
    const { id, model } = approval.payload.request;
    working = true;
    activeId = id;
    updateButton();
    preview.hidden = true;
    showResult({ payload: { id, model, phase: 'starting' } });
    let polling = false;
    const timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const status = await request('kiro-review-status', { id });
        if (activeId === id) showResult(status);
      } catch { /* The work file appears after admission finishes. */ }
      finally { polling = false; }
    }, 1400);
    try { showResult(await request('kiro-review-submit', { approval })); }
    catch (error) { report(error.message, true); }
    finally {
      clearInterval(timer);
      activeId = undefined;
      working = false;
      updateButton();
      await onSettled();
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!fresh || working) return;
    const fields = Object.fromEntries(new FormData(form));
    const guide = guides.find(({ id }) => id === fields.guidance);
    const data = { id: crypto.randomUUID(), model: fields.model, brief: fields.brief, limit: Math.round(Number(fields.limit) * 100),
      ...(guide ? { guidance: { id: guide.id, sha256: guide.sha256 } } : {}) };
    working = true;
    updateButton();
    preview.hidden = true;
    try {
      const approval = await request('kiro-review-preview', data);
      const { request: reviewed, bucket } = approval.payload;
      preview.replaceChildren(text('strong', reviewed.model),
        text('p', `${(reviewed.limit / 100).toFixed(2)} credits reserved from ${bucket} when approved`, 'muted'),
        ...(reviewed.guidance ? [text('p', `Guidance ${reviewed.guidance.id}`, 'muted')] : []), text('pre', reviewed.brief),
        button('Approve and run in Kiro', () => { if (!working) void run(approval); }));
      preview.hidden = false;
    } catch (error) { report(error.message, true); }
    finally { working = false; updateButton(); }
  });
  form.addEventListener('input', () => { preview.hidden = true; });
  inspect.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (working) return;
    try { showResult(await request('kiro-review-status', { id: inspect.elements.id.value.trim() })); }
    catch (error) { report(error.message, true); }
  });

  return (connection, budget, approvedGuides) => {
    panel.hidden = !connection;
    if (!connection) return;
    fresh = budget?.fresh === true;
    el('connections-kiro-budget-hint').hidden = fresh;
    updateButton();
    const model = form.elements.model;
    const previous = model.value;
    model.replaceChildren(...connection.models.map((id) => new Option(id, id)));
    model.value = connection.models.includes(previous) ? previous : connection.defaultModel;
    guides = approvedGuides.filter(({ enabled }) => enabled);
    const dropdown = form.elements.guidance;
    const selected = dropdown.value;
    dropdown.replaceChildren(new Option('No guidance', ''), ...guides.map(({ id }) => new Option(id, id)));
    dropdown.value = guides.some(({ id }) => id === selected) ? selected : '';
  };
}
