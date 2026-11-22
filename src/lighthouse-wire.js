import { keyFingerprint, verifySignedRecord } from './bridge-crypto.js';
import { alternateLighthouses, endpointUrl, FINGERPRINT } from './recovery-policy.js';
import { publicKeyFromWire, StationError } from './station.js';
import { countTraffic } from './platform/traffic.js';

export const MAX_LIGHTHOUSE_MESSAGE = 5 * 1024 * 1024;
export const authorityView = Object.freeze({ view: 'authority' });

export async function readMessage(chunks, track = false) {
  const parts = [];
  let length = 0;
  for await (const chunk of chunks) {
    length += chunk.length;
    if (length > MAX_LIGHTHOUSE_MESSAGE) throw new StationError('LIGHTHOUSE', 'Lighthouse message exceeds its size limit');
    parts.push(Buffer.from(chunk));
  }
  if (track) countTraffic('lighthouse', 'received', length);
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new StationError('LIGHTHOUSE', 'invalid Lighthouse JSON message');
  }
}

async function post(endpoint, path, body) {
  const text = JSON.stringify(body);
  countTraffic('lighthouse', 'sent', Buffer.byteLength(text));
  let response;
  try {
    response = await fetch(new URL(path, endpoint), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json' },
      body: text,
    });
  } catch {
    throw new StationError('LIGHTHOUSE_OFFLINE', 'the Lighthouse is unavailable, so work is paused');
  }
  if (!response.ok || !response.body) {
    throw new StationError('LIGHTHOUSE_OFFLINE', 'the Lighthouse did not accept the connection');
  }
  try {
    return await readMessage(response.body, true);
  } catch (error) {
    if (error instanceof StationError) throw error;
    throw new StationError('LIGHTHOUSE_OFFLINE', 'the Lighthouse response was interrupted');
  }
}

async function requestAt(station, url, pin, authority, agentId, op, data) {
  const challenge = await post(url, '/v1/challenge', {});
  const key = publicKeyFromWire(challenge?.payload?.server, 'ed25519');
  if (keyFingerprint(key) !== pin) throw new StationError('TRUST', 'Lighthouse fingerprint mismatch');
  const offer = verifySignedRecord(challenge, key);
  if (offer.type !== 'challenge' || !FINGERPRINT.test(offer.nonce ?? '')) {
    throw new StationError('LIGHTHOUSE', 'invalid Lighthouse challenge');
  }
  if (authority && offer.authority !== authority) throw new StationError('TRUST', 'the Lighthouse is connected to a different authority store');
  const signed = station.sign({
    type: 'lighthouse-request', nonce: offer.nonce, pin, caller: station.publicKeyB64, agentId, op, data,
  });
  const envelope = await post(url, '/v1/request', signed);
  const reply = verifySignedRecord(envelope, key);
  if (reply.type !== 'lighthouse-reply' || reply.nonce !== offer.nonce) {
    throw new StationError('LIGHTHOUSE', 'Lighthouse reply does not match its challenge');
  }
  if (reply.error) throw new StationError(reply.error.code, reply.error.message);
  return reply.result;
}

export async function lighthouseRequest(station, { endpoint, pin, alternates, authority }, agentId, op, data = {}) {
  const url = endpointUrl(endpoint);
  if (!FINGERPRINT.test(pin ?? '')) throw new StationError('CONFIG', 'provide the verified Lighthouse fingerprint');
  let unavailable;
  const alternatives = alternateLighthouses(alternates, url);
  if ((authority !== undefined || alternatives.length) && !FINGERPRINT.test(authority ?? '')) {
    throw new StationError('CONFIG', 'pin the shared authority store when using Lighthouse alternatives');
  }
  for (const address of [url, ...alternatives]) {
    try { return await requestAt(station, address, pin, authority, agentId, op, data); } catch (error) {
      if (error.code !== 'LIGHTHOUSE_OFFLINE') throw error;
      unavailable = error;
    }
  }
  throw unavailable;
}
