#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { installModel } from '../src/model-package.js';

const { values } = parseArgs({ options: { file: { type: 'string' }, digest: { type: 'string' }, out: { type: 'string' } } });
if (!values.file || !/^[a-f0-9]{64}$/.test(values.digest ?? '') || !values.out) throw new Error('Provide the approved GGUF, SHA-256 and a new evidence file.');
const source = fs.realpathSync(values.file);
const bytes = fs.statSync(source).size;
const base = fs.realpathSync(os.tmpdir());
const directory = fs.realpathSync(fs.mkdtempSync(path.join(base, 'superagent-model-cache-')));
try {
  const trials = [];
  for (const name of ['cold-import', 'warm-verified-reuse']) {
    const started = performance.now();
    const cpu = process.cpuUsage();
    const result = await installModel({ source, directory, bytes, digest: values.digest });
    const used = process.cpuUsage(cpu);
    trials.push({ name, status: result.status, bytesCopied: name === 'cold-import' ? bytes : 0,
      modelBytes: bytes, wallMs: Math.round(performance.now() - started), cpuMicros: used.user + used.system });
  }
  const report = { platform: process.platform, node: process.version, measurement: 'local-approved-model-import',
    modelDigest: values.digest, modelCalls: 0, paidInputTokens: 0, paidOutputTokens: 0, trials };
  fs.writeFileSync(values.out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (path.dirname(fs.realpathSync(directory)) === base && /^superagent-model-cache-[^\\/]+$/.test(path.basename(directory))) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  }
}
