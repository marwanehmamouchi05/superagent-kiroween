import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inspectConfiguration } from '../suitcases/guard-audit/audit.mjs';

const policyUrl = new URL('../suitcases/guard-audit/policy.json', import.meta.url);
const auditUrl = new URL('../suitcases/guard-audit/audit.mjs', import.meta.url);
const policy = JSON.parse(fs.readFileSync(policyUrl, 'utf8'));

test('policy asset has the exact schema', () => {
  assert.deepEqual(policy, { version: 1, required: { backup: 'enabled' } });
});

test('matching configuration is clear, with comments, blanks, and spacing ignored', () => {
  const text = '# synthetic settings\n\n  mode = fixture  \n\tbackup =  enabled \n';
  assert.deepEqual(inspectConfiguration(text, policy), { status: 'clear', findings: [] });
});

test('drift is reported without embedding values', () => {
  const result = inspectConfiguration('backup=disabled-secret-value\n', policy);
  assert.equal(result.status, 'alert');
  assert.deepEqual(result.findings, ['required setting differs: backup']);
  assert.ok(!JSON.stringify(result).includes('disabled-secret-value'));
  assert.ok(!JSON.stringify(result).includes('enabled'));
});

test('missing required setting is reported', () => {
  assert.deepEqual(inspectConfiguration('mode=fixture\n', policy), {
    status: 'alert',
    findings: ['required setting missing: backup'],
  });
  assert.deepEqual(inspectConfiguration('', policy).findings, ['required setting missing: backup']);
});

test('duplicate settings are flagged, and conflicting duplicates also drift', () => {
  assert.deepEqual(inspectConfiguration('backup=enabled\nbackup=enabled\n', policy).findings, [
    'duplicate setting: backup',
  ]);
  assert.deepEqual(inspectConfiguration('backup=enabled\nbackup=off\n', policy).findings, [
    'duplicate setting: backup',
    'required setting differs: backup',
  ]);
});

test('malformed lines are flagged by line number and never register a setting', () => {
  const text = 'backup=enabled\nno equals sign\n=novalue\nBad Key=1\nmode=a\u0001b\n# comment\nok.key=1\n';
  assert.deepEqual(inspectConfiguration(text, policy), {
    status: 'alert',
    findings: ['malformed line 2', 'malformed line 3', 'malformed line 4', 'malformed line 5'],
  });
  // A malformed line cannot satisfy a required key.
  assert.deepEqual(inspectConfiguration('backup enabled\n', policy).findings, [
    'malformed line 1',
    'required setting missing: backup',
  ]);
});

test('findings are stably ordered: malformed, duplicates, then required', () => {
  const multi = { version: 1, required: { zeta: 'on', alpha: 'on' } };
  const text = 'zeta=off\nbad line\nmid=1\nmid=2\n';
  assert.deepEqual(inspectConfiguration(text, multi).findings, [
    'malformed line 2',
    'duplicate setting: mid',
    'required setting missing: alpha',
    'required setting differs: zeta',
  ]);
});

test('CRLF and LF give identical results', () => {
  const lf = 'backup=disabled\nmode=1\nmode=2\nbroken\n';
  const crlf = lf.replace(/\n/g, '\r\n');
  assert.deepEqual(inspectConfiguration(crlf, policy), inspectConfiguration(lf, policy));
  assert.deepEqual(inspectConfiguration('backup=enabled\r\nmode=1\r\n', policy), {
    status: 'clear',
    findings: [],
  });
});

test('file content is treated as data only', () => {
  const text = 'backup=enabled\nimport fs from "node:fs"\nrm -rf /\n__proto__=1\nconstructor=x\n';
  const result = inspectConfiguration(text, policy);
  assert.equal(result.status, 'alert');
  assert.deepEqual(result.findings, ['malformed line 2', 'malformed line 3', 'malformed line 4']);
  assert.equal(({}).polluted, undefined);
});

test('invalid arguments fail clearly', () => {
  assert.throws(() => inspectConfiguration(undefined, policy), TypeError);
  assert.throws(() => inspectConfiguration(Buffer.from('backup=enabled'), policy), TypeError);
  assert.throws(() => inspectConfiguration('x'.repeat(65537), policy), RangeError);
  assert.throws(() => inspectConfiguration('\n'.repeat(2000), policy), RangeError);

  assert.throws(() => inspectConfiguration('', null), TypeError);
  assert.throws(() => inspectConfiguration('', []), TypeError);
  assert.throws(() => inspectConfiguration('', { version: 1 }), TypeError);
  assert.throws(() => inspectConfiguration('', { ...policy, extra: true }), TypeError);
  assert.throws(() => inspectConfiguration('', { version: 2, required: policy.required }), RangeError);
  assert.throws(() => inspectConfiguration('', { version: 1, required: {} }), RangeError);
  assert.throws(() => inspectConfiguration('', { version: 1, required: [] }), TypeError);
  assert.throws(() => inspectConfiguration('', { version: 1, required: { backup: 1 } }), TypeError);
  assert.throws(() => inspectConfiguration('', { version: 1, required: { Backup: 'enabled' } }), TypeError);
});

test('audit module stays portable: no imports or ambient authority', () => {
  const source = fs.readFileSync(auditUrl, 'utf8');
  assert.ok(!/\b(import|require|process|eval|fetch|globalThis|Function|Buffer)\b/.test(source));
  assert.ok(!source.includes('node:'));
});
