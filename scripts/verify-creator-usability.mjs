import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const { values } = parseArgs({ options: {
  'browser-module': { type: 'string' }, 'out-dir': { type: 'string' },
  'kiro-result': { type: 'string' }, case: { type: 'string', default: 'all' },
} });
if (!values['browser-module'] || !values['out-dir']) {
  throw new Error('Use --browser-module with a local Playwright module and --out-dir with a new evidence folder.');
}
const output = path.resolve(values['out-dir']);
await fs.mkdir(output, { recursive: false });
const runtime = fileURLToPath(new URL('../', import.meta.url));
const { version } = JSON.parse(await fs.readFile(path.join(runtime, 'package.json'), 'utf8'));
const { chromium } = await import(pathToFileURL(path.resolve(values['browser-module'])));
const { openStationProfile, startStation, stationAction, stationHistory, validateCreatorRecipe, validateWorkspaceLayout, verifyRun } = await import('../sdk/index.js');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const evidence = { version, platform: process.platform, node: process.version, cases: {} };

const studios = {
  version: 1, title: 'Studio Control', description: 'Follow production work and reopen studio projects.',
  theme: { tone: 'paper', accent: '#6155c9' }, columns: 3,
  navigation: [{ view: 'projects', label: 'Productions' }, { view: 'activity', label: 'Job queue' }],
  sections: [
    { title: 'Production queue', description: 'Follow the latest approved jobs.', span: 2, widget: 'missions',
      actions: [{ view: 'activity', label: 'Open production history' }] },
    { title: 'Specialists', description: 'See installed studio agents.', span: 1, widget: 'agents', actions: [] },
    { title: 'Project desk', description: 'Open a project or resume saved work.', span: 3, widget: 'links',
      actions: [{ view: 'projects', label: 'Open a project' }, { view: 'dots', label: 'Resume saved work' }] },
  ],
};
const workshop = {
  version: 1, title: 'Maintenance Bench', description: 'Bring machines and maintenance jobs into one queue.',
  theme: { tone: 'ink', accent: '#e8ad73' }, columns: 1,
  navigation: [{ view: 'airport', label: 'Machines' }, { view: 'missions', label: 'Maintenance jobs' }],
  sections: [
    { title: 'Machines', description: 'See the Stations trusted to take work.', span: 1, widget: 'stations',
      actions: [{ view: 'airport', label: 'Review machines' }] },
    { title: 'Before the next shift', description: 'Prepare a job and review its permissions.', span: 1, widget: 'links',
      actions: [{ view: 'missions', label: 'Plan a job' }] },
  ],
};
const bounded = { type: 'integer', min: 0, max: 1000 };
const codexRecipe = {
  kind: 'program', source: 'function compute({boxes, labelsPerBox}) { return {total: boxes * labelsPerBox}; }',
  input: { type: 'object', properties: { boxes: bounded, labelsPerBox: bounded }, required: ['boxes', 'labelsPerBox'] },
  output: { type: 'object', properties: { total: { type: 'integer', min: 0, max: 1000000 } }, required: ['total'] },
};
const external = values['kiro-result'] ? JSON.parse(await fs.readFile(values['kiro-result'], 'utf8')) : null;

