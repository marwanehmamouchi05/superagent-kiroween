// Guided Station setup. Every form maps onto an existing Station action
// (pair, approve, standby-allow, recovery). The Station repeats every check.
const MAX_PEER_FILE = 16 * 1024;
const HEX = /^[a-f0-9]{64}$/;
const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const PRINTABLE = /^[\x20-\x7e]{1,96}$/;
const ABSOLUTE = /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/;
const PEER_KEYS = ['label', 'pin', 'endpoint', 'bridgeAlternates', 'alternates', 'authority'];
const CAPABILITY_NAMES = {
  'backup.catalog.v1': 'Catalog', 'backup.restore.sqlite.v1': 'Archive', 'library.search.v1': 'Library',
};

export const fingerprintGroups = (pin) => (pin.match(/.{1,4}/g) ?? []).join(' ');
const normalizePin = (value) => String(value ?? '').replace(/[\s:]/g, '').toLowerCase();

function isTimestamp(value) {
  if (!ISO_UTC.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && [value, value.replace(/Z$/, '.000Z')].includes(new Date(time).toISOString());
}

function relativeFile(value) {
  return value.length > 0 && value.length < 512 && !ABSOLUTE.test(value) && !/[\x00-\x1f\x7f:]/.test(value) &&
    value.split(/[\\/]/).every((part) => part !== '' && part !== '.' && part !== '..');
}

function peerProblem(record, ownPin) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return 'The file does not contain a Station identity.';
  const keys = Object.keys(record);
  if (!['label', 'pin', 'endpoint'].every((key) => keys.includes(key)) || keys.some((key) => !PEER_KEYS.includes(key))) {
    return 'The file must contain a Station name, fingerprint and Bridge address. Ask the owner to export it again.';
  }
  if (typeof record.label !== 'string' || !record.label.trim() || record.label.length > 80) return 'The Station name in the file is invalid.';
  if (typeof record.endpoint !== 'string' || record.endpoint.length > 300) return 'The Bridge endpoint in the file is invalid.';
  if (record.bridgeAlternates !== undefined) {
    if (!Array.isArray(record.bridgeAlternates) || record.bridgeAlternates.length > 3 ||
        record.bridgeAlternates.some((address) => typeof address !== 'string' || !address || address.length > 300)) {
      return 'Enter up to three backup Bridge addresses.';
    }
    try {
      const urls = [record.endpoint, ...record.bridgeAlternates].map((address) => new URL(address));
      if (urls.some((url) => url.href !== url.origin + '/' ||
          (url.protocol !== 'https:' && (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname))))) {
        return 'Use HTTPS origins or loopback HTTP origins for Bridge addresses.';
      }
      if (new Set(urls.map((url) => url.href)).size !== urls.length) return 'Enter distinct Bridge addresses.';
    } catch {
      return 'Enter valid Bridge addresses.';
    }
  }
  if (typeof record.pin !== 'string' || !HEX.test(record.pin)) return 'The fingerprint in the file is not a 64-character hexadecimal value.';
  if (record.pin === ownPin) return 'This is the identity of this Station. Choose the file exported by the peer Station.';
  return '';
}

