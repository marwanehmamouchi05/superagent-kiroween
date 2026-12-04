import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openStation, DEFAULT_FOLDER, writeAtomic } from '../src/station.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

// Each test gets a temp root outside the repository, removed afterwards.
function sandbox(t) {
  const tempParent = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tempParent, 'superagent-test-')));
  assert.match(path.relative(tempParent, root), /^superagent-test-[^\\/]+$/);
  t.after(() => {
    assert.equal(fs.realpathSync(root), root);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const stateDir = path.join(root, 'state');
  const folder = path.join(root, 'notes');
  fs.cpSync(DEFAULT_FOLDER, folder, {
    recursive: true,
    filter: (src) => path.basename(src) !== 'REPORT.md',
  });
  return { root, stateDir, folder };
}

function cli(args, stateDir, folder) {
  return spawnSync(
    process.execPath,
    [CLI, ...args, '--state-dir', stateDir, '--folder', folder],
    { encoding: 'utf8' },
  );
}

function parseOut(stdout) {
  return Object.fromEntries(
    stdout
      .trim()
      .split('\n')
      .map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2)]),
  );
}

test('atomic writes retry a transient Windows sharing error without removing the old file', { skip: process.platform !== 'win32' }, (t) => {
  const { root } = sandbox(t);
  const file = path.join(root, 'operator-profile.json');
  fs.writeFileSync(file, 'old profile');
  const rename = fs.renameSync;
  let attempts = 0;
  t.mock.method(fs, 'renameSync', (source, destination) => {
    if (destination === file) {
      attempts += 1;
      if (attempts <= 6) {
        assert.equal(fs.readFileSync(file, 'utf8'), 'old profile');
        throw Object.assign(new Error('File is in use'), { code: 'EPERM' });
      }
    }
    return rename(source, destination);
  });

  writeAtomic(file, 'new profile', 0o600);

  assert.equal(attempts, 7);
  assert.equal(fs.readFileSync(file, 'utf8'), 'new profile');
});

test('restore: separate CLI processes keep agent ID, digest, and prior work', (t) => {
  const { stateDir, folder } = sandbox(t);

  const started = cli(['start', '--max-steps', '1'], stateDir, folder);
  assert.equal(started.status, 0, started.stderr);
  const first = parseOut(started.stdout);
  assert.equal(first.completedSteps, '1');
  assert.equal(first.complete, 'false');

  const inspected = parseOut(cli(['inspect'], stateDir, folder).stdout);
  assert.equal(inspected.agentId, first.agentId);

  const resumed = cli(['resume'], stateDir, folder);
  assert.equal(resumed.status, 0, resumed.stderr);
  const last = parseOut(resumed.stdout);
  assert.equal(last.agentId, first.agentId);
  assert.equal(last.controllerDigest, first.controllerDigest);
  assert.equal(last.missionId, first.missionId);
  assert.equal(last.completedSteps, '3');
  assert.equal(last.complete, 'true');

  const report = fs.readFileSync(path.join(folder, 'REPORT.md'), 'utf8');
  for (let i = 0; i < 3; i += 1) {
    const marker = `step:${i} -->`;
    assert.equal(report.split(marker).length - 1, 1, `step ${i} appears exactly once`);
  }
  assert.ok(!resumed.stdout.includes('PRIVATE KEY'));
});

test('restore: completed work rebuilds a missing report without repeating sections', (t) => {
  const { stateDir, folder } = sandbox(t);
  const started = cli(['start'], stateDir, folder);
  assert.equal(started.status, 0, started.stderr);
  const report = path.join(folder, 'REPORT.md');
  const before = fs.readFileSync(report, 'utf8');
  assert.equal(cli(['resume'], stateDir, folder).status, 0);
  assert.equal(fs.readFileSync(report, 'utf8'), before);

  fs.unlinkSync(report);
  const rebuilt = cli(['resume'], stateDir, folder);
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  assert.equal(fs.readFileSync(report, 'utf8'), before);
});

test('restore: the saved step survives an unavailable report path', (t) => {
  const { stateDir, folder } = sandbox(t);
  assert.equal(cli(['start', '--max-steps', '0'], stateDir, folder).status, 0);
  const report = path.join(folder, 'REPORT.md');
  fs.mkdirSync(report);

  const interrupted = cli(['resume', '--max-steps', '1'], stateDir, folder);
  assert.notEqual(interrupted.status, 0);
  const saved = parseOut(cli(['inspect'], stateDir, folder).stdout);
  assert.equal(saved.completedSteps, '1');

  fs.rmdirSync(report);
  const restored = cli(['resume', '--max-steps', '0'], stateDir, folder);
  assert.equal(restored.status, 0, restored.stderr);
  const rebuilt = fs.readFileSync(report, 'utf8');
  assert.equal((rebuilt.match(/<!-- mission:/g) ?? []).length, 1);
  assert.match(rebuilt, /01-kickoff\.txt/);
});

