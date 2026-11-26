import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  stage: { type: 'string', default: 'verify' }, runtime: { type: 'string' }, playwright: { type: 'string' },
  channel: { type: 'string' }, 'out-dir': { type: 'string' },
} });
const browserLibrary = values.playwright ?? process.env.SUPERAGENT_TEST_PLAYWRIGHT;
const channel = values.channel ?? process.env.SUPERAGENT_TEST_BROWSER;
assert.ok(browserLibrary && values['out-dir'], 'Provide the Playwright module and a new output directory.');
const importFile = (filename) => import(pathToFileURL(path.resolve(filename)).href);
const testBrowser = await importFile(browserLibrary);
const { chromium } = testBrowser.default ?? testBrowser;
const runtime = values.runtime ?? fileURLToPath(new URL('../', import.meta.url));
const { openStationProfile, startStation, stationAction, stationIdentity, stationHistory, stationVisits, verifyRun } =
  await importFile(path.join(runtime, 'sdk/index.js'));
const { createLighthouseServer } = await importFile(path.join(runtime, 'src/lighthouse.js'));
const out = path.resolve(values['out-dir']);
fs.mkdirSync(out, { mode: 0o700 });
const rootParent = fs.realpathSync(os.tmpdir());
const root = fs.realpathSync(fs.mkdtempSync(path.join(rootParent, 'superagent-round2-browser-')));
const errors = [];
const services = [];
const findings = { stage: values.stage, method: 'Internal automated walkthrough', browserErrors: errors };
const capability = { catalog: 'backup.catalog.v1', archive: 'backup.restore.sqlite.v1', library: 'library.search.v1' };
const project = 'kiroween';
const probe = { id: 'release', value: 'SQLite restore verified' };
let browser;
let lighthouse;

async function waitFor(check, label, seconds = 25) {
  const stop = performance.now() + seconds * 1000;
  while (performance.now() < stop) {
    const result = await check();
    if (result) return result;
    await delay(90);
  }
  throw Error('Timed out waiting for ' + label + '.');
}

