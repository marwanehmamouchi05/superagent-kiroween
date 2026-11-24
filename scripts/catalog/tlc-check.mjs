import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { java: { type: 'string' }, jar: { type: 'string' },
  sha256: { type: 'string' }, out: { type: 'string' } } });
assert.ok(values.java && values.jar && values.out && /^[a-f0-9]{64}$/.test(values.sha256 ?? ''),
  'Supply Java, the pinned TLC JAR and a new output directory.');
const jar = path.resolve(values.jar);
assert.equal(createHash('sha256').update(fs.readFileSync(jar)).digest('hex'), values.sha256);
const root = path.resolve(values.out);
fs.mkdirSync(root, { mode: 0o700 });
const spec = `---- MODULE Authority ----
EXTENDS FiniteSets
CONSTANTS RetireOnTakeover, FenceOnReturn
VARIABLES authority, visits
vars == <<authority, visits>>
Init == /\\ authority = {"home"}
        /\\ visits = "initial"
Depart == /\\ visits = "initial"
          /\\ UNCHANGED authority
          /\\ visits' = "remote"
Takeover == /\\ visits = "remote"
            /\\ authority' = IF RetireOnTakeover THEN {"standby"} ELSE authority \\cup {"standby"}
            /\\ visits' = "taken"
Return == /\\ visits = "taken"
          /\\ authority' = IF FenceOnReturn THEN authority ELSE authority \\cup {"home"}
          /\\ visits' = "returned"
Done == /\\ visits = "returned"
        /\\ UNCHANGED vars
Next == Depart \\/ Takeover \\/ Return \\/ Done
Spec == Init /\\ [][Next]_vars
Exclusive == Cardinality(authority) = 1
ExclusiveAlways == []Exclusive
====`;
fs.writeFileSync(path.join(root, 'Authority.tla'), spec + '\n', { flag: 'wx' });
const fixtures = [
  { id: 'exclusive-takeover', RetireOnTakeover: true, FenceOnReturn: true, expected: true },
  { id: 'former-holder-not-retired', RetireOnTakeover: false, FenceOnReturn: true, expected: false },
  { id: 'former-holder-reenters', RetireOnTakeover: true, FenceOnReturn: false, expected: false },
];
const cases = fixtures.map(({ id, RetireOnTakeover, FenceOnReturn, expected }, index) => {
  const config = id + '.cfg';
  fs.writeFileSync(path.join(root, config), `SPECIFICATION Spec
CONSTANT RetireOnTakeover = ${String(RetireOnTakeover).toUpperCase()}
CONSTANT FenceOnReturn = ${String(FenceOnReturn).toUpperCase()}
PROPERTY ExclusiveAlways
`, { flag: 'wx' });
  const start = performance.now();
  const result = spawnSync(values.java, ['-XX:+UseSerialGC', '-Xmx256m', '-jar', jar, '-workers', '1',
    '-metadir', 'states-' + index, '-config', config, 'Authority.tla'],
  { cwd: root, encoding: 'utf8', timeout: 18000, maxBuffer: 256 * 1024, windowsHide: true });
  const stdout = result.stdout ?? '';
  fs.writeFileSync(path.join(root, id + '.txt'), stdout + (result.stderr ?? ''), { flag: 'wx' });
  assert.ok(!result.error && (result.status === 0 || /violated|invariant.*false/i.test(stdout)),
    'TLC did not reach a conclusive outcome for ' + id);
  const actual = result.status === 0;
  assert.equal(actual, expected, id);
  const baseline = (RetireOnTakeover ? new Set(['standby']) : new Set(['home', 'standby'])).size === 1;
  return { id, heldOut: index > 0, expected, actual, baseline, measurement: {
    retakeoverRetirement: RetireOnTakeover, returnFence: FenceOnReturn, javaExit: result.status,
    states: Number(stdout.match(/(\d+) distinct states found/)?.[1] ?? 0), elapsedMs: Math.round(performance.now() - start),
  } };
});
const report = {
  id: '02-15', title: 'TLC temporal property checking of custody',
  method: 'Actual TLC enumerates an abstract finite Station model and checks the temporal exclusivity property on all traces.',
  scope: 'Synthetic two-holder model with two independently specified semantic variants. The model does not establish a whole-runtime proof.',
  baseline: 'Drive one normal takeover and test the active holder immediately after acquisition.',
  metric: 'Exact acceptance and rejection of the declared exclusive-holder property.',
  decision: 'Use a finite model check for changes to local authority transitions and stale-holder behavior alongside installed recovery.',
  implementation: { name: 'TLC', jarSha256: values.sha256 }, cases,
};
fs.writeFileSync(path.join(root, 'evidence.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ id: report.id, outcomes: cases.map(({ id, actual }) => [id, actual]) }));
