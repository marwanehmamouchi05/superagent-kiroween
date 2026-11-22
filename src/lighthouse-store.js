import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { endpointUrl, FINGERPRINT } from './recovery-policy.js';
import { StationError, writeAtomic } from './station.js';

const LIMIT_BYTES = 12 * 1024 * 1024;
const encode = (value) => Buffer.from(value).toString('base64');

export function diskAuthority(identity) {
  const queues = new Map();
  return {
    async transaction(agentId, apply) {
      const previous = queues.get(agentId);
      let release;
      const current = new Promise((resolve) => { release = resolve; });
      queues.set(agentId, current);
      await previous;
      try {
        return await apply({
          read: (name) => identity.has(name) ? identity.readEnvelope(name, 'RECOVERY', 'Lighthouse record') : null,
          write: (name, record) => writeAtomic(identity.file(name), JSON.stringify(record), 0o600),
        });
      } finally {
        release();
        if (queues.get(agentId) === current) queues.delete(agentId);
      }
    },
  };
}

function gatewayClient(endpoints, clusterId, tls) {
  const options = {};
  if (tls?.ca) options.ca = fs.readFileSync(tls.ca);
  if (tls?.cert && tls?.key) {
    options.cert = fs.readFileSync(tls.cert);
    options.key = fs.readFileSync(tls.key);
  }
  const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 8 });
  const httpsAgent = new https.Agent({ ...options, keepAlive: true, maxSockets: 8 });
  let active = 0;
  function send(endpoint, route, text) {
    const client = endpoint.startsWith('https:') ? https : http;
    return new Promise((resolve, reject) => {
      const req = client.request(new URL(route, endpoint), {
        method: 'POST', signal: AbortSignal.timeout(1200),
        agent: client === https ? httpsAgent : httpAgent,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) },
      }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error('quorum endpoint rejected the request'));
          return;
        }
        const parts = [];
        let bytes = 0;
        res.on('data', (part) => {
          bytes += part.length;
          if (bytes > LIMIT_BYTES) res.destroy(new Error('quorum reply too large'));
          else parts.push(part);
        });
        res.on('error', reject);
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch (error) { reject(error); }
        });
      });
      req.on('error', reject);
      req.end(text);
    });
  }
  return async (route, payload) => {
    const text = JSON.stringify(payload);
    if (Buffer.byteLength(text) > LIMIT_BYTES) throw new StationError('LIGHTHOUSE_LIMIT', 'the authority record is too large');
    for (let offset = 0; offset < endpoints.length; offset++) {
      const index = (active + offset) % endpoints.length;
      let result;
      try { result = await send(endpoints[index], route, text); } catch { continue; }
      if (result.header?.cluster_id !== clusterId) throw new StationError('TRUST', 'the quorum cluster identity changed');
      active = index;
      return result;
    }
    throw new StationError('LIGHTHOUSE_OFFLINE', 'the Lighthouse cannot establish quorum authority. Work is paused.');
  };
}

export function quorumAuthority({ endpoints, namespace, clusterId, tls } = {}, pin) {
  if (!Array.isArray(endpoints) || endpoints.length < 1 || endpoints.length > 3 ||
      typeof namespace !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(namespace) ||
      typeof clusterId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(clusterId) || !FINGERPRINT.test(pin ?? '') ||
      Boolean(tls?.cert) !== Boolean(tls?.key)) {
    throw new StationError('CONFIG', 'configure up to three trusted etcd endpoints, cluster ID, and namespace');
  }
  const urls = endpoints.map((url) => endpointUrl(url, 'etcd'));
  if (new Set(urls).size !== urls.length) throw new StationError('CONFIG', 'use distinct quorum endpoints');
  const request = gatewayClient(urls, clusterId, tls);
  const keyFor = (name) => encode('/' + namespace + '/' + pin + '/' + name);
  return {
    async transaction(agentId, apply) {
      // The transport can retry an identical CAS after a lost reply. Only a
      // successful compare in the current quorum commits a new decision.
      for (let attempt = 0; attempt < 6; attempt++) {
        const reads = new Map();
        const writes = new Map();
        const result = await apply({
          async read(name) {
            const key = keyFor(name);
            if (!reads.has(key)) {
              const { kvs } = await request('/v3/kv/range', { key, serializable: false });
              const value = kvs?.[0];
              reads.set(key, { revision: value?.mod_revision ?? '0',
                record: value ? JSON.parse(Buffer.from(value.value, 'base64').toString('utf8')) : null });
            }
            return reads.get(key).record;
          },
          write(name, record) {
            const key = keyFor(name);
            if (!reads.has(key)) throw new StationError('LIGHTHOUSE', 'read the current record before updating authority');
            writes.set(key, encode(JSON.stringify(record)));
          },
        });
        if (!writes.size && reads.size <= 1) return result;
        const compare = [...reads].map(([key, { revision }]) =>
          ({ key, target: 'MOD', result: 'EQUAL', mod_revision: revision }));
        const success = [...writes].map(([key, value]) => ({ request_put: { key, value } }));
        const txn = await request('/v3/kv/txn', { compare, success, failure: [] });
        if (txn.succeeded === true) return result;
      }
      throw new StationError('STALE', 'the quorum ledger changed during the request. Refresh the saved run.');
    },
  };
}
