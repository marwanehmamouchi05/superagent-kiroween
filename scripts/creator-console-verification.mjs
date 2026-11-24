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
const { exportRun, openStationProfile, startStation, stationAction, stationHistory, verifyRun } =
  await import(pathToFileURL(path.resolve(values.install, 'sdk/index.js')).href);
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
  await page.getByRole('heading', { name: 'SuperAgent Station', exact: true }).waitFor();
  assert.equal(await page.locator('#conversation-composer').count(), 0);
  await page.getByRole('button', { name: 'Creator', exact: true }).click();
  await page.getByLabel('What should the agent achieve?').fill('Find a usable backup and replan if a Station is unavailable.');
  await page.getByRole('button', { name: 'Recommend a profile' }).click();
  await page.getByText('compileAgentPlan', { exact: true }).waitFor();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download build brief' }).click();
  const file = await (await download).path();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).sdk, 'compileAgentPlan');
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
  await page.getByRole('button', { name: 'Load an example' }).click();
  await page.getByRole('button', { name: 'Preview build' }).click();
  await page.getByRole('heading', { name: 'Typed QuickJS controller' }).waitFor();
  await page.getByRole('button', { name: 'Approve and build' }).click();
  await page.waitForFunction((previous) => {
    const field = document.querySelector('#creator-review-form [name=id]');
    return field.value && field.value !== previous;
  }, mission);
  const programMission = await page.getByLabel('Creator mission ID').inputValue();
  for (let count = 0; count < 80 && stationHistory(op, programMission)[0]?.state !== 'completed'; count++) await delay(150);
  await page.getByRole('button', { name: 'Check build' }).click();
  await page.getByText('quickjs-program-v1 · Signed build verified').waitFor();
  await page.getByRole('button', { name: 'Approve and install on this Station' }).click();
  await page.getByText('Package installed with its local run approval.').waitFor();
  await page.locator('nav [data-view=library]').click();
  const policy = op.config().platform.policies.find(({ ref }) => ref.id === 'shift-hours');
  await page.locator('#portable-package').selectOption(policy.ref.digest);
  assert.equal(await page.locator('#portable-launch [name=project]').inputValue(), policy.project);
  await page.locator('#portable-launch [name=input]').fill('{"days":5,"hours":7}');
  await page.getByRole('button', { name: 'Launch portable agent', exact: true }).click();
  let run;
  for (let count = 0; count < 80; count++) {
    run = stationHistory(op).find((item) => item.mission?.input.ref?.id === 'shift-hours' && item.state === 'completed');
    if (run) break;
    await delay(150);
  }
  assert.deepEqual(run?.platform.output, { total: 35 });
  assert.equal(verifyRun(exportRun(op, run.id), { stations: [op.pin], lighthouses: [] }).metrics.modelCalls, 0);
  await page.setViewportSize({ width: 720, height: 800 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  fs.writeFileSync(values.out, JSON.stringify({ mission, pass: true, profile: 'bm25-v1',
    station: op.pin, verifiedEligibleStation: true, exactSourceInspected: true, installed: true, browserErrors: errors,
    exportedBuildBrief: 'compileAgentPlan', program: { buildMission: programMission, run: run.id, output: run.platform.output, modelCalls: 0 } }, null, 2) + '\n',
  { flag: 'wx', mode: 0o600 });
} finally {
  await browser?.close();
  await service?.close();
  if (path.dirname(fs.realpathSync(root)) === tmp && path.basename(root).startsWith('superagent-creator-console-')) {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
}
