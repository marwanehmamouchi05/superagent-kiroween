// Guard audit: a pure check of synthetic key=value text against a required-settings policy.
// This module has no imports and uses only language built-ins. It reads nothing but its
// two arguments, and it treats the text as data only.

const MAX_TEXT_CHARS = 65536;
const MAX_LINES = 2000;
const MAX_REQUIRED = 16;
const MAX_VALUE_CHARS = 256;
const KEY_RE = /^[a-z][a-z0-9_.-]{0,63}$/;
const POLICY_VALUE_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Returns the sorted required key names after checking the policy shape:
// { "version": 1, "required": { "<key>": "<value>", ... } }
function checkPolicy(policy) {
  if (!isPlainObject(policy)) throw new TypeError('policy must be a plain object');
  const top = Object.keys(policy).sort();
  if (top.length !== 2 || top[0] !== 'required' || top[1] !== 'version') {
    throw new TypeError('policy must contain exactly "version" and "required"');
  }
  if (policy.version !== 1) throw new RangeError('unsupported policy version');
  if (!isPlainObject(policy.required)) throw new TypeError('policy.required must be a plain object');
  const names = Object.keys(policy.required).sort();
  if (names.length < 1 || names.length > MAX_REQUIRED) {
    throw new RangeError(`policy.required must hold 1 to ${MAX_REQUIRED} entries`);
  }
  for (const name of names) {
    const expected = policy.required[name];
    if (!KEY_RE.test(name)) throw new TypeError('policy.required has an invalid key name');
    if (typeof expected !== 'string' || !POLICY_VALUE_RE.test(expected)) {
      throw new TypeError('policy.required has an invalid expected value');
    }
  }
  return names;
}

// Findings are ordered: malformed lines by line number, duplicate settings by key,
// then required settings by key. Values are never copied into findings.
export function inspectConfiguration(text, policy) {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  if (text.length > MAX_TEXT_CHARS) throw new RangeError(`text exceeds ${MAX_TEXT_CHARS} characters`);
  const requiredNames = checkPolicy(policy);

  const lines = text.split(/\r\n|\n/);
  if (lines.length > MAX_LINES) throw new RangeError(`text exceeds ${MAX_LINES} lines`);

  const seen = new Map();
  const malformed = [];
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    const cut = line.indexOf('=');
    if (cut < 1) {
      malformed.push(index + 1);
      return;
    }
    const key = line.slice(0, cut).trim();
    const value = line.slice(cut + 1).trim();
    if (!KEY_RE.test(key) || value.length > MAX_VALUE_CHARS || CONTROL_RE.test(value) || CONTROL_RE.test(line)) {
      malformed.push(index + 1);
      return;
    }
    if (seen.has(key)) seen.get(key).push(value);
    else seen.set(key, [value]);
  });

  const findings = malformed.map((n) => `malformed line ${n}`);
  for (const key of [...seen.keys()].sort()) {
    if (seen.get(key).length > 1) findings.push(`duplicate setting: ${key}`);
  }
  for (const name of requiredNames) {
    const values = seen.get(name);
    if (values === undefined) findings.push(`required setting missing: ${name}`);
    else if (values.some((v) => v !== policy.required[name])) findings.push(`required setting differs: ${name}`);
  }

  return { status: findings.length === 0 ? 'clear' : 'alert', findings };
}
