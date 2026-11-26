// Resilient Bridge routes: synthetic Stations on owned loopback listeners only.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import { after, describe, test } from 'node:test';
import { keyFingerprint, sealCapsule } from '../src/bridge-crypto.js';
import {
  checkBridgeRoutes, connectBridge, createBridgeInboxServer, exchangeOperator, isBridgeTransportFailure,
} from '../src/bridge-inbox-wire.js';
import { alternateBridgeOrigins } from '../src/bridge-routes.js';
import { recordDigest } from '../src/custody.js';
import { canonical, StationError } from '../src/station.js';

const servers = [];
const silentSockets = new Set();
after(() => {
  for (const socket of silentSockets) socket.destroy();
  for (const server of servers) {
    server.closeAllConnections?.();
    server.close();
  }
});

function makeStation() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    key: publicKey,
    pin: keyFingerprint(publicKey),
    publicKeyB64: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    sign: (payload) => ({ payload, signature: crypto.sign(null, Buffer.from(canonical(payload)), privateKey).toString('base64') }),
  };
}

function makeCapsule(direction = 'visit') {
  const receiver = crypto.generateKeyPairSync('x25519');
  const sender = crypto.generateKeyPairSync('ed25519');
  return sealCapsule({ synthetic: direction, id: crypto.randomUUID() }, receiver.publicKey, sender.privateKey);
}

// Idempotent synthetic receiver shared by every listener of one Station.
function makeInbox() {
  const recorded = new Map();
  const calls = [];
  return {
    recorded,
    calls,
    receive({ direction, capsule }) {
      const transferId = recordDigest(capsule);
      calls.push({ direction, transferId });
      if (!recorded.has(transferId)) {
        recorded.set(transferId, { agentId: 'agent-1', arrivalStatus: direction === 'work' ? 'queued' : 'recorded', offset: 0 });
      }
      return recorded.get(transferId);
    },
  };
}

// Serve one Station on a loopback listener. `legacy` omits the advertised key.
// `dropWhen(payload)` closes the socket after the signed reply is produced, so
// the receiver has acted but the sender never sees the response.
async function listen(station, { receive, operator, legacy = false, advertise = false, dropWhen } = {}) {
  const log = [];
  let current;
  const sign = (payload) => {
    const signed = station.sign(payload);
    if (dropWhen?.(payload)) current.socket.destroy();
    return signed;
  };
  const server = createBridgeInboxServer(legacy
    ? { sign, receive: receive ?? (() => { throw new StationError('TRANSFER', 'unused'); }), ...(advertise ? { publicKey: station.publicKeyB64 } : {}) }
    : { stations: new Map([[station.pin, {
      publicKey: station.publicKeyB64, sign,
      receive: receive ?? (() => { throw new StationError('TRANSFER', 'unused'); }),
      ...(operator ? { operator } : {}),
    }]]) });
  server.on('request', (req, res) => { log.push(req.url); current = res; });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  servers.push(server);
  return { origin: `http://127.0.0.1:${server.address().port}/`, log };
}

async function deadOrigin() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}/`;
}

// Accepts TCP connections and never answers, like a blackholed route.
async function silentOrigin() {
  const accepted = [];
  const server = net.createServer((socket) => {
    accepted.push(socket.remotePort);
    silentSockets.add(socket);
    socket.on('close', () => silentSockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  servers.push(server);
  return { origin: `http://127.0.0.1:${server.address().port}/`, accepted };
}

const isCapsulePost = (payload) => payload.type === 'bridge-receipt' || payload.type === 'bridge-resolution';

describe('alternateBridgeOrigins', () => {
  const primary = 'https://primary.example/';

  test('normalizes valid origins and keeps configured order', () => {
    assert.deepEqual(alternateBridgeOrigins(undefined, primary), []);
    assert.deepEqual(alternateBridgeOrigins([], primary), []);
    assert.deepEqual(
      alternateBridgeOrigins(['https://LAN.example', 'http://127.0.0.1:9000', 'http://[::1]:9001/'], primary),
      ['https://lan.example/', 'http://127.0.0.1:9000/', 'http://[::1]:9001/'],
    );
  });

  test('rejects invalid, duplicate and excess origins', () => {
    const bad = [
      'https://a.example/', ['https://a.example', 'https://a.example/'], ['https://PRIMARY.example'],
      ['http://192.168.1.20:23119'], ['https://a.example/path'], ['https://a.example/?q=1'],
      ['https://user:pw@a.example/'], ['https://a.example/#x'], ['not a url'], [42], null,
      ['https://a.example', 'https://b.example', 'https://c.example', 'https://d.example'],
    ];
    for (const value of bad) {
      assert.throws(() => alternateBridgeOrigins(value, primary), { code: 'CONFIG' }, JSON.stringify(value));
    }
  });

  test('connectBridge and exchangeOperator reject invalid alternates before any request', async () => {
    const station = makeStation();
    const live = await listen(station);
    await assert.rejects(connectBridge(live.origin, station.key, ['http://10.0.0.5/']), { code: 'CONFIG' });
    await assert.rejects(exchangeOperator(live.origin, station.pin, 'status', {}, [live.origin]), { code: 'CONFIG' });
    assert.deepEqual(live.log, []);
  });
});

