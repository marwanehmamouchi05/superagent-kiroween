import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [folderArg, planFile] = process.argv.slice(2);
const folder = fs.realpathSync(folderArg);
const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
assert.equal(plan.version, 1);
assert.ok(Number.isInteger(plan.noiseCount) && plan.noiseCount >= 0 && plan.noiseCount <= 500);
assert.ok(Array.isArray(plan.actions) && plan.actions.length <= 50);
assert.ok(plan.actions.filter((action) => action.rotate).length <= 1);
const current = path.join(folder, 'security.jsonl');
const rotated = path.join(folder, 'security.1.jsonl');
assert.ok(!fs.existsSync(rotated));
fs.writeFileSync(current, '', { flag: 'wx' });
const sent = new Map();
const noise = [];
for (let i = 0; i < plan.noiseCount; i += 1) {
  noise.push(JSON.stringify({
    id: 'health-' + i, at: new Date().toISOString(), type: 'info',
    account: 'svc-archive', source: 'lab-health',
  }));
}
if (noise.length) fs.appendFileSync(current, noise.join('\n') + '\n');

for (const action of plan.actions) {
  assert.ok(Number.isInteger(action.afterMs) && action.afterMs >= 0 && action.afterMs <= 5000);
  await delay(action.afterMs);
  if (action.rotate) {
    fs.renameSync(current, rotated);
    fs.writeFileSync(current, '', { flag: 'wx' });
    continue;
  }
  if (action.malformed) {
    fs.appendFileSync(current, 'invalid synthetic log line\n');
    continue;
  }
  if (action.duplicate) {
    assert.ok(sent.has(action.duplicate));
    fs.appendFileSync(current, sent.get(action.duplicate) + '\n');
    continue;
  }
  const event = { ...action.event, at: new Date().toISOString() };
  assert.ok(!sent.has(event.id));
  const message = JSON.stringify(event);
  sent.set(event.id, message);
  fs.appendFileSync(current, message + '\n');
}
