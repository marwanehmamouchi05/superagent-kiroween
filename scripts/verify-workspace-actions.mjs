import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createApplicationHost, exportRun, openStationProfile, signAgentPackage, startStation,
  stationAction, stationIdentity, verifyAgentPackage, verifyRun } from '../sdk/index.js';
import { verifyCodexConnection } from '../src/environment/codex-connection.js';
import { savedKiroConnection, verifyKiroConnection } from '../src/environment/kiro-work.js';

const { values } = parseArgs({ options: { playwright: { type: 'string' }, channel: { type: 'string' }, out: { type: 'string' },
  'codex-profile': { type: 'string' }, 'kiro-state': { type: 'string' } } });
for (const key of ['playwright', 'out', 'codex-profile']) assert.ok(values[key], 'Supply --' + key);
const { chromium } = await import(pathToFileURL(path.resolve(values.playwright)));
const base = fs.realpathSync(os.tmpdir());
const folder = fs.mkdtempSync(path.join(base, 'superagent-chat-verify-'));
const root = path.join(folder, 'owner');
const guest = path.join(folder, 'peer');
const checkout = path.join(folder, 'checkout');
fs.mkdirSync(checkout);
const source = path.join(checkout, 'message.mjs');
fs.writeFileSync(source, 'export const welcome = "Old welcome";\nexport const keep = true;\n');
const owner = openStationProfile(root, { init: 'Workspace Windows' });
const receiver = openStationProfile(guest, { init: 'Paired Station' });
const project = 'workspace-verification';
const act = (action, data) => stationAction(root, action, data);
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const empty = object({});
const finding = object({ status: { type: 'string', maxLength: 64 } });
const app = { id: 'paired-workspace-test', version: '1.0.0' };
const host = createApplicationHost({ ...app, stateDir: path.join(folder, 'application'), dataSchema: empty,
  projects: { [project]: {} }, commands: { inspect: { mode: 'read', input: empty, output: finding,
    apply({ data }) { return { data, output: { status: 'Read on the paired Station' }, event: 'Read the approved project' }; } } } });
const packageRecord = signAgentPackage({ privateKey: owner.identity.privateKey, manifest: {
  id: 'workspace-route-test', version: '1.0.0', title: 'Paired reader', role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
  state: object({ read: { type: 'boolean' } }), operations: { inspect: { input: empty, output: finding } },
  hosts: { app, cpu: 1, memoryMiB: 16, gpu: false, model: null, data: [] },
  commands: { inspect: { mode: 'read', input: empty, output: finding } }, delegates: {}, limits: { turns: 3, scriptMs: 120 },
}, source: 'function main({state,last}) { return state.read ? {type:"finish",state,output:last.output} : ' +
  '{type:"command",name:"inspect",state:{read:true},input:{}}; }' });
