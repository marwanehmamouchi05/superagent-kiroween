import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createKiroAcpClient, KiroAcpError, KIRO_ACP_ARGS } from '../src/environment/kiro-acp.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));

class FakeChild extends EventEmitter {
  constructor({ exitOnEof = true, exitOnKill = true, pid = 4242 } = {}) {
    super();
    this.pid = pid;
    this.signals = [];
    this.lines = [];
    this.read = 0;
    this.waiters = [];
    this.exited = false;
    this.exitOnKill = exitOnKill;
    this.stdin = new PassThrough();
    this.stdout = new PassThrough();
    let buffered = '';
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (text) => {
      buffered += text;
      let index;
      while ((index = buffered.indexOf('\n')) !== -1) {
        this.lines.push(buffered.slice(0, index));
        buffered = buffered.slice(index + 1);
        this.waiters.shift()?.();
      }
    });
    this.stdin.on('end', () => { if (exitOnEof) this.exit(0, null); });
  }

  nextLine() {
    if (this.read < this.lines.length) return Promise.resolve(this.lines[this.read++]);
    return new Promise((resolve) => this.waiters.push(() => resolve(this.lines[this.read++])));
  }

  async nextFrame() {
    return JSON.parse(await this.nextLine());
  }

  send(data) {
    this.stdout.write(data);
  }

  kill(signal = 'SIGTERM') {
    this.signals.push(signal);
    if (this.exitOnKill) this.exit(null, signal);
    return true;
  }

  exit(code, signal, { endStdout = true } = {}) {
    if (this.exited) return;
    this.exited = true;
    if (endStdout) this.stdout.end();
    this.emit('exit', code, signal);
  }
}

function harness({ child: childOptions, ...clientOptions } = {}) {
  const calls = [];
  let child;
  const client = createKiroAcpClient({
    executable: '/opt/kiro/bin/kiro-cli',
    cwd: '/workspace/project',
    timeoutMs: 5_000,
    spawnProcess(file, args, options) {
      calls.push({ file, args, options });
      child = new FakeChild(childOptions);
      return child;
    },
    ...clientOptions
  });
  return { client, child, calls };
}

const rejectsWith = (promise, code) => assert.rejects(promise, (error) => {
  assert.ok(error instanceof KiroAcpError);
  assert.equal(error.code, code);
  return true;
});

test('starts the configured executable without a shell using the ACP V3 arguments', async () => {
  const { client, calls } = harness();
  assert.deepEqual(KIRO_ACP_ARGS, ['acp', '--agent-engine=v3']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, '/opt/kiro/bin/kiro-cli');
  assert.deepEqual(calls[0].args, ['acp', '--agent-engine=v3']);
  assert.equal(calls[0].options.cwd, '/workspace/project');
  assert.equal(calls[0].options.shell, false);
  assert.deepEqual(calls[0].options.stdio, ['pipe', 'pipe', 'ignore']);
  assert.equal(Object.hasOwn(calls[0].options, 'env'), false);
  await client.close();
});

test('rejects invalid options before starting a process', () => {
  let spawned = 0;
  const base = { executable: '/opt/kiro/bin/kiro-cli', cwd: '/workspace', spawnProcess: () => { spawned += 1; } };
  for (const options of [
    undefined,
    { ...base, executable: '' },
    { ...base, executable: 'kiro\0cli' },
    { ...base, cwd: undefined },
    { ...base, spawnProcess: 'spawn' },
    { ...base, timeoutMs: 0 },
    { ...base, timeoutMs: 1.5 },
    { ...base, timeoutMs: 2 ** 31 },
    { ...base, maxPending: 0 },
    { ...base, maxFrameBytes: -1 },
    { ...base, closeTimeoutMs: Infinity },
    { ...base, onUpdate: 'log' },
    { ...base, onPermission: true }
  ]) {
    assert.throws(() => createKiroAcpClient(options), (error) => error.code === 'INVALID_OPTIONS');
  }
  assert.equal(spawned, 0);
});

