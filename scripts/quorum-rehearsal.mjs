#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { keyFingerprint } from '../src/bridge-crypto.js';
import { createLighthouseServer } from '../src/lighthouse.js';
import { authorityView, lighthouseRequest } from '../src/lighthouse-wire.js';
import { buildRecoveryPlan, prepareStandby } from '../src/recovery-policy.js';
import { pulseRecovery, recover } from '../src/recovery.js';
import { openStation } from '../src/station.js';

async function listen(server, port = 0) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function closeServer(server) {
  if (!server.listening) return;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections?.();
  await closed;
}

const url = (port) => 'http://127.0.0.1:' + port;

async function availablePort() {
  const server = net.createServer();
  const port = await listen(server);
  await closeServer(server);
  return port;
}

async function peerProxy(port) {
  const connections = new Set();
  let blocked = false;
  const server = net.createServer((left) => {
    if (blocked) return left.destroy();
    const right = net.connect(port, '127.0.0.1');
    connections.add(left);
    const close = () => { left.destroy(); right.destroy(); connections.delete(left); };
    left.on('error', close).on('close', close);
    right.on('error', close).on('close', close);
    left.pipe(right).pipe(left);
  });
  const advertised = url(await listen(server));
  const cut = (value) => {
    blocked = value;
    if (value) for (const socket of connections) socket.destroy();
  };
  return { advertised, cut, async close() { cut(true); await closeServer(server); } };
}

async function clusterWitness(endpoint) {
  try {
    const result = await fetch(new URL('/v3/kv/range', endpoint), {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(1100),
      body: JSON.stringify({ key: Buffer.from('superagent-rehearsal').toString('base64'), serializable: false }),
    });
    return result.ok ? (await result.json()).header?.cluster_id : null;
  } catch { return null; }
}

async function availableMember(endpoint) {
  const deadline = Date.now() + 12000;
  do {
    const witness = await clusterWitness(endpoint);
    if (witness) return witness;
    await pause(100);
  } while (Date.now() < deadline);
  throw new Error('etcd did not reach a quorum through ' + endpoint);
}

function startMember(binary, root, member, initial, errors) {
  const child = spawn(binary, [
    '--name', member.name, '--data-dir', path.join(root, member.name),
    '--listen-peer-urls', url(member.port), '--initial-advertise-peer-urls', member.proxy.advertised,
    '--listen-client-urls', member.endpoint, '--advertise-client-urls', member.endpoint,
    '--initial-cluster', initial, '--initial-cluster-token', path.basename(root),
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, GOMAXPROCS: '2', GOMEMLIMIT: '96MiB' } });
  child.stderr.on('data', (part) => { errors.set(member.name, ((errors.get(member.name) ?? '') + part).slice(-1200)); });
  const done = once(child, 'exit');
  done.catch(() => {});
  member.stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await done;
  };
}

