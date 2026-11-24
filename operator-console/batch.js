import { options } from './station-tools.js';

const el = (id) => document.getElementById(id);
const terminal = new Set(['completed', 'failed', 'cancelled']);
const display = (value) => value?.replaceAll('-', ' ').replace(/^./, (letter) => letter.toUpperCase()) ?? '';

export function wireBatch({ action, button, report, text, openRun }) {
  const form = el('batch-editor');
  const picker = el('batch-picker');
  const dotPicker = el('batch-dot');
  const previewButton = el('batch-preview');
  const launch = el('batch-launch');
  let draft = [];
  let dots = [];
  let approved;
  let batches = [];
  let peers = new Map();
  let busy = false;
  let selected;
  let expiryTimer;

  function station(pin) { return peers.get(pin) ?? pin?.slice(0, 12) ?? 'Awaiting custody'; }

  function controls() {
    el('batch-add').disabled = busy || !dotPicker.value || draft.length >= 200;
    previewButton.disabled = busy || !draft.length;
    launch.disabled = busy || !approved || Date.parse(approved.payload.expiresAt) <= Date.now();
  }

  function changeDraft() {
    approved = undefined;
    clearTimeout(expiryTimer);
    el('batch-placement').hidden = true;
    controls();
  }

  function jobLabel(name, control) {
    const label = text('label', name);
    label.append(control);
    return label;
  }

  function renderDraft() {
    el('batch-draft').replaceChildren(...draft.map((job, index) => {
      const row = text('li', '', 'batch-job');
      const header = text('div', '', 'batch-job-header');
      header.append(text('strong', job.title), button('Remove', () => {
        if (busy) return;
        draft = draft.filter(({ id }) => id !== job.id);
        for (const item of draft) item.after = item.after.filter((id) => id !== job.id);
        changeDraft();
        renderDraft();
      }));
      const estimate = Object.assign(document.createElement('input'), {
        type: 'number', min: '1', max: '86400', value: String(job.estimatedMs / 1000), required: true,
      });
      estimate.addEventListener('input', () => { job.estimatedMs = estimate.valueAsNumber * 1000; changeDraft(); });
      row.append(header, jobLabel('Estimated seconds', estimate));
      if (index) {
        const earlier = document.createElement('details');
        const count = text('summary', 'Wait for ' + job.after.length + ' earlier jobs');
        earlier.append(count);
        for (const source of draft.slice(0, index)) {
          const check = Object.assign(document.createElement('input'), { type: 'checkbox', checked: job.after.includes(source.id) });
          const label = text('label', '', 'check');
          label.append(check, text('span', source.title));
          check.addEventListener('change', () => {
            job.after = check.checked ? [...job.after, source.id] : job.after.filter((id) => id !== source.id);
            count.textContent = 'Wait for ' + job.after.length + ' earlier jobs';
            changeDraft();
          });
          earlier.append(label);
        }
        row.append(earlier);
      }
      return row;
    }));
  }

  function renderResult() {
    const host = el('batch-result');
    const batch = batches.find(({ id }) => id === selected);
    host.replaceChildren();
    host.hidden = !batch;
    if (!batch) return;
    const status = text('p', display(batch.state), 'batch-state');
    status.dataset.state = batch.state;
    host.append(status);
    if (batch.message) host.append(text('p', batch.message, 'failure'));
    const rows = text('ol', '', 'items');
    for (const job of batch.jobs) {
      const state = [display(job.state), station(job.station)].filter(Boolean).join(' · ');
      const row = text('li', '', 'batch-job');
      row.append(text('strong', job.id), text('p', state, 'muted'));
      if (job.holder && job.holder !== job.station) row.append(text('p', 'Authority holder ' + station(job.holder), 'muted'));
      if (job.blockedBy) row.append(text('p', 'Waiting on ' + job.blockedBy.join(', '), 'failure'));
      if (job.message) row.append(text('p', job.message, 'failure'));
      if (job.agentId) row.append(button('Open run', () => openRun(job.missionId)));
      rows.append(row);
    }
    host.append(rows);
    if (!terminal.has(batch.state) && !batch.cancelledAt && batch.jobs.length) {
      host.append(button('Cancel batch', async () => {
        const result = await action('batch-cancel', { id: batch.id });
        if (result) report('Batch cancellation recorded.');
      }));
    }
  }

  dotPicker.addEventListener('change', controls);
  form.addEventListener('input', changeDraft);
  el('batch-add').addEventListener('click', () => {
    const dot = dots.find(({ id }) => id === dotPicker.value);
    if (!dot || busy || draft.length >= 200) return;
    const stem = dot.id.slice(0, 60);
    let id = stem;
    for (let suffix = 2; draft.some((job) => job.id === id); suffix++) id = stem + '-' + suffix;
    draft.push({ id, title: dot.title, request: structuredClone(dot.request), estimatedMs: 5000, after: [] });
    changeDraft();
    renderDraft();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || !draft.length) return;
    changeDraft();
    const name = form.elements.name.value.trim();
    const input = { ...(name ? { name } : {}), jobs: draft.map(({ title, ...job }) => structuredClone(job)) };
    busy = true;
    form.querySelectorAll('input').forEach((input) => input.disabled = true);
    controls();
    const review = await action('batch-preview', input, { quiet: true });
    busy = false;
    form.querySelectorAll('input').forEach((input) => input.disabled = false);
    if (review) {
      const { stations, comparison, approval } = review.payload;
      const labels = new Map(stations.map(({ id, label }) => [id, label]));
      const matched = text('ol', '', 'items');
      for (const item of comparison.selected.assignments) {
        matched.append(text('li', item.job + ' · ' + (labels.get(item.station) ?? station(item.station)) + ' · ' +
          (item.startMs / 1000) + '–' + (item.endMs / 1000) + ' s'));
      }
      const view = el('batch-placement');
      const decision = comparison.selected.unscheduled.length
        ? 'Adjust these jobs before launch. ' + comparison.selected.unscheduled.join(', ')
        : 'Review these Stations and approve before the offers expire.';
      view.replaceChildren(text('h3', 'Placement'), matched, text('p', decision, 'muted'));
      view.hidden = false;
      if (approval) {
        approved = approval;
        launchInput = input;
        expiryTimer = setTimeout(() => {
          view.lastElementChild.textContent = 'The signed review expired. Review fresh Station offers.';
          controls();
        }, Math.max(0, Date.parse(approval.payload.expiresAt) - Date.now()));
      }
    }
    controls();
  });
  let launchInput;
  launch.addEventListener('click', async () => {
    if (!approved || busy) return;
    busy = true;
    controls();
    const result = await action('batch-launch', { ...launchInput, approval: approved });
    busy = false;
    if (result) {
      selected = result.id;
      batches = [result, ...batches.filter(({ id }) => id !== selected)];
      changeDraft();
      updateSaved();
      report('Batch accepted. The Station dispatches ready jobs.');
    }
    controls();
  });
  picker.addEventListener('change', () => { selected = picker.value; renderResult(); });

  function updateSaved() {
    options(picker, batches.map(({ id, name, state }) => [name + ' · ' + display(state), id]), 'Choose a batch');
    picker.value = selected ?? '';
    renderResult();
  }

  controls();
  return {
    setDots(versions) {
      const unique = new Map();
      for (const dot of versions) if (!unique.has(dot.id)) unique.set(dot.id, dot);
      dots = [...unique.values()];
      options(dotPicker, dots.map(({ title, id, revision }) => [title + ' · revision ' + revision, id]), 'Choose an approved Dot');
      controls();
    },
    update(state) {
      batches = state.batches ?? [];
      if (!selected || !batches.some(({ id }) => id === selected)) selected = batches[0]?.id;
      peers = new Map([[state.identity.pin, state.identity.label], ...state.profile.peers.map(({ pin, label }) => [pin, label])]);
      controls();
      updateSaved();
    },
  };
}
