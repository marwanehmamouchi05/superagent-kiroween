import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { runPlatformDemo } from './platform-demo.mjs';

const { values } = parseArgs({ options: {
  'browser-module': { type: 'string' }, 'out-dir': { type: 'string' },
} });
if (!values['browser-module'] || !values['out-dir']) throw new Error('Supply a local Playwright module and a new evidence directory.');
const directory = path.resolve(values['out-dir']);
await fs.mkdir(directory);
const { chromium } = await import(pathToFileURL(path.resolve(values['browser-module'])));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 980 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const form = page.locator('#portable-launch');
const journey = page.locator('.agent-journey');
const send = form.getByRole('button', { name: 'Send agent', exact: true });
const preview = form.getByRole('button', { name: 'Review Visa request', exact: true });
const choose = (label) => form.getByLabel('Station', { exact: true }).selectOption({ label }, { timeout: 10000 });

async function openConsole(linkFile, goal) {
  await page.goto((await fs.readFile(linkFile, 'utf8')).trim());
  await page.getByRole('heading', { name: 'Send a SuperAgent', exact: true }).waitFor({ timeout: 10000 });
  await form.getByLabel('Agent package').selectOption({ label: 'Project notebook agent · 1.0.0' });
  await form.getByLabel('Approved project').fill('apollo');
  await form.getByLabel('goal', { exact: true }).fill(goal);
  await form.getByLabel('project', { exact: true }).fill('apollo');
  await form.getByLabel('phase', { exact: true }).fill('0');
  await form.getByLabel('Protect with Lighthouse standby').check();

  await choose('Library');
  await preview.click();
  await form.getByText('No eligible Station accepted', { exact: false }).waitFor({ timeout: 10000 });
  assert.equal(await send.isVisible(), false, 'An unapproved Station must not enable sending.');

  await choose('Editor');
  await preview.click();
  await send.waitFor({ timeout: 10000 });
  await form.getByLabel('goal', { exact: true }).fill(goal + ' ');
  assert.equal(await send.isVisible(), false, 'Editing inputs must invalidate the reviewed Visa request.');
  await form.getByLabel('goal', { exact: true }).fill(goal);
  await preview.click();
  await send.waitFor({ timeout: 10000 });
  await page.screenshot({ path: path.join(directory, '01-review-and-send.png') });
  await send.click();
  await journey.waitFor({ timeout: 10000 });
  assert.equal(await page.locator('[data-view="airport"][aria-current="page"]').count(), 1);
}

try {
  const { evidence, record } = await runPlatformDemo({
    directory, stationConsole: true, openConsole,
    output: (line) => { if (!line.includes('private link')) process.stdout.write(line + '\n'); },
    pause: async (prompt) => {
      if (prompt.startsWith('Press Enter to stop')) {
        await journey.getByText('Admitted at Editor', { exact: true }).waitFor({ timeout: 10000 });
        await journey.getByText('id, backupId, status', { exact: true }).waitFor({ timeout: 10000 });
        await page.screenshot({ path: path.join(directory, '02-admitted-at-editor.png') });
      } else {
        await journey.getByText('Lighthouse recovery moved authority', { exact: false }).waitFor({ timeout: 10000 });
        await journey.getByText('Completed', { exact: true }).waitFor({ timeout: 10000 });
        await page.screenshot({ path: path.join(directory, '03-recovered-on-standby.png') });
        await page.setViewportSize({ width: 390, height: 844 });
        const width = await journey.evaluate((el) => ({ width: el.clientWidth, scroll: el.scrollWidth }));
        assert.ok(width.scroll <= width.width + 2, 'The journey should fit a narrow screen.');
        await journey.getByRole('button', { name: 'Open run details' }).click();
        assert.equal(await page.locator('[data-view="activity"][aria-current="page"]').count(), 1);
        await page.locator('#download-record').waitFor({ timeout: 10000 });
      }
    },
  });
  assert.deepEqual(errors, []);
  assert.equal(evidence.verified.recoveryHops, 1);
  assert.equal(evidence.verified.metrics.modelCalls, 0);
  const missionId = evidence.verified.missionId;
  await fs.writeFile(path.join(directory, 'browser-verification.json'), JSON.stringify({
    missionId, passportId: evidence.verified.agentId, modelCalls: evidence.verified.metrics.modelCalls,
    test: 'Installed Station browser flow', topology: 'Home, Editor, Standby, Library and Lighthouse on one computer',
    rejectedStation: 'Library', reviewedDestination: 'Editor', confirmedArrival: 'Editor', resumedOn: 'Standby',
    reviewInvalidatedOnEdit: true, signedRecordVerified: true, fenced: evidence.fenced.state === 'fenced',
    completedFieldNames: Object.keys(record.payload.run.result.output), narrowViewport: 390,
  }, null, 2) + '\n');
} finally {
  await browser.close();
}
