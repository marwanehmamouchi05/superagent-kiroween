const el = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SECTIONS = ['creator-template', 'creator-describe', 'creator-test', 'creator-try'];
const TERMINAL = new Set(['completed', 'paused', 'cancelled', 'unverified']);
const SHIFT_GOAL = 'Calculate total hours for a schedule from days and hours per day.';
const SHIFT_SOURCE = 'function compute({days, hours}) { return {total: days * hours}; }';

// Compact, readable form of a small scalar object such as {days: 5, hours: 7}.
function plain(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value !== 'object') return String(value);
  return Object.entries(value).map(([key, entry]) =>
    key + ' ' + (entry !== null && typeof entry === 'object' ? JSON.stringify(entry) : String(entry))).join(' · ');
}

export function wireCreator({ action, button, report, text, onInstall, downloadRecord }) {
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
  let latest;
  let buildToken = 0;
  let tried = null;
  let runKey = '';
  const verified = new Map();

  // ---- Step navigation -------------------------------------------------------------------------------------------
  function setStep(name) {
    const order = ['details', 'test', 'install', 'try'];
    for (const item of el('creator-steps').children) {
      const position = order.indexOf(item.dataset.step);
      item.dataset.state = position < order.indexOf(name) ? 'done' : position === order.indexOf(name) ? 'current' : 'upcoming';
      if (item.dataset.state === 'current') item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    }
  }
  function show(ids) {
    for (const id of SECTIONS) el(id).hidden = !ids.includes(id);
  }
  const visible = (id) => !el(id).hidden;
  function focusHeading(id) {
    const heading = el(id);
    heading.setAttribute('tabindex', '-1');
    heading.focus();
  }
  function clearResults() {
    buildToken++;
    preview.hidden = true;
    preview.replaceChildren();
    result.hidden = true;
    result.replaceChildren();
    tried = null;
    runKey = '';
    el('creator-run').hidden = true;
    el('creator-run').replaceChildren();
  }
  function choose(mode) {
    clearResults();
    el('creator-choose-template').setAttribute('aria-pressed', String(mode === 'template'));
    el('creator-choose-describe').setAttribute('aria-pressed', String(mode === 'describe'));
    show([mode === 'template' ? 'creator-template' : 'creator-describe']);
    setStep('details');
    focusHeading(mode === 'template' ? 'creator-template-title' : 'creator-describe-title');
  }
  el('creator-choose-template').addEventListener('click', () => choose('template'));
  el('creator-choose-describe').addEventListener('click', () => choose('describe'));
  setStep('details');

  // ---- Describe an agent: goal, build brief, drafting ------------------------------------------------------------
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
  const shiftRecipe = () => ({ kind: 'program', source: SHIFT_SOURCE,
    input: object({ days: integer, hours: integer }), output: object({ total: totalSchema }) });

  // Fill the advanced builder with the Shift Hours recipe so that it can be inspected and edited as JSON.
  function useShiftHours(cases, meta = {}) {
    const fields = {
      goal: SHIFT_GOAL, id: meta.id ?? 'shift-hours', title: meta.title ?? 'Shift Hours', version: meta.version ?? '1.0.0',
      kind: 'program', profile: 'quickjs-program-v1', model: '', skill: '',
      recipe: JSON.stringify(shiftRecipe(), null, 2), cases: JSON.stringify(cases, null, 2),
    };
    for (const [key, value] of Object.entries(fields)) form.elements[key].value = value;
    form.elements.protected.checked = meta.protected === true;
    form.dispatchEvent(new Event('input'));
  }
  el('creator-example').addEventListener('click', () => {
    choose('describe');
    useShiftHours([
      { input: { days: 3, hours: 8 }, expected: { total: 24 } },
      { input: { days: 0, hours: 5 }, expected: { total: 0 } },
    ]);
  });

  // ---- Shift Hours template --------------------------------------------------------------------------------------
  const tpl = el('creator-template-form');
  const rowsBox = el('creator-template-rows');
  const MIN_ROWS = 2;
  const MAX_ROWS = 6;
  el('creator-template-source').textContent = SHIFT_SOURCE;

  function numberField(name, range, value) {
    const label = document.createElement('label');
    const caption = document.createElement('span');
    caption.className = 'creator-field-name';
    const input = document.createElement('input');
    Object.assign(input, { type: 'number', name, step: '1', min: String(range.min), max: String(range.max), value, required: true });
    input.dataset.field = name;
    input.addEventListener('input', () => input.removeAttribute('aria-invalid'));
    label.append(caption, input);
    return label;
  }
  const FIELD_CAPTION = { days: 'days', hours: 'hours per day', total: 'expected total hours' };
  function renumber() {
    const rows = [...rowsBox.children];
    rows.forEach((row, index) => {
      for (const label of row.querySelectorAll('label')) {
        label.firstChild.textContent = 'Example ' + (index + 1) + ' ' + FIELD_CAPTION[label.lastChild.dataset.field];
      }
      const remove = row.querySelector('button');
      remove.hidden = rows.length <= MIN_ROWS;
      remove.setAttribute('aria-label', 'Remove example ' + (index + 1));
    });
    el('creator-template-add').disabled = rows.length >= MAX_ROWS;
  }
  function addRow(days = '', hours = '', total = '') {
    if (rowsBox.children.length >= MAX_ROWS) return;
    const row = document.createElement('div');
    row.className = 'creator-example-row';
    const remove = button('Remove', () => {
      row.remove();
      renumber();
      tpl.dispatchEvent(new Event('input'));
    }, 'quiet-button');
    row.append(numberField('days', integer, days), numberField('hours', integer, hours),
      numberField('total', totalSchema, total), remove);
    rowsBox.append(row);
    renumber();
    return row;
  }
  addRow('5', '7', '35');
  addRow('0', '6', '0');
  el('creator-template-add').addEventListener('click', () => {
    const row = addRow();
    row?.querySelector('input').focus();
    tpl.dispatchEvent(new Event('input'));
  });
  const templateKey = () => JSON.stringify([...new FormData(tpl)]);
  tpl.addEventListener('input', () => {
    // An edited example makes the displayed test and review stale. A build already queued keeps its review.
    if (!preview.hidden) { preview.hidden = true; preview.replaceChildren(); }
    if (preview.hidden && result.hidden && !visible('creator-try')) el('creator-test').hidden = true;
  });

  // Returns the typed examples, or reports the first field that needs correction.
  function readTemplate() {
    const meta = { title: tpl.elements.title.value.trim(), id: tpl.elements.id.value.trim(),
      version: tpl.elements.version.value.trim(), protected: tpl.elements.protected.checked };
    for (const name of ['title', 'id', 'version']) {
      const control = tpl.elements[name];
      control.removeAttribute('aria-invalid');
      if (!control.value.trim() || !control.checkValidity()) {
        control.setAttribute('aria-invalid', 'true');
        control.focus();
        report(name === 'title' ? 'Enter a name for the agent.' : name === 'id'
          ? 'Use lowercase letters, numbers, dots, dashes or underscores for the package ID.'
          : 'Use a version such as 1.0.0.', true);
        return null;
      }
    }
    const cases = [];
    const seen = new Set();
    for (const [index, row] of [...rowsBox.children].entries()) {
      const controls = [...row.querySelectorAll('input')];
      const bad = controls.find((input) => input.value === '' || !input.checkValidity() || !Number.isSafeInteger(Number(input.value)));
      if (bad) {
        bad.setAttribute('aria-invalid', 'true');
        bad.focus();
        report('Example ' + (index + 1) + ' needs whole numbers within range in every field.', true);
        return null;
      }
      const [days, hours, total] = controls.map((input) => Number(input.value));
      const key = days + ':' + hours;
      if (seen.has(key)) {
        controls[0].focus();
        report('Examples ' + (index + 1) + ' and an earlier one use the same days and hours. Use distinct inputs.', true);
        return null;
      }
      seen.add(key);
      cases.push({ input: { days, hours }, expected: { total } });
    }
    return { meta, cases };
  }

  tpl.addEventListener('submit', async (event) => {
    event.preventDefault();
    const typed = readTemplate();
    if (!typed) return;
    const { meta, cases } = typed;
    const key = templateKey();
    const payload = { goal: SHIFT_GOAL, id: meta.id, version: meta.version, title: meta.title, cases, recipe: shiftRecipe(),
      kind: 'program', profile: 'quickjs-program-v1', protected: meta.protected };
    await requestPreview(payload, {
      stale: () => templateKey() !== key,
      edit: (index) => {
        const target = rowsBox.children[index]?.querySelector('[data-field="total"]');
        target?.setAttribute('aria-invalid', 'true');
        target?.focus();
      },
    }, event.submitter);
  });

  el('creator-template-open').addEventListener('click', () => {
    const typed = readTemplate();
    if (!typed) return;
    choose('describe');
    useShiftHours(typed.cases, typed.meta);
    form.querySelector('.creator-advanced').open = true;
    form.elements.goal.focus();
  });

  // ---- Describe an agent: examples, chat request, connected model -------------------------------------------------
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
      report('Recipe drafted. Review it, then test it.');
    } finally { draft.disabled = !draftChoice.value; }
  });
  draftChoice.addEventListener('change', () => { draft.disabled = !draftChoice.value; });
  draft.disabled = true;

  form.addEventListener('input', () => {
    if (!preview.hidden) { preview.hidden = true; preview.replaceChildren(); }
    if (preview.hidden && result.hidden && !visible('creator-try')) el('creator-test').hidden = true;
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
    let cases;
    let recipe;
    try {
      cases = JSON.parse(data.cases);
      const pasted = data.recipe.trim();
      const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(pasted);
      recipe = pasted ? JSON.parse(fenced?.[1] ?? pasted) : undefined;
    } catch { return report('Enter valid JSON for the independent cases and recipe.', true); }
    const key = JSON.stringify(data);
    await requestPreview({
      goal: data.goal, id: data.id, version: data.version, cases,
      ...(data.title.trim() ? { title: data.title.trim() } : {}), ...(recipe ? { recipe } : {}),
      ...(data.kind ? { kind: data.kind } : {}), ...(data.profile ? { profile: data.profile } : {}),
      ...(data.model.trim() ? { model: data.model.trim() } : {}), ...(data.skill.trim() ? { skill: data.skill.trim() } : {}),
      protected: data.protected === 'on',
    }, {
      stale: () => JSON.stringify(request()) !== key,
      edit: () => { form.elements.cases.focus(); },
    }, event.submitter);
  });

  // ---- Test & review ---------------------------------------------------------------------------------------------
  async function requestPreview(payload, context, submit) {
    clearResults();
    if (submit) submit.disabled = true;
    let answer;
    try {
      answer = await action('creator-preview', payload, { quiet: true });
    } finally {
      if (submit) submit.disabled = false;
    }
    if (!answer || context.stale()) return;
    showPreview(answer, payload, context, submit);
  }

  function checksTable(checks) {
    const table = document.createElement('table');
    table.className = 'creator-checks';
    const caption = text('caption', 'Each example is run against the agent and compared with your expected output.');
    const head = document.createElement('tr');
    for (const name of ['Example', 'Input', 'Expected', 'Actual', 'Result']) {
      const cell = text('th', name);
      cell.scope = 'col';
      head.append(cell);
    }
    const thead = document.createElement('thead');
    thead.append(head);
    const body = document.createElement('tbody');
    checks.forEach((check, index) => {
      const row = document.createElement('tr');
      row.dataset.result = check.passed ? 'pass' : 'fail';
      row.append(text('th', String(index + 1)), text('td', plain(check.input)), text('td', plain(check.expected)),
        text('td', check.observed === null ? 'No result' : plain(check.observed)), text('td', check.passed ? 'Pass' : 'Fail', 'creator-result'));
      row.firstChild.scope = 'row';
      body.append(row);
    });
    table.append(caption, thead, body);
    return table;
  }

  function showPreview(answer, payload, context) {
    el('creator-test').hidden = false;
    preview.hidden = false;
    preview.replaceChildren();
    setStep('test');
    if (answer.state !== 'review') {
      preview.append(text('p', answer.question ?? answer.reason, answer.state === 'blocked' ? 'failure' : ''));
      if (answer.state === 'blocked' && /^Set up the Creator/.test(answer.reason ?? '')) {
        const setup = button('Set up Creator on this Station', async () => {
          setup.disabled = true;
          const enabled = await action('creator-setup', answer.model ? { model: answer.model } : {}, { quiet: true });
          if (!enabled) { setup.disabled = false; return; }
          report('Testing your examples.');
          await requestPreview(payload, context);
        }, '');
        preview.append(setup);
      } else {
        preview.append(button('Edit the details', () => context.edit(0), 'secondary'));
      }
      focusHeading('creator-test-title');
      return;
    }
    const checks = answer.checks;
    const failed = checks ? checks.filter(({ passed }) => !passed) : [];
    const heading = checks
      ? failed.length ? failed.length + ' of ' + checks.length + ' examples failed' : 'All ' + checks.length + ' examples pass'
      : 'Ready to sign';
    preview.append(text('h3', heading, failed.length ? 'failure' : ''));
    if (checks) preview.append(checksTable(checks));
    const facts = document.createElement('dl');
    facts.className = 'creator-facts';
    facts.append(
      text('dt', 'Method'), text('dd', answer.profile === 'quickjs-program-v1' ? 'Local calculation or transformation' : answer.selected.method),
      text('dt', 'Execution mode'), text('dd', answer.mode === 'model'
        ? 'One approved model call to ' + answer.model + ' proposes the recipe.'
        : 'The signed build and installed agent use zero model calls.'),
      text('dt', 'Data access'), text('dd', 'Runs in the ' + answer.access.project + ' workbench project. The build requests ' +
        (answer.access.childCommands.length ? answer.access.childCommands.join(', ') : 'no native commands') + '.'),
      text('dt', 'Examples checked'), text('dd', String(answer.access.approvedTests)));
    preview.append(facts);
    if (answer.access.stations?.length) preview.append(text('p', 'Available on ' + answer.access.stations.map(({ name }) => name).join(', ') + '.'));
    if (answer.eligible.length > 1) {
      const list = text('ul', '');
      for (const profile of answer.eligible) {
        const fit = answer.fits.find((row) => row.profile === profile.id);
        const score = fit ? fit.matched + '/' + fit.cases + ' examples matched. ' : '';
        list.append(text('li', profile.method + ' · ' + score + profile.rationale));
      }
      preview.append(list);
    }
    if (failed.length) {
      const alert = text('div', '', 'creator-correction');
      alert.setAttribute('role', 'alert');
      alert.append(text('p', 'The agent returned a different result from what you expected, so the build cannot be signed. ' +
        'Check the expected value for each failed example. If it is right, the recipe needs to change.'));
      checks.forEach((check, index) => {
        if (check.passed) return;
        alert.append(text('p', 'Example ' + (index + 1) + ' · ' + (check.reason ?? 'The result did not match.'), 'muted'),
          button('Correct example ' + (index + 1), () => context.edit(index), 'secondary'));
      });
      preview.append(alert);
      focusHeading('creator-test-title');
      return;
    }
    const sign = button('Sign the build', async () => {
      sign.disabled = true;
      const queued = await action('creator-launch', { preview: answer.preview }, { quiet: true });
      if (!queued) { sign.disabled = false; return; }
      reviewForm.elements.id.value = queued.id;
      result.hidden = false;
      result.replaceChildren(text('p', 'Preparing the signed build…'));
      report('Preparing the signed build.');
      await inspectBuild(queued.id, true);
    }, '');
    preview.append(sign);
    focusHeading('creator-test-title');
  }

  async function inspectBuild(id, wait = false) {
    const token = ++buildToken;
    const current = () => token === buildToken && id === reviewForm.elements.id.value.trim();
    el('creator-test').hidden = false;
    let status;
    for (let attempt = 0; ; attempt++) {
      status = await action('creator-status', { id }, { quiet: true });
      if (!status || !current()) return;
      if (!wait || TERMINAL.has(status.state) || attempt >= 120) break;
      result.hidden = false;
      result.replaceChildren(text('p', 'Signing the build · ' + status.state.replaceAll('-', ' ') + '.'), text('code', id));
      await sleep(1000);
      if (!current()) return;
    }
    result.hidden = false;
    if (status.state !== 'completed') {
      result.replaceChildren(text('p', status.error?.message ?? 'Build status · ' + status.state.replaceAll('-', ' ')), text('code', id));
      return;
    }
    const review = await action('creator-review', { id }, { quiet: true });
    if (!current()) return;
    if (!review) {
      result.replaceChildren(text('p', el('notice').textContent || 'The signed build did not pass its examples.', 'failure'), text('code', id));
      return;
    }
    renderReview(id, review);
  }

  // Human-readable scope drawn from the signed manifest. Exact artifact, source and schema stay under Advanced details.
  function describeSchema(schema) {
    if (schema?.type !== 'object') return JSON.stringify(schema);
    return Object.entries(schema.properties ?? {}).map(([name, spec]) => name +
      (spec.type === 'integer' ? ' (whole number ' + spec.min + ' to ' + spec.max + ')' : ' (' + spec.type + ')')).join(', ');
  }

  function renderReview(id, review) {
    setStep('install');
    const { manifest } = review.package.payload;
    const operation = Object.keys(manifest.operations)[0];
    const commands = Object.keys(manifest.commands ?? {});
    const model = manifest.hosts?.model ?? null;
    const dataEntries = manifest.hosts?.data ?? [];
    result.replaceChildren(text('h3', review.ref.id + ' · ' + review.ref.version),
      text('p', 'Signed build verified', 'verified-badge'));
    const scope = document.createElement('dl');
    scope.className = 'creator-facts';
    scope.append(
      text('dt', 'What it does'), text('dd', manifest.title + ', operation ' + operation + '.'),
      text('dt', 'Inputs'), text('dd', describeSchema(manifest.operations[operation].input)),
      text('dt', 'Result'), text('dd', describeSchema(manifest.operations[operation].output)),
      text('dt', 'Model calls'), text('dd', model ? 'Uses approved model ' + model + '.' : 'None. It runs without a model.'),
      text('dt', 'Native commands'), text('dd', commands.length
        ? 'Requests ' + commands.join(', ') + '. This approval allows none of them.' : 'None requested. None are approved.'),
      text('dt', 'Data access'), text('dd', dataEntries.length
        ? dataEntries.length + ' declared data resource(s) in the approved project.' : 'Reads no project files.'));
    result.append(scope);
    const advanced = document.createElement('details');
    advanced.className = 'creator-advanced';
    const projectInput = document.createElement('input');
    projectInput.maxLength = 64;
    projectInput.placeholder = 'creator';
    projectInput.value = reviewForm.elements.project.value;
    const projectLabel = document.createElement('label');
    projectLabel.append('Install project (optional)', projectInput);
    advanced.append(text('summary', 'Advanced details'), text('p', 'Exact artifact', 'muted'), text('code', review.artifact),
      text('p', 'Package digest', 'muted'), text('code', review.ref.digest),
      text('p', 'Input and result schema', 'muted'), text('pre', JSON.stringify(manifest.operations, null, 2)),
      text('p', 'Manifest', 'muted'), text('pre', JSON.stringify(manifest, null, 2)),
      text('p', 'Source', 'muted'), text('pre', review.package.payload.source), projectLabel);
    result.append(advanced);
    const install = button('Approve and install', async () => {
      install.disabled = true;
      const project = projectInput.value.trim();
      reviewForm.elements.project.value = project;
      const approved = await action('creator-install', { id, artifact: review.artifact, ...(project ? { project } : {}) }, { quiet: true });
      if (!approved) { install.disabled = false; return; }
      result.append(text('p', 'Package installed with its local run approval.'), text('code', approved.ref.digest));
      await onInstall();
      startTry(approved, review);
    }, '');
    result.append(install);
    focusHeading('creator-test-title');
  }

  reviewForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    result.replaceChildren();
    await inspectBuild(reviewForm.elements.id.value.trim());
  });

  // ---- Try your agent --------------------------------------------------------------------------------------------
  const tryForm = el('creator-try-form');
  const tryFields = el('creator-try-fields');
  const PRIMITIVE = new Set(['string', 'integer', 'boolean']);

  function startTry(approved, review) {
    const operation = approved.operation;
    const schema = approved.manifest.operations[operation].input;
    const structured = schema?.type === 'object' && Object.values(schema.properties).every(({ type }) => PRIMITIVE.has(type));
    tried = { approved, operation, schema: structured ? schema : null, title: approved.manifest.title, id: null };
    runKey = '';
    tryForm.elements.input.value = '';
    tryForm.elements.input.closest('label')?.classList.toggle('creator-wide', !structured);
    el('creator-try-advanced').open = !structured;
    el('creator-try-scope').textContent = 'Run the approved agent on this Station with your own input.';
    const rows = structured ? Object.entries(schema.properties).map(([field, spec]) => {
      const label = document.createElement('label');
      const required = schema.required.includes(field);
      let control;
      if (spec.type === 'boolean') {
        control = document.createElement('select');
        control.append(new Option(required ? 'Choose' : 'Not set', ''), new Option('True', 'true'), new Option('False', 'false'));
      } else {
        control = document.createElement('input');
        if (spec.type === 'integer') Object.assign(control, { type: 'number', step: '1', min: String(spec.min), max: String(spec.max) });
        else Object.assign(control, { type: 'text', maxLength: spec.maxLength });
      }
      control.dataset.field = field;
      control.dataset.kind = spec.type;
      control.dataset.required = String(required);
      control.addEventListener('input', () => control.removeAttribute('aria-invalid'));
      label.append(field + (required ? '' : ' · optional') + (spec.type === 'integer' ? ' (' + spec.min + ' to ' + spec.max + ')' : ''), control);
      return label;
    }) : [];
    const legend = document.createElement('legend');
    legend.textContent = 'Inputs for ' + operation;
    tryFields.replaceChildren(...(rows.length ? [legend, ...rows] : []));
    tryFields.hidden = !rows.length;
    el('creator-run').hidden = true;
    el('creator-run').replaceChildren();
    el('creator-test').hidden = false;
    show(['creator-test', 'creator-try']);
    setStep('try');
    focusHeading('creator-try-title');
  }

  function readTry() {
    const raw = tryForm.elements.input.value.trim();
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch { /* fall through to the message */ }
      tryForm.elements.input.focus();
      report('Enter the advanced input as a JSON object, or clear it to use the fields.', true);
      return null;
    }
    const input = {};
    for (const control of tryFields.querySelectorAll('[data-field]')) {
      const { field, kind } = control.dataset;
      const value = control.value;
      const required = control.dataset.required === 'true';
      const fail = (message) => {
        control.setAttribute('aria-invalid', 'true');
        control.focus();
        report(message, true);
        return null;
      };
      if (value === '') {
        if (required) return fail('Enter a value for ' + field + '.');
        continue;
      }
      if (kind === 'integer') {
        if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return fail('Enter a whole number for ' + field + '.');
        input[field] = Number(value);
      } else input[field] = kind === 'boolean' ? value === 'true' : value;
    }
    return input;
  }

  tryForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!tried) return;
    const input = readTry();
    if (!input) return;
    const { approved, operation } = tried;
    const submit = event.submitter;
    if (submit) submit.disabled = true;
    const launched = await action('launch', { kind: 'agent', protected: false, input: {
      ref: approved.ref, operation, project: approved.project, input, initialState: approved.initialState,
    } }, { quiet: true, inspect: false });
    if (submit) submit.disabled = false;
    if (!launched || !tried || tried.approved !== approved) return;
    tried.id = launched.id;
    tried.input = input;
    runKey = '';
    report('Running your example.');
    draw();
  });

  const activity = (run) => !run || !TERMINAL.has(run.state);

  async function verifyRun(id) {
    verified.set(id, { status: 'pending' });
    draw();
    const outcome = await action('verify-result', { id }, { quiet: true });
    verified.set(id, outcome?.verified === true ? { status: 'verified', result: outcome }
      : { status: 'failed', message: outcome ? 'The Station did not confirm the signed record.' : el('notice').textContent });
    draw();
  }

  // Redraw the run only when what it shows has changed, so focus and selection survive the Station's polling.
  function draw() {
    const box = el('creator-run');
    if (!tried?.id) { box.hidden = true; return; }
    const run = latest?.runs?.find(({ id }) => id === tried.id);
    const check = verified.get(tried.id);
    const output = run?.platform?.output ?? null;
    const calls = run?.platform?.metrics?.modelCalls;
    const key = JSON.stringify([tried.id, run?.state, run?.error?.message, output, calls, run?.downloadable, check]);
    const submit = tryForm.querySelector('[type="submit"]');
    if (submit) submit.disabled = Boolean(run) && activity(run) || (!run && Boolean(tried.id));
    if (key === runKey) return;
    runKey = key;
    const focused = document.activeElement?.dataset?.key;
    const state = run ? run.state.replaceAll('-', ' ') : 'queued';
    box.hidden = false;
    box.replaceChildren(text('h3', 'Result of this run'));
    const facts = document.createElement('dl');
    facts.className = 'creator-facts';
    facts.append(text('dt', 'Status'), text('dd', state.charAt(0).toUpperCase() + state.slice(1)));
    if (run?.error) facts.append(text('dt', 'Problem'), text('dd', run.error.message));
    facts.append(text('dt', 'Model calls in this run'), text('dd', Number.isInteger(calls) ? String(calls) : '—'));
    if (output) {
      const hours = typeof output.total === 'number' && tried.approved.ref.id === 'shift-hours';
      box.append(text('p', hours ? output.total + ' hours' : plain(output), 'creator-answer'));
      if (hours) box.append(text('p', tried.input.days + ' days × ' + tried.input.hours + ' hours per day', 'muted'));
    }
    box.append(facts);
    const details = document.createElement('details');
    details.className = 'creator-advanced';
    details.append(text('summary', 'Run details'), text('p', tried.id), text('pre', JSON.stringify({ input: tried.input, output }, null, 2)));
    box.append(details);
    if (run?.downloadable) {
      const verify = button(check?.status === 'verified' ? 'Verify again' : 'Verify signed result', () => verifyRun(tried.id), 'secondary');
      verify.dataset.key = 'verify';
      verify.disabled = check?.status === 'pending';
      const save = button('Download signed result', () => downloadRecord(tried.id), 'secondary');
      save.dataset.key = 'download';
      box.append(verify, save);
      if (check?.status === 'pending') box.append(text('p', 'Checking the signed run record.', 'muted'));
      else if (check?.status === 'verified') {
        const metrics = check.result.metrics;
        box.append(text('p', 'Verified', 'verified-badge'),
          text('p', 'The Station accepted the signed record. Recorded model calls: ' + (metrics ? metrics.modelCalls : '—') + '.', 'muted'));
      } else if (check) box.append(text('p', 'Not verified. ' + check.message, 'failure'));
      else box.append(text('p', 'Check the signed result before sharing the receipt.', 'muted'));
    } else if (run && !activity(run) && run.state !== 'completed') {
      box.append(text('p', 'This run did not produce a signed result.', 'muted'));
    }
    if (focused) box.querySelector(`[data-key="${focused}"]`)?.focus();
  }

  // ---- Station updates ---------------------------------------------------------------------------------------------
  return (models, state) => {
    latest = state ?? latest;
    if (tried?.id) draw();
    const key = JSON.stringify(models);
    if (key === modelKey) return;
    modelKey = key;
    const current = draftChoice.value;
    draftChoice.replaceChildren(new Option('Choose a connected model', ''), ...models.map(({ id, model }) => new Option(model ?? id, id)));
    if (models.some(({ id }) => id === current)) draftChoice.value = current;
    draft.disabled = !draftChoice.value;
    el('creator-model-status').textContent = models.length
      ? models.length + (models.length === 1 ? ' model is' : ' models are') + ' connected. Choose one to draft here, or use another assistant.'
      : 'No model is connected. Connect one, or use another assistant.';
  };
}