const { ref } = verifyAgentPackage(packageRecord, owner.pin);
let browser, station, peer;
try {
  await verifyCodexConnection(root, JSON.parse(fs.readFileSync(values['codex-profile'], 'utf8')));
  if (values['kiro-state']) {
    const info = savedKiroConnection(openStationProfile(values['kiro-state']));
    assert.ok(info);
    await verifyKiroConnection(root, { executable: info.executable, model: info.defaultModel });
  }
  await act('project-create', { id: project, title: 'Workspace verification' });
  station = await startStation(root, { port: 0, creator: true,
    workspaceCode: { directory: checkout, title: 'Approved checkout', files: ['message.mjs'] } });
  peer = await startStation(guest, { port: 0, headless: true, applications: [{ ...host, async execute(request) {
    await wait(1400);
    return host.execute(request);
  } }] });
  await act('pair', { peer: stationIdentity(receiver, peer.origin), verifiedPin: receiver.pin });
  await stationAction(guest, 'pair', { peer: stationIdentity(owner, station.origin), verifiedPin: owner.pin });
  await act('package-install', { record: packageRecord, publisherPin: owner.pin });
  await stationAction(guest, 'package-install', { record: packageRecord, publisherPin: owner.pin });
  await stationAction(guest, 'package-approve', { ref, publisherPin: owner.pin, project, owners: [owner.pin],
    operations: ['inspect'], commands: ['inspect'], delegates: [], model: null, returns: ['status'], snapshots: false, holdAfter: 0 });
  const dot = await act('dot-preview', { id: 'inspect-peer', title: 'Inspect the paired Station', revision: 0, request: {
    kind: 'agent', input: { ref, project, operation: 'inspect', input: {}, initialState: { read: false } },
  } });
  await act('dot-approve', { preview: dot });

  const link = new URL(fs.readFileSync(owner.identity.file('operator-link.txt'), 'utf8').trim());
  browser = await chromium.launch({ headless: true, ...(values.channel ? { channel: values.channel } : {}) });
  const page = await browser.newPage({ viewport: { width: 1400, height: 880 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(link.href);
  const composer = page.locator('#conversation-composer');
  const message = composer.getByPlaceholder('Message Codex…');
  await message.waitFor();
  const usage = [];
  function responseFor(action) {
    return page.waitForResponse((reply) => reply.url().endsWith('/api/action') &&
      reply.request().postDataJSON()?.action === action, { timeout: 145_000 });
  }
  async function ask(question) {
    const pending = responseFor('workspace-consult');
    await message.fill(question);
    await composer.getByRole('button', { name: 'Send message', exact: true }).click();
    const reply = await pending;
    const result = await reply.json();
    assert.ok(reply.ok(), result.error);
    if (result.inputTokens !== undefined) usage.push({ input: result.inputTokens, cached: result.cacheReadInputTokens, output: result.outputTokens });
    return result;
  }
  async function confirm(card, button) {
    const pending = responseFor('workspace-chat-confirm');
    await card.getByRole('button', { name: button, exact: true }).click();
    const response = await pending;
    const body = await response.json();
    assert.ok(response.ok(), body.error);
    const repeat = await fetch(new URL('/api/action', link), { method: 'POST',
      headers: { authorization: 'Bearer ' + link.hash.slice(1), origin: link.origin, 'content-type': 'application/json' },
      body: JSON.stringify(response.request().postDataJSON()) });
    assert.ok(repeat.ok);
    assert.deepEqual(await repeat.json(), body);
    return body.result;
  }
  const answer = await ask('Which product am I talking through, what is the name of this Station, and what approved Dot can I run?');
  assert.match(answer.output, /SuperAgent Environment/i);
  assert.match(answer.output, /Workspace Windows/i);
  assert.match(answer.output, /inspect-peer|Inspect the paired Station/i);

  const author = await ask('Create a text classifier named Chat Triage, ID chat-triage. Label "invoice due" as billing, otherwise general. ' +
    'Use independent test examples "invoice due tomorrow" → billing and "meeting tomorrow" → general.');
  assert.ok(author.saved);
  const buildCard = page.locator('.chat-action-card').filter({ hasText: 'Build with Creator' });
  const build = await confirm(buildCard, 'Approve and build');
  await buildCard.getByRole('button', { name: 'Review built package' }).click();
  const installed = responseFor('creator-install');
  await buildCard.getByRole('button', { name: 'Install in this project' }).click();
  const install = await installed;
  assert.ok(install.ok(), (await install.json()).error);
  const installedPackage = await install.json();
  assert.equal(installedPackage.ref.id, 'chat-triage');
  assert.equal(installedPackage.project, project);

  await ask('Save a reusable Dot called Billing Check, id billing-check, using installed agent chat-triage 1.0.0, operation run, ' +
    'input {"text":"invoice due today"} and empty initial state.');
  const savedDot = page.locator('.chat-action-card').filter({ hasText: 'Save reusable Dot' });
  const created = await confirm(savedDot, 'Approve and save Dot');
  assert.equal(created.dot, 'billing-check');
  await ask('run dot billing-check');
  const billingCard = page.locator('.chat-action-card').filter({ hasText: 'Run approved Dot' }).filter({ hasText: 'Billing Check' });
  const billing = await confirm(billingCard, 'Run Dot');
  await billingCard.getByText(/"label": "billing"/).waitFor();

  await ask('run dot inspect-peer');
  const route = page.locator('.chat-action-card').filter({ hasText: 'Run approved Dot' }).filter({ hasText: 'Inspect the paired Station' });
  const moved = await confirm(route, 'Run Dot');
  await route.getByText(/Read on the paired Station/).waitFor();
  await route.getByRole('button', { name: 'View mission' }).click();
  await page.locator('#inspection-route').getByText(/move.*Paired Station/i).waitFor();
  const receipt = exportRun(owner, moved.missionId);
  assert.ok(receipt.payload.run.routes.some(({ payload }) => payload.event === 'move' && payload.detail.target === receiver.pin));
  assert.equal(verifyRun(receipt, { stations: [owner.pin, receiver.pin], lighthouses: [] }).agentId, moved.passport);

  await composer.getByLabel('Code file').selectOption('message.mjs');
  await ask('In the attached file, change just the string "Old welcome" to "Ready from SuperAgent". Keep the other export.');
  const editCard = page.locator('.chat-action-card').filter({ hasText: 'Apply source change' });
  const changed = await confirm(editCard, 'Apply with SuperAgent');
  await editCard.getByText(/"file": "message.mjs"/).waitFor();
  assert.equal(fs.readFileSync(source, 'utf8'), 'export const welcome = "Ready from SuperAgent";\nexport const keep = true;\n');
  assert.equal(verifyRun(exportRun(owner, changed.missionId), { stations: [owner.pin], lighthouses: [] }).agentId, changed.passport);
  if (values['kiro-state']) {
    const connection = await ask('connect Kiro here');
    assert.match(connection.output, /Kiro is connected through your Google sign-in/);
    assert.equal(connection.inputTokens, undefined);
  }

  await page.reload();
  await page.locator('.chat-action-card').filter({ hasText: changed.passport }).getByText(/"file": "message.mjs"/).waitFor();
  assert.deepEqual(errors, []);
  const result = { verified: true, platform: process.platform, topology: 'Two paired loopback Stations on one host',
    modelCalls: usage.length, usage, created: installedPackage.ref, build, billing, moved, changed, kiroVerified: Boolean(values['kiro-state']) };
  fs.writeFileSync(values.out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(result));
} finally {
  await browser?.close();
  await Promise.all([station?.close(), peer?.close()]);
  assert.equal(path.dirname(fs.realpathSync(folder)), base);
  assert.match(path.basename(folder), /^superagent-chat-verify-/);
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
}