export async function rehearseQuorum(binary) {
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(base, 'superagent-quorum-'));
  const members = [];
  const gateways = [];
  const errors = new Map();
  try {
    for (const name of ['one', 'two', 'three']) {
      const port = await availablePort();
      members.push({ name, port, proxy: await peerProxy(port), endpoint: url(await availablePort()) });
    }
    const initial = members.map(({ name, proxy }) => name + '=' + proxy.advertised).join(',');
    for (const member of members) startMember(binary, root, member, initial, errors);
    const clusterId = await availableMember(members[0].endpoint);
    const [one, two, three] = members;
    const folder = path.join(root, 'sample');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, '01-note.txt'), 'Approved sample release note\n');
    const source = openStation({ stateDir: path.join(root, 'owner'), folder });
    const standby = openStation({ stateDir: path.join(root, 'standby'), folder });
    const pin = keyFingerprint(source.publicKey);
    const [firstDir, secondDir] = ['first', 'second'].map((name) => path.join(root, name));
    const firstIdentity = openStation({ stateDir: firstDir });
    fs.mkdirSync(secondDir);
    fs.copyFileSync(firstIdentity.file('station-key.pem'), path.join(secondDir, 'station-key.pem'), fs.constants.COPYFILE_EXCL);
    const settings = { namespace: 'superagent-rehearsal', clusterId };
    let clockOffset = 0;
    async function gateway(stateDir, membersForGateway, port) {
      const entry = createLighthouseServer({ stateDir, ownerPins: [pin], now: () => Date.now() + clockOffset,
        quorum: { ...settings, endpoints: membersForGateway.map(({ endpoint }) => endpoint) } });
      gateways.push(entry.server);
      return { ...entry, endpoint: url(await listen(entry.server, port)) };
    }
    let first = await gateway(firstDir, members);
    const second = await gateway(secondDir, [two, three]);
    assert.equal(first.pin, second.pin);
    assert.equal(first.authority, second.authority);
    const alternate = { endpoint: first.endpoint, alternates: [second.endpoint], pin: first.pin, authority: first.authority };
    const job = 'librarian';
    const offer = prepareStandby(standby, { pin, job, out: path.join(root, 'offer.json') });
    const policy = buildRecoveryPlan(source, { ...alternate, standbyFile: offer.standbyFile,
      standbyPin: offer.stationFingerprint, job, leaseMs: 4000 });
    const started = await source.start({ job, recovery: policy, maxSteps: 0 });
    const agentId = started.agentId ?? source.loadPassport().agentId;
    const view = await lighthouseRequest(source, alternate, agentId, 'observe', authorityView);
    assert.equal(view.holder, source.publicKeyB64);
    assert.equal(view.snapshot, undefined);
    await closeServer(first.server);
    await one.stop();
    await availableMember(two.endpoint);
    const continued = await pulseRecovery(source);
    assert.equal(continued.epoch, view.epoch);
    console.log('The alternate Lighthouse retained the same holder after gateway and replica loss.');
    for (const member of members) member.proxy.cut(true);
    const partitioned = await clusterWitness(two.endpoint);
    assert.equal(partitioned, null);
    await assert.rejects(pulseRecovery(source), { code: 'LIGHTHOUSE_OFFLINE' });
    for (const member of [two, three]) member.proxy.cut(false);
    await availableMember(two.endpoint);
    first = await gateway(firstDir, [two, three], Number(new URL(first.endpoint).port));
    const afterPartition = await lighthouseRequest(source, alternate, agentId, 'observe', authorityView);
    assert.equal(afterPartition.snapshotDigest, view.snapshotDigest);
    assert.equal(afterPartition.revision, view.revision);
    const id = 'e'.repeat(64);
    await lighthouseRequest(source, alternate, agentId, 'begin',
      { ...authorityView, epoch: afterPartition.epoch, revision: afterPartition.revision, id, kind: 'effect' });
    clockOffset = 10000;
    await assert.rejects(lighthouseRequest(standby, alternate, agentId, 'claim',
      { ...authorityView, epoch: afterPartition.epoch, revision: afterPartition.revision }), { code: 'UNCERTAIN' });
    // The rehearsal reserved a ticket without running a native effect.
    await lighthouseRequest(source, alternate, agentId, 'finish',
      { ...authorityView, epoch: afterPartition.epoch, revision: afterPartition.revision, id });
    clockOffset = 20000;
    const claims = await Promise.allSettled([first, second].map(({ endpoint }) =>
      lighthouseRequest(standby, { endpoint, pin: first.pin, authority: first.authority }, agentId, 'claim',
        { epoch: afterPartition.epoch, revision: afterPartition.revision })));
    assert.equal(claims.filter(({ status }) => status === 'fulfilled').length, 1);
    await recover(standby, { ...alternate, agentId });
    assert.equal(standby.requireCheckpoint(standby.loadPassport()).missionId, source.requireCheckpoint(source.loadPassport()).missionId);
    await assert.rejects(pulseRecovery(source), { code: 'FENCED' });
    const settled = await lighthouseRequest(standby, alternate, agentId, 'observe', authorityView);
    assert.equal(settled.holder, standby.publicKeyB64);
    assert.equal(settled.epoch, view.epoch + 1);
    await assert.rejects(lighthouseRequest(source, { ...alternate, authority: '0'.repeat(64) },
      agentId, 'observe', authorityView), { code: 'TRUST' });
    return { platform: process.platform, node: process.version, etcdReplicas: 3, gateways: 2,
      gatewayAndReplicaLoss: true, partitionPaused: true, resumedWithQuorum: true,
      oneConcurrentClaim: true, uncertainEffectPaused: true, mismatchedStoreRejected: true, staleHolder: 'FENCED', agentId, epoch: settled.epoch };
  } catch (error) {
    throw new Error([error.stack, ...errors.values()].join('\n'), { cause: error });
  } finally {
    await Promise.allSettled(gateways.map(closeServer));
    await Promise.allSettled(members.map((member) => member.stop?.()));
    await Promise.allSettled(members.map((member) => member.proxy.close()));
    assert.equal(path.dirname(root), base);
    assert.match(path.basename(root), /^superagent-quorum-/);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  }
}

const { values } = parseArgs({ options: { etcd: { type: 'string' }, out: { type: 'string' } } });
if (!values.etcd) throw new Error('Pass --etcd with the path to a verified local etcd v3.6 binary.');
const result = await rehearseQuorum(path.resolve(values.etcd));
const json = JSON.stringify(result, null, 2) + '\n';
if (values.out) fs.writeFileSync(values.out, json, { flag: 'wx' });
process.stdout.write(json);
