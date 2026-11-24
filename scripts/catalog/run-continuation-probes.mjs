import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { parseArgs } from 'node:util';

const groups = {
  symbolic: ['remaining-symbolic.mjs', 'symbolicFollowups'],
  search: ['remaining-search.mjs', 'searchFollowups'],
  evidence: ['remaining-evidence.mjs', 'evidenceFollowups'],
  cognition: ['remaining-cognition.mjs', 'cognitionFollowups'],
  platform: ['remaining-platform.mjs', 'platformFollowups'],
  'platform-tail': ['remaining-platform.mjs', 'platformTailFollowups'],
};
const { values } = parseArgs({ options: { group: { type: 'string', multiple: true }, out: { type: 'string' } } });
const requested = values.group ?? Object.keys(groups);
assert.ok(values.out && requested.length && new Set(requested).size === requested.length &&
  requested.every((group) => Object.hasOwn(groups, group)), 'Choose valid unique probe groups and a fresh output file.');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const result = { type: 'catalog-continuation-probes', node: process.version, platform: process.platform, groups: [] };
const ids = new Set();
for (const key of requested) {
  const [filename, name] = groups[key];
  const module = new URL(filename, import.meta.url);
  const start = performance.now();
  const rows = await (await import(module))[name]();
  assert.ok(Array.isArray(rows) && rows.length);
  for (const row of rows) {
    assert.ok(/^\d{2}-\d{2}$/.test(row.id) && !ids.has(row.id), 'Duplicate or invalid catalog ID ' + row.id);
    ids.add(row.id);
  }
  result.groups.push({ key, filename, sourceSha256: hash(fs.readFileSync(module)),
    elapsedMicros: Math.round((performance.now() - start) * 1000), rows });
}
fs.writeFileSync(values.out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ platform: result.platform, groups: result.groups.map(({ key, rows }) => [key, rows.length]), unique: ids.size }));