test('reports a synchronous spawn failure or an unusable child', () => {
  const base = { executable: '/missing/kiro-cli', cwd: '/workspace' };
  assert.throws(
    () => createKiroAcpClient({ ...base, spawnProcess: () => { throw new Error('ENOENT'); } }),
    (error) => error.code === 'SPAWN_FAILED' && error.cause.message === 'ENOENT'
  );
  assert.throws(
    () => createKiroAcpClient({ ...base, spawnProcess: () => ({ kill() {} }) }),
    (error) => error.code === 'SPAWN_FAILED'
  );
});

test('exchanges a request and reply as exact newline-delimited JSON-RPC frames', async () => {
  const { client, child } = harness();
  const reply = client.request('initialize', {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
  });
  assert.equal(await child.nextLine(),
    '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,' +
    '"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}}}');
  child.send('{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}\n');
  assert.deepEqual(await reply, { protocolVersion: 1, agentCapabilities: { loadSession: true } });

  const second = client.request('session/list');
  assert.equal(await child.nextLine(), '{"jsonrpc":"2.0","id":2,"method":"session/list"}');
  child.send('{"jsonrpc":"2.0","id":2,"result":null}\r\n');
  assert.equal(await second, null);
  await client.close();
});

test('sends notifications without an ID', async () => {
  const { client, child } = harness();
  await client.notify('session/cancel', { sessionId: 'session-1' });
  assert.equal(await child.nextLine(), '{"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"session-1"}}');
  await client.notify('_kiro/ping');
  assert.equal(await child.nextLine(), '{"jsonrpc":"2.0","method":"_kiro/ping"}');
  await client.close();
});

test('rejects invalid outgoing arguments without writing', async () => {
  const { client, child } = harness();
  await rejectsWith(client.request('', {}), 'INVALID_ARGUMENT');
  await rejectsWith(client.request(42), 'INVALID_ARGUMENT');
  await rejectsWith(client.request('m', 'text'), 'INVALID_ARGUMENT');
  await rejectsWith(client.request('m', null), 'INVALID_ARGUMENT');
  await rejectsWith(client.request('m', { big: 1n }), 'INVALID_ARGUMENT');
  await rejectsWith(client.notify('', {}), 'INVALID_ARGUMENT');
  await tick();
  assert.equal(child.lines.length, 0);

  const next = client.request('m');
  assert.deepEqual(await child.nextFrame(), { jsonrpc: '2.0', id: 1, method: 'm' });
  child.send('{"jsonrpc":"2.0","id":1,"result":{}}\n');
  assert.deepEqual(await next, {});
  await client.close();
});

test('reassembles a reply split into single bytes across a multi-byte character', async () => {
  const { client, child } = harness();
  const reply = client.request('m');
  await child.nextLine();
  for (const byte of Buffer.from('{"jsonrpc":"2.0","id":1,"result":{"text":"héllo ✓"}}\n')) {
    child.send(Buffer.from([byte]));
  }
  assert.deepEqual(await reply, { text: 'héllo ✓' });
  await client.close();
});

test('handles coalesced frames in arrival order and routes session updates', async () => {
  const updates = [];
  const { client, child } = harness({ onUpdate: (params) => updates.push(params) });
  const first = client.request('a');
  const second = client.request('b');
  await child.nextLine();
  await child.nextLine();
  child.send(
    '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":' +
      '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"one"}}}}\n' +
    '{"jsonrpc":"2.0","id":2,"result":"b"}\n\n' +
    '{"jsonrpc":"2.0","method":"_kiro/mcp/status","params":{"servers":[]}}\n' +
    '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":' +
      '{"sessionUpdate":"future_type","_meta":{"kiro":{"x":1}}}}}\n' +
    '{"jsonrpc":"2.0","id":1,"result":"a"}\n'
  );
  assert.deepEqual(await Promise.all([first, second]), ['a', 'b']);
  assert.deepEqual(updates, [
    { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'one' } } },
    { sessionId: 's1', update: { sessionUpdate: 'future_type', _meta: { kiro: { x: 1 } } } }
  ]);
  await tick();
  assert.equal(child.lines.length, 2, 'notifications receive no response');
  await client.close();
});

