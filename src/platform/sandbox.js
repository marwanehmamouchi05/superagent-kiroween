import variant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import { performance } from 'node:perf_hooks';
import { boundedJson, platformError } from './contracts.js';

let engine;
const controllerCpuUsage = process.threadCpuUsage ?? process.cpuUsage;
const MAX_CONTROLLER_WALL_MS = 1000;

export async function evaluateController(source, context, cpuLimitMs) {
  engine ??= newQuickJSWASMModuleFromVariant(variant);
  const module = await engine;
  const started = performance.now();
  const cpu = controllerCpuUsage();
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(6 * 1024 * 1024);
  runtime.setMaxStackSize(128 * 1024);
  let timedOut = false;
  runtime.setInterruptHandler(() => {
    const usage = controllerCpuUsage(cpu);
    timedOut = usage.user + usage.system > cpuLimitMs * 1000 || performance.now() - started > MAX_CONTROLLER_WALL_MS;
    return timedOut;
  });
  const sandbox = runtime.newContext();
  try {
    const input = JSON.stringify(JSON.stringify(context));
    const program = `(function () { 'use strict';
      const encode = JSON.stringify; const parse = JSON.parse;
      const input = parse(${input});
      const result = (function () { 'use strict';\n${source}\nreturn main;\n})();
      return encode(result(input));
    })()`;
    const evaluated = sandbox.evalCode(program, 'agent.js', { type: 'global' });
    if (evaluated.error) {
      evaluated.error.dispose();
      throw platformError('AGENT_SANDBOX', timedOut ? 'The controller reached its execution time limit.' :
        'The controller failed, exceeded its memory or stack limit, or used an unavailable API.');
    }
    let encoded;
    try {
      if (sandbox.typeof(evaluated.value) !== 'string') throw platformError('AGENT_PROTOCOL', 'The controller must return a JSON action.');
      encoded = sandbox.getString(evaluated.value);
    } finally {
      evaluated.value.dispose();
    }
    if (Buffer.byteLength(encoded) > 16384) throw platformError('AGENT_PROTOCOL', 'The controller action exceeds 16 KiB.');
    const action = JSON.parse(encoded);
    if (!boundedJson(action, 16384)) throw platformError('AGENT_PROTOCOL', 'The controller returned an unsupported value.');
    const usage = controllerCpuUsage(cpu);
    return { action, cpuMicros: usage.user + usage.system, wallMicros: Math.round((performance.now() - started) * 1000) };
  } finally {
    sandbox.dispose();
    runtime.dispose();
  }
}