export function wireStationSetup({ action, text }) {
  const $ = (id) => document.getElementById(id);
  if (!$('guided-setup')) return () => {};
  let state;
  let peerFile = null;
  let fileToken = 0;
  let peersKey;

  const pairForm = $('guided-pair');
  const approvalForm = $('guided-approval');
  const standbyForm = $('guided-standby-allow');
  const recoveryForm = $('guided-recovery');
  const pinInput = $('guided-peer-pin');

  function status(id, message, kind = 'info') {
    const node = $(id);
    node.textContent = message;
    node.dataset.kind = kind;
    node.classList.toggle('failure', kind === 'error');
  }

  function invalid(field, statusId, message) {
    status(statusId, message, 'error');
    if (field) {
      field.setAttribute('aria-invalid', 'true');
      field.focus();
    }
  }

  for (const form of [pairForm, approvalForm, standbyForm, recoveryForm]) {
    form.addEventListener('input', (event) => event.target.removeAttribute?.('aria-invalid'));
  }

  async function send(statusId, name, data, success) {
    status(statusId, 'Sending to the Station.');
    const result = await action(name, data, { quiet: true });
    if (result === undefined) {
      const reason = $('notice').textContent || 'The Station refused the request.';
      status(statusId, 'Not saved. ' + reason + ' Your entries are kept. Correct them and retry.', 'error');
      return undefined;
    }
    status(statusId, success(result), 'success');
    return result;
  }

  const peerName = (pin) => pin === state?.identity.pin ? state.identity.label + ' (this Station)'
    : state?.profile.peers.find((peer) => peer.pin === pin)?.label ?? pin.slice(0, 12);

  // Reconcile a checkbox list in place so checked state and focus survive refresh.
  function syncChecks(container, name, choices) {
    const existing = new Map([...container.querySelectorAll('label[data-pin]')].map((node) => [node.dataset.pin, node]));
    const removed = [];
    const nodes = choices.map(({ pin, label: title }) => {
      let node = existing.get(pin);
      if (!node) {
        node = document.createElement('label');
        node.className = 'check';
        node.dataset.pin = pin;
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.name = name;
        box.value = pin;
        node.append(box, text('span', ''));
      }
      node.lastChild.textContent = title + ' · ' + pin.slice(0, 12);
      existing.delete(pin);
      return node;
    });
    for (const [pin, node] of existing) {
      if (node.querySelector('input').checked) removed.push(pin);
      node.remove();
    }
    nodes.forEach((node, index) => { if (container.children[index] !== node) container.insertBefore(node, container.children[index] ?? null); });
    const empty = container.querySelector('.guided-empty') ?? text('p', 'Pair a Station first.', 'muted guided-empty');
    if (!choices.length) container.append(empty);
    else empty.remove();
    return removed;
  }

  function syncSelect(select, choices, placeholder) {
    const value = select.value;
    const options = [new Option(placeholder, ''), ...choices.map(({ pin, label: title }) => new Option(title + ' · ' + pin.slice(0, 12), pin))];
    const same = select.options.length === options.length && options.every((option, index) =>
      select.options[index].value === option.value && select.options[index].text === option.text);
    if (!same) select.replaceChildren(...options);
    select.value = choices.some(({ pin }) => pin === value) ? value : '';
    return Boolean(value) && select.value !== value;
  }

  // Identity export.
  $('guided-identity-download').addEventListener('click', () => {
    if (!state) return;
    const { label: title, pin, endpoint } = state.identity;
    const input = $('guided-identity-alternates');
    const addresses = input.value.split(/\r?\n/).map((address) => address.trim()).filter(Boolean);
    const identity = { label: title, pin, endpoint, ...(addresses.length ? { bridgeAlternates: addresses } : {}) };
    const problem = peerProblem(identity);
    if (problem) return invalid(input, 'guided-identity-status', problem);
    input.removeAttribute('aria-invalid');
    const url = URL.createObjectURL(new Blob([JSON.stringify(identity, null, 2) + '\n'], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'superagent-identity-' + (title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'station') + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status('guided-identity-status', 'Identity file downloaded. Send it to the peer owner and read the fingerprint to them separately.', 'success');
  });

  // Peer import with an independently confirmed fingerprint.
  function showPeerFile() {
    const preview = $('guided-peer-preview');
    preview.hidden = !peerFile;
    if (!peerFile) return preview.replaceChildren();
    preview.replaceChildren(...[['Station name', peerFile.label], ['Bridge endpoint', peerFile.endpoint],
      ...(peerFile.bridgeAlternates ?? []).map((address, index) => ['Backup Bridge address ' + (index + 1), address]),
      ['Fingerprint in the file', fingerprintGroups(peerFile.pin)]].flatMap(([key, value]) => [text('dt', key), text('dd', value)]));
  }

  $('guided-peer-file').addEventListener('change', async (event) => {
    const token = ++fileToken;
    peerFile = null;
    showPeerFile();
    const file = event.target.files?.[0];
    if (!file) return status('guided-pair-status', '');
    if (file.size > MAX_PEER_FILE) {
      return invalid(event.target, 'guided-pair-status', 'This file is larger than 16 KB. Choose the identity file exported by the peer Station.');
    }
    let record;
    try { record = JSON.parse(await file.text()); }
    catch {
      if (token === fileToken) invalid(event.target, 'guided-pair-status', 'This file is not valid JSON. Ask the peer owner to export the identity again.');
      return;
    }
    if (token !== fileToken) return;
    const problem = peerProblem(record, state?.identity.pin);
    if (problem) return invalid(event.target, 'guided-pair-status', problem);
    peerFile = record;
    showPeerFile();
    status('guided-pair-status', 'Identity file loaded. Ask the owner to read their fingerprint over a separate channel, then type it below.');
  });

  pairForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!peerFile) return invalid($('guided-peer-file'), 'guided-pair-status', 'Choose the peer identity file first.');
    const typed = normalizePin(pinInput.value);
    if (!HEX.test(typed)) {
      return invalid(pinInput, 'guided-pair-status', 'Enter the 64-character hexadecimal fingerprint the owner confirmed. Spaces and colons are allowed.');
    }
    if (typed !== peerFile.pin) {
      return invalid(pinInput, 'guided-pair-status', 'Fingerprint mismatch. The fingerprint you confirmed does not match the identity file, so nothing was paired. ' +
        'Check the value with the owner over a separate channel and retry, or choose a different file.');
    }
    const paired = await send('guided-pair-status', 'pair', { peer: peerFile, verifiedPin: typed },
      (result) => 'Paired ' + result.label + ' with fingerprint ' + fingerprintGroups(result.pin) + '.');
    if (paired) {
      pairForm.reset();
      peerFile = null;
      fileToken++;
      showPeerFile();
    }
  });

  // Capability approvals.
  const capabilitySelect = approvalForm.elements.id;
  function showCapability() {
    for (const set of approvalForm.querySelectorAll('fieldset[data-capability]')) {
      const active = set.dataset.capability === capabilitySelect.value;
      set.hidden = !active;
      set.disabled = !active;
    }
    describeScope();
  }
  capabilitySelect.addEventListener('change', showCapability);

  const copyChoices = () => state ? [state.identity, ...state.profile.peers].map(({ pin }) => ({ pin, label: peerName(pin) })) : [];

  function moveButtons(row, list) {
    const controls = text('div', '', 'actions guided-row-actions');
    for (const [title, step] of [['Move up', -1], ['Move down', 1]]) {
      const control = text('button', title, 'quiet-button');
      control.type = 'button';
      control.addEventListener('click', () => {
        const sibling = step < 0 ? row.previousElementSibling : row.nextElementSibling;
        if (!sibling) return;
        list.insertBefore(row, step < 0 ? sibling : sibling.nextElementSibling);
        numberRows(list);
        control.focus();
      });
      controls.append(control);
    }
    const remove = text('button', 'Remove', 'quiet-button');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      const next = row.nextElementSibling ?? row.previousElementSibling;
      row.remove();
      numberRows(list);
      (next?.querySelector('input') ?? list.parentElement.querySelector('button[data-add]'))?.focus();
    });
    controls.append(remove);
    return controls;
  }

  function numberRows(list) {
    [...list.children].forEach((row, index) => { row.querySelector('legend').textContent = row.dataset.title + ' ' + (index + 1); });
    describeScope();
  }

  function field(title, name, attributes = {}) {
    const wrapper = text('label', title);
    const input = document.createElement('input');
    input.name = name;
    Object.assign(input, attributes);
    wrapper.append(input);
    return wrapper;
  }

  function addBackup() {
    const list = $('guided-catalog-backups');
    if (list.children.length >= 12) return status('guided-approval-status', 'A catalog lists up to twelve backups.', 'error');
    const row = document.createElement('fieldset');
    row.className = 'guided-row';
    row.dataset.title = 'Ranked copy';
    const copies = text('div', '', 'guided-checks guided-copies');
    const copyset = document.createElement('fieldset');
    copyset.append(text('legend', 'Stations holding this copy'), copies);
    row.append(text('legend', ''), text('div', '', 'form-row'), field('Checksum (SHA-256)', 'checksum', { maxLength: 64, spellcheck: false, autocomplete: 'off' }),
      field('Created at (UTC)', 'createdAt', { placeholder: '2025-01-01T00:00:00Z', maxLength: 24 }), copyset);
    row.children[1].append(field('Backup ID', 'backupId', { maxLength: 64, autocomplete: 'off' }));
    row.append(moveButtons(row, list));
    list.append(row);
    syncChecks(copies, 'copies', copyChoices());
    numberRows(list);
    row.querySelector('input').focus();
  }

  function addArchive() {
    const list = $('guided-archive-files');
    if (list.children.length >= 12) return status('guided-approval-status', 'An archive approval lists up to twelve backups.', 'error');
    const row = document.createElement('fieldset');
    row.className = 'guided-row';
    row.dataset.title = 'Archive file';
    const fields = text('div', '', 'form-row');
    fields.append(field('Backup ID', 'backupId', { maxLength: 64, autocomplete: 'off' }),
      field('File relative to the folder', 'file', { maxLength: 511, autocomplete: 'off', placeholder: 'backups/2025-01-01.sqlite' }));
    row.append(text('legend', ''), fields, moveButtons(row, list));
    list.append(row);
    numberRows(list);
    row.querySelector('input').focus();
  }

  $('guided-add-backup').addEventListener('click', addBackup);
  $('guided-add-archive').addEventListener('click', addArchive);

  const checked = (scope, name) => [...scope.querySelectorAll(`input[name="${name}"]:checked`)].map(({ value }) => value);

  function approvalRecord() {
    const fail = (message, node) => ({ error: message, node });
    const id = capabilitySelect.value;
    const scope = approvalForm.querySelector(`fieldset[data-capability="${id}"]`);
    if (!scope) return fail('Choose a capability.', capabilitySelect);
    const folder = approvalForm.elements.folder.value.trim();
    if (!ABSOLUTE.test(folder)) return fail('Enter the absolute path of the approved folder on this Station.', approvalForm.elements.folder);
    const owners = checked($('guided-owners'), 'owners');
    if (!owners.length) return fail('Choose at least one paired owner who may use this capability.', $('guided-owners').querySelector('input'));
    if (id === 'library.search.v1') return { record: { id, folder, owners } };
    const projectField = scope.querySelector('[name="project"]');
    const project = projectField.value.trim();
    if (!SLUG.test(project)) return fail('Enter a project ID of lowercase letters, digits, dots, dashes or underscores.', projectField);
    if (id === 'backup.catalog.v1') {
      const rows = [...$('guided-catalog-backups').children];
      if (!rows.length) return fail('Add at least one ranked backup copy.', $('guided-add-backup'));
      const ids = new Set();
      const pins = new Set();
      const backups = [];
      for (const row of rows) {
        const get = (name) => row.querySelector(`[name="${name}"]`);
        const backupId = get('backupId').value.trim();
        const checksum = get('checksum').value.trim();
        const createdAt = get('createdAt').value.trim();
        const copies = checked(row, 'copies');
        const where = row.querySelector('legend').textContent + ': ';
        if (!SLUG.test(backupId) || ids.has(backupId)) return fail(where + 'enter a distinct backup ID.', get('backupId'));
        if (!HEX.test(checksum)) return fail(where + 'enter the 64-character lowercase SHA-256 checksum.', get('checksum'));
        if (!isTimestamp(createdAt)) return fail(where + 'enter the creation time as UTC, for example 2025-01-01T00:00:00Z.', get('createdAt'));
        if (!copies.length) return fail(where + 'choose at least one Station that holds this copy.', row.querySelector('input[name="copies"]'));
        ids.add(backupId);
        copies.forEach((pin) => pins.add(pin));
        backups.push({ backupId, checksum, createdAt, copies });
      }
      if (pins.size > 8) return fail('A catalog can name up to eight distinct Stations across all copies.', rows[0].querySelector('input[name="copies"]'));
      return { record: { id, folder, owners, project, backups } };
    }
    const probeId = scope.querySelector('[name="probeId"]');
    const probeValue = scope.querySelector('[name="probeValue"]');
    const report = scope.querySelector('[name="report"]').value;
    const staging = scope.querySelector('[name="staging"]');
    if (!SLUG.test(probeId.value.trim())) return fail('Enter a probe ID of lowercase letters, digits, dots, dashes or underscores.', probeId);
    if (!PRINTABLE.test(probeValue.value)) return fail('Enter an expected probe value of 1 to 96 printable characters.', probeValue);
    const rows = [...$('guided-archive-files').children];
    if (!rows.length) return fail('Add at least one archive file.', $('guided-add-archive'));
    const ids = new Set();
    const archives = [];
    for (const row of rows) {
      const backupId = row.querySelector('[name="backupId"]');
      const file = row.querySelector('[name="file"]');
      const where = row.querySelector('legend').textContent + ': ';
      if (!SLUG.test(backupId.value.trim()) || ids.has(backupId.value.trim())) return fail(where + 'enter a distinct backup ID.', backupId);
      if (!relativeFile(file.value.trim())) return fail(where + 'enter a path relative to the approved folder, without "..".', file);
      ids.add(backupId.value.trim());
      archives.push({ backupId: backupId.value.trim(), file: file.value.trim() });
    }
    if (!ABSOLUTE.test(staging.value.trim())) return fail('Enter the absolute path of a private staging subfolder inside the approved folder.', staging);
    const catalogs = checked($('guided-catalogs'), 'catalogs');
    if (!catalogs.length) return fail('Choose at least one paired catalog Station.', $('guided-catalogs').querySelector('input'));
    return { record: { id, folder, owners, project, probe: { id: probeId.value.trim(), value: probeValue.value }, report,
      archives, catalogs, staging: staging.value.trim() } };
  }

  // State the exact grant in words before the owner submits it.
  function describeScope() {
    const node = $('guided-approval-scope');
    const { record } = approvalRecord();
    if (!record) return void (node.textContent = 'Complete the fields to review the exact grant.');
    const owners = record.owners.map(peerName).join(', ');
    const parts = [CAPABILITY_NAMES[record.id] + ' access in ' + record.folder + ' for ' + owners];
    if (record.backups) parts.push('project ' + record.project, record.backups.length + ' ranked ' + (record.backups.length === 1 ? 'copy' : 'copies'));
    if (record.archives) {
      parts.push('project ' + record.project, record.archives.length + ' archive ' + (record.archives.length === 1 ? 'file' : 'files'),
        'probe ' + record.probe.id, record.report === 'record' ? 'returns checks and the probe record' : 'returns checks only',
        'catalogs ' + record.catalogs.map(peerName).join(', '));
    }
    node.textContent = 'Grant: ' + parts.join(' · ') + '.';
  }
  approvalForm.addEventListener('input', describeScope);
  approvalForm.addEventListener('change', describeScope);

  approvalForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const { record, error, node } = approvalRecord();
    if (error) return invalid(node, 'guided-approval-status', error);
    await send('guided-approval-status', 'approve', record, (result) =>
      'Saved ' + CAPABILITY_NAMES[result.id] + ' approval' + (result.project ? ' for project ' + result.project : '') + ' in ' + result.folder + '.');
  });

  // Standby owner and recovery policy.
  standbyForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const owner = standbyForm.elements.owner.value;
    if (!owner) return invalid(standbyForm.elements.owner, 'guided-standby-status', 'Choose a paired owner to trust for standby.');
    await send('guided-standby-status', 'standby-allow', { owner }, (result) => 'This Station will accept standby work from ' + peerName(result.approvedOwner) + '.');
  });

  recoveryForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const { standby, lighthouse, leaseSeconds } = recoveryForm.elements;
    if (!standby.value) return invalid(standby, 'guided-recovery-status', 'Choose a paired standby Station.');
    if (!lighthouse.value) return invalid(lighthouse, 'guided-recovery-status', 'Choose a paired Lighthouse Station.');
    if (standby.value === lighthouse.value) return invalid(lighthouse, 'guided-recovery-status', 'Choose a Lighthouse that is different from the standby.');
    const lease = Number(leaseSeconds.value);
    if (!Number.isInteger(lease) || lease < 2 || lease > 120) return invalid(leaseSeconds, 'guided-recovery-status', 'Choose a lease of 2 to 120 whole seconds.');
    await send('guided-recovery-status', 'recovery', { standby: standby.value, lighthouse: lighthouse.value, leaseSeconds: lease },
      (result) => 'Protected missions use standby ' + peerName(result.standby) + ' and Lighthouse ' + peerName(result.lighthouse) + '.');
  });

  showCapability();

  return function update(next) {
    state = next;
    const { identity, profile } = next;
    $('guided-identity-name').textContent = identity.label;
    $('guided-identity-pin').textContent = fingerprintGroups(identity.pin);
    $('guided-identity-endpoint').textContent = identity.endpoint;
    const progress = [['guided-step-pair', profile.peers.length], ['guided-step-approval', profile.approvals.length],
      ['guided-step-standby', profile.standbyOwners.length], ['guided-step-recovery', profile.recovery ? 1 : 0]];
    for (const [id, count] of progress) {
      $(id).dataset.done = String(count > 0);
      $(id).querySelector('.guided-state').textContent = count > 0 ? 'Done' : 'To do';
    }
    $('guided-recovery-current').textContent = profile.recovery
      ? 'Current policy: standby ' + peerName(profile.recovery.standby) + ', Lighthouse ' + peerName(profile.recovery.lighthouse) +
        ', lease ' + profile.recovery.leaseSeconds + ' seconds.'
      : 'No recovery policy saved.';
    const key = JSON.stringify([identity.pin, identity.label, profile.peers.map(({ pin, label: title }) => [pin, title])]);
    if (key === peersKey) return;
    peersKey = key;
    const peers = profile.peers.map(({ pin }) => ({ pin, label: peerName(pin) }));
    const dropped = [...syncChecks($('guided-owners'), 'owners', peers), ...syncChecks($('guided-catalogs'), 'catalogs', peers)];
    for (const copies of document.querySelectorAll('#guided-catalog-backups .guided-copies')) dropped.push(...syncChecks(copies, 'copies', copyChoices()));
    if (dropped.length) {
      status('guided-approval-status', 'A Station you selected is no longer paired and was removed from this draft. Review the grant before saving.', 'error');
    }
    if (syncSelect(standbyForm.elements.owner, peers, 'Choose a paired owner')) {
      status('guided-standby-status', 'The selected owner is no longer paired. Choose again.', 'error');
    }
    const lostStandby = syncSelect(recoveryForm.elements.standby, peers, 'Choose a standby Station');
    const lostLighthouse = syncSelect(recoveryForm.elements.lighthouse, peers, 'Choose a Lighthouse Station');
    if (lostStandby || lostLighthouse) status('guided-recovery-status', 'A selected Station is no longer paired. Choose again.', 'error');
    describeScope();
  };
}