describe('legacy single route', () => {
  test('an old identity reply still verifies with the supplied key, with or without alternates', async () => {
    const station = makeStation();
    const inbox = makeInbox();
    const old = await listen(station, { receive: inbox.receive, legacy: true });
    const capsule = makeCapsule();

    const send = await connectBridge(old.origin, station.key);
    const receipt = await send({ direction: 'visit', capsule });
    assert.equal(receipt.transferId, recordDigest(capsule));
    assert.deepEqual(old.log, ['/v1/bridge/identity', '/v1/bridge/capsule']);

    const routed = await connectBridge(await deadOrigin(), station.key, [old.origin]);
    assert.equal((await routed({ direction: 'visit', capsule })).transferId, recordDigest(capsule));
    assert.deepEqual(old.log, ['/v1/bridge/identity', '/v1/bridge/capsule', '/v1/bridge/identity', '/v1/bridge/capsule']);
    assert.equal(inbox.recorded.size, 1);
  });

  test('a single dead route keeps the original offline error', async () => {
    const station = makeStation();
    const error = await connectBridge(await deadOrigin(), station.key).catch((e) => e);
    assert.equal(error.code, 'BRIDGE_OFFLINE');
    assert.equal(error.message, 'the Bridge is unavailable, so the transfer is paused');
    assert.ok(isBridgeTransportFailure(error));
  });

  test('a four-argument operator exchange is unchanged', async () => {
    const station = makeStation();
    const live = await listen(station, { operator: () => ({ status: 'available', value: 1 }) });
    const reply = await exchangeOperator(live.origin, station.pin, 'status', { synthetic: true });
    assert.deepEqual(reply.outcome, { status: 'available', value: 1 });
    assert.deepEqual(live.log, ['/v1/bridge/operator']);
  });

  test('multiroute operator verification requires an upgraded peer greeting', async () => {
    const station = makeStation();
    const old = await listen(station, { legacy: true });
    await assert.rejects(checkBridgeRoutes(await deadOrigin(), station.pin, [old.origin]), { code: 'TRUST' });
  });
});

