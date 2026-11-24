import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { recordDigest } from '../custody.js';
import { writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';
import { isDigest, isSlug, platformError } from './contracts.js';

const API = 'https://api.anthropic.com/v1/messages';
const cachePoint = Object.freeze({ type: 'ephemeral', ttl: '5m' });

function textBlock(text) {
  if (typeof text !== 'string' || !text.trim()) throw platformError('MODEL_CONFIG', 'Use nonempty model instructions and observations.');
  return { type: 'text', text };
}

function stableCopy(value) {
  return JSON.parse(JSON.stringify(value, (key, item) => {
    if (key === 'cache_control') throw platformError('MODEL_CONFIG', 'Let the provider assign the reusable prefix breakpoint.');
    return item;
  }));
}

function makePrefix(system, tools, history) {
  if (!Array.isArray(system) || !Array.isArray(tools) || !Array.isArray(history) ||
      system.length > 16 || tools.length > 32 || history.length > 32) throw platformError('MODEL_CONFIG', 'Supply bounded tools, instructions and reusable history.');
  const messages = history.map(({ role, content }) => {
    if (!['user', 'assistant'].includes(role)) throw platformError('MODEL_CONFIG', 'Reusable history needs user or assistant messages.');
    return { role, content: typeof content === 'string' ? [textBlock(content)] : stableCopy(content) };
  });
  if (messages.some(({ content }) => !Array.isArray(content) || !content.length || content.length > 12)) {
    throw platformError('MODEL_CONFIG', 'Use nonempty reusable message content.');
  }
  const prefix = { system: system.map(textBlock), tools: stableCopy(tools), messages };
  if (Buffer.byteLength(JSON.stringify(prefix)) > 128 * 1024) throw platformError('MODEL_CONFIG', 'The reusable prefix exceeds 128 KiB.');
  return prefix;
}

function useCache(prefix) {
  const last = prefix.messages.at(-1)?.content.at(-1);
  const block = ['text', 'tool_use', 'tool_result'].includes(last?.type) ? last
    : prefix.messages.length ? undefined : prefix.system.at(-1) ?? prefix.tools.at(-1);
  if (!block) return false;
  block.cache_control = { ...cachePoint };
  return true;
}

function makeBody(model, prefix, prompt, caching) {
  const stable = structuredClone(prefix);
  const eligible = caching && useCache(stable);
  return { eligible, body: { model, ...(stable.system.length ? { system: stable.system } : {}),
    ...(stable.tools.length ? { tools: stable.tools, tool_choice: { type: 'none' } } : {}),
    messages: [...stable.messages, { role: 'user', content: [textBlock(prompt)] }] } };
}

function usageFrom(value, target) {
  for (const key of ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens']) {
    if (value?.[key] == null) continue;
    if (!Number.isSafeInteger(value[key]) || value[key] < 0) throw platformError('MODEL_USAGE', 'Anthropic returned invalid usage counters.');
    target[key] = value[key];
  }
}

async function streamMessage(response, started) {
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw platformError('MODEL_STREAM', 'Anthropic did not return a message stream.');
  }
  const decoder = new TextDecoder();
  const usage = {};
  let buffer = '';
  let bytes = 0;
  let firstTokenMicros = null;
  let output = '';
  let complete = false;
  let stop;
  for await (const data of response.body) {
    bytes += data.byteLength;
    if (bytes > 512 * 1024) throw platformError('MODEL_STREAM', 'The model stream exceeds its size limit.');
    buffer += decoder.decode(data, { stream: true });
    let separator;
    while ((separator = /\r?\n\r?\n/.exec(buffer))) {
      const event = buffer.slice(0, separator.index);
      buffer = buffer.slice(separator.index + separator[0].length);
      const payload = event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
      if (!payload) continue;
      let value;
      try { value = JSON.parse(payload); } catch { throw platformError('MODEL_STREAM', 'Anthropic returned invalid streaming data.'); }
      if (value.type === 'error') throw platformError('MODEL_STREAM', 'Anthropic interrupted the message stream.');
      if (value.type === 'message_start') usageFrom(value.message?.usage, usage);
      if (value.type === 'message_delta') {
        usageFrom(value.usage, usage);
        stop = value.delta?.stop_reason;
      }
      const text = value.type === 'content_block_delta' && value.delta?.type === 'text_delta' ? value.delta.text
        : value.type === 'content_block_start' && value.content_block?.type === 'text' ? value.content_block.text : undefined;
      if (typeof text === 'string' && text.length) {
        firstTokenMicros ??= Math.round((performance.now() - started) * 1000);
        output += text;
        if (Buffer.byteLength(output) > 8192) throw platformError('MODEL_STREAM', 'The approved model output exceeds 8 KiB.');
      }
      if (value.type === 'message_stop') complete = true;
    }
  }
  if (!complete || !['end_turn', 'stop_sequence'].includes(stop) || !Number.isSafeInteger(usage.input_tokens) ||
      !Number.isSafeInteger(usage.output_tokens) || !output) throw platformError('MODEL_STREAM', 'The model did not return a complete text result and usage receipt.');
  const uncachedInputTokens = usage.input_tokens;
  const cacheReadInputTokens = usage.cache_read_input_tokens ?? 0;
  const cacheWriteInputTokens = usage.cache_creation_input_tokens ?? 0;
  const inputTokens = uncachedInputTokens + cacheReadInputTokens + cacheWriteInputTokens;
  return { output, inputTokens, outputTokens: usage.output_tokens, paidInputTokens: inputTokens, paidOutputTokens: usage.output_tokens,
    telemetry: { uncachedInputTokens, cacheReadInputTokens, cacheWriteInputTokens, firstTokenMicros } };
}

