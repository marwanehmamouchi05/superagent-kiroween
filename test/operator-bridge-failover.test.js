import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { builderSamplePlan, builderSampleTrust, startOperatorSample, waitFor } from '../scripts/operator-demo.mjs';
import { RESTORE } from '../src/capability-records.js';
import { recordDigest } from '../src/custody.js';
import { operatorAction } from '../src/operator-service.js';
import { openOperator, openSlot } from '../src/operator-store.js';
import { verifyMissionRecord } from '../src/run-record.js';

const cli = fileURLToPath(new URL('../src/operator-cli.js', import.meta.url));
const runCli = promisify(execFile);

async function relay(t, target, { available, onReply }) {
  const server = http.createServer(async (req, res) => {
    if (!available()) return res.writeHead(503).end();
    try {
      const parts = [];
      for await (const chunk of req) parts.push(chunk);
      const body = Buffer.concat(parts);
      const reply = await fetch(new URL(req.url, target), {
        method: req.method, headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(5000),
      });
      const text = await reply.text();
      if (onReply?.(JSON.parse(body), JSON.parse(text))) return res.destroy();
      res.writeHead(reply.status, { 'content-type': 'application/json' }).end(text);
    } catch {
      res.destroy();
    }
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port + '/';
}

test('a protected restore uses the same accepted handoff across a lost reply, restart, and alternate route',
  { timeout: 50000 }, async (t) => {
    const sample = await startOperatorSample({ mode: 'builder-newest', output: () => {} });
    t.after(sample.close);
    const action = (name, data) => operatorAction(sample.home.root, name, data);
    const home = openOperator(sample.home.root);
    const archive = openOperator(sample.archive.root);
    const scope = archive.config().approvals.find(({ id }) => id === RESTORE);
    await operatorAction(sample.archive.root, 'approve', { ...scope, hold: true });
    const offlineEndpoint = await relay(t, sample.catalog.origin, { available: () => false });
    await action('pair', {
      peer: { ...sample.catalog.peer, endpoint: offlineEndpoint, bridgeAlternates: [sample.catalog.peer.endpoint] },
      verifiedPin: sample.catalog.peer.pin,
    });
    await operatorAction(sample.archive.root, 'pair', {
      peer: { ...sample.home.peer, endpoint: offlineEndpoint, bridgeAlternates: [sample.home.peer.endpoint] },
      verifiedPin: sample.home.peer.pin,
    });

    let admitted;
    let alternateUp = false;
    const resolutions = [];
    const primary = await relay(t, sample.archive.origin, {
      available: () => admitted === undefined,
      onReply(request, reply) {
        if (request.direction !== 'visit' || reply.payload?.type !== 'bridge-receipt') return false;
        admitted = reply.payload;
        return true;
      },
    });
    const alternate = await relay(t, sample.archive.origin, {
      available: () => alternateUp,
      onReply(request, reply) {
        if (request.direction === 'resolve' && reply.payload?.type === 'bridge-resolution') resolutions.push(reply.payload);
        return false;
      },
    });
    const { stdout: profile } = await runCli(process.execPath, [cli, 'identity', '--state-dir', sample.archive.root,
      '--endpoint', primary, '--bridge-alternate', alternate]);
    const peerFile = path.join(sample.root, 'archive-identity.json');
    fs.writeFileSync(peerFile, profile, { flag: 'wx' });
    await runCli(process.execPath, [cli, 'pair', '--state-dir', sample.home.root, '--file', peerFile, '--pin', archive.pin]);
    assert.equal((await action('bridge-check', { pin: archive.pin })).endpoint, primary);
    assert.deepEqual((await action('bridge-check', { pin: sample.catalog.peer.pin })).unavailable, [offlineEndpoint]);

    const plan = await action('plan-save', { definition: builderSamplePlan() });
    const run = await sample.launch({ planId: plan.id, revision: plan.revision, protected: true });
    const checkpoint = await waitFor(() => admitted &&
      sample.visits(sample.archive).find(({ stage }) => stage?.missionId === run.id),
      'the held archive checkpoint');
    assert.equal(admitted.agentId, run.agentId);
    assert.equal(admitted.arrivalStatus, 'admitted');
    const mission = openSlot(home, 'runs', run.id, home.config().folder);
    const departure = mission.departure();
    assert.deepEqual(departure.payload.bridgeAlternates, [alternate]);
    assert.equal(recordDigest(departure.payload.sealed), admitted.transferId);
    await assert.rejects(action('bridge-check', { pin: archive.pin }), { code: 'BRIDGE_OFFLINE' });

    await sample.restart(sample.home);
    alternateUp = true;
    const { stdout: check } = await runCli(process.execPath, [cli, 'bridge-check', '--state-dir', sample.home.root, '--pin', archive.pin]);
    assert.deepEqual(JSON.parse(check), { pin: archive.pin, label: archive.config().name, endpoint: alternate, unavailable: [primary] });
    await waitFor(() => resolutions.find(({ arrivalStatus }) => arrivalStatus === 'recorded'), 'resolution over the backup address');
    assert.ok(resolutions.every(({ transferId }) => transferId === admitted.transferId));
    await operatorAction(sample.archive.root, 'release-visit', { id: checkpoint.id });

    const result = await sample.complete(run.id);
    const verified = verifyMissionRecord(result.runRecord, builderSampleTrust(sample));
    assert.equal(verified.verified, true);
    assert.equal(verified.missionId, run.id);
    assert.equal(verified.agentId, run.agentId);
    assert.equal(verified.recoveryHops, 0);
    assert.equal(result.findings.find(({ payload }) => payload.terms.id === RESTORE).payload.result.status, 'restored');
    assert.equal(fs.readdirSync(scope.staging).length, 1);
    assert.equal(sample.visits(sample.archive).filter(({ capability }) => capability.missionId === run.id).length, 1);
  });