describe('capsule failover', () => {
  test('a reply lost after acceptance is recovered with the same capsule digest on the backup', async () => {
    const station = makeStation();
    const inbox = makeInbox();
    const primary = await listen(station, { receive: inbox.receive, dropWhen: isCapsulePost });
    const backup = await listen(station, { receive: inbox.receive });
    const capsule = makeCapsule();
    const transferId = recordDigest(capsule);

    const send = await connectBridge(primary.origin, station.key, [backup.origin]);
    assert.deepEqual(primary.log, ['/v1/bridge/identity']);
    assert.deepEqual(backup.log, []);
    const receipt = await send({ direction: 'visit', capsule });

    assert.equal(receipt.type, 'bridge-receipt');
    assert.equal(receipt.transferId, transferId);
    assert.equal(receipt.arrivalStatus, 'recorded');
    assert.deepEqual(inbox.calls, [{ direction: 'visit', transferId }, { direction: 'visit', transferId }]);
    assert.equal(inbox.recorded.size, 1);
    assert.deepEqual(primary.log, ['/v1/bridge/identity', '/v1/bridge/capsule']);
    assert.deepEqual(backup.log, ['/v1/bridge/identity', '/v1/bridge/capsule']);

    // The next transfer stays on the backup that answered, without a new probe.
    await send({ direction: 'visit', capsule: makeCapsule() });
    assert.deepEqual(primary.log, ['/v1/bridge/identity', '/v1/bridge/capsule']);
    assert.deepEqual(backup.log, ['/v1/bridge/identity', '/v1/bridge/capsule', '/v1/bridge/capsule']);
  });

  test('a replayed capsule is the snapshot taken at send, not the mutated caller object', async () => {
    const station = makeStation();
    const inbox = makeInbox();
    const capsule = makeCapsule();
    const transferId = recordDigest(capsule);
    const original = capsule.payload.ciphertext;
    // The caller's object changes while the first attempt is in flight.
    const primary = await listen(station, {
      receive: inbox.receive,
      dropWhen: (payload) => isCapsulePost(payload) && Boolean(capsule.payload.ciphertext = 'AAAA'),
    });
    const backup = await listen(station, { receive: inbox.receive });
    const send = await connectBridge(primary.origin, station.key, [backup.origin]);

    const receipt = await send({ direction: 'visit', capsule });
    assert.notEqual(capsule.payload.ciphertext, original);
    assert.equal(receipt.transferId, transferId);
    assert.deepEqual(inbox.calls, [{ direction: 'visit', transferId }, { direction: 'visit', transferId }]);
    assert.deepEqual(backup.log, ['/v1/bridge/identity', '/v1/bridge/capsule']);
  });

  test('a silent primary that accepts connections is skipped within the route probe deadline', async () => {
    const station = makeStation();
    const inbox = makeInbox();
    const silent = await silentOrigin();
    const backup = await listen(station, { receive: inbox.receive });
    const started = performance.now();

    const [send, check] = await Promise.all([
      connectBridge(silent.origin, station.key, [backup.origin]),
      checkBridgeRoutes(silent.origin, station.pin, [backup.origin]),
    ]);
    const elapsed = performance.now() - started;

    assert.ok(elapsed >= 3500 && elapsed < 10000, `selection took ${Math.round(elapsed)} ms`);
    assert.ok(silent.accepted.length >= 1, 'the silent primary was reached');
    assert.deepEqual(check, { endpoint: backup.origin, unavailable: [silent.origin] });
    const capsule = makeCapsule();
    assert.equal((await send({ direction: 'visit', capsule })).transferId, recordDigest(capsule));
    assert.deepEqual(backup.log, ['/v1/bridge/identity', '/v1/bridge/identity', '/v1/bridge/capsule']);
    assert.equal(inbox.recorded.size, 1);
  });

  test('model and work deposits are not replayed after a lost reply', async () => {
    const station = makeStation();
    const inbox = makeInbox();
    const primary = await listen(station, { receive: inbox.receive, dropWhen: isCapsulePost });
    const backup = await listen(station, { receive: inbox.receive });
    const send = await connectBridge(primary.origin, station.key, [backup.origin]);

    const error = await send({ direction: 'model', capsule: makeCapsule('model') }).catch((e) => e);
    assert.equal(error.code, 'BRIDGE_OFFLINE');
    assert.equal(inbox.calls.length, 1);

    const work = await send({ direction: 'work', capsule: makeCapsule('work'), workId: crypto.randomUUID() }).catch((e) => e);
    assert.equal(work.code, 'BRIDGE_OFFLINE');
    assert.deepEqual(inbox.calls.map(({ direction }) => direction), ['model', 'work']);
    assert.deepEqual(backup.log, []);
  });

  test('a different Station on a backup route stops the connection', async () => {
    const station = makeStation();
    const impostor = makeStation();
    const inbox = makeInbox();
    // A single-Station impostor answers any fingerprint and signs with its own key.
    const wrong = await listen(impostor, { receive: inbox.receive, legacy: true });
    // A keyed Bridge for another Station answers with an unsigned unknown-Station error.
    const other = await listen(impostor, { receive: inbox.receive });
    const upgraded = await listen(impostor, { legacy: true, advertise: true });
    const right = await listen(station, { receive: inbox.receive });

    await assert.rejects(connectBridge(await deadOrigin(), station.key, [wrong.origin, right.origin]), { code: 'TRUST' });
    await assert.rejects(checkBridgeRoutes(await deadOrigin(), station.pin, [wrong.origin, right.origin]), { code: 'TRUST' });
    await assert.rejects(exchangeOperator(await deadOrigin(), station.pin, 'status', {}, [wrong.origin, right.origin]), { code: 'TRUST' });
    await assert.rejects(connectBridge(await deadOrigin(), station.key, [other.origin, right.origin]), { code: 'BRIDGE' });
    await assert.rejects(checkBridgeRoutes(await deadOrigin(), station.pin, [upgraded.origin, right.origin]), { code: 'TRUST' });
    assert.deepEqual(wrong.log, ['/v1/bridge/identity', '/v1/bridge/identity', '/v1/bridge/identity']);
    assert.deepEqual(upgraded.log, ['/v1/bridge/identity']);
    assert.deepEqual(right.log, []);
    assert.equal(inbox.calls.length, 0);
  });

  test('a signed rejection naming BRIDGE_OFFLINE stays terminal', async () => {
    const station = makeStation();
    const backupInbox = makeInbox();
    const primary = await listen(station, {
      receive: () => { throw new StationError('BRIDGE_OFFLINE', 'synthetic denial'); },
    });
    const backup = await listen(station, { receive: backupInbox.receive });
    const send = await connectBridge(primary.origin, station.key, [backup.origin]);

    const error = await send({ direction: 'visit', capsule: makeCapsule() }).catch((e) => e);
    assert.equal(error.code, 'BRIDGE_OFFLINE');
    assert.ok(error.signedRejection);
    assert.equal(isBridgeTransportFailure(error), false);
    assert.deepEqual(backup.log, []);
    assert.equal(backupInbox.calls.length, 0);
  });

  test('failure of every candidate route pauses the transfer', async () => {
    const station = makeStation();
    const routes = [await deadOrigin(), await deadOrigin(), await deadOrigin(), await deadOrigin()];
    const error = await connectBridge(routes[0], station.key, routes.slice(1)).catch((e) => e);
    assert.equal(error.code, 'BRIDGE_OFFLINE');
    assert.ok(isBridgeTransportFailure(error));
    await assert.rejects(checkBridgeRoutes(routes[0], station.pin, routes.slice(1)), { code: 'BRIDGE_OFFLINE' });
  });
});

