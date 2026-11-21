import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

function existingPath(filename, directory) {
  if (!filename || /[\u0000-\u001f\u007f]/.test(filename)) throw new Error('Provide a valid existing path.');
  const resolved = fs.realpathSync(filename);
  const info = fs.statSync(resolved);
  if (directory ? !info.isDirectory() : !info.isFile()) throw new Error('The path has the wrong type.');
  return resolved;
}

function quoteUnitArgument(value) {
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error('The service path contains a control character.');
  return '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%') + '"';
}

function cliCommand(node, args) {
  // Suppress systemd environment substitution. All CLI arguments are literal paths and options.
  return ':' + [node, ...args].map(quoteUnitArgument).join(' ');
}

function checkedRun(command, args, options = {}) {
  const run = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error((run.stderr ?? '').trim() || `${command} exited with status ${run.status}`);
  return run.stdout;
}

try {
  if (process.platform !== 'linux' || process.getuid() === 0) throw new Error('Run as the Linux resident user.');
  const { values } = parseArgs({ options: {
    'state-dir': { type: 'string' }, folder: { type: 'string' }, 'env-file': { type: 'string' },
    'local-model': { type: 'boolean' }, 'remote-model': { type: 'boolean' }, apply: { type: 'boolean' },
  } });
  if (values['local-model'] && values['remote-model']) throw new Error('Choose one model mode.');
  const state = existingPath(values['state-dir'], true);
  const folder = existingPath(values.folder, true);
  const env = values['env-file'] === undefined ? [] : [`--env-file=${existingPath(values['env-file'], false)}`];
  const node = existingPath(process.execPath, false);
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const mode = values['local-model'] ? ['--local-model'] : values['remote-model'] ? ['--remote-model'] : [];
  const station = ['--state-dir', state, '--folder', folder, ...mode];
  const check = [...env, cli, 'resident-check', ...station];
  const status = checkedRun(node, check);
  const stationId = /^stationId: ([a-f0-9]{16})$/m.exec(status)?.[1];
  const job = /^resumeCommand: (resume|monitor|program)$/m.exec(status)?.[1];
  if (!stationId || !job) throw new Error('The Station did not verify a standing resident.');

  const name = `superagent-resident-${stationId}.service`;
  const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  if (!path.isAbsolute(config)) throw new Error('The user configuration directory must be absolute.');
  const dir = path.join(config, 'systemd', 'user');
  const file = path.join(dir, name);
  const unit = [
    '[Unit]', 'Description=Resume the approved SuperAgent resident', '', '[Service]',
    ...(job === 'resume' ? ['Type=oneshot', 'RemainAfterExit=yes', 'TimeoutStartSec=infinity'] : ['Type=simple']),
    'ExecStartPre=' + cliCommand(node, check),
    'ExecStart=' + cliCommand(node, [...env, cli, job, ...station, '--wait']),
    '', '[Install]', 'WantedBy=default.target', '',
  ].join('\n');

  if (!values.apply) {
    process.stdout.write(`File ${file}\n${unit}`);
  } else {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      fs.writeFileSync(file, unit, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST' || !fs.lstatSync(file).isFile() || fs.readFileSync(file, 'utf8') !== unit) throw error;
    }
    checkedRun('systemctl', ['--user', 'daemon-reload']);
    checkedRun('systemctl', ['--user', 'enable', name]);
    process.stdout.write(`Enabled ${name}\n`);
  }
} catch (error) {
  process.stderr.write(String(error.message) + '\n');
  process.exitCode = 1;
}