function redact(message) {
  return String(message).replace(/#[a-f0-9]{64}\b/gi, '#[private link]');
}

async function visit(root, name, models, exercise) {
  openStationProfile(root, { init: name });
  const service = await startStation(root, { creator: true, port: 0, models });
  const context = await browser.newContext({ viewport: { width: 1440, height: 980 }, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(redact(error.message)));
  try {
    const url = (await fs.readFile(service.op.identity.file('operator-link.txt'), 'utf8')).trim();
    try { await page.goto(url); } catch { throw new Error('The local sample console could not open'); }
    const result = await exercise(page, service.op, root);
    assert.deepEqual(pageErrors, []);
    return result;
  } finally {
    await context.close();
    await service.close();
  }
}
const screen = (page, name) => page.screenshot({ path: path.join(output, name) });
const go = (page, label) => page.getByRole('navigation', { name: 'Console pages' }).getByRole('button', { name: label, exact: true }).click();

async function call(page, action, trigger, expected = 200) {
  const [response] = await Promise.all([
    page.waitForResponse((item) => item.url().endsWith('/api/action') && item.request().postDataJSON()?.action === action),
    trigger(),
  ]);
  const result = await response.json();
  assert.equal(response.status(), expected, result.error ?? action);
  return result;
}

async function testExamples(page, form) {
  const submit = () => form.getByRole('button', { name: 'Test & review', exact: true }).click();
  const result = await call(page, 'creator-preview', submit);
  if (result.state === 'review') return result;
  assert.equal(result.state, 'blocked');
  const setup = page.getByRole('button', { name: 'Set up Creator on this Station' });
  return call(page, 'creator-preview', () => setup.click());
}

async function approve(page) {
  const build = await call(page, 'creator-launch', () => page.getByRole('button', { name: 'Sign the build' }).click());
  const approval = page.getByRole('button', { name: 'Approve and install', exact: true });
  await approval.waitFor();
  return { buildId: build.id, package: await call(page, 'creator-install', () => approval.click()) };
}

async function runAndVerify(page, station, input, expected, name) {
  const form = page.locator('#creator-try-form');
  for (const [field, value] of Object.entries(input)) {
    await form.locator('[data-field="' + field + '"]').fill(String(value));
  }
  const run = await call(page, 'launch', () => form.locator('button[type="submit"]').click());
  const result = page.locator('#creator-run');
  const verify = result.getByRole('button', { name: 'Verify signed result', exact: true });
  await verify.waitFor({ timeout: 15000 });
  const verified = await call(page, 'verify-result', () => verify.click());
  assert.equal(verified.verified, true);
  assert.equal(verified.metrics.modelCalls, 0);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    result.getByRole('button', { name: 'Download signed result' }).click(),
  ]);
  const recordPath = path.join(output, name + '-receipt.json');
  await download.saveAs(recordPath);
  const record = JSON.parse(await fs.readFile(recordPath, 'utf8'));
  const trust = { stations: [station.pin], lighthouses: [] };
  const independent = verifyRun(record, trust);
  assert.equal(independent.missionId, run.id);
  assert.equal(independent.metrics.modelCalls, 0);
  const actual = record.payload.run.result.output;
  assert.deepEqual(actual, expected);
  await fs.writeFile(path.join(output, name + '-trust.json'), JSON.stringify(trust, null, 2) + '\n');
  await result.scrollIntoViewIfNeeded();
  await screen(page, name + '-result.png');
  return { id: run.id, input, actual, modelCalls: independent.metrics.modelCalls, verified: true };
}

async function human(page, station, root) {
  await go(page, 'Creator');
  await screen(page, '01-creator-start.png');
  await page.getByRole('button', { name: /^Start from a template/ }).click();
  const template = page.locator('#creator-template-form');
  const firstExpected = template.getByLabel('Example 1 expected total hours', { exact: true });
  await firstExpected.fill('34');
  const disputed = await testExamples(page, template);
  assert.deepEqual(disputed.checks.map(({ passed }) => passed), [false, true]);
  assert.deepEqual(disputed.checks[0].observed, { total: 35 });
  assert.equal(await page.getByRole('button', { name: 'Sign the build' }).count(), 0);
  await page.getByRole('button', { name: 'Correct example 1' }).click();
  await firstExpected.fill('35');
  const correct = await testExamples(page, template);
  assert.equal(correct.access.modelCalls, 0);
  assert.ok(correct.checks.every(({ passed }) => passed));
  await page.locator('#creator-test-title').scrollIntoViewIfNeeded();
  await screen(page, '02-tests-review.png');
  const approved = await approve(page);
  const result = await runAndVerify(page, station, { days: 6, hours: 7 }, { total: 42 }, '03-shift-hours');
  await page.setViewportSize({ width: 412, height: 890 });
  await page.locator('#creator-run').scrollIntoViewIfNeeded();
  await screen(page, '04-shift-hours-narrow.png');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Creator extends beyond the narrow screen');
  const denied = await stationAction(root, 'launch', { kind: 'agent', input: {
    ref: approved.package.ref, operation: 'run', project: 'unapproved-example',
    input: { days: 6, hours: 7 }, initialState: {},
  } });
  let rejected;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    [rejected] = stationHistory(station, denied.id);
    if (['failed', 'paused', 'completed'].includes(rejected?.state)) break;
    await delay(250);
  }
  assert.ok(['failed', 'paused'].includes(rejected?.state), 'Unapproved project did not stop at its authority check');
  assert.match(rejected.error.message, /approve|scope|permission/i);
  assert.equal(rejected.platform?.output ?? null, null);
  return { rejectedExpected: 34, observed: 35, build: approved.buildId, buildModelCalls: 0, run: result,
    unapprovedProject: { state: rejected.state, reason: rejected.error.message } };
}

