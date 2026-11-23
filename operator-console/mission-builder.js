const element = (id) => document.getElementById(id);
const captions = {
  restore: 'Restore newest usable backup', search: 'Search approved library', catalog: 'List catalog backups',
};
const startingInput = {
  restore: { project: '', probe: { id: '', value: '' }, report: 'record' },
  search: { query: '', limit: 1 }, catalog: { project: '' },
};
const referenceName = (ref) => ref.from + '.' + ref.field;
const typedDefault = (type) => ({ string: '', integer: 1, boolean: true })[type];

function describe(value) {
  if (typeof value !== 'object' || value === null) return String(value);
  if (value.parts) return value.parts.map(describe).join(' + ');
  if ('from' in value) return referenceName(value);
  return JSON.stringify(value);
}

function field(label, control) {
  const node = document.createElement('label');
  node.append(label, control);
  return node;
}

function selection(options, value, change) {
  const control = document.createElement('select');
  for (const [key, label] of options) control.add(new Option(label, key));
  control.value = value;
  if (change) control.addEventListener('change', () => change(control.value));
  return control;
}

function input(value, type, change, attributes = {}) {
  if (type === 'boolean') return selection([['true', 'True'], ['false', 'False']], String(value), (next) => change(next === 'true'));
  const control = Object.assign(document.createElement('input'), {
    type: type === 'integer' ? 'number' : 'text', value, ...attributes,
  });
  control.addEventListener('input', () => change(type === 'integer' ? control.valueAsNumber : control.value));
  return control;
}