export function createAnthropicProvider({ id, model, apiKey = process.env.ANTHROPIC_API_KEY, system = [], tools = [], history = [],
  cache = true, receiptDir, fetchImpl = fetch } = {}) {
  if (!isSlug(id) || typeof model !== 'string' || !/^claude-[a-z0-9-]+$/.test(model) || typeof apiKey !== 'string' || !apiKey ||
      typeof cache !== 'boolean' || typeof fetchImpl !== 'function') throw platformError('MODEL_CONFIG', 'Configure an approved Anthropic key and exact Claude model.');
  if (receiptDir !== undefined && !path.isAbsolute(receiptDir)) throw platformError('MODEL_CONFIG', 'Use an absolute private directory for model receipts.');
  const prefix = makePrefix(system, tools, history);
  const digest = recordDigest({ model, prefix });
  const headers = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': apiKey };
  async function post(url, body) {
    let response;
    try { response = await fetchImpl(url, { method: 'POST', redirect: 'error', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) }); }
    catch { throw platformError('MODEL_OFFLINE', 'The approved Anthropic provider is unavailable.'); }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw platformError('MODEL_HTTP', `Anthropic returned HTTP ${response.status}.`);
    }
    return response;
  }
  return {
    id, digest, bytes: 0, provider: 'anthropic', model, probe: async () => ({ loaded: true, digest, accelerator: 'remote', verified: false }),
    async testConnection() {
      let response;
      try { response = await fetchImpl('https://api.anthropic.com/v1/models/' + encodeURIComponent(model), {
        method: 'GET', redirect: 'error', headers, signal: AbortSignal.timeout(10000),
      }); } catch { throw platformError('MODEL_OFFLINE', 'The approved Anthropic provider is unavailable.'); }
      await response.body?.cancel().catch(() => {});
      if (!response.ok) throw platformError('MODEL_HTTP', `Anthropic returned HTTP ${response.status}.`);
      return { verified: true, modelCalls: 0 };
    },
    async countTokens(prompt) {
      const { body } = makeBody(model, prefix, prompt, false);
      const response = await post(API + '/count_tokens', body);
      const { input_tokens: tokens } = await response.json();
      if (!Number.isSafeInteger(tokens) || tokens < 1) throw platformError('MODEL_USAGE', 'Anthropic did not count the requested prompt.');
      return tokens;
    },
    async invoke({ key, prompt, maxOutputTokens }) {
      if (!isDigest(key) || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 8192) {
        throw platformError('MODEL_CONFIG', 'Provide an operation ID and valid output token budget.');
      }
      const { body } = makeBody(model, prefix, prompt, cache);
      const request = { ...body, max_tokens: maxOutputTokens, stream: true };
      const send = async () => streamMessage(await post(API, request), performanceStart);
      const performanceStart = performance.now();
      if (!receiptDir) return send();
      fs.mkdirSync(receiptDir, { recursive: true, mode: 0o700 });
      const file = path.join(receiptDir, key + '.json');
      return withStationLock(file, async () => {
        const fingerprint = recordDigest(request);
        if (fs.existsSync(file)) {
          const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
          if (saved.fingerprint !== fingerprint || !saved.result) throw platformError('UNCERTAIN', 'Reconcile the previous model request before retrying it.');
          return saved.result;
        }
        writeAtomic(file, JSON.stringify({ fingerprint }), 0o600, { exclusive: true });
        const result = await send();
        writeAtomic(file, JSON.stringify({ fingerprint, result }), 0o600);
        return result;
      });
    },
  };
}