async function assistant(page, station, name, recipe) {
  validateCreatorRecipe(recipe);
  await go(page, 'Creator');
  await page.locator('#creator-choose-describe').click();
  const goal = 'Calculate total packing labels from the number of boxes and labels per box. Return the total number of labels.';
  const advisor = page.locator('#creator-advice');
  await advisor.getByLabel('What should the agent achieve?').fill(goal);
  await advisor.getByLabel('Workload').selectOption('program');
  await call(page, 'creator-advise', () => advisor.getByRole('button', { name: 'Recommend a profile' }).click());
  await page.getByRole('button', { name: 'Use in package builder' }).click();
  const form = page.locator('#creator-form');
  await form.getByLabel('Package ID', { exact: true }).fill(name + '-packing-labels');
  await form.getByLabel('Agent name', { exact: true }).fill('Packing Labels');
  const cases = [
    { input: { boxes: 2, labelsPerBox: 3 }, expected: { total: 6 } },
    { input: { boxes: 0, labelsPerBox: 4 }, expected: { total: 0 } },
  ];
  await form.getByLabel('Examples (JSON list)', { exact: true }).fill(JSON.stringify(cases));
  assert.ok(await form.getByRole('button', { name: 'Draft recipe', exact: true }).isDisabled());
  const draft = await call(page, 'creator-draft-request', () => form.getByRole('button', { name: 'Prepare chat request' }).click());
  assert.ok(draft.prompt.includes(goal));
  await form.getByLabel('Request for your assistant').scrollIntoViewIfNeeded();
  await screen(page, '05-' + name + '-handoff.png');
  await form.getByLabel('Agent draft (recipe JSON)', { exact: true }).fill(JSON.stringify(recipe));
  const checked = await testExamples(page, form);
  assert.ok(checked.checks.every(({ passed }) => passed));
  await approve(page);
  return runAndVerify(page, station, { boxes: 7, labelsPerBox: 5 }, { total: 35 }, name + '-packing');
}

async function importDesign(page, layout) {
  await page.getByRole('button', { name: 'Customize', exact: true }).click();
  await page.getByText('Paste or edit a design', { exact: true }).click();
  const input = page.getByLabel('Workspace layout JSON', { exact: true });
  await input.fill(JSON.stringify({ ...layout, navigation: [{ view: 'unsupported', label: 'Unknown' }] }));
  await call(page, 'layout-preview', () => page.getByRole('button', { name: 'Preview design' }).click(), 400);
  assert.ok(await page.getByRole('button', { name: 'Apply design' }).isDisabled());
  await input.fill(JSON.stringify(layout));
  await call(page, 'layout-preview', () => page.getByRole('button', { name: 'Preview design' }).click());
  await page.locator('#workspace-layout-preview').getByRole('heading', { name: layout.title, exact: true }).waitFor();
  await screen(page, '06-design-preview.png');
  const applied = await call(page, 'layout-apply', () => page.getByRole('button', { name: 'Apply design' }).click());
  await page.locator('[data-custom-workspace] > .personal-workspace').getByRole('heading', { name: layout.title, exact: true }).waitFor();
  assert.deepEqual(applied.layout, layout);
  assert.equal(await page.locator('[data-custom-workspace] .personal-workspace-grid').getAttribute('data-columns'), String(layout.columns));
  await screen(page, '07-personalized-studio.png');
  return applied.revision;
}