test('isolates the transport from update callback failures', async () => {
  let calls = 0;
  const { client, child } = harness({
    onUpdate: () => { calls += 1; if (calls === 1) throw new Error('render failed'); return Promise.reject(new Error('async')); }
  });
  const reply = client.request('m');
  await child.nextLine();
  child.send('{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{}}}\n' +
    '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{}}}\n' +
    '{"jsonrpc":"2.0","id":1,"result":true}\n');
  assert.equal(await reply, true);
  assert.equal(calls, 2);
  await client.close();
});

const permissionParams = {
  sessionId: 'session-1',
  toolCall: { toolCallId: 'call-1', title: 'Run tests', status: 'pending' },
  options: [
    { optionId: 'accept', name: 'Allow', kind: 'allow_once' },
    { optionId: 'always-accept', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'reject', name: 'Deny', kind: 'reject_once' }
  ]
};
const permissionRequest = (id) =>
  JSON.stringify({ jsonrpc: '2.0', id, method: 'session/request_permission', params: permissionParams }) + '\n';
const CANCELLED = '{"outcome":{"outcome":"cancelled"}}';

test('answers permission requests from explicit caller policy', async (t) => {
  const consent = { kiro: { consent: { scope: 'workspace', resource: 'npm run *', workspaceRoot: '/workspace/project' } } };
  const cases = [
    ['selects an offered option', async () => ({ outcome: { outcome: 'selected', optionId: 'accept' } }),
      '{"outcome":{"outcome":"selected","optionId":"accept"}}'],
    ['returns persistent consent metadata', () => ({ outcome: { outcome: 'selected', optionId: 'always-accept' }, _meta: consent }),
      '{"outcome":{"outcome":"selected","optionId":"always-accept"},"_meta":' + JSON.stringify(consent) + '}'],
    ['cancels with no callback', undefined, CANCELLED],
    ['cancels with no decision', () => undefined, CANCELLED],
    ['passes an explicit cancellation', () => ({ outcome: { outcome: 'cancelled' } }), CANCELLED],
    ['cancels an option the agent did not offer', () => ({ outcome: { outcome: 'selected', optionId: 'yolo' } }), CANCELLED],
    ['cancels an option added by mutating the request', (params) => {
      params.options.push({ optionId: 'injected' });
      return { outcome: { outcome: 'selected', optionId: 'injected' } };
    }, CANCELLED],
    ['cancels a malformed decision', () => 'accept', CANCELLED],
    ['cancels malformed metadata', () => ({ outcome: { outcome: 'selected', optionId: 'accept' }, _meta: [] }), CANCELLED],
    ['cancels when the callback throws', () => { throw new Error('policy failed'); }, CANCELLED],
    ['cancels when the callback rejects', async () => { throw new Error('policy failed'); }, CANCELLED]
  ];
  for (const [name, onPermission, result] of cases) {
    await t.test(name, async () => {
      const seen = [];
      const { client, child } = harness({
        onPermission: onPermission && ((params, context) => { seen.push({ params, context }); return onPermission(params); })
      });
      child.send(permissionRequest(0));
      assert.equal(await child.nextLine(), '{"jsonrpc":"2.0","id":0,"result":' + result + '}');
      if (onPermission) {
        assert.equal(seen.length, 1);
        assert.equal(seen[0].params.sessionId, 'session-1');
        assert.ok(seen[0].context.signal instanceof AbortSignal);
      }
      await client.close();
    });
  }
});