test('tampered passport identity is rejected and nothing changes', async (t) => {
  const { stateDir, folder } = sandbox(t);
  await openStation({ stateDir, folder }).start({ maxSteps: 1 });

  const passportFile = path.join(stateDir, 'passport.json');
  const passport = JSON.parse(fs.readFileSync(passportFile, 'utf8'));
  passport.payload.agentId = '00000000-0000-4000-8000-000000000000';
  fs.writeFileSync(passportFile, JSON.stringify(passport));

  const checkpointBefore = fs.readFileSync(path.join(stateDir, 'checkpoint.json'), 'utf8');
  const reportBefore = fs.readFileSync(path.join(folder, 'REPORT.md'), 'utf8');

  await assert.rejects(
    openStation({ stateDir, folder }).resume(),
    (e) => e.code === 'IDENTITY' && /identity verification failed/.test(e.message),
  );
  assert.equal(fs.readFileSync(path.join(stateDir, 'checkpoint.json'), 'utf8'), checkpointBefore);
  assert.equal(fs.readFileSync(path.join(folder, 'REPORT.md'), 'utf8'), reportBefore);

  const viaCli = cli(['resume'], stateDir, folder);
  assert.notEqual(viaCli.status, 0);
});

test('residence and governor grants are separate files and both are required', async (t) => {
  const { stateDir, folder } = sandbox(t);
  await openStation({ stateDir, folder }).start({ maxSteps: 1 });
  assert.ok(fs.existsSync(path.join(stateDir, 'residence-grant.json')));
  assert.ok(fs.existsSync(path.join(stateDir, 'governor-grant.json')));

  fs.rmSync(path.join(stateDir, 'governor-grant.json'));
  await assert.rejects(openStation({ stateDir, folder }).resume(), (e) => e.code === 'GOVERNOR');
});

test('denied: parent-directory escape', async (t) => {
  const { root, stateDir, folder } = sandbox(t);
  fs.writeFileSync(path.join(root, 'outside.txt'), 'synthetic outside data');
  await openStation({ stateDir, folder }).start({ maxSteps: 0 });
  const gate = openStation({ stateDir, folder }).openGate();
  assert.throws(
    () => gate.run({ op: 'read', path: '../outside.txt' }),
    (e) => e.code === 'OUT_OF_SCOPE' && /outside the Approved_Folder/.test(e.message),
  );
  assert.match(fs.readFileSync(path.join(stateDir, 'denials.log'), 'utf8'), /OUT_OF_SCOPE/);
});

test('denied: absolute path outside the folder', async (t) => {
  const { root, stateDir, folder } = sandbox(t);
  const outside = path.join(root, 'outside.txt');
  fs.writeFileSync(outside, 'synthetic outside data');
  await openStation({ stateDir, folder }).start({ maxSteps: 0 });
  const gate = openStation({ stateDir, folder }).openGate();
  assert.throws(
    () => gate.run({ op: 'append', path: outside, data: 'x' }),
    (e) => e.code === 'OUT_OF_SCOPE',
  );
  assert.equal(fs.readFileSync(outside, 'utf8'), 'synthetic outside data');
});

test('denied: link inside the folder that resolves outside', async (t) => {
  const { root, stateDir, folder } = sandbox(t);
  const outsideDir = path.join(root, 'outside');
  fs.mkdirSync(outsideDir);
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'synthetic outside data');
  try {
    fs.symlinkSync(outsideDir, path.join(folder, 'escape'), 'junction');
  } catch (e) {
    t.skip(`cannot create link in this environment: ${e.code}`);
    return;
  }
  await openStation({ stateDir, folder }).start({ maxSteps: 0 });
  const gate = openStation({ stateDir, folder }).openGate();
  assert.throws(
    () => gate.run({ op: 'read', path: 'escape/secret.txt' }),
    (e) => e.code === 'OUT_OF_SCOPE',
  );
  assert.throws(
    () => gate.run({ op: 'append', path: 'escape/new.txt', data: 'x' }),
    (e) => e.code === 'OUT_OF_SCOPE',
  );
  assert.ok(!fs.existsSync(path.join(outsideDir, 'new.txt')));
});

test('unknown operations are rejected before any file access', async (t) => {
  const { stateDir, folder } = sandbox(t);
  await openStation({ stateDir, folder }).start({ maxSteps: 0 });
  const gate = openStation({ stateDir, folder }).openGate();
  assert.throws(() => gate.run({ op: 'delete', path: '01-kickoff.txt' }), (e) => e.code === 'VALIDATION');
});

test('state directory inside the repository is refused', () => {
  const inside = fileURLToPath(new URL('../.should-not-exist', import.meta.url));
  assert.throws(() => openStation({ stateDir: inside }), (e) => e.code === 'CONFIG');
  assert.ok(!fs.existsSync(inside));
});

test('CLI prints usage and exits nonzero for an unknown command', () => {
  const out = spawnSync(process.execPath, [CLI, 'bogus'], { encoding: 'utf8' });
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /Usage/);
});
