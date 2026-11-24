import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openStationProfile, signAgentPackage, signSharedBundle, startStation, stationAction, verifyAgentPackage } from '../sdk/index.js';
import { recordDigest } from '../src/custody.js';
import { verifyAutomationReceipt } from '../src/environment/automation.js';
import { verifyCodexConnection } from '../src/environment/codex-connection.js';

const { values } = parseArgs({ options: { playwright: { type: 'string' }, out: { type: 'string' }, channel: { type: 'string' },
  guide: { type: 'string' }, 'codex-profile': { type: 'string' }, 'codex-model': { type: 'string' }, 'codex-chat': { type: 'boolean' } } });
if (!values.playwright || !values.out) throw Error('Supply the installed Playwright module path and a new evidence path.');
if (Boolean(values['codex-profile']) !== Boolean(values['codex-model'])) throw Error('Supply the approved Codex profile and model together.');
if (values['codex-chat'] && !values['codex-profile']) throw Error('Supply the approved profile for the Codex chat check.');
const { chromium } = await import(pathToFileURL(path.resolve(values.playwright)));
const temp = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(temp, 'superagent-console-verification-'));
const op = openStationProfile(root, { init: 'Installed Environment verification' });
const sourceToken = 'verify-source-bearer';
const targetToken = 'verify-destination-bearer';
process.env.SUPERAGENT_ACCOUNT_BROWSER_SOURCE = sourceToken;
process.env.SUPERAGENT_ACCOUNT_BROWSER_DESTINATION = targetToken;
const schema = { order: { type: 'string', maxLength: 64 } };
const served = [{ order: 'accepted', private: 'unapproved fixture value' }, null];
let writes = 0;
const servers = [];
let service;
let browser;
try {
  for (const [index, token] of [sourceToken, targetToken].entries()) {
    const server = createServer(async (req, res) => {
      if (req.headers.authorization !== 'Bearer ' + token) return res.writeHead(403).end();
      if (req.url !== '/orders/order-1') return res.writeHead(404).end();
      if (req.method === 'GET' && served[index]) {
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(served[index]));
      }
      if (req.method === 'GET') return res.writeHead(404).end();
      if (req.method !== 'PUT' || index !== 1 || req.headers['if-none-match'] !== '*') return res.writeHead(403).end();
      if (served[index]) return res.writeHead(412).end();
      const body = [];
      for await (const part of req) body.push(part);
      served[index] = JSON.parse(Buffer.concat(body));
      writes++;
      return res.writeHead(201).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    servers.push(server);
  }
  if (values['codex-profile']) {
    const profile = JSON.parse(fs.readFileSync(values['codex-profile'], 'utf8'));
    const connected = await verifyCodexConnection(root, profile);
    assert.equal(connected.auth, 'chatgpt');
    assert.ok(connected.instructionsApproved);
    assert.ok(connected.models.some(({ id }) => id === values['codex-model']));
  }
  service = await startStation(root, { port: 0, consolePort: 0 });
  const link = fs.readFileSync(op.identity.file('operator-link.txt'), 'utf8').trim();
  browser = await chromium.launch({ ...(values.channel ? { channel: values.channel } : {}), headless: true,
    args: ['--disable-background-networking'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 850 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(link);
  let codexChat;
  if (values['codex-chat']) {
    const composer = page.locator('#conversation-composer');
    const mode = composer.getByLabel('Composer mode');
    const message = composer.getByPlaceholder('Message Codex…');
    await message.waitFor();
    assert.equal(await mode.inputValue(), 'ask');
    assert.equal(await composer.getByLabel('Model profile').inputValue(), 'codex:' + values['codex-model']);
    await mode.selectOption('plan');
    await composer.getByRole('button', { name: 'Review mission', exact: true }).waitFor();
    await mode.selectOption('ask');

    const answers = page.locator('#transcript .turn-agent .turn-text');
    async function chatTurn(question, index) {
      const pending = page.waitForResponse((reply) => reply.url().endsWith('/api/action') &&
        reply.request().postDataJSON()?.action === 'workspace-consult', { timeout: 145000 });
      await message.fill(question);
      await composer.getByRole('button', { name: 'Send message', exact: true }).click();
      const reply = await pending;
      const result = await reply.json();
      assert.ok(reply.ok(), result.error);
      const request = reply.request().postDataJSON();
      assert.equal(request.data.includeContext, false);
      assert.ok(result.inputTokens > 0);
      assert.ok(result.outputTokens > 0);
      const { projectId, chatId, id } = request.data;
      const review = await stationAction(root, 'codex-review-status', {
        id: 'chat-' + recordDigest([projectId, chatId, id]).slice(0, 48),
      });
      assert.ok(op.identity.verifies(review));
      assert.equal(review.payload.phase, 'completed');
      const raw = review.payload.result.output;
      const reply = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      assert.equal(reply.startsWith('{') ? JSON.parse(reply).message : raw, result.output);
      assert.equal((await answers.nth(index).textContent()).trim(), result.output.trim());
      return { request, result, usage: { inputTokens: result.inputTokens, cacheReadInputTokens: result.cacheReadInputTokens,
        outputTokens: result.outputTokens } };
    }

    const first = await chatTurn('Invent a six-letter lowercase name using letters of your choice. Reply with only that name.', 0);
    assert.match(first.result.output.trim(), /^[a-z]{6}$/);
    const second = await chatTurn('Repeat the name from your previous answer exactly. Reply with only that name.', 1);
    assert.equal(second.request.data.chatId, first.request.data.chatId);
    assert.equal(second.result.output.trim(), first.result.output.trim());
    const consoleLink = new URL(link);
    const repeat = await fetch(new URL('/api/action', consoleLink), { method: 'POST',
      headers: { origin: consoleLink.origin, authorization: 'Bearer ' + consoleLink.hash.slice(1), 'content-type': 'application/json' },
      body: JSON.stringify(second.request) });
    const replayed = await repeat.json();
    assert.ok(repeat.ok, replayed.error);
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.output, second.result.output);
    await page.reload();
    assert.equal((await answers.nth(1).textContent()).trim(), second.result.output.trim());
    codexChat = { model: values['codex-model'], turns: [first.usage, second.usage], contextRecalled: true,
      reopened: true, replayed: true, signedReviewsVerified: true };
  }
  await page.getByRole('button', { name: 'Automation', exact: true }).click();
  await page.getByText('Approve an account', { exact: true }).click();
  const account = page.locator('#automation-account');
  for (const [index, title] of ['Sales source', 'Order ledger'].entries()) {
    const confirmation = page.waitForResponse((response) => response.url().endsWith('/api/action') &&
      response.request().postDataJSON()?.action === 'automation-account-approve');
    await account.getByLabel('Account name').fill(title);
    await account.getByLabel('Account ID').fill(index ? 'ledger' : 'sales');
    await account.getByLabel('Allowed operation').selectOption(index ? 'create' : 'read');
    await account.getByLabel('Collection URL').fill(`http://127.0.0.1:${servers[index].address().port}/orders`);
    await account.getByLabel('Station credential variable').fill('SUPERAGENT_ACCOUNT_BROWSER_' + (index ? 'DESTINATION' : 'SOURCE'));
    await account.getByLabel('Approved field schemas').fill(JSON.stringify(schema));
    await account.getByRole('button', { name: 'Approve account' }).click();
    assert.equal((await confirmation).status(), 200);
  }
  const workflow = page.locator('#automation-plan');
  await workflow.getByLabel('Workflow name').fill('Copy approved order');
  await workflow.getByLabel('Workflow ID').fill('copy-order');
  await workflow.getByLabel('Read from').selectOption('sales');
  await workflow.getByLabel('Copy to').selectOption('ledger');
  await workflow.getByLabel('Record key').fill('order-1');
  await workflow.getByRole('checkbox', { name: 'order', exact: true }).check();
  await workflow.getByRole('button', { name: 'Review workflow' }).click();
  await page.getByRole('button', { name: 'Approve revision' }).click();
  await page.getByRole('button', { name: 'Run now' }).click();
  await page.locator('#automation-history').getByText(/completed · 2 steps/).waitFor({ timeout: 15000 });
  const [run] = (await stationAction(root, 'automation-list')).runs;
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Receipt', exact: true }).click()]);
  const receipt = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
  const verified = verifyAutomationReceipt(receipt, op.pin);
  assert.equal(verified.run.id, run.id);
  assert.equal(verified.modelCalls, 0);
  assert.equal(writes, 1);
  assert.deepEqual(served[1], { order: 'accepted' });
  assert.ok(!JSON.stringify(receipt).includes('unapproved fixture value'));
  const viewports = [];
  for (const viewport of [{ width: 1400, height: 850 }, { width: 1024, height: 760 }]) {
    await page.setViewportSize(viewport);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    assert.equal(overflow, false);
    viewports.push({ ...viewport, overflow });
  }
  const empty = { type: 'object', properties: {}, required: [] };
  const standalone = signAgentPackage({ privateKey: op.identity.privateKey, manifest: {
    id: 'reference.order-audit', version: '1.0.0', title: 'Order audit', role: 'agent', runtime: 'quickjs-v1', checkpoint: 1,
    operations: { check: { input: empty, output: empty } }, state: empty,
    hosts: { app: null, cpu: 1, memoryMiB: 16, gpu: false, model: null, data: [] },
    commands: {}, delegates: {}, limits: { turns: 4, scriptMs: 150 },
  }, source: 'function main({state}) { return {type:"finish",state,output:{}}; }' });
  const app = signSharedBundle(op.identity, { kind: 'app', id: 'audit-app', version: '1.0.0', title: 'Order review app',
    author: 'Verification fixture', license: 'MIT', entry: { ref: verifyAgentPackage(standalone).ref, operation: 'check' },
  }, [standalone]);
  await page.getByRole('button', { name: 'SuperAgents', exact: true }).click();
  const importForm = page.locator('#library-import');
  await importForm.getByLabel('Signed SuperAgent or app bundle').setInputFiles({ name: 'signed-order-review.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(app)) });
  await importForm.getByLabel('Verified publisher fingerprint').fill(op.pin);
  await page.getByRole('button', { name: 'Inspect bundle' }).click();
  await page.getByRole('button', { name: 'Install reviewed bundle' }).click();
  await page.locator('#library-catalog').getByText('Order review app', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  await page.getByRole('heading', { name: 'Coding environments', exact: true }).waitFor();
  await page.locator('#connections-coding').getByText('Codex', { exact: true }).waitFor();
  let guidance;
  if (values.guide) {
    const profile = JSON.parse(fs.readFileSync(values.guide, 'utf8'));
    await page.getByText('Import repository guidance', { exact: true }).click();
    await page.getByLabel('Repository guide profile').setInputFiles(values.guide);
    await page.getByRole('button', { name: 'Review guidance', exact: true }).click();
    const review = page.locator('#connections-guide-review');
    await review.getByText(profile.sha256, { exact: true }).waitFor();
    assert.ok((await review.locator('pre').textContent()).trim());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false);
    await review.getByRole('button', { name: 'Approve guidance', exact: true }).click();
    const row = page.locator('#connections-plugins').getByRole('listitem').filter({ hasText: profile.id });
    await row.getByRole('button', { name: 'Disable', exact: true }).click();
    await row.getByText('Disabled', { exact: true }).waitFor();
    [guidance] = await stationAction(root, 'guide-list');
    assert.equal(guidance.sha256, profile.sha256);
    assert.equal(guidance.enabled, false);
  }
  let codex;
  if (values['codex-profile'] && !values['codex-chat']) {
    await page.getByText('Review text with Codex', { exact: true }).click();
    const form = page.locator('#connections-codex-form');
    const brief = 'The batch contract opens a dependent only after receiving an independently verified signed receipt. ' +
      'The snippet `const ready = upstream.state === "completed"` omits a check. Identify the missing check in one sentence.';
    await form.getByLabel('Codex model').selectOption(values['codex-model']);
    await form.getByLabel('Text to review').fill(brief);
    const response = page.waitForResponse((reply) => reply.url().endsWith('/api/action') &&
      reply.request().postDataJSON()?.action === 'codex-review', { timeout: 145000 });
    await form.getByRole('button', { name: 'Run on ChatGPT account', exact: true }).click();
    const returned = await (await response).json();
    assert.equal(returned.payload?.phase, 'completed', JSON.stringify(returned.payload ?? returned));
    assert.ok(op.identity.verifies(returned));
    assert.match(returned.payload.result.output, /receip/i);
    assert.match(returned.payload.result.output, /verif/i);
    assert.ok(returned.payload.result.inputTokens > 0);
    assert.ok(returned.payload.result.outputTokens > 0);
    await page.locator('#connections-codex-result pre').getByText(/receip/i).waitFor();
    const confirmed = await stationAction(root, 'codex-review-status', { id: returned.payload.id });
    assert.deepEqual(confirmed, returned);
    assert.deepEqual(await stationAction(root, 'codex-review', { id: returned.payload.id,
      model: values['codex-model'], brief }), returned);
    codex = returned;
  }
  assert.deepEqual(errors, []);
  const evidence = { verified: true, browser: browser.version(), platform: process.platform, modelCalls: codexChat?.turns.length ?? (codex ? 1 : 0),
    writes, runId: run.id, result: served[1], viewports, bundleInstalled: true, connectionsOpened: true,
    ...(guidance ? { guidance } : {}), ...(codex ? { codex, stationPublicKey: op.identity.publicKeyB64 } : {}),
    ...(codexChat ? { codexChat } : {}) };
  fs.writeFileSync(path.resolve(values.out), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(evidence));
} finally {
  await browser?.close();
  await service?.close();
  await Promise.all(servers.map((server) => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); })));
  const safe = fs.realpathSync(root);
  if (path.dirname(safe) === temp && path.basename(safe).startsWith('superagent-console-verification-')) {
    fs.rmSync(safe, { recursive: true, force: true, maxRetries: 3 });
  }
}
