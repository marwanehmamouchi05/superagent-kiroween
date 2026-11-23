const el = (id) => document.getElementById(id);

function replaceOptions(select, items, placeholder) {
  const selection = select.value;
  select.replaceChildren(new Option(placeholder, ''), ...items.map(({ label, value }) => new Option(label, value)));
  if (items.some(({ value }) => value === selection)) select.value = selection;
}

export function wireAutomation({ request, button, report, text, enabled }) {
  const page = document.querySelector('[data-page="automation"]');
  const editor = el('automation-plan');
  const accountForm = el('automation-account');
  const testForm = el('automation-test-account');
  const review = el('automation-review');
  const seen = new Map();
  let snapshot = { accounts: [], plans: [], active: [], runs: [] };
  let refreshing = false;

  function changed(key, value) {
    const fingerprint = JSON.stringify(value);
    if (seen.get(key) === fingerprint) return false;
    seen.set(key, fingerprint);
    return true;
  }

  function fields(selected = [...editor.querySelectorAll('[name="field"]:checked')].map(({ value }) => value)) {
    const account = snapshot.accounts.find(({ id }) => id === editor.elements.source.value);
    el('automation-source-fields').replaceChildren(...Object.keys(account?.fields ?? {}).map((name) => {
      const label = text('label', name);
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox'; checkbox.name = 'field'; checkbox.value = name;
      checkbox.checked = selected.includes(name);
      label.prepend(checkbox);
      return label;
    }));
  }

  function triggerControls() {
    const trigger = editor.elements.trigger.value;
    const timing = el('automation-trigger-value');
    timing.hidden = trigger === 'manual';
    timing.firstElementChild.textContent = trigger === 'event' ? 'Event name' : 'Interval in seconds';
    editor.elements.triggerValue.required = trigger !== 'manual';
    el('automation-record-key').hidden = trigger === 'event';
    editor.elements.record.required = trigger !== 'event';
  }

  function edit(plan) {
    const [read, create] = plan.steps;
    if (read.type !== 'read' || plan.steps.length > 3 || (create && !['create', 'dot'].includes(create.type))) {
      return report('Edit this workflow definition through the CLI.', true);
    }
    const dot = plan.steps.find(({ type }) => type === 'dot');
    for (const [name, value] of Object.entries({ id: plan.id, title: plan.title, trigger: plan.trigger.type,
      triggerValue: plan.trigger.name ?? plan.trigger.seconds ?? '', source: read.account.id,
      destination: create?.type === 'create' ? create.account.id : '', record: typeof read.record === 'string' ? read.record : '',
      dot: dot ? `${dot.dot}:${dot.revision}` : '',
    })) editor.elements[name].value = value;
    triggerControls();
    fields(read.fields);
    review.hidden = true;
    el('automation-editor').open = true;
    editor.elements.title.focus();
  }

  async function perform(name, data, success) {
    try {
      const result = await request(name, data);
      if (success) report(success);
      await refresh();
      return result;
    } catch (error) { report(error.message, true); }
  }

  function renderAccounts() {
    const available = snapshot.accounts.filter(({ revoked }) => !revoked);
    const option = ({ title, id }) => ({ label: title, value: id });
    replaceOptions(editor.elements.source, available.map(option), 'Select an account');
    replaceOptions(editor.elements.destination, available.filter(({ mode }) => mode === 'create').map(option), 'Keep the read result');
    replaceOptions(testForm.elements.account, available.map(option), 'Select an account');
    fields();
    el('automation-accounts').replaceChildren(...snapshot.accounts.map((account) => {
      const row = text('li', '', 'dot-row');
      row.append(text('strong', account.title), text('span', account.revoked ? 'Revoked' : !account.credentialConfigured ? 'Credential needed' :
        account.mode === 'read' ? 'Read' : 'Read and create', 'muted'));
      if (!account.revoked) row.append(button('Revoke', () => void perform('automation-account-revoke',
        { id: account.id, revision: account.revision }, 'Account access revoked.')));
      return row;
    }));
  }

  function renderWorkflows() {
    el('automation-workflows').replaceChildren(...snapshot.plans.map((plan) => {
      const row = text('li', '', 'dot-row');
      const target = { id: plan.id, revision: plan.revision };
      const active = snapshot.active.find(({ id }) => id === plan.id);
      const enabledRevision = active?.revision === plan.revision;
      row.append(text('strong', plan.title), text('span', `Revision ${plan.revision} · ${plan.trigger.type}`, 'muted'), button('Edit', () => edit(plan)));
      if (plan.trigger.type !== 'event') row.append(button('Run now', () => void perform('automation-launch', target, 'Workflow queued.')));
      if (plan.trigger.type !== 'manual') row.append(button(enabledRevision ? 'Deactivate' : 'Activate', () => void perform(
        enabledRevision ? 'automation-deactivate' : 'automation-activate', target, enabledRevision ? 'Trigger deactivated.' : 'Trigger activated.')));
      if (active && !enabledRevision) row.append(button(`Deactivate revision ${active.revision}`, () => void perform(
        'automation-deactivate', { id: plan.id, revision: active.revision }, 'Trigger deactivated.')));
      if (active?.error) row.append(text('p', active.error.message, 'failure'));
      if (plan.trigger.type === 'event' && enabledRevision) {
        const delivery = document.createElement('form');
        const label = text('label', 'Event record key');
        const record = document.createElement('input');
        record.required = true; record.maxLength = 64;
        const submit = text('button', 'Deliver event', 'secondary');
        submit.type = 'submit';
        label.append(record);
        delivery.append(label, submit);
        delivery.addEventListener('submit', (event) => {
          event.preventDefault();
          void perform('automation-event', { id: plan.id, name: plan.trigger.name, key: record.value }, 'Event received.');
        });
        row.append(delivery);
      }
      return row;
    }));
  }

  async function download(id) {
    const record = await perform('automation-export', { id });
    if (!record) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = `automation-${id}.json`; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderRuns() {
    el('automation-history').replaceChildren(...snapshot.runs.map((run) => {
      const row = text('li', '', 'dot-row');
      row.append(text('strong', run.planId), text('span', `Revision ${run.revision} · ${run.status} · ${run.results.length} steps`, 'muted'),
        button('Inspect', () => {
          const detail = el('automation-run-record');
          detail.textContent = JSON.stringify(run, null, 2); detail.hidden = false;
        }), button('Receipt', () => void download(run.id)));
      if (run.error) row.append(text('p', run.error.message, 'failure'),
        button('Retry', () => void perform('automation-retry', { id: run.id }, 'Workflow retry queued.')));
      if (!['completed', 'cancelled', 'cancelling'].includes(run.status)) row.append(button('Cancel', () => void perform('automation-cancel',
        { id: run.id }, 'Cancellation requested.')));
      return row;
    }));
  }

  async function refresh() {
    if (!enabled || page.hidden || refreshing) return;
    refreshing = true;
    try {
      snapshot = await request('automation-list', {});
      if (changed('accounts', snapshot.accounts)) renderAccounts();
      if (changed('workflows', [snapshot.plans, snapshot.active])) renderWorkflows();
      if (changed('runs', snapshot.runs)) renderRuns();
    } catch { /* Global connection status shows a disconnected Station. */ }
    finally { refreshing = false; }
  }

  accountForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = Object.fromEntries(new FormData(accountForm));
    let approved;
    try { approved = JSON.parse(input.fields); }
    catch { return report('Enter the approved field schemas as JSON.', true); }
    const expectedRevision = snapshot.accounts.find(({ id }) => id === input.id)?.revision ?? 0;
    if (await perform('automation-account-approve', { ...input, fields: approved, expectedRevision }, 'Account approved.')) accountForm.reset();
  });

  testForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const account = snapshot.accounts.find(({ id }) => id === testForm.elements.account.value);
    if (account) await perform('automation-account-test', { id: account.id, revision: account.revision,
      record: testForm.elements.record.value }, 'The account returned the approved record.');
  });

  editor.elements.source.addEventListener('change', () => fields([]));
  editor.elements.trigger.addEventListener('change', triggerControls);
  editor.addEventListener('input', () => { review.hidden = true; });
  editor.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = new FormData(editor);
    const triggerType = input.get('trigger');
    const trigger = { type: triggerType };
    if (triggerType === 'interval') trigger.seconds = Number(input.get('triggerValue'));
    if (triggerType === 'event') trigger.name = input.get('triggerValue');
    const record = triggerType === 'event' ? { event: 'key' } : input.get('record');
    const selected = input.getAll('field');
    const steps = [{ id: 'read', type: 'read', account: input.get('source'), record, fields: selected }];
    if (input.get('destination')) steps.push({ id: 'copy', type: 'create', account: input.get('destination'), record,
      values: Object.fromEntries(selected.map((field) => [field, { from: 'read', field }])) });
    if (input.get('dot')) {
      const [dot, revision] = input.get('dot').split(':');
      steps.push({ id: 'dot', type: 'dot', dot, revision: Number(revision) });
    }
    const id = input.get('id');
    const expectedRevision = snapshot.plans.find((plan) => plan.id === id)?.revision ?? 0;
    const prepared = await perform('automation-preview', { id, title: input.get('title'), expectedRevision, trigger, steps });
    if (!prepared) return;
    const list = document.createElement('ol');
    for (const step of prepared.plan.steps) list.append(text('li', step.type === 'dot' ? `Run ${step.title}, revision ${step.revision}` :
      `${step.type === 'read' ? 'Read' : 'Create'} on ${step.account.title} · ${Object.keys(step.outputs).join(', ')}`));
    review.replaceChildren(text('h3', `${prepared.plan.title} · revision ${prepared.plan.revision}`), list,
      button('Approve revision', async () => {
        if (await perform('automation-approve', { approval: prepared.approval }, 'Workflow revision approved.')) review.hidden = true;
      }, 'primary'));
    review.hidden = false;
  });

  triggerControls();
  if (enabled) {
    new MutationObserver(refresh).observe(page, { attributes: true, attributeFilter: ['hidden'] });
    setInterval(refresh, 1500);
  }
  return { setDots(dots) {
    if (changed('dots', dots)) replaceOptions(editor.elements.dot,
      dots.map(({ id, title, revision }) => ({ value: `${id}:${revision}`, label: `${title} · ${revision}` })), 'None');
  } };
}