test('rejects permission requests with invalid params without calling policy', async () => {
  let calls = 0;
  const { client, child } = harness({ onPermission: () => { calls += 1; } });
  child.send('{"jsonrpc":"2.0","id":"p1","method":"session/request_permission","params":{"sessionId":"s"}}\n');
  assert.equal(await child.nextLine(), '{"jsonrpc":"2.0","id":"p1","error":{"code":-32602,"message":"Invalid params"}}');
  child.send('{"jsonrpc":"2.0","id":"p2","method":"session/request_permission","params":{"options":[{"name":"x"}]}}\n');
  assert.equal(await child.nextLine(), '{"jsonrpc":"2.0","id":"p2","error":{"code":-32602,"message":"Invalid params"}}');
  assert.equal(calls, 0);
  await client.close();
});

test('cancels permission requests beyond the pending bound', async () => {
  const { client, child } = harness({ maxPending: 1, onPermission: () => new Promise(() => {}) });
  child.send(permissionRequest(1) + permissionRequest(2));
  assert.equal(await child.nextLine(), '{"jsonrpc":"2.0","id":2,"result":' + CANCELLED + '}');
  await client.close();
});

test('answers unsupported agent requests with method-not-found', async () => {
  const { client, child } = harness();
  child.send('{"jsonrpc":"2.0","id":"req-7","method":"_kiro/auth/getAccessToken","params":{}}\n' +
    '{"jsonrpc":"2.0","id":8,"method":"fs/read_text_file","params":{"path":"/etc/passwd"}}\n' +
    '{"jsonrpc":"2.0","id":9,"method":"session/update","params":{"sessionId":"s","update":{}}}\n');
  assert.equal(await child.nextLine(), '{"jsonrpc":"2.0","id":"req-7","error":{"code":-32601,"message":"Method not found"}}');
  assert.equal(await child.nextLine(), '{"jsonrpc":"2.0","id":8,"error":{"code":-32601,"message":"Method not found"}}');
  assert.equal(await child.nextLine(), '{"jsonrpc":"2.0","id":9,"error":{"code":-32601,"message":"Method not found"}}');
  await client.close();
});

test('rejects remote errors without copying remote text into the error message', async () => {
  const { client, child } = harness();
  const reply = client.request('session/prompt', { sessionId: 's', prompt: [] });
  await child.nextLine();
  child.send('{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"secret-token-123","data":{"detail":"x"}}}\n');
  await assert.rejects(reply, (error) => {
    assert.equal(error.code, 'REMOTE_ERROR');
    assert.deepEqual(error.rpcError, { code: -32000, message: 'secret-token-123', data: { detail: 'x' } });
    assert.equal(error.message.includes('secret-token-123'), false);
    return true;
  });
  const next = client.request('m');
  await child.nextLine();
  child.send('{"jsonrpc":"2.0","id":2,"result":1}\n');
  assert.equal(await next, 1, 'a remote error does not close the transport');
  await client.close();
});

test('bounds pending requests', async () => {
  const { client, child } = harness({ maxPending: 2 });
  const first = client.request('a');
  const second = client.request('b');
  await rejectsWith(client.request('c'), 'BUSY');
  await child.nextLine();
  await child.nextLine();
  await tick();
  assert.equal(child.lines.length, 2);
  child.send('{"jsonrpc":"2.0","id":1,"result":1}\n');
  assert.equal(await first, 1);
  const third = client.request('c');
  assert.deepEqual(await child.nextFrame(), { jsonrpc: '2.0', id: 3, method: 'c' });
  child.send('{"jsonrpc":"2.0","id":3,"result":3}\n{"jsonrpc":"2.0","id":2,"result":2}\n');
  assert.deepEqual(await Promise.all([second, third]), [2, 3]);
  await client.close();
});

