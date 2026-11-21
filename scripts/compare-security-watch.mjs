import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { evaluateLogs } from '../suitcases/log-watch/detect.mjs';
import { verifySignedRecord } from '../src/bridge-crypto.js';
import { validAlertHistory } from '../src/log-monitor.js';
import { publicKeyFromWire } from '../src/station.js';

const [mode, directory] = process.argv.slice(2);
assert.ok(directory && ['baseline', 'compare'].includes(mode),
  'usage: node scripts/compare-security-watch.mjs <baseline|compare> <evidence-directory>');
const pathFor = (name) => path.join(directory, name);
const json = (name) => JSON.parse(fs.readFileSync(pathFor(name), 'utf8'));
const policy = JSON.parse(fs.readFileSync(new URL('../suitcases/log-watch/policy.json', import.meta.url), 'utf8'));
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function remoteReport() {
  const bytes = ['security.1.jsonl', 'security.jsonl'].map((name) => fs.readFileSync(pathFor(name)));
  const started = performance.now();
  const remote = evaluateLogs(bytes.map((file) => file.toString('utf8')), policy);
  return {
    reportedAt: new Date().toISOString(),
    evaluationMilliseconds: Math.round((performance.now() - started) * 1000) / 1000,
    logBytes: bytes.reduce((sum, file) => sum + file.length, 0),
    logSha256: bytes.map(hash),
    ...remote,
  };
}

function perRecordReport() {
  const unique = new Map();
  for (const name of ['security.1.jsonl', 'security.jsonl']) {
    for (const line of fs.readFileSync(pathFor(name), 'utf8').split('\n')) {
      for (const alert of evaluateLogs([line], policy).alerts) unique.set(alert.id, alert);
    }
  }
  return [...unique.values()];
}

function reportScore(expectedIds, alerts) {
  const expected = new Set(expectedIds);
  const observed = new Set(alerts.map((entry) => entry.id));
  assert.equal(observed.size, alerts.length, 'duplicate alert');
  return {
    expected: expected.size,
    detected: [...observed].filter((id) => expected.has(id)).length,
    falseAlerts: [...observed].filter((id) => !expected.has(id)).length,
  };
}

function compare() {
  const planBytes = fs.readFileSync(pathFor('incident-plan.json'));
  const plan = JSON.parse(planBytes);
  const network = json('network.json');
  const visa = json('visa.json');
  const ledger = json('log-alerts.json');
  const report = verifySignedRecord(ledger, publicKeyFromWire(visa.payload.receiverPublicKey, 'ed25519'));
  const started = Date.parse(network.detachedAt);
  const ended = Date.parse(network.reattachedAt);
  const remote = json('remote-report.json');
  const remoteAt = Date.parse(remote.reportedAt);
  const earliestRemote = Date.parse(network.guestLogReadAt);
  const latestRemote = Date.parse(network.guestClockAfterReport);
  assert.ok(started < ended && ended <= remoteAt);
  assert.ok(earliestRemote <= latestRemote);
  assert.ok(Number.isInteger(network.failedPulls) && network.failedPulls > 0);
  assert.equal(hash(planBytes), network.fixtureSha256);
  assert.equal(report.agentId, visa.payload.agentId);
  assert.equal(report.type, 'log-alerts');
  assert.ok(validAlertHistory(report.alerts));
  const live = fs.readFileSync(pathFor('monitor.txt'), 'utf8').split(/\r?\n/);
  const emitted = live.filter((line) => line.startsWith('alert: ')).map((line) => JSON.parse(line.slice(7)));
  assert.deepEqual(emitted, report.alerts, 'emitted alerts must match the signed ledger');
  const stat = (prefix) => Number(live.find((line) => line.startsWith(prefix))?.slice(prefix.length));
  const rerun = fs.readFileSync(pathFor('repeat.txt'), 'utf8');
  assert.match(rerun, /^newlyReported: 0\r?$/m);
  assert.equal(stat('invalidLines: '), plan.expectedInvalidLines);
  assert.equal(stat('modelCalls: '), 0);
  const remoteCheck = remoteReport();
  assert.deepEqual(remoteCheck.logSha256, remote.logSha256);
  assert.deepEqual(remoteCheck.alerts, remote.alerts);
  assert.equal(remoteCheck.logBytes, remote.logBytes);
  assert.equal(remoteCheck.invalidLines, remote.invalidLines);
  assert.equal(remoteCheck.invalidLines, plan.expectedInvalidLines);
  const localDelay = report.alerts.map((alert) => Date.parse(alert.reportedAt) - Date.parse(alert.eventAt));
  const portDown = json('guest-link.json');
  assert.ok(Date.parse(portDown.end) <= earliestRemote);
  const duringOutage = report.alerts.filter(({ reportedAt }) =>
    Date.parse(portDown.start) <= Date.parse(reportedAt) && Date.parse(reportedAt) <= Date.parse(portDown.end),
  ).length;
  const measurements = {
    fixtureSha256: hash(planBytes),
    agentId: report.agentId,
    remoteAttemptsDuringOutage: network.failedPulls,
    local: {
      ...reportScore(plan.expectedAlerts, report.alerts),
      alertsBeforeReconnect: duringOutage,
      delayMilliseconds: localDelay,
      reportBytesAfterReconnect: fs.statSync(pathFor('log-alerts.json')).size,
      scans: stat('scans: '),
      cpuMilliseconds: stat('cpuMilliseconds: '),
      modelCalls: 0,
    },
    remotePull: {
      ...reportScore(plan.expectedAlerts, remote.alerts),
      alertsBeforeReconnect: 0,
      delayBoundsMilliseconds: remote.alerts.map(({ eventAt }) => ({
        earliest: earliestRemote - Date.parse(eventAt),
        latest: latestRemote - Date.parse(eventAt),
      })),
      logBytesAfterReconnect: remote.logBytes,
      evaluationMilliseconds: remote.evaluationMilliseconds,
      modelCalls: 0,
    },
    perRecordRules: reportScore(plan.expectedAlerts, perRecordReport()),
  };
  assert.equal(duringOutage, plan.expectedAlerts.length);
  assert.ok(localDelay.every((delay) => delay >= 0));
  for (const run of [measurements.local, measurements.remotePull]) {
    assert.equal(run.falseAlerts, 0);
    assert.equal(run.detected, plan.expectedAlerts.length);
  }
  return measurements;
}

process.stdout.write(JSON.stringify(mode === 'baseline' ? remoteReport() : compare(), null, 2) + '\n');
