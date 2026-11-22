import fs from 'node:fs';
import path from 'node:path';
import { platformError } from './contracts.js';

const relativeFile = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*\.m?js$/;
const fail = (message) => { throw platformError('APP_INTEGRATION', message); };

function newFile(name, content) {
  const lines = content.trimEnd().split('\n');
  return [
    'diff --git a/' + name + ' b/' + name, 'new file mode 100644', '--- /dev/null', '+++ b/' + name,
    '@@ -0,0 +1,' + lines.length + ' @@', ...lines.map((line) => '+' + line), '',
  ].join('\n');
}

export function generateAppIntegration({ root, adapter, directory = 'superagent' }) {
  if (typeof root !== 'string' || typeof adapter !== 'string' || !relativeFile.test(adapter) ||
      !/^[a-z][a-z0-9-]{0,39}$/.test(directory)) fail('choose an existing project and a relative JavaScript adapter file');
  const project = fs.realpathSync(root);
  const file = fs.realpathSync(path.join(project, adapter));
  const relative = path.relative(project, file);
  if (path.isAbsolute(relative) || relative.startsWith('..') || !fs.statSync(file).isFile() ||
      fs.existsSync(path.join(project, directory))) fail('use an adapter within the project and a new integration directory');
  const bridge = `import { createDurableApplicationHost, startStation, stationAction } from 'superagent-station/sdk';
import { nativeAdapter } from ${JSON.stringify('../' + adapter)};

export function createHost(stateDir) {
  return createDurableApplicationHost({ ...nativeAdapter(), stateDir });
}

export async function startResident({ stateDir, stationDir, stationOptions }) {
  const host = createHost(stateDir);
  try {
    const station = await startStation(stationDir, {
      ...stationOptions, applications: [host]
    });
    return {
      host, station,
      preview: (id, revision) => stationAction(stationDir, 'procedure-preview', { id, revision }),
      launch: (id, revision) => stationAction(stationDir, 'launch', { procedureId: id, revision }),
      event: (event) => stationAction(stationDir, 'app-event', event),
      async close() { try { await station.close(); } finally { host.close(); } }
    };
  } catch (error) { host.close(); throw error; }
}
`;
  const tests = `import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHost } from './resident.mjs';

test('the native adapter opens its registered projects and durable checkpoints', () => {
  const root = mkdtempSync(join(tmpdir(), 'resident-adapter-'));
  let host;
  try {
    host = createHost(root);
    const contracts = host.describe();
    assert.ok(contracts.projects.length > 0);
    assert.ok(Object.keys(contracts.commands).length > 0);
    for (const id of contracts.projects) {
      const checkpoint = host.checkpoint(id);
      assert.equal(checkpoint.project, id);
      assert.equal(checkpoint.version, 2);
      assert.equal(host.snapshot(id).revision, checkpoint.revision);
    }
  } finally { host?.close(); rmSync(root, { recursive: true, force: true }); }
});
`;
  const files = [directory + '/resident.mjs', directory + '/resident.test.mjs'];
  return { files, patch: newFile(files[0], bridge) + newFile(files[1], tests), test: 'node --test ' + files[1] };
}