async function startArchive(directory, port = 0) {
  const cli = path.join(runtime, 'src/operator-cli.js');
  const child = spawn(process.execPath, [cli, 'serve', '--state-dir', directory, '--port', String(port)], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let origin;
  let failure = '';
  let stopped = false;
  const closed = once(child, 'close').then(() => { stopped = true; });
  const close = async () => {
    if (!stopped) child.kill('SIGKILL');
    await closed;
  };
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (line) => { if (line.startsWith('Bridge ')) origin = line.slice(7); });
  child.stderr.on('data', (data) => { failure = (failure + data.toString()).slice(-1024); });
  try {
    await waitFor(() => {
      if (stopped) throw Error('Archive listener stopped. ' + failure);
      return origin;
    }, 'the Archive listener');
    return { origin, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function visitConsole(node, view = 'airport') {
  const link = fs.readFileSync(node.profile.identity.file('operator-link.txt'), 'utf8').trim();
  await node.page.goto(link);
  await node.page.locator(`nav [data-view="${view}"]`).click();
}

async function station(name, isolated = false) {
  const directory = path.join(root, name);
  const profile = openStationProfile(directory, { init: name });
  const service = isolated ? await startArchive(directory) : await startStation(directory, { port: 0, creator: true });
  services.push(service);
  const peer = stationIdentity(profile, service.origin);
  const page = await browser.newPage({ viewport: { width: 1320, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message));
  const node = { directory, profile, service, peer, page };
  await visitConsole(node);
  if (values.stage !== 'baseline') {
    await waitFor(async () => {
      if (await page.locator('#guided-setup-unavailable').isVisible()) throw Error('The guided setup module did not load.');
      return (await page.locator('#guided-identity-pin').textContent()).replaceAll(' ', '') === peer.pin;
    }, 'the guided identity');
  }
  return node;
}

async function importPeer(node, peer, pin, bytes = Buffer.from(JSON.stringify(peer))) {
  const page = node.page;
  await page.locator('#guided-peer-file').setInputFiles({ name: 'peer-identity.json', mimeType: 'application/json', buffer: bytes });
  await page.locator('#guided-peer-preview').waitFor();
  const fingerprint = page.locator('#guided-peer-pin');
  await fingerprint.fill(pin);
  await page.locator('#guided-pair-submit').click();
}

async function pair(node, peer) {
  await importPeer(node, peer, peer.pin);
  await waitFor(() => node.profile.config().peers.some(({ pin }) => pin === peer.pin), 'the explicitly paired peer');
}

async function startLight(owner) {
  const light = createLighthouseServer({ stateDir: path.join(root, 'lighthouse'), ownerPins: [owner.peer.pin] });
  lighthouse = light.server;
  lighthouse.listen(0, '127.0.0.1');
  await once(lighthouse, 'listening');
  return { label: 'Lighthouse', pin: light.pin, endpoint: 'http://127.0.0.1:' + lighthouse.address().port };
}

const submit = async (form) => form.locator('button[type="submit"]').click();

async function approval(node, id, folder, owners) {
  const form = node.page.locator('#guided-approval');
  await form.locator('[name="id"]').selectOption(id);
  await form.locator('[name="folder"]').fill(folder);
  for (const pin of owners) await form.locator(`[name="owners"][value="${pin}"]`).check();
  return form;
}

async function saveApproval(node, form, id) {
  await submit(form);
  return waitFor(() => node.profile.config().approvals.find((candidate) => candidate.id === id), 'the saved ' + id + ' scope');
}

function sqliteBackup(file, backupId) {
  const db = new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE restore_probe (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE sample_backup (id TEXT)');
    db.prepare('INSERT INTO restore_probe VALUES (?, ?)').run(probe.id, probe.value);
    db.prepare('INSERT INTO sample_backup VALUES (?)').run(backupId);
  } finally {
    db.close();
  }
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function configureRestore(catalog, archive, replica, owners) {
  const folders = {};
  const catalogFolder = path.join(root, 'catalog-data');
  fs.mkdirSync(catalogFolder);
  const checksums = Object.fromEntries(['newest', 'older'].map((id) => [id, sqliteBackup(path.join(catalogFolder, id + '.sqlite'), id)]));
  const catalogForm = await approval(catalog, capability.catalog, catalogFolder, owners);
  await catalogForm.locator(`[data-capability="${capability.catalog}"] [name="project"]`).fill(project);
  for (const [index, id] of ['newest', 'older'].entries()) {
    await catalogForm.locator('#guided-add-backup').click();
    const row = catalogForm.locator('#guided-catalog-backups > fieldset').last();
    await row.locator('[name="backupId"]').fill(id);
    await row.locator('[name="checksum"]').fill(checksums[id]);
    await row.locator('[name="createdAt"]').fill('2026-11-' + (20 - index) + 'T00:00:00Z');
    await row.locator(`[name="copies"][value="${archive.peer.pin}"]`).check();
    if (id === 'older') await row.locator(`[name="copies"][value="${replica.peer.pin}"]`).check();
  }
  const catalogPolicy = await saveApproval(catalog, catalogForm, capability.catalog);
  assert.equal(catalogPolicy.backups.length, 2);

  for (const [node, ids] of [[archive, ['newest', 'older']], [replica, ['older']]]) {
    const folder = path.join(root, node.peer.label.toLowerCase() + '-data');
    const staging = path.join(folder, 'staging');
    fs.mkdirSync(staging, { recursive: true });
    folders[node.peer.label] = staging;
    const form = await approval(node, capability.archive, folder, owners);
    const scope = form.locator(`[data-capability="${capability.archive}"]`);
    await scope.locator('[name="project"]').fill(project);
    await scope.locator('[name="probeId"]').fill(probe.id);
    await scope.locator('[name="probeValue"]').fill(probe.value);
    await scope.locator('[name="report"]').selectOption(node === archive ? 'record' : 'checks');
    await scope.locator(`[name="catalogs"][value="${catalog.peer.pin}"]`).check();
    for (const id of ids) {
      const filename = id + '.sqlite';
      if (id === 'newest') fs.writeFileSync(path.join(folder, filename), 'a damaged sample backup\n');
      else fs.copyFileSync(path.join(catalogFolder, filename), path.join(folder, filename));
      await scope.locator('#guided-add-archive').click();
      const row = scope.locator('#guided-archive-files > fieldset').last();
      await row.locator('[name="backupId"]').fill(id);
      await row.locator('[name="file"]').fill(filename);
    }
    if (node === archive) {
      await scope.locator('[name="staging"]').fill(folder);
      await submit(form);
      await node.page.locator('#guided-approval-status').getByText(/staging subdirectory/).waitFor();
      assert.equal(node.profile.config().approvals.length, 0);
      findings.invalidStagingRejected = true;
    }
    await scope.locator('[name="staging"]').fill(staging);
    const grant = await saveApproval(node, form, capability.archive);
    assert.deepEqual(grant.archives.map(({ backupId }) => backupId), ids);
    if (node === archive) {
      // Fault injection is test setup. The CLI and normal verifier enforce the same approved scope.
      await stationAction(node.directory, 'approve', { ...grant, holdBackupId: 'older' });
    }
  }
  return folders;
}

async function launchRestore(home) {
  await home.page.locator('nav [data-view="missions"]').click();
  const builder = home.page.locator('#builder');
  await builder.getByLabel('Mission name').fill('Restore newest usable backup');
  await builder.locator('#step-kind').selectOption('restore');
  await builder.locator('#add-step').click();
  await builder.getByLabel('Project ID', { exact: true }).fill(project);
  await builder.getByLabel('Probe ID', { exact: true }).fill(probe.id);
  await builder.getByLabel('Expected value', { exact: true }).fill(probe.value);
  await builder.locator('#step-kind').selectOption('search');
  await builder.locator('#add-step').click();
  await builder.getByLabel('Search query source').selectOption('restore.backupId');
  await builder.getByLabel('Run when').selectOption('restore.older');
  await builder.getByLabel('Equals').selectOption('true');
  await builder.locator('#plan-protected').check();
  await builder.getByRole('button', { name: 'Preview plan' }).click();
  await builder.locator('#plan-preview').waitFor();
  await builder.getByRole('button', { name: 'Save revision' }).click();
  await waitFor(async () => (await builder.locator('#plan-revision').textContent()).includes('Saved revision'), 'the signed mission revision');
  const queued = home.page.waitForResponse((res) =>
    res.url().endsWith('/api/action') && res.request().method() === 'POST' && res.request().postDataJSON()?.action === 'launch');
  await builder.locator('#launch-plan').click();
  const launch = await queued;
  assert.equal(launch.status(), 200);
  return launch.json();
}

try {
  browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
  const home = await station('Home');
  const wizard = home.page.locator('#guided-setup');
  if (values.stage === 'baseline') await wizard.waitFor({ timeout: 3500 });
  await wizard.waitFor();
  const [catalog, archive, replica, standby] = await Promise.all([
    station('Catalog'), station('Archive', true), station('Replica'), station('Standby'),
  ]);
  const nodes = [home, catalog, archive, replica, standby];
  const light = await startLight(home);

  const download = catalog.page.locator('#guided-identity-download');
  const backupOrigin = 'http://127.0.0.1:1/';
  const addressField = catalog.page.locator('#guided-identity-alternates');
  await addressField.fill(backupOrigin + 'not-an-origin');
  await download.click();
  await catalog.page.getByText('Use HTTPS origins or loopback HTTP origins for Bridge addresses.').waitFor();
  await addressField.fill(backupOrigin);
  const identityDownload = catalog.page.waitForEvent('download');
  await download.focus();
  await catalog.page.keyboard.press('Enter');
  const identityFile = await (await identityDownload).path();
  const identityBytes = fs.readFileSync(identityFile);
  assert.equal(JSON.parse(identityBytes).pin, catalog.peer.pin);
  assert.equal(JSON.parse(identityBytes).endpoint, catalog.peer.endpoint);
  assert.deepEqual(JSON.parse(identityBytes).bridgeAlternates, [backupOrigin]);

  const wrongPin = catalog.peer.pin === '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64);
  await importPeer(home, catalog.peer, wrongPin, identityBytes);
  await home.page.locator('#guided-peer-preview').getByText(backupOrigin, { exact: true }).waitFor();
  await home.page.getByText(/Fingerprint mismatch/).waitFor();
  assert.equal(home.profile.config().peers.length, 0);
  const wrongPinInput = home.page.locator('#guided-peer-pin');
  await wrongPinInput.fill(catalog.peer.pin);
  const pairButton = home.page.locator('#guided-pair-submit');
  await pairButton.focus();
  await home.page.keyboard.press('Enter');
  await waitFor(() => home.profile.config().peers.some(({ pin }) => pin === catalog.peer.pin), 'the confirmed identity');
  assert.deepEqual(home.profile.config().peers.find(({ pin }) => pin === catalog.peer.pin).bridgeAlternates, [backupOrigin]);
  const primaryRoute = await stationAction(home.directory, 'bridge-check', { pin: catalog.peer.pin });
  assert.equal(primaryRoute.endpoint, catalog.peer.endpoint);
  findings.backupBridgePairing = true;
  findings.mismatchedFingerprintRejected = true;
  findings.keyboardDownloadAndPair = true;

  await Promise.all(nodes.map(async (node) => {
    for (const peer of [...nodes.map((other) => other.peer), light]) {
      if (peer.pin !== node.peer.pin && !node.profile.config().peers.some(({ pin }) => pin === peer.pin)) await pair(node, peer);
    }
  }));
  const allow = standby.page.locator('#guided-standby-allow');
  await allow.locator('[name="owner"]').selectOption(home.peer.pin);
  await submit(allow);
  await waitFor(() => standby.profile.config().standbyOwners.includes(home.peer.pin), 'the standby owner grant');

  const recovery = home.page.locator('#guided-recovery');
  await recovery.locator('[name="standby"]').selectOption(standby.peer.pin);
  await recovery.locator('[name="lighthouse"]').selectOption(light.pin);
  await recovery.locator('[name="leaseSeconds"]').fill('3');
  await submit(recovery);
  await waitFor(() => home.profile.config().recovery?.lighthouse === light.pin, 'the recovery policy');

  const owners = [home.peer.pin, standby.peer.pin];
  const folders = await configureRestore(catalog, archive, replica, owners);
  const library = path.join(root, 'approved-library');
  fs.mkdirSync(library);
  fs.writeFileSync(path.join(library, 'older-recovery.txt'), 'Recovery instructions for the verified older backup.\n');
  fs.writeFileSync(path.join(library, 'unrelated.txt'), 'This file is a travel itinerary.\n');
  const libraryForm = await approval(replica, capability.library, library, owners);
  const grant = await saveApproval(replica, libraryForm, capability.library);
  assert.deepEqual(new Set(grant.owners), new Set(owners));
  assert.equal(grant.folder, fs.realpathSync(library));
  findings.ready = { peers: home.profile.config().peers.length, standbyApproved: true, capabilities: Object.values(capability) };

  await home.page.screenshot({ path: path.join(out, 'guided-setup.png') });
  if (values.stage !== 'setup') {
    const run = await launchRestore(home);
    await home.page.locator('nav [data-view="activity"]').click();
    const checkpoint = await waitFor(() => stationVisits(archive.profile).find((visit) =>
      visit.stage?.missionId === run.id && visit.capability.input.backupId === 'older' && visit.state === 'checkpointed'),
    'the Archive checkpoint for the older backup');
    await archive.page.locator('nav [data-view="activity"]').click();
    await archive.page.getByRole('button', { name: 'Continue verification' }).waitFor();
    await archive.page.screenshot({ path: path.join(out, 'archive-checkpoint.png') });
    await archive.service.close();
    const settled = await waitFor(() => {
      const view = stationHistory(home.profile, run.id)[0];
      if (view?.state === 'paused') throw Error(view.error.message);
      return view?.state === 'completed' && view;
    }, 'standby mission completion', 45);
    assert.equal(settled.agentId, run.agentId);
    assert.equal(settled.holder, standby.peer.pin);
    assert.equal(settled.decisions[0].outputs.backupId, 'older');
    assert.equal(settled.decisions[0].outputs.older, true);
    assert.equal(settled.decisions[1].outputs.firstPath, 'older-recovery.txt');
    assert.equal(settled.findings.filter(({ payload }) => payload.terms.id === capability.catalog).length, 1);
    const recovered = settled.custody.find(({ payload }) => payload.type === 'custody-recovery');
    assert.ok(recovered);
    const returned = await startArchive(archive.directory, Number(new URL(archive.peer.endpoint).port));
    services.push(returned);
    const fenced = await waitFor(() => stationVisits(archive.profile).find(({ id, state }) => id === checkpoint.id && state === 'fenced'),
      'the former Archive being fenced');
    await visitConsole(archive, 'activity');
    await archive.page.getByText('Fenced', { exact: true }).first().waitFor();
    const replicaStages = fs.readdirSync(folders.Replica);
    assert.equal(replicaStages.length, 1, 'One valid copy should be staged on the Replica.');
    const db = new DatabaseSync(path.join(folders.Replica, replicaStages[0], 'backup.sqlite'), { readOnly: true });
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(db.prepare('SELECT value FROM restore_probe WHERE id = ?').get(probe.id).value, probe.value);
      assert.equal(db.prepare('SELECT id FROM sample_backup').get().id, 'older');
    } finally {
      db.close();
    }
    const verifiedButton = home.page.locator('#verify-mission-result');
    await verifiedButton.waitFor();
    await verifiedButton.focus();
    const reply = home.page.waitForResponse((response) => {
      if (!response.url().endsWith('/api/action') || response.request().method() !== 'POST') return false;
      return response.request().postDataJSON()?.action === 'verify-result';
    });
    await home.page.keyboard.press('Enter');
    const confirmation = await reply;
    assert.equal(confirmation.status(), 200);
    const proof = await confirmation.json();
    assert.equal(proof.verified, true);
    assert.equal(proof.missionId, run.id);
    assert.equal(proof.agentId, run.agentId);
    assert.equal(proof.recoveryHops, 1);
    await home.page.getByText('Signature verified', { exact: true }).waitFor();
    const recordDownload = home.page.waitForEvent('download');
    await home.page.locator('#download-record').click();
    const record = JSON.parse(fs.readFileSync(await (await recordDownload).path(), 'utf8'));
    const trusted = { stations: nodes.map((node) => node.peer.pin), lighthouses: [light.pin] };
    assert.equal(verifyRun(record, trusted).verified, true);
    for (const [name, value] of Object.entries({ record, trusted, checkpoint, fenced })) {
      fs.writeFileSync(path.join(out, name + '.json'), JSON.stringify(value, null, 2) + '\n');
    }
    findings.protectedRun = { missionId: run.id, passport: run.agentId, finishedAt: standby.peer.label, recovered: true,
      fenced: true, sqliteOpenedAndQueried: true, backup: 'older', matchedDocument: 'older-recovery.txt',
      verified: true, browserAndIndependentVerification: true };
    await home.page.screenshot({ path: path.join(out, 'verified-result.png') });
  }
  await home.page.setViewportSize({ width: 720, height: 800 });
  assert.equal(await home.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  findings.ok = true;
} catch (error) {
  findings.ok = false;
  findings.error = error.message;
  throw error;
} finally {
  fs.writeFileSync(path.join(out, 'browser-acceptance.json'), JSON.stringify(findings, null, 2) + '\n');
  await browser?.close();
  await Promise.allSettled(services.map((service) => service.close()));
  if (lighthouse) await new Promise((resolve) => lighthouse.close(resolve));
  if (path.dirname(root) === rootParent && path.basename(root).startsWith('superagent-round2-browser-')) {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