async function workspaces() {
  const state = path.join(output, '.workspace');
  const design = validateWorkspaceLayout(external?.layout ?? studios);
  const revision = await visit(state, 'Workspace trial', [], (page) => importDesign(page, design));
  await assert.rejects(() => stationAction(state, 'layout-apply', { revision: revision - 1, layout: design }), { code: 'STALE' });
  let fixtureCalls = 0;
  const model = {
    id: 'workspace-fixture', digest: createHash('sha256').update('workspace fixture').digest('hex'), bytes: 0,
    async probe() { return { loaded: true, digest: this.digest }; },
    async countTokens() { return 105; },
    async invoke({ prompt, maxOutputTokens }) {
      assert.ok(prompt.includes('maintenance jobs'));
      assert.equal(maxOutputTokens, 2200);
      fixtureCalls += 1;
      return { output: JSON.stringify(workshop), model: 'workspace fixture', inputTokens: 105, outputTokens: 120 };
    },
  };
  await visit(state, 'Workspace trial', [model], async (page) => {
    await page.locator('[data-custom-workspace] > .personal-workspace').getByRole('heading', { name: design.title, exact: true }).waitFor();
    await page.getByRole('button', { name: 'Customize', exact: true }).click();
    await page.getByLabel('What should this workspace do?').fill('Put machines and maintenance jobs in one column.');
    await page.getByLabel('Design model').selectOption(model.id);
    await call(page, 'layout-draft', () => page.getByRole('button', { name: 'Draft a design', exact: true }).click());
    await page.locator('#workspace-layout-preview').getByRole('heading', { name: workshop.title }).waitFor();
    await call(page, 'layout-apply', () => page.getByRole('button', { name: 'Apply design' }).click());
    await page.locator('[data-custom-workspace] > .personal-workspace').getByRole('heading', { name: workshop.title }).waitFor();
    await screen(page, '08-personalized-maintenance.png');
    await page.getByRole('button', { name: 'Customize', exact: true }).click();
    await call(page, 'layout-undo', () => page.getByRole('button', { name: 'Undo last change' }).click());
    await page.locator('[data-custom-workspace] > .personal-workspace').getByRole('heading', { name: design.title }).waitFor();
    await page.getByRole('button', { name: 'Customize', exact: true }).click();
    await call(page, 'layout-apply', () => page.getByRole('button', { name: 'Restore standard overview' }).click());
    await page.getByRole('heading', { name: 'SuperAgent Station', exact: true }).waitFor();
  });
  assert.equal((await stationAction(state, 'layout-read')).layout, null);
  assert.equal(fixtureCalls, 1);
  return { importedDesign: design.title, authoredBy: external ? 'Kiro' : 'sample fixture',
    reloadedAfterRestart: true, fixtureModelDraft: workshop.title, fixtureCalls, staleRejected: true, restored: true };
}

try {
  if (['all', 'human'].includes(values.case)) evidence.cases.human =
    await visit(path.join(output, '.human'), 'Shift Hours trial', [], human);
  if (['all', 'author'].includes(values.case)) {
    evidence.cases.codex = await visit(path.join(output, '.codex'), 'Codex author', [], (page, op) => assistant(page, op, 'codex', codexRecipe));
    if (external) evidence.cases.kiro = await visit(path.join(output, '.kiro'), 'Kiro author', [], (page, op) => assistant(page, op, 'kiro', external.recipe));
  }
  if (['all', 'workspace'].includes(values.case)) evidence.cases.workspace = await workspaces();
  await fs.writeFile(path.join(output, 'verification.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence, null, 2));
} catch (error) {
  console.error(redact(error.stack));
  process.exitCode = 1;
} finally {
  await browser.close();
}
