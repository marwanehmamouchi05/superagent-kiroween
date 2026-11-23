import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  install: { type: 'string' }, playwright: { type: 'string' }, out: { type: 'string' }, channel: { type: 'string' },
} });
if (!values.install || !values.playwright || !values.out) throw Error('Supply the installed release directory, local Playwright module, and a new output filename.');
const { chromium } = await import(pathToFileURL(path.resolve(values.playwright)).href);
const { openStationProfile, startStation, stationAction, stationHistory } = await import(pathToFileURL(path.resolve(values.install, 'sdk/index.js')).href);
const tmp = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(tmp, 'superagent-creator-console-'));
const errors = [];
const op = openStationProfile(root, { init: 'Creator Review' });
let service;
let browser;
try {
  service = await startStation(root, { creator: true, port: 0 });
  const link = fs.readFileSync(op.identity.file('operator-link.txt'), 'utf8').trim();
  browser = await chromium.launch({ headless: true, ...(values.channel ? { channel: values.channel } : {}) });
  const page = await browser.newPage({ viewport: { width: 1320, height: 850 } });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(link);
  await page.getByRole('button', { name: 'Creator', exact: true }).click();
  await page.getByRole('button', { name: 'Set up Creator', exact: true }).click();
  await page.getByText('Creator approved on this Station.').waitFor();
  await page.getByLabel('Goal', { exact: true }).fill('Search the recovery library and return the top one.');
  await page.getByLabel('Package ID').fill('creator-browser-search');
  await page.getByLabel('Independent cases').fill(JSON.stringify([
    { input: { query: 'archive outage', documents: [{ id: 'x', text: 'archive outage checklist' }, { id: 'z', text: 'station expenses' }] }, expected: { ids: ['x'] } },
    { input: { query: 'license', documents: [{ id: 'x', text: 'archive outage checklist' }] }, expected: { ids: [] } },
  ]));
  await page.getByRole('button', { name: 'Preview build' }).click();
  await page.getByRole('heading', { name: 'BM25 lexical relevance' }).waitFor();
  assert.match(await page.locator('#creator-preview').textContent(), /2\/2 examples matched/);
  assert.match(await page.locator('#creator-preview').textContent(), /Creator Review can run this build/);
  await page.getByRole('button', { name: 'Approve and build' }).click();
  await page.getByText('Creator build queued.').first().waitFor();
  const mission = await page.getByLabel('Creator mission ID').inputValue();
  assert.match(mission, /^[a-f0-9-]{36}$/);
  for (let tries = 0; tries < 70 && stationHistory(op, mission)[0]?.state !== 'completed'; tries++) await delay(120);
  await page.getByRole('button', { name: 'Check build' }).click();
  await page.getByText('bm25-v1 · Signed build verified').waitFor();
  await page.getByText('Inspect generated source and permissions').click();
  assert.match(await page.locator('#creator-result pre').last().textContent(), /creatorSearch/);
  await page.getByRole('button', { name: 'Approve and install on this Station' }).click();
  await page.getByText('Package installed with its local run approval.').waitFor();
  assert.equal(op.config().platform.policies.some(({ ref }) => ref.id === 'creator-browser-search'), true);
  assert.deepEqual(errors, []);
  fs.writeFileSync(values.out, JSON.stringify({ mission, pass: true, profile: 'bm25-v1',
    station: op.pin, verifiedEligibleStation: true, exactSourceInspected: true, installed: true, browserErrors: errors }, null, 2) + '\n',
  { flag: 'wx', mode: 0o600 });
} finally {
  await browser?.close();
  await service?.close();
  if (path.dirname(fs.realpathSync(root)) === tmp && path.basename(root).startsWith('superagent-creator-console-')) {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
}
