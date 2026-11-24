import fs from 'node:fs';
import path from 'node:path';
import { recordDigest } from '../custody.js';
import { writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';
import { createAnthropicProvider } from './anthropic.js';
import { boundedJson, isDigest, isSlug, platformError } from './contracts.js';

const usageCount = (value) => Number.isSafeInteger(value) && value >= 0;
const modelFailure = (message) => platformError('MODEL_CONFIG', message);

function loopbackOrigin(value) {
  let url;
  try { url = new URL(value); }
  catch { throw modelFailure('Enter the HTTP origin of your local llama-server.'); }
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw modelFailure('Use a numeric loopback llama-server origin without credentials or a path.');
  }
  return url;
}

function apiKey(config, environment) {
  if (config.keyEnvironment && !/^[A-Z][A-Z0-9_]{2,63}$/.test(config.keyEnvironment)) {
    throw modelFailure('Use the name of the environment variable holding the credential.');
  }
  const value = config.apiKey ?? environment[config.keyEnvironment ?? (config.provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY')];
  if (typeof value !== 'string' || !value.trim() || value.length > 2048 || /[\r\n\0]/.test(value)) {
    throw modelFailure('Supply the approved provider credential in this session or through its environment variable.');
  }
  return value.trim();
}

function jsonClient(origin, headers, fetchImpl) {
  return async (route, body) => {
    let response;
    try {
      response = await fetchImpl(new URL(route, origin), {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error', headers, body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60000),
      });
    } catch {
      throw platformError('MODEL_OFFLINE', 'The approved model endpoint could not be reached.');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw platformError('MODEL_HTTP', 'The model endpoint returned HTTP ' + response.status + '.');
    }
    try {
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 256 * 1024) {
          await reader.cancel();
          throw new Error('Provider response too large');
        }
        chunks.push(Buffer.from(value));
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw platformError('MODEL_RESPONSE', 'The model endpoint returned an invalid or oversized response.');
    }
  };
}

function parseOutput(text) {
  if (typeof text !== 'string' || !text.trim()) throw platformError('MODEL_RESPONSE', 'The model returned no text.');
  try { return JSON.parse(text); }
  catch { return text; }
}

function serializedCall(key, receiptDir, request, execute) {
  if (!receiptDir) return execute();
  fs.mkdirSync(receiptDir, { recursive: true, mode: 0o700 });
  const file = path.join(receiptDir, key + '.json');
  return withStationLock(file, async () => {
    const fingerprint = recordDigest(request);
    if (fs.existsSync(file)) {
      const prior = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (prior.fingerprint !== fingerprint || !prior.result) {
        throw platformError('UNCERTAIN', 'Verify the previous model call before retrying this operation.');
      }
      return prior.result;
    }
    writeAtomic(file, JSON.stringify({ fingerprint }), 0o600, { exclusive: true });
    const result = await execute();
    writeAtomic(file, JSON.stringify({ fingerprint, result }), 0o600);
    return result;
  });
}

export function createModelProvider(config, { environment = process.env, fetchImpl = fetch, receiptDir } = {}) {
  if (!isSlug(config?.id) || typeof config.model !== 'string' || !config.model.trim() || config.model.length > 120 ||
      typeof (config.instructions ?? '') !== 'string' || (config.instructions?.length ?? 0) > 16000 || typeof fetchImpl !== 'function' ||
      (config.chatTemplate !== undefined && typeof config.chatTemplate !== 'boolean') ||
      (receiptDir !== undefined && !path.isAbsolute(receiptDir))) {
    throw modelFailure('Choose a provider ID, an exact model name, and bounded instructions.');
  }
  const { id, model, provider, instructions = '' } = config;
  if (config.jsonSchema !== undefined && (provider !== 'llama' || !boundedJson(config.jsonSchema, 8192) ||
      config.jsonSchema?.type !== 'object')) {
    throw modelFailure('Supply a bounded object schema only for the approved local llama-server.');
  }
  if (provider === 'anthropic') {
    return createAnthropicProvider({
      id, model, apiKey: apiKey(config, environment), fetchImpl, receiptDir,
      system: instructions ? [instructions] : [], cache: config.cache ?? true,
    });
  }
  if (!['llama', 'openai'].includes(provider)) throw modelFailure('Choose a local llama-server, Anthropic, or OpenAI provider.');
  const local = provider === 'llama';
  const chatTemplate = local && config.chatTemplate === true;
  const origin = local ? loopbackOrigin(config.endpoint) : new URL('https://api.openai.com');
  if (local && !isDigest(config.weights)) throw modelFailure('Enter the SHA-256 of the approved local model weights.');
  const jsonSchema = config.jsonSchema && structuredClone(config.jsonSchema);
  const digest = recordDigest({ provider, model, instructions, ...(local ? { weights: config.weights, chatTemplate } : {}),
    ...(jsonSchema ? { jsonSchema } : {}) });
  const post = jsonClient(origin, { 'content-type': 'application/json',
    ...(!local ? { authorization: 'Bearer ' + apiKey(config, environment) } : {}) }, fetchImpl);
  function checkedPrompt(prompt) {
    if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > 64 * 1024) {
      throw modelFailure('Supply a nonempty prompt within the Station byte limit.');
    }
    return prompt;
  }
  const remoteInput = (prompt) => ({ model, ...(instructions ? { instructions } : {}), input: checkedPrompt(prompt) });
  let latest;
  const localTokens = async (prompt) => {
    if (latest && latest.prompt === prompt) return latest.tokens;
    const userText = checkedPrompt(prompt);
    let formatted = (instructions ? instructions + '\n\n' : '') + userText;
    if (chatTemplate) {
      const messages = [...(instructions ? [{ role: 'system', content: instructions }] : []),
        { role: 'user', content: userText }];
      formatted = (await post('/apply-template', { messages })).prompt;
      if (typeof formatted !== 'string' || !formatted || Buffer.byteLength(formatted) > 96 * 1024) {
        throw platformError('MODEL_RESPONSE', 'The local server did not produce a bounded chat prompt.');
      }
    }
    const { tokens } = await post('/tokenize', { content: formatted,
      add_special: true, parse_special: chatTemplate });
    if (!Array.isArray(tokens) || tokens.length === 0 || !tokens.every(usageCount)) {
      throw platformError('MODEL_USAGE', 'The local server did not return token IDs.');
    }
    latest = { prompt, tokens };
    return tokens;
  };
  return {
    id, digest, bytes: 0, provider, model,
    async testConnection() {
      const result = await post(local ? '/health' : `/v1/models/${encodeURIComponent(model)}`);
      if (local ? result.status !== 'ok' : result.id !== model) {
        throw platformError('MODEL_RESPONSE', 'The approved model was unavailable during the connection check.');
      }
      return { verified: true, modelCalls: 0 };
    },
    async probe() {
      if (local) {
        const health = await post('/health').catch(() => null);
        if (health?.status !== 'ok') return { loaded: false, digest };
      }
      return { loaded: true, digest, accelerator: local ? 'unknown' : 'remote', verified: false };
    },
    async countTokens(prompt) {
      const count = local ? (await localTokens(prompt)).length : (await post('/v1/responses/input_tokens', remoteInput(prompt))).input_tokens;
      if (!usageCount(count)) throw platformError('MODEL_USAGE', 'The provider did not count the submitted prompt.');
      return count;
    },
    async invoke({ key, prompt, maxOutputTokens }) {
      if (!isDigest(key) || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) {
        throw modelFailure('Supply a stable operation ID and an output token budget.');
      }
      const cap = Math.min(maxOutputTokens, 8192);
      const options = local
        ? { prompt: await localTokens(prompt), n_predict: cap, stream: false, cache_prompt: false, temperature: 0,
          ...(jsonSchema ? { json_schema: jsonSchema } : {}) }
        : { ...remoteInput(prompt), max_output_tokens: cap, store: false };
      return serializedCall(key, receiptDir, { digest, options }, async () => {
        const body = await post(local ? '/completion' : '/v1/responses', options);
        const inputTokens = local ? body.tokens_evaluated : body.usage?.input_tokens;
        const outputTokens = local ? body.tokens_predicted : body.usage?.output_tokens;
        if (!usageCount(inputTokens) || !usageCount(outputTokens) || outputTokens > cap) {
          throw platformError('MODEL_USAGE', 'The model returned missing or invalid token usage.');
        }
        if (!local && (body.status !== 'completed' || !Array.isArray(body.output))) {
          throw platformError('MODEL_RESPONSE', 'The remote model did not complete the response.');
        }
        const output = local ? body.content : body.output.filter(({ type }) => type === 'message')
          .flatMap(({ content }) => content ?? []).filter(({ type }) => type === 'output_text').map(({ text }) => text).join('');
        return { output: parseOutput(output), inputTokens, outputTokens,
          paidInputTokens: local ? 0 : inputTokens, paidOutputTokens: local ? 0 : outputTokens };
      });
    },
  };
}