test('bounds outgoing frame bytes without closing the transport', async () => {
  const { client, child } = harness({ maxFrameBytes: 64 });
  await rejectsWith(client.request('m', { text: 'a'.repeat(64) }), 'FRAME_TOO_LARGE');
  await rejectsWith(client.notify('m', { text: 'a'.repeat(64) }), 'FRAME_TOO_LARGE');
  await tick();
  assert.equal(child.lines.length, 0);
  const reply = client.request('m');
  assert.equal(await child.nextLine(), '{"jsonrpc":"2.0","id":1,"method":"m"}');
  const exact = '{"jsonrpc":"2.0","id":1,"result":""}';
  const frame = exact.replace('""', '"' + 'a'.repeat(64 - Buffer.byteLength(exact)) + '"');
  assert.equal(Buffer.byteLength(frame), 64);
  child.send(frame.slice(0, 30));
  child.send(frame.slice(30) + '\n');
  assert.equal(await reply, 'a'.repeat(64 - Buffer.byteLength(exact)), 'a frame at the limit is accepted');
  await client.close();
});

test('fails closed on malformed frames and invalid replies without logging', async (t) => {
  const logged = ['log', 'info', 'warn', 'error', 'debug'].map((name) => t.mock.method(console, name, () => {}));
  const cases = [
    ['invalid JSON', 'not json secret-token-123\n'],
    ['invalid UTF-8', Buffer.from([0x7b, 0xff, 0xfe, 0x7d, 0x0a])],
    ['a batch', '[{"jsonrpc":"2.0","id":1,"result":{}}]\n'],
    ['a scalar', '42\n'],
    ['the wrong protocol version', '{"jsonrpc":"1.0","id":1,"result":{}}\n'],
    ['a reply with no result or error', '{"jsonrpc":"2.0","id":1}\n'],
    ['a reply with both result and error', '{"jsonrpc":"2.0","id":1,"result":{},"error":{"code":1,"message":"x"}}\n'],
    ['an error with no integer code', '{"jsonrpc":"2.0","id":1,"error":{"code":"1","message":"x"}}\n'],
    ['an error with no message', '{"jsonrpc":"2.0","id":1,"error":{"code":1}}\n'],
    ['an unknown reply ID', '{"jsonrpc":"2.0","id":99,"result":{}}\n'],
    ['a string reply ID', '{"jsonrpc":"2.0","id":"1","result":{}}\n'],
    ['a null reply ID', '{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}\n'],
    ['a non-string method', '{"jsonrpc":"2.0","id":5,"method":7}\n'],
    ['an invalid request ID', '{"jsonrpc":"2.0","id":{},"method":"session/request_permission"}\n'],
    ['an oversized frame split across chunks', ['{"jsonrpc":"2.0",', '"pad":"' + 'x'.repeat(64) + '"']],
    ['an oversized frame in one chunk', '{"jsonrpc":"2.0","pad":"' + 'x'.repeat(64) + '"}\n']
  ];
  for (const [name, data] of cases) {
    await t.test(name, async () => {
      const { client, child } = harness({ maxFrameBytes: 64 });
      const reply = client.request('m');
      await child.nextLine();
      for (const chunk of [data].flat()) child.send(chunk);
      await assert.rejects(reply, (error) => {
        assert.equal(error.code, 'PROTOCOL');
        assert.equal(error.message.includes('secret-token-123'), false);
        return true;
      });
      await rejectsWith(client.request('m'), 'CLOSED');
      await client.close();
      assert.equal(child.exited, true, 'the process is stopped');
    });
  }
  for (const spy of logged) assert.equal(spy.mock.callCount(), 0);
});

test('closes cleanly if a bound cannot fit the protocol error reply', async () => {
  const { client, child } = harness({ maxFrameBytes: 64 });
  const pending = client.request('m');
  await child.nextLine();
  child.send('{"jsonrpc":"2.0","id":7,"method":"other"}\n');
  await rejectsWith(pending, 'PROTOCOL');
  await client.close();
});

test('fails closed when the agent reuses a pending request ID', async () => {
  const { client, child } = harness({ onPermission: () => new Promise(() => {}) });
  const reply = client.request('m');
  await child.nextLine();
  child.send(permissionRequest(3) + permissionRequest(3));
  await rejectsWith(reply, 'PROTOCOL');
  await client.close();
});

