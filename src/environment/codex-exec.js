import { spawn } from 'node:child_process';
import { StationError } from '../station.js';

const MAX_STDOUT = 512 * 1024;
const MAX_MESSAGE = 64 * 1024;
const CONTROL = new Set(['thread.started', 'turn.started']);
const ITEM_EVENTS = new Set(['item.started', 'item.updated', 'item.completed']);
const SAFE_ITEMS = new Set(['agent_message', 'reasoning']);
const DISABLED = ['shell_tool', 'plugins', 'hooks', 'apps', 'multi_agent', 'multi_agent_v2'];
const PROCESS_ENV = new Set(['PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'CODEX_HOME',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TMP', 'TEMP', 'TMPDIR', 'LANG', 'LC_ALL']);

export function codexProcessEnvironment(environment = process.env) {
  return Object.fromEntries(Object.entries(environment).filter(([key]) => PROCESS_ENV.has(key.toUpperCase())));
}

export async function runCodexExec({ executable, cwd, model, prompt, timeoutMs, spawnProcess = spawn }) {
  const args = [
    '-a', 'never',
    ...DISABLED.flatMap((f) => ['-c', `features.${f}=false`]),
    '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0', '-c', 'project_root_markers=[]',
    '-c', 'mcp_servers={}', '-c', 'model_provider="openai"',
    'exec', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
    '--sandbox', 'read-only', '-m', model, '-',
  ];
  const env = codexProcessEnvironment();

  return new Promise((resolve, reject) => {
    let child = null, done = false, buf = '', seen = 0, turns = 0, output = '', usage = null;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!err) return resolve(value);
      if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      reject(err);
    };
    const fail = (code, message) => finish(new StationError(code, message));
    const timer = setTimeout(() => fail('CODEX_UNCERTAIN', 'codex exec timed out'), timeoutMs);

    const onEvent = (line) => {
      let ev;
      try { ev = JSON.parse(line); } catch { return fail('CODEX_UNCERTAIN', 'codex emitted an invalid JSON frame'); }
      if (turns) return fail('CODEX_UNCERTAIN', 'codex emitted events after turn completion');
      const type = ev?.type;
      if (CONTROL.has(type)) return;
      if (ITEM_EVENTS.has(type)) {
        const item = ev.item;
        if (!SAFE_ITEMS.has(item?.type)) return fail('CODEX_REVIEW', 'codex emitted a refused item type');
        if (type === 'item.completed' && item.type === 'agent_message') {
          if (typeof item.text !== 'string' || Buffer.byteLength(item.text) > MAX_MESSAGE) {
            return fail('CODEX_REVIEW', 'codex agent message is invalid or too long');
          }
          output = item.text;
        }
        return;
      }
      if (type === 'turn.completed') {
        const u = ev.usage ?? {};
        const n = [u.input_tokens, u.cached_input_tokens, u.output_tokens];
        if (!n.every((x) => Number.isSafeInteger(x) && x >= 0) || n[1] > n[0]) {
          return fail('CODEX_REVIEW', 'codex reported invalid usage');
        }
        usage = n;
        turns++;
        return;
      }
      fail('CODEX_REVIEW', 'codex emitted a refused event'); // turn.failed, error, unknown tool/request events
    };

    try {
      child = spawnProcess(executable, args, {
        cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      });
      child.on('error', () => fail('CODEX_UNCERTAIN', 'codex process failed to start or run'));
      child.stdout.setEncoding('utf8'); // decoder keeps multibyte chars split across chunks intact
      child.stdout.on('error', () => fail('CODEX_UNCERTAIN', 'codex stdout failed'));
      child.stdout.on('data', (chunk) => {
        if (done) return;
        seen += Buffer.byteLength(chunk);
        if (seen > MAX_STDOUT) return fail('CODEX_REVIEW', 'codex stdout exceeded limit');
        const lines = (buf + chunk).split('\n');
        buf = lines.pop();
        for (const line of lines) {
          if (done) return;
          if (line.trim()) onEvent(line);
        }
      });
      child.on('close', (code, signal) => {
        if (signal) return fail('CODEX_UNCERTAIN', 'codex was interrupted');
        if (code !== 0) return fail('CODEX_REVIEW', 'codex exited with nonzero status');
        if (buf.trim()) return fail('CODEX_UNCERTAIN', 'codex output ended mid-frame');
        if (turns !== 1) return fail('CODEX_UNCERTAIN', 'codex did not acknowledge turn completion');
        if (!output.trim()) return fail('CODEX_REVIEW', 'codex returned an empty answer');
        finish(null, { output, inputTokens: usage[0], cacheReadInputTokens: usage[1], outputTokens: usage[2] });
      });
      child.stdin.on('error', () => fail('CODEX_UNCERTAIN', 'codex stdin failed'));
      child.stdin.end(prompt, 'utf8');
    } catch {
      fail('CODEX_UNCERTAIN', 'codex process could not be spawned');
    }
  });
}
