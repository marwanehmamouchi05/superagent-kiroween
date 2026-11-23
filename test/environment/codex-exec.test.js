import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { runCodexExec } from '../../src/environment/codex-exec.js';
import { StationError } from '../../src/station.js';

const MSG = { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: 'LGTM ✓' } };
const DONE = { type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 3 } };
const frames = (...f) => f.map((x) => JSON.stringify(x) + '\n').join('');

function run(script, { timeoutMs = 1000, spawnThrows = false } = {}) {
  const child = new EventEmitter();
  Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null, signalCode: null, killed: [], stdinText: '' });
  child.kill = (s) => { child.killed.push(s); return true; };
  child.stdin.on('data', (d) => { child.stdinText += d; });
  const ctx = { child, call: null };
  ctx.p = runCodexExec({
    executable: '/abs/codex', cwd: '/tmp/review-1', model: 'gpt-admitted', prompt: 'review ✓', timeoutMs,
    spawnProcess: (...a) => { if (spawnThrows) throw new Error('boom'); ctx.call = a; return child; },
  });
  setImmediate(() => script(child));
  return ctx;
}
const exit = (c, code = 0, signal = null) => {
  c.stdout.once('end', () => { c.exitCode = code; c.signalCode = signal; c.emit('close', code, signal); });
  c.stdout.end();
};
const ok = (c, ...f) => { c.stdout.write(frames(...f)); exit(c); };
const rejectsWith = (p, code) => assert.rejects(p, (e) => e instanceof StationError && e.code === code);

test('argv, spawn options, env scrub, stdin prompt, success shape', async () => {
  const prior = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-test';
  try {
    const ctx = run((c) => ok(c, { type: 'thread.started' }, { type: 'turn.started' }, MSG, DONE));
    assert.deepEqual(await ctx.p, { output: 'LGTM ✓', inputTokens: 10, cacheReadInputTokens: 4, outputTokens: 3 });
    const [exe, args, opts] = ctx.call;
    assert.equal(exe, '/abs/codex');
    assert.deepEqual(args.slice(0, 2), ['-a', 'never']);
    for (const f of ['shell_tool', 'plugins', 'hooks', 'apps', 'multi_agent_v2']) assert.ok(args.includes(`features.${f}=false`));
    assert.ok(args.includes('web_search="disabled"'));
    assert.ok(args.includes('project_doc_max_bytes=0'));
    assert.ok(args.includes('mcp_servers={}'));
    assert.deepEqual(args.slice(args.indexOf('exec')), ['exec', '--json', '--ephemeral', '--ignore-user-config',
      '--ignore-rules', '--skip-git-repo-check', '--sandbox', 'read-only', '-m', 'gpt-admitted', '-']);
    assert.equal(opts.shell, false); assert.equal(opts.windowsHide, true); assert.equal(opts.cwd, '/tmp/review-1');
    assert.equal(opts.env.OPENAI_API_KEY, undefined);
    assert.equal(ctx.child.stdinText, 'review ✓');
  } finally {
    if (prior === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prior;
  }
});

test('framing: frames and a UTF-8 char split across chunks', async () => {
  const bytes = Buffer.from(frames(MSG, DONE));
  const cut = bytes.indexOf(0xe2) + 1; // inside the 3-byte '✓'
  const ctx = run((c) => { c.stdout.write(bytes.subarray(0, cut)); c.stdout.write(bytes.subarray(cut)); exit(c); });
  assert.equal((await ctx.p).output, 'LGTM ✓');
});

test('framing: unterminated trailing frame is uncertain', async () => {
  const ctx = run((c) => { c.stdout.write(frames(MSG) + JSON.stringify(DONE)); exit(c); });
  await rejectsWith(ctx.p, 'CODEX_UNCERTAIN');
});

for (const [name, usage] of [
  ['cached > input', { input_tokens: 2, cached_input_tokens: 3, output_tokens: 1 }],
  ['negative', { input_tokens: -1, cached_input_tokens: 0, output_tokens: 1 }],
  ['fractional', { input_tokens: 1.5, cached_input_tokens: 0, output_tokens: 1 }],
  ['missing cached', { input_tokens: 1, output_tokens: 1 }],
]) test(`usage rejected: ${name}`, async () => {
  const ctx = run((c) => c.stdout.write(frames(MSG, { type: 'turn.completed', usage })));
  await rejectsWith(ctx.p, 'CODEX_REVIEW');
  assert.deepEqual(ctx.child.killed, ['SIGKILL']);
});

for (const ev of [
  { type: 'item.started', item: { type: 'command_execution', command: 'SECRET-placeholder command' } },
  { type: 'item.completed', item: { type: 'mcp_tool_call' } },
  { type: 'item.started', item: { type: 'web_search' } },
  { type: 'item.completed', item: { type: 'file_change' } },
  { type: 'turn.failed', error: { message: 'SECRET' } },
  { type: 'error', message: 'SECRET' },
  { type: 'exec.approval_request' },
]) test(`blocked: ${ev.type}/${ev.item?.type ?? '-'}`, async () => {
  const ctx = run((c) => c.stdout.write(frames(ev)));
  await assert.rejects(ctx.p, (e) => e.code === 'CODEX_REVIEW' && !e.message.includes('SECRET'));
  assert.deepEqual(ctx.child.killed, ['SIGKILL']);
});

test('missed acknowledgment: no turn.completed', async () => {
  await rejectsWith(run((c) => ok(c, MSG)).p, 'CODEX_UNCERTAIN');
});
test('duplicate turn.completed', async () => {
  await rejectsWith(run((c) => ok(c, MSG, DONE, DONE)).p, 'CODEX_UNCERTAIN');
});
test('empty final answer', async () => {
  await rejectsWith(run((c) => ok(c, { type: 'item.completed', item: { type: 'agent_message', text: '  ' } }, DONE)).p, 'CODEX_REVIEW');
});
test('agent message too long', async () => {
  const big = { type: 'item.completed', item: { type: 'agent_message', text: '✓'.repeat(24 * 1024) } };
  await rejectsWith(run((c) => c.stdout.write(frames(big))).p, 'CODEX_REVIEW');
});
test('nonzero exit / signal', async () => {
  await rejectsWith(run((c) => { c.stdout.write(frames(MSG, DONE)); exit(c, 1); }).p, 'CODEX_REVIEW');
  await rejectsWith(run((c) => exit(c, null, 'SIGTERM')).p, 'CODEX_UNCERTAIN');
});
test('timeout kills owned child', async () => {
  const ctx = run(() => {}, { timeoutMs: 20 });
  await rejectsWith(ctx.p, 'CODEX_UNCERTAIN');
  assert.deepEqual(ctx.child.killed, ['SIGKILL']);
});
test('spawn error event, sync spawn throw, stdin error', async () => {
  await rejectsWith(run((c) => c.emit('error', new Error('ENOENT'))).p, 'CODEX_UNCERTAIN');
  await rejectsWith(run(() => {}, { spawnThrows: true }).p, 'CODEX_UNCERTAIN');
  await rejectsWith(run((c) => c.stdin.emit('error', new Error('EPIPE'))).p, 'CODEX_UNCERTAIN');
});
