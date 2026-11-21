import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { canonical, StationError, writeAtomic } from './station.js';

const LOG_NAMES = ['security.1.jsonl', 'security.jsonl'];
const MAX_ALERTS = 512;
const MAX_LOG_BYTES = 256 * 1024;
const ALERT_SEVERITY = Object.freeze({
  'auth-burst': 'warning',
  'access-after-burst': 'high',
  'unapproved-privilege': 'high',
  'unexpected-integrity': 'warning',
});
const EVENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const STATION_ID = /^[0-9a-f]{16}$/;

function validTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}

export function validAlertHistory(alerts) {
  if (!Array.isArray(alerts) || alerts.length > MAX_ALERTS) return false;
  const ids = new Set();
  for (const alert of alerts) {
    if (!alert || Object.keys(alert).length !== 7 || !Object.hasOwn(ALERT_SEVERITY, alert.rule) ||
        alert.severity !== ALERT_SEVERITY[alert.rule] || typeof alert.eventId !== 'string' ||
        !EVENT_ID.test(alert.eventId) || alert.id !== `${alert.rule}:${alert.eventId}` ||
        !validTime(alert.eventAt) || !validTime(alert.reportedAt) || typeof alert.stationId !== 'string' ||
        !STATION_ID.test(alert.stationId) || ids.has(alert.id)) return false;
    ids.add(alert.id);
  }
  return true;
}

export function extendsAlertHistory(current, previous) {
  return current.length >= previous.length && canonical(current.slice(0, previous.length)) === canonical(previous);
}

function readCompleteLines(file, expected) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.dev !== expected.dev || stat.ino !== expected.ino) {
      throw new StationError('OUT_OF_SCOPE', 'log file changed before it could be opened');
    }
    if (stat.size > MAX_LOG_BYTES) throw new StationError('LOG_WATCH', 'rotate the approved log file below 256 KiB');
    const bytes = Buffer.allocUnsafe(stat.size);
    let read = 0;
    while (read < bytes.length) {
      const count = fs.readSync(fd, bytes, read, bytes.length - read, read);
      if (count === 0) break;
      read += count;
    }
    const end = bytes.subarray(0, read).lastIndexOf(10) + 1;
    return bytes.toString('utf8', 0, end);
  } finally {
    fs.closeSync(fd);
  }
}

export function readLogSnapshot(folder, verify) {
  return LOG_NAMES.map((name) => {
    const expected = path.join(folder, name);
    try {
      const stat = fs.lstatSync(expected);
      const file = verify(name);
      if (!stat.isFile() || expected !== file) throw new StationError('OUT_OF_SCOPE', 'log file must remain in the approved folder');
      return readCompleteLines(file, stat);
    } catch (error) {
      if (error.code === 'ENOENT') return '';
      throw error;
    }
  });
}

export function readAlertLedger(station, passport) {
  const carried = station.requireCheckpoint(passport).alerts ?? [];
  if (!validAlertHistory(carried)) throw new StationError('CHECKPOINT', 'the carried alert history is invalid');
  if (!station.has('log-alerts.json')) return carried;
  const record = station.readEnvelope('log-alerts.json', 'LOG_WATCH', 'security alert ledger');
  if (!station.verifies(record) || record.payload.type !== 'log-alerts' ||
      record.payload.agentId !== passport.agentId || !validAlertHistory(record.payload.alerts)) {
    throw new StationError('LOG_WATCH', 'the security alert ledger is invalid');
  }
  const local = record.payload.alerts;
  if (extendsAlertHistory(carried, local)) return carried;
  if (extendsAlertHistory(local, carried)) return local;
  throw new StationError('LOG_WATCH', 'the local and carried security alert histories conflict');
}

export async function watchLogs({ station, passport, read, evaluate, seconds, pollMs, notify = () => {} }) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600 ||
      !Number.isInteger(pollMs) || pollMs < 50 || pollMs > 5000) {
    throw new StationError('CONFIG', 'choose 1 to 600 seconds and a polling interval from 50 to 5000 milliseconds');
  }
  const alerts = readAlertLedger(station, passport);
  const known = new Set(alerts.map(({ id }) => id));
  const start = performance.now();
  const cpu = process.cpuUsage();
  let previous;
  let scans = 0;
  let localBytes = 0;
  let newlyReported = 0;
  let invalidLines = 0;
  do {
    const snapshot = await read();
    scans += 1;
    localBytes += snapshot.reduce((sum, text) => sum + Buffer.byteLength(text, 'utf8'), 0);
    if (!previous || snapshot.some((value, index) => value !== previous[index])) {
      const evaluation = evaluate(snapshot);
      invalidLines = evaluation.invalidLines;
      for (const alert of evaluation.alerts) {
        if (known.has(alert.id)) continue;
        if (alerts.length >= MAX_ALERTS) throw new StationError('LOG_WATCH', 'the local alert ledger reached its limit');
        const report = { ...alert, reportedAt: new Date().toISOString(), stationId: station.stationId };
        alerts.push(report);
        known.add(alert.id);
        newlyReported += 1;
        const record = station.sign({ type: 'log-alerts', agentId: passport.agentId, alerts });
        writeAtomic(station.file('log-alerts.json'), JSON.stringify(record, null, 2), 0o600);
        notify(report);
      }
      previous = snapshot;
    }
    const remaining = seconds * 1000 - (performance.now() - start);
    if (remaining <= 0) break;
    await delay(Math.min(pollMs, remaining));
  } while (performance.now() - start < seconds * 1000);
  const delta = process.cpuUsage(cpu);
  return {
    scans,
    localBytes,
    newlyReported,
    totalAlerts: alerts.length,
    invalidLines,
    cpuMilliseconds: Math.round((delta.user + delta.system) / 100) / 10,
    modelCalls: 0,
  };
}
