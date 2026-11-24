// scripts/lib/node-test-summary.mjs
const NAMES = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
const MAX_BYTES = 4 * 1024 * 1024;
// Any line that claims to be a summary line. Strict validation happens per position below.
const SUMMARY_LINE = /^ℹ (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)(?: |$)/;

export function parseNodeTestSummary(log) {
  if (typeof log !== 'string') throw new TypeError('log must be a string');
  // The length check comes first so the encoder never runs on huge input (UTF-8 bytes >= UTF-16 units).
  if (log.length > MAX_BYTES || new TextEncoder().encode(log).length > MAX_BYTES) {
    throw new RangeError('log exceeds 4 MiB');
  }
  const lines = log.split(/\r?\n/);
  const hits = [];
  lines.forEach((line, i) => { if (SUMMARY_LINE.test(line)) hits.push(i); });
  if (hits.length !== 8) {
    throw new Error(`expected one summary block of 8 lines, found ${hits.length} summary lines`);
  }
  const start = hits[0];
  if (hits[7] !== start + 7) throw new Error('summary block is not contiguous');

  const result = {};
  NAMES.forEach((name, k) => {
    const m = new RegExp(`^ℹ ${name} (0|[1-9]\\d*)$`).exec(lines[start + k]);
    if (!m) throw new Error(`malformed or out-of-order counter: expected ${name}`);
    const n = Number(m[1]);
    if (!Number.isSafeInteger(n)) throw new RangeError(`counter ${name} is not a safe integer`);
    result[name] = n;
  });
  if (!/^ℹ duration_ms (0|[1-9]\d*)(\.\d+)?$/.test(lines[start + 7])) {
    throw new Error('malformed or incomplete duration_ms');
  }
  const { tests, pass, fail, cancelled, skipped, todo } = result;
  if (pass + fail + cancelled + skipped + todo !== tests) {
    throw new Error('counters are inconsistent: pass+fail+cancelled+skipped+todo !== tests');
  }
  return result;
}