export function wireMissionBuilder({ api, action, button, report, refresh, text }) {
  const form = element('builder');
  const saved = element('saved-plan');
  const name = element('plan-name');
  const protection = element('plan-protected');
  let plans = [];
  let outputs = {};
  let pinned;
  let savedKey;
  let steps = [];
  let preview;
  let busy = false;
  const definition = () => ({ version: 1, name: name.value, steps });
  const previewKey = () => JSON.stringify([definition(), protection.checked]);

  function updateControls() {
    const savedDraft = pinned && savedKey === JSON.stringify(definition());
    const canRun = savedDraft && preview === previewKey();
    element('plan-revision').textContent = savedDraft
      ? 'Saved revision ' + pinned.revision + (canRun ? '' : ' · Preview access to launch') : 'Unsaved draft';
    element('launch-plan').disabled = busy || !canRun;
    element('schedule-plan').disabled = busy || !canRun;
    element('add-step').disabled = steps.length >= 8;
    element('builder-fields').disabled = busy;
  }

  function changeDraft() {
    preview = undefined;
    element('plan-preview').hidden = true;
    updateControls();
  }

  function setReference(step, index, key, label, type, attributes) {
    const refs = earlier(index).filter((ref) => ref.type === type);
    const value = step.input[key];
    const bound = typeof value === 'object';
    const box = document.createElement('fieldset');
    if (refs.length || bound) {
      const current = bound ? referenceName(value) : '';
      box.append(field(label + ' source', refSelect(refs, current, 'Enter a value', (next) => {
        step.input[key] = next ? refValue(refs, next) : typedDefault(type);
        renderSteps();
      })));
    }
    if (!bound) box.append(field(label, input(value, type, (next) => {
      step.input[key] = next;
      changeDraft();
    }, attributes)));
    return box;
  }

  function earlier(index) {
    return steps.slice(0, index).flatMap(({ id, kind }) => Object.entries(outputs[kind] ?? {})
      .map(([field, type]) => ({ from: id, field, type })));
  }

  function refValue(refs, name) {
    const { from, field } = refs.find((ref) => referenceName(ref) === name);
    return { from, field };
  }

  function refSelect(refs, value, placeholder, change, extras = []) {
    const options = [['', placeholder], ...refs.map((ref) => [referenceName(ref), referenceName(ref)]), ...extras];
    if (value && !options.some(([key]) => key === value)) options.push([value, value + ' (unavailable)']);
    return selection(options, value, change);
  }

  function queryFields(step, index) {
    const refs = earlier(index).filter(({ type }) => type === 'string');
    const { query } = step.input;
    const box = document.createElement('fieldset');
    const current = typeof query === 'string' ? '' : query.parts ? 'template' : referenceName(query);
    if (refs.length || current) {
      box.append(field('Search query source', refSelect(refs, current, 'Enter a query', (source) => {
        step.input.query = source === 'template' ? { parts: [refs.length ? refValue(refs, referenceName(refs[0])) : ''] }
          : source ? refValue(refs, source) : '';
        renderSteps();
      }, [['template', 'Combine text and signed fields']])));
    }
    if (!current) box.append(field('Search query', input(query, 'string', (value) => {
      step.input.query = value;
      changeDraft();
    }, { maxLength: 400 })));
    if (query.parts) {
      query.parts.forEach((part, partIndex) => {
        const value = typeof part === 'string' ? '' : referenceName(part);
        box.append(field(`Query part ${partIndex + 1} source`, refSelect(refs, value, 'Enter text', (source) => {
          query.parts[partIndex] = source ? refValue(refs, source) : '';
          renderSteps();
        })));
        if (!value) box.append(field(`Query part ${partIndex + 1} text`, input(part, 'string', (next) => {
          query.parts[partIndex] = next;
          changeDraft();
        }, { maxLength: 400 })));
        const remove = button('Remove query part ' + (partIndex + 1), () => { query.parts.splice(partIndex, 1); renderSteps(); });
        remove.disabled = query.parts.length <= 1;
        box.append(remove);
      });
      const add = button('Add query part', () => { query.parts.push(''); renderSteps(); });
      add.disabled = query.parts.length >= 8;
      box.append(add);
    }
    return box;
  }

  function conditionFields(step, index) {
    const refs = earlier(index);
    const value = step.when ? referenceName(step.when) : '';
    const fields = [field('Run when', refSelect(refs, value, 'Always', (next) => {
      if (next) {
        const match = refs.find((ref) => referenceName(ref) === next);
        step.when = { from: match.from, field: match.field, equals: typedDefault(match.type) };
      } else delete step.when;
      renderSteps();
    }))];
    const type = refs.find((ref) => referenceName(ref) === value)?.type;
    if (type) fields.push(field('Equals', input(step.when.equals, type, (next) => {
      step.when.equals = next;
      changeDraft();
    })));
    return fields;
  }

  function renderSteps() {
    element('plan-steps').replaceChildren(...steps.map((step, index) => {
      const group = document.createElement('fieldset');
      group.className = 'plan-step';
      group.dataset.step = step.id;
      const header = text('div', '', 'plan-step-heading');
      const remove = button('Remove', () => { steps.splice(index, 1); renderSteps(); });
      remove.setAttribute('aria-label', 'Remove ' + step.id + ' step');
      header.append(text('strong', captions[step.kind] + ' · ' + step.id), remove);
      group.append(header);
      if (step.kind === 'search') {
        group.append(queryFields(step, index), setReference(step, index, 'limit', 'Maximum matches', 'integer', { min: 1, max: 5 }));
      } else group.append(setReference(step, index, 'project', 'Project ID', 'string', { maxLength: 64 }));
      if (step.kind === 'restore') {
        const probe = text('div', '', 'plan-fields');
        const updateProbe = (key) => (value) => { step.input.probe[key] = value; changeDraft(); };
        probe.append(field('Probe ID', input(step.input.probe.id, 'string', updateProbe('id'), { maxLength: 64 })),
          field('Expected value', input(step.input.probe.value, 'string', updateProbe('value'), { maxLength: 96 })));
        group.append(probe, field('Requested result scope', selection([['record', 'Checks and probe record'], ['checks', 'Checks only']],
          step.input.report, (report) => { step.input.report = report; changeDraft(); })));
      }
      if (index > 0 || step.when) group.append(...conditionFields(step, index));
      return group;
    }));
    changeDraft();
  }

  function showPreview(result) {
    const view = element('plan-preview');
    view.replaceChildren(...result.steps.map((step) => {
      const card = text('div', '', 'preview-step');
      const outputs = Object.keys(step.outputs).join(', ');
      const actions = document.createElement('ul');
      actions.append(...step.actions.map(({ capability, stations }) => text('li', capability + ' · ' + (stations.length
        ? stations.map(({ label }) => label).join(', ') : 'No active offer. Check pairing and owner approval.'))));
      card.append(text('strong', step.id + ' · ' + captions[step.kind]),
        text('p', Object.entries(step.input).map(([key, value]) => key + ' = ' + describe(value)).join(' · ')),
        text('p', step.when ? 'Run if ' + referenceName(step.when) + ' equals ' + describe(step.when.equals) : 'Run when reached'),
        actions, text('p', 'Fields available to later steps — ' + outputs, 'muted'));
      return card;
    }));
    view.hidden = false;
  }

  async function request(actionName, data, apply) {
    if (busy) return;
    busy = true;
    updateControls();
    try {
      apply(await api('/api/action', { action: actionName, data }));
    } catch (error) {
      report(error.message, true);
    } finally {
      busy = false;
      updateControls();
    }
  }

  saved.addEventListener('change', () => {
    pinned = plans.find(({ id }) => id === saved.value);
    name.value = pinned?.definition.name ?? '';
    steps = structuredClone(pinned?.definition.steps ?? []);
    savedKey = JSON.stringify(definition());
    renderSteps();
  });
  name.addEventListener('input', changeDraft);
  protection.addEventListener('change', changeDraft);
  element('add-step').addEventListener('click', () => {
    const kind = element('step-kind').value;
    let id = kind;
    for (let suffix = 2; steps.some((step) => step.id === id); suffix++) id = kind + '-' + suffix;
    steps.push({ id, kind, input: structuredClone(startingInput[kind]) });
    renderSteps();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void request('plan-preview', { definition: definition(), protected: protection.checked }, (result) => {
      preview = previewKey();
      showPreview(result);
      report('Preview loaded from current signed offers.');
    });
  });
  element('save-plan').addEventListener('click', () => request('plan-save', {
    definition: definition(), id: pinned?.id, revision: pinned?.revision,
  }, (result) => {
    pinned = result;
    savedKey = JSON.stringify(definition());
    report('Saved revision ' + result.revision + '.');
    void refresh();
  }));
  for (const [id, command] of [['launch-plan', 'launch'], ['schedule-plan', 'schedule']]) {
    element(id).addEventListener('click', () => action(command, {
      planId: pinned.id, revision: pinned.revision, protected: protection.checked,
      ...(command === 'schedule' ? { interval: element('plan-interval').valueAsNumber * 60 } : {}),
    }));
  }
  updateControls();
  return (nextPlans, nextOutputs) => {
    const needsFields = !Object.keys(outputs).length;
    outputs = nextOutputs;
    if (needsFields && steps.length) renderSteps();
    plans = nextPlans;
    saved.replaceChildren(new Option('New mission plan', ''), ...plans.map(({ id, definition, revision }) =>
      new Option(definition.name + ' · revision ' + revision, id)));
    saved.value = pinned?.id ?? '';
  };
}