describe('operator routes', () => {
  async function pair({ dropPrimary }) {
    const station = makeStation();
    const calls = { primary: [], backup: [] };
    const primary = await listen(station, {
      operator: ({ action }) => { calls.primary.push(action); return { status: 'available', from: 'primary' }; },
      dropWhen: (payload) => dropPrimary && payload.type === 'bridge-backup',
    });
    const backup = await listen(station, {
      operator: ({ action }) => { calls.backup.push(action); return { status: 'available', from: 'backup' }; },
    });
    return { station, primary, backup, calls };
  }

  test('checkBridgeRoutes reports the answering origin and prior unavailable origins', async () => {
    const { station, backup } = await pair({ dropPrimary: false });
    const dead = await deadOrigin();
    assert.deepEqual(await checkBridgeRoutes(dead, station.pin, [backup.origin]), { endpoint: backup.origin, unavailable: [dead] });
  });

  test('a lost read-only reply is answered by the verified backup', async () => {
    const { station, primary, backup, calls } = await pair({ dropPrimary: true });
    const reply = await exchangeOperator(primary.origin, station.pin, 'status', { synthetic: true }, [backup.origin]);
    assert.equal(reply.outcome.from, 'backup');
    assert.deepEqual(calls, { primary: ['status'], backup: ['status'] });
    assert.deepEqual(backup.log, ['/v1/bridge/identity', '/v1/bridge/operator']);
  });

  test('a lost mutating reply is not sent again', async () => {
    const { station, primary, backup, calls } = await pair({ dropPrimary: true });
    const error = await exchangeOperator(primary.origin, station.pin, 'negotiate', { synthetic: true }, [backup.origin])
      .catch((e) => e);
    assert.equal(error.code, 'BRIDGE_OFFLINE');
    assert.deepEqual(calls, { primary: ['negotiate'], backup: [] });
    assert.deepEqual(backup.log, []);
  });

  test('a mutating request uses a backup verified before sending', async () => {
    const { station, backup, calls } = await pair({ dropPrimary: false });
    const reply = await exchangeOperator(await deadOrigin(), station.pin, 'cancel-run', { synthetic: true }, [backup.origin]);
    assert.equal(reply.outcome.from, 'backup');
    assert.deepEqual(calls.backup, ['cancel-run']);
    assert.deepEqual(backup.log, ['/v1/bridge/identity', '/v1/bridge/operator']);
  });

  test('a signed declined outcome naming BRIDGE_OFFLINE is returned without failover', async () => {
    const station = makeStation();
    const backupCalls = [];
    const primary = await listen(station, { operator: () => { throw new StationError('BRIDGE_OFFLINE', 'synthetic'); } });
    const backup = await listen(station, { operator: ({ action }) => { backupCalls.push(action); return { status: 'available' }; } });
    const reply = await exchangeOperator(primary.origin, station.pin, 'status', {}, [backup.origin]);
    assert.deepEqual(reply.outcome, { status: 'declined', code: 'BRIDGE_OFFLINE' });
    assert.deepEqual(backupCalls, []);
    assert.deepEqual(backup.log, []);
  });
});
