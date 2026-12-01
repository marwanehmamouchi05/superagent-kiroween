const el = (id) => document.getElementById(id);

export function wireCreator({ action, button, report, text, onInstall }) {
  const form = el('creator-form');
  const preview = el('creator-preview');
  const reviewForm = el('creator-review-form');
  const result = el('creator-result');
  const request = () => Object.fromEntries(new FormData(form));
  const advisor = el('creator-advice');
  const adviceResult = el('creator-advice-result');
  const draftChoice = form.elements.draftModel;
  const prepareRequest = el('creator-prepare-request');
  const chatRequest = el('creator-chat-request');
  const requestText = el('creator-request-text');
  let modelKey;

  function downloadBrief(brief) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(brief, null, 2) + '\n'], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'superagent-build-brief.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  advisor.addEventListener('submit', async (event) => {
    event.preventDefault();
    const read = () => Object.fromEntries(new FormData(advisor));
    const data = read();
    const brief = await action('creator-advise', {
      goal: data.goal, ...(data.workload ? { workload: data.workload } : {}), memory: data.memory === 'on',
    }, { quiet: true });
    if (!brief || JSON.stringify(data) !== JSON.stringify(read())) return;
    adviceResult.replaceChildren();
    if (brief.state === 'clarification') {
      adviceResult.append(text('p', brief.question));
      return;
    }
    const checks = text('ul', '');
    checks.append(...brief.checks.map((check) => text('li', check)));
    const inputs = text('ul', '');
    inputs.append(...brief.requires.map((input) => text('li', input)));
    adviceResult.append(text('strong', brief.method), text('p', brief.rationale, 'muted'),
      text('h3', 'SDK entry point'), text('code', brief.sdk),
      text('h3', 'What the author needs'), inputs, text('h3', 'Acceptance checks'), checks);
    if (brief.memory) adviceResult.append(text('p', brief.memory.strategy, 'muted'));
    adviceResult.append(button('Download build brief', () => downloadBrief(brief), 'secondary'));
    if (['triage', 'search', 'program'].includes(brief.workload)) {
      adviceResult.append(button('Use in package builder', () => {
        form.elements.goal.value = brief.goal;
        form.elements.kind.value = brief.workload;
        form.elements.profile.value = brief.profile;
        form.elements.recipe.value = '';
        form.elements.goal.focus();
        form.dispatchEvent(new Event('input'));
      }, 'secondary'));
    }
  });

  const integer = { type: 'integer', min: 0, max: 1000 };
  const totalSchema = { type: 'integer', min: 0, max: 1000000 };
  const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
  function useShiftHours(cases) {
    const fields = {
      goal: 'Calculate total hours for a schedule from days and hours per day.',
      id: 'shift-hours', title: 'Shift Hours', kind: 'program', profile: 'quickjs-program-v1', model: '', skill: '',
      recipe: JSON.stringify({ kind: 'program', source: 'function compute({days, hours}) { return {total: days * hours}; }',
        input: object({ days: integer, hours: integer }),
        output: object({ total: totalSchema }) }, null, 2),
      cases: JSON.stringify(cases, null, 2),
    };
    for (const [key, value] of Object.entries(fields)) form.elements[key].value = value;
    form.dispatchEvent(new Event('input'));
  }
  el('creator-example').addEventListener('click', () => useShiftHours([
    { input: { days: 3, hours: 8 }, expected: { total: 24 } },
    { input: { days: 0, hours: 5 }, expected: { total: 0 } },
  ]));

  // Structured path for the built-in typed recipe. The operator types each example and its expected total;
  // the Creator workbench checks them independently. Custom recipes stay in the JSON fields.
  const guided = document.createElement('fieldset');
  guided.id = 'creator-guided';
  const legend = document.createElement('legend');
  legend.textContent = 'Built-in typed recipe · Shift Hours';
  const rows = [[3, 8, 24], [0, 5, 0]].map((defaults, index) => ['days', 'hours', 'total'].map((name, column) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    const range = name === 'total' ? totalSchema : integer;
    Object.assign(input, { type: 'number', step: '1', min: String(range.min), max: String(range.max),
      value: String(defaults[column]) });
    input.setAttribute('aria-required', 'true');
    // Detach from the builder form so these example fields never block its regular JSON recipe submission.
    input.setAttribute('form', 'creator-guided-standalone');
    input.dataset.field = name;
    label.append('Example ' + (index + 1) + ' ' + (name === 'total' ? 'expected total' : name), input);
    return input;
  }));
  const apply = button('Fill builder with these examples', () => {
    const cases = [];
    for (const controls of rows) {
      const bad = controls.find((input) => !input.checkValidity() || !Number.isSafeInteger(Number(input.value)) || input.value === '');
      if (bad) {
        bad.focus();
        return report('Enter whole numbers within range for every example field.', true);
      }
      const [days, hours, total] = controls.map((input) => Number(input.value));
      cases.push({ input: { days, hours }, expected: { total } });
    }
    useShiftHours(cases);
    report('Shift Hours recipe and examples filled in. Preview the build to check them.');
  }, 'secondary');
  apply.type = 'button';
  guided.append(legend, ...rows.map((controls) => {
    const row = document.createElement('p');
    row.append(...controls.map((input) => input.parentElement));
    return row;
  }), apply);
  el('creator-example').after(guided);

  function draftInputs(data) {
    let cases;
    try { cases = JSON.parse(data.cases); }
    catch { report('Enter your own examples with inputs and expected outputs before requesting a draft.', true); return; }
    return { id: data.id, goal: data.goal, version: data.version,
      ...(data.title.trim() ? { title: data.title.trim() } : {}), ...(data.kind ? { kind: data.kind } : {}), cases };
  }

  prepareRequest.addEventListener('click', async () => {
    chatRequest.hidden = true;
    const data = request();
    const inputs = draftInputs(data);
    if (!inputs) return;
    prepareRequest.disabled = true;
    try {
      const prepared = await action('creator-draft-request', inputs, { quiet: true });
      if (!prepared || JSON.stringify(data) !== JSON.stringify(request())) return;
      requestText.value = prepared.prompt;
      chatRequest.hidden = false;
      requestText.focus();
    } finally { prepareRequest.disabled = false; }
  });

  el('creator-copy-request').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(requestText.value);
      report('Request copied. Paste it into the chat you want to use.');
    } catch {
      requestText.select();
      report('Request selected. Copy it with your usual keyboard shortcut.');
    }
  });

  const draft = el('creator-draft');
  draft.addEventListener('click', async () => {
    const data = request();
    if (!data.draftModel) return report('Connect and choose a model to draft a recipe.', true);
    const inputs = draftInputs(data);
    if (!inputs) return;
    draft.disabled = true;
    try {
      const next = await action('creator-draft', {
        ...inputs, model: data.draftModel, requestId: crypto.randomUUID(),
      }, { quiet: true });
      if (!next || JSON.stringify(data) !== JSON.stringify(request())) return;
      form.elements.recipe.value = JSON.stringify(next.recipe, null, 2);
      form.elements.kind.value = next.recipe.kind;
      form.elements.model.value = '';
      form.dispatchEvent(new Event('input'));
      report('Recipe drafted. Review it, then preview the build.');
    } finally { draft.disabled = !draftChoice.value; }
  });
  draftChoice.addEventListener('change', () => { draft.disabled = !draftChoice.value; });
  draft.disabled = true;

  form.addEventListener('input', () => {
    preview.hidden = true;
    preview.replaceChildren();
    chatRequest.hidden = true;
    requestText.value = '';
  });

  el('creator-setup').addEventListener('click', async ({ currentTarget }) => {
    currentTarget.disabled = true;
    try {
      const model = request().model.trim();
      const enabled = await action('creator-setup', model ? { model } : {});
      if (enabled) report('Creator approved on this Station.');
    } finally {
      currentTarget.disabled = false;
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = request();
    const submit = event.submitter;
    preview.hidden = true;
    preview.replaceChildren();
    let cases;
    let recipe;
    try {
      cases = JSON.parse(data.cases);
      const pasted = data.recipe.trim();
      const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(pasted);
      recipe = pasted ? JSON.parse(fenced?.[1] ?? pasted) : undefined;
    } catch { return report('Enter valid JSON for the independent cases and recipe.', true); }
    if (submit) submit.disabled = true;
    let answer;
    try {
      answer = await action('creator-preview', {
        goal: data.goal, id: data.id, version: data.version, cases,
        ...(data.title.trim() ? { title: data.title.trim() } : {}), ...(recipe ? { recipe } : {}),
        ...(data.kind ? { kind: data.kind } : {}), ...(data.profile ? { profile: data.profile } : {}),
        ...(data.model.trim() ? { model: data.model.trim() } : {}), ...(data.skill.trim() ? { skill: data.skill.trim() } : {}),
        protected: data.protected === 'on',
      }, { quiet: true });
    } finally {
      if (submit) submit.disabled = false;
    }
    if (!answer || JSON.stringify(data) !== JSON.stringify(request())) return;
    preview.hidden = false;
    if (answer.state !== 'review') {
      preview.append(text('p', answer.question ?? answer.reason));
      return;
    }
    preview.append(text('h3', answer.selected.method), text('p', answer.selected.rationale),
      text('p', answer.mode === 'model' ? 'One approved model call to ' + answer.model : 'Model-free authoring'),
      text('p', 'Checks ' + answer.access.approvedTests + ' examples with the Creator workbench. The child requests no native commands.'));
    if (answer.access.stations?.length) preview.append(text('p', answer.access.stations.map(({ name }) => name).join(', ') + ' can run this build.'));
    if (answer.eligible.length > 1) {
      const list = text('ul', '');
      for (const profile of answer.eligible) {
        const fit = answer.fits.find((row) => row.profile === profile.id);
        const score = fit ? fit.matched + '/' + fit.cases + ' examples matched. ' : '';
        list.append(text('li', profile.method + ' · ' + score + profile.rationale));
      }
      preview.append(list);
    }
    const launch = button('Approve and build', async () => {
      launch.disabled = true;
      const queued = await action('creator-launch', { preview: answer.preview }, { quiet: true });
      if (!queued) { launch.disabled = false; return; }
      reviewForm.elements.id.value = queued.id;
      result.hidden = false;
      result.replaceChildren(text('p', 'Creator build queued.'), text('code', queued.id));
      report('Creator build queued.');
    });
    preview.append(launch);
  });

  reviewForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = reviewForm.elements.id.value.trim();
    result.replaceChildren();
    const status = await action('creator-status', { id }, { quiet: true });
    if (!status || id !== reviewForm.elements.id.value.trim()) return;
    result.hidden = false;
    if (status.state !== 'completed') {
      result.append(text('p', status.error?.message ?? 'Build status · ' + status.state), text('code', id));
      return;
    }
    const review = await action('creator-review', { id }, { quiet: true });
    if (!review || id !== reviewForm.elements.id.value.trim()) return;
    result.append(text('h3', review.ref.id + ' · ' + review.ref.version),
      text('p', review.profile.id + ' · Signed build verified'), text('code', review.artifact));
    const details = text('details', '');
    details.append(text('summary', 'Inspect generated source and permissions'),
      text('pre', JSON.stringify(review.package.payload.manifest, null, 2)), text('pre', review.package.payload.source));
    result.append(details);
    const install = button('Approve and install on this Station', async () => {
      install.disabled = true;
      const project = reviewForm.elements.project.value.trim();
      const approved = await action('creator-install', { id, artifact: review.artifact, ...(project ? { project } : {}) }, { quiet: true });
      if (!approved) { install.disabled = false; return; }
      result.append(text('p', 'Package installed with its local run approval.'), text('code', approved.ref.digest));
      await onInstall();
    });
    result.append(install);
  });
  return (models) => {
    const key = JSON.stringify(models);
    if (key === modelKey) return;
    modelKey = key;
    const current = draftChoice.value;
    draftChoice.replaceChildren(new Option('Choose a connected model', ''), ...models.map(({ id, model }) => new Option(model ?? id, id)));
    if (models.some(({ id }) => id === current)) draftChoice.value = current;
    draft.disabled = !draftChoice.value;
  };
}
