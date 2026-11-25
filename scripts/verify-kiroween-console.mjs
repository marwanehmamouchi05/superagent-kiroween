import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openStationProfile, startStation, verifyRun } from 'superagent-station/sdk';
import { startPlatformSample, waitFor } from './platform-demo.mjs';

const { values } = parseArgs({ options: {
  playwright: { type: 'string' }, channel: { type: 'string' }, 'out-dir': { type: 'string' },
} });
const browserLibrary = values.playwright ?? process.env.SUPERAGENT_TEST_PLAYWRIGHT;
const channel = values.channel ?? process.env.SUPERAGENT_TEST_BROWSER;
if (!browserLibrary || !values['out-dir']) throw Error('Provide --playwright and a new --out-dir.');
const playwright = await import(pathToFileURL(path.resolve(browserLibrary)).href);
const { chromium } = playwright.default ?? playwright;
const output = path.resolve(values['out-dir']);
fs.mkdirSync(output, { mode: 0o700 });
const temp = fs.realpathSync(os.tmpdir());
const root = fs.realpathSync(fs.mkdtempSync(path.join(temp, 'superagent-console-acceptance-')));
const errors = [];
let browser;
let fresh;
let sample;

async function openConsole(stationRoot) {
  const op = openStationProfile(stationRoot);
  const link = fs.readFileSync(op.identity.file('operator-link.txt'), 'utf8').trim();
  const page = await browser.newPage({ viewport: { width: 1320, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(link);
  await page.getByRole('heading', { name: 'SuperAgent Station', exact: true }).waitFor();
  return page;
}

async function visitActivity(page) {
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await page.getByRole('heading', { name: 'Mission history' }).waitFor();
}

try {
  browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
  openStationProfile(root, { init: 'Fresh Station' });
  fresh = await startStation(root, { port: 0, creator: true });
  const welcome = await openConsole(root);
  const next = welcome.locator('#overview-next-action');
  await next.waitFor();
  assert.match(await next.textContent(), /Creator|agent/i);
  await welcome.screenshot({ path: path.join(output, 'fresh-station.png') });
  await next.focus();
  await welcome.keyboard.press('Enter');
  await welcome.getByRole('heading', { name: 'Design an agent' }).waitFor();
  await welcome.close();
  await fresh.close();
  fresh = undefined;

  sample = await startPlatformSample();
  const home = await openConsole(sample.home.root);
  const editor = await openConsole(sample.editor.root);
  await visitActivity(home);
  await visitActivity(editor);
  const launched = await sample.launch();
  const stage = editor.locator('#visits').getByText(/Checkpoint saved at/i).first();
  await stage.waitFor({ timeout: 35000 });
  await home.locator('#run-facts').getByText(launched.agentId, { exact: true }).waitFor({ timeout: 20000 });
  await home.locator('#run-facts').getByText(sample.editor.peer.label, { exact: true }).waitFor({ timeout: 20000 });
  const grant = home.locator('#visas details').first();
  await grant.waitFor();
  await grant.locator('summary').click();
  await grant.getByText(/Expir/i).first().waitFor();
  await grant.getByText('Return fields', { exact: true }).waitFor();
  assert.match(await grant.locator('dl').innerText(), /backupId/);
  await grant.locator('summary').focus();
  await home.waitForResponse((response) => new URL(response.url()).pathname === '/api/state');
  await home.waitForTimeout(300);
  assert.equal(await grant.evaluate((element) => element.open && document.activeElement === element.querySelector('summary')), true,
    'The open Visa summary should retain keyboard focus during the live refresh.');
  await home.screenshot({ path: path.join(output, 'mission-at-checkpoint.png') });
  await sample.editor.process.stop();
  await waitFor(() => sample.find(sample.home, launched.id)?.state === 'completed', 'the recovered result');
  const story = home.locator('#run-story');
  await story.filter({ hasText: /recove|standby/i }).waitFor({ timeout: 20000 });
  await home.locator('#run-facts').getByText(launched.agentId, { exact: true }).waitFor();
  await home.locator('#portable-progress').getByText(/apollo-r17/).waitFor({ timeout: 20000 });
  assert.match(await story.innerText(), /Recorded holder\s+Standby/);
  await home.screenshot({ path: path.join(output, 'recovered-mission.png') });
  const saved = home.waitForEvent('download');
  await home.getByRole('button', { name: 'Download signed run record' }).click();
  const record = JSON.parse(fs.readFileSync(await (await saved).path(), 'utf8'));
  const verified = verifyRun(record, sample.trust);
  assert.equal(verified.agentId, launched.agentId);
  assert.equal(verified.missionId, launched.id);
  assert.equal(verified.recoveryHops, 1);
  assert.equal(verified.metrics.modelCalls, 0);
  await home.setViewportSize({ width: 720, height: 800 });
  assert.equal(await home.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await home.screenshot({ path: path.join(output, 'mission-720px.png') });
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(output, 'console-acceptance.json'), JSON.stringify({
    nextActionKeyboard: true, checkpointVisibleOnActiveStation: true, wireVisaReviewed: true, visaFocusRetained: true,
    originalPassportVisible: true, approvedReturnFieldsVisible: true,
    recoveredTimeline: await story.innerText(), verified, narrowViewport: 720, browserErrors: errors,
  }, null, 2) + '\n', { mode: 0o600 });
} finally {
  await Promise.allSettled([browser?.close(), fresh?.close(), sample?.close()]);
  if (path.dirname(root) === temp && path.basename(root).startsWith('superagent-console-acceptance-')) {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
