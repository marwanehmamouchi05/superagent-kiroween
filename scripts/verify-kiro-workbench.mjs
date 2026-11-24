import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openStationProfile, startStation, stationAction } from '../sdk/index.js';

const flags = ['playwright', 'state-dir', 'model', 'out', 'guide', 'channel'];
const { values } = parseArgs({ options: Object.fromEntries(flags.map((flag) => [flag, { type: 'string' }])) });
assert.ok(['playwright', 'state-dir', 'model', 'out'].every((flag) => values[flag]), 'Supply the approved profile, model, browser runtime, and evidence file.');
assert.ok(!fs.existsSync(values.out), 'Choose a new evidence path.');
const { chromium } = await import(pathToFileURL(path.resolve(values.playwright)));
const root = values['state-dir'];
const op = openStationProfile(root);
const action = (name, data) => stationAction(root, name, data);
const link = () => fs.readFileSync(op.identity.file('operator-link.txt'), 'utf8').trim();
const responseFor = (page, name, timeout) => page.waitForResponse((reply) => reply.url().endsWith('/api/action') &&
  reply.request().postDataJSON()?.action === name, { timeout });
const brief = 'An upstream task reports completed, but its signed receipt has not been verified. ' +
  'The downstream task requires a verified signed receipt. Reply in one line with WAIT_FOR_SIGNED_RECEIPT if the downstream task must wait.';
let station;
let browser;
try {
  station = await startStation(root, { port: 0, consolePort: 0 });
  browser = await chromium.launch({ headless: true, ...(values.channel ? { channel: values.channel } : {}),
    args: ['--disable-background-networking'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  async function openWorkbench() {
    await page.goto(link());
    await page.getByRole('button', { name: 'Connections', exact: true }).click();
    await page.getByText('Review with Kiro', { exact: true }).click();
  }
  await openWorkbench();
  const form = page.locator('#connections-kiro-form');
  await form.getByLabel('Kiro model').selectOption(values.model);
  await form.getByLabel('Reviewed brief').fill(brief);
  await form.getByLabel('Credit reservation').fill('5');
  if (values.guide) await form.getByLabel('Approved guidance').selectOption(values.guide);
  const previewReply = responseFor(page, 'kiro-review-preview', 12000);
  await form.getByRole('button', { name: 'Preview Kiro review' }).click();
  const approval = await (await previewReply).json();
  assert.ok(op.identity.verifies(approval), JSON.stringify(approval));
  const { id } = approval.payload.request;
  assert.equal(approval.payload.request.brief, brief);
  await assert.rejects(action('kiro-review-status', { id }), { code: 'KIRO_WORK' });
  const altered = structuredClone(approval);
  altered.payload.request.brief += ' Changed.';
  await assert.rejects(action('kiro-review-submit', { approval: altered }), { code: 'KIRO_APPROVAL' });
  const completion = responseFor(page, 'kiro-review-submit', 140000);
  await page.getByRole('button', { name: 'Approve and run in Kiro', exact: true }).click();
  const signed = await (await completion).json();
  assert.ok(op.identity.verifies(signed));
  assert.equal(signed.payload.phase, 'completed', JSON.stringify(signed.payload));
  assert.equal(signed.payload.id, id);
  assert.equal(signed.payload.model, values.model);
  assert.equal(signed.payload.guidance?.id, values.guide);
  assert.match(signed.payload.output, /WAIT_FOR_SIGNED_RECEIPT/);
  const confirmed = await action('kiro-review-submit', { approval });
  assert.deepEqual(confirmed, signed);
  await station.close();
  station = await startStation(root, { port: 0, consolePort: 0 });
  await openWorkbench();
  const reopened = responseFor(page, 'kiro-review-status', 12000);
  await page.getByLabel('Kiro review ID').fill(id);
  await page.getByRole('button', { name: 'Inspect saved review', exact: true }).click();
  assert.deepEqual(await (await reopened).json(), signed);
  const responseText = page.locator('#connections-kiro-result pre');
  await responseText.waitFor();
  assert.match(await responseText.textContent(), /WAIT_FOR_SIGNED_RECEIPT/);
  assert.deepEqual(errors, []);
  const evidence = { verified: true, platform: process.platform, review: signed, stationPublicKey: op.identity.publicKeyB64,
    approvalVerified: true, previewUncharged: true, tamperedDenied: true, replayed: true, reopened: true };
  fs.writeFileSync(path.resolve(values.out), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ verified: true, platform: process.platform, id, model: signed.payload.model,
    phase: signed.payload.phase, responseUpdates: signed.payload.progress.agent_message_chunk,
    replayed: true, reopened: true }));
} finally {
  await browser?.close();
  await station?.close();
}