test('rejects timed-out requests and ignores their late replies', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, child } = harness({ timeoutMs: 1_000 });
  const slow = client.request('session/prompt', { sessionId: 's', prompt: [] });
  await child.nextLine();
  t.mock.timers.tick(999);
  await tick();
  t.mock.timers.tick(1);
  await assert.rejects(slow, (error) => error.code === 'TIMEOUT' && error.method === 'session/prompt');

  const next = client.request('m');
  await child.nextLine();
  child.send('{"jsonrpc":"2.0","id":1,"result":"late"}\n{"jsonrpc":"2.0","id":2,"result":"on time"}\n');
  assert.equal(await next, 'on time');
  await client.close();
});

test('rejects pending requests when the process exits', async () => {
  const { client, child } = harness();
  const reply = client.request('m');
  await child.nextLine();
  child.send('{"jsonrpc":"2.0","id":1,');
  child.exit(1, null);
  await assert.rejects(reply, (error) => error.code === 'PROCESS_EXITED' && error.exitCode === 1);
  await assert.rejects(client.request('m'), (error) => error.code === 'CLOSED' && error.cause.code === 'PROCESS_EXITED');
  await rejectsWith(client.notify('m'), 'CLOSED');
  await client.close();
});

test('delivers replies buffered before the exit event', async () => {
  const { client, child } = harness();
  const reply = client.request('m');
  await child.nextLine();
  child.send('{"jsonrpc":"2.0","id":1,"result":"done"}\n');
  child.exit(0, null);
  assert.equal(await reply, 'done');
  await client.close();
});

test('fails after an exit even if a descendant keeps standard output open', async () => {
  const { client, child } = harness({ closeTimeoutMs: 20 });
  const reply = client.request('m');
  await child.nextLine();
  child.exit(null, 'SIGKILL', { endStdout: false });
  await assert.rejects(reply, (error) => error.code === 'PROCESS_EXITED' && error.signal === 'SIGKILL');
  await client.close();
});

test('rejects pending requests when the process cannot start or loses its pipe', async () => {
  const missing = harness();
  missing.child.pid = undefined;
  const first = missing.client.request('m');
  missing.child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
  await assert.rejects(first, (error) => error.code === 'SPAWN_FAILED' && error.cause.code === 'ENOENT');
  await missing.client.close();

  const broken = harness();
  const second = broken.client.request('m');
  await broken.child.nextLine();
  broken.child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
  await assert.rejects(second, (error) => error.code === 'PROCESS_EXITED' && error.cause.code === 'EPIPE');
  await broken.client.close();
});

test('close settles requests and permission prompts, ends input, and is idempotent', async () => {
  let signal;
  const { client, child } = harness({
    onPermission: (params, context) => { signal = context.signal; return new Promise(() => {}); }
  });
  const reply = client.request('m');
  await child.nextLine();
  child.send(permissionRequest('p'));
  while (!signal) await tick();

  const closing = client.close();
  assert.equal(client.close(), closing);
  await rejectsWith(reply, 'CLOSED');
  assert.equal(signal.aborted, true);
  await closing;
  assert.equal(child.exited, true);
  assert.deepEqual(child.signals, [], 'end of input was enough to stop the process');
  assert.equal(child.lines.length, 1, 'no permission reply is sent after close');
  await rejectsWith(client.request('m'), 'CLOSED');
  await rejectsWith(client.notify('m'), 'CLOSED');
});

test('close escalates termination and still resolves when the process ignores it', async () => {
  const { client, child } = harness({ closeTimeoutMs: 10, child: { exitOnEof: false, exitOnKill: false } });
  const reply = client.request('m');
  await child.nextLine();
  const closed = rejectsWith(reply, 'CLOSED');
  await client.close();
  await closed;
  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
});

test('close stops escalating once the process exits', async () => {
  const { client, child } = harness({ closeTimeoutMs: 10, child: { exitOnEof: false } });
  await client.close();
  assert.deepEqual(child.signals, ['SIGTERM']);
});
