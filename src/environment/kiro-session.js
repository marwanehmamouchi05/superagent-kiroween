import path from 'node:path';
import { StationError } from '../station.js';

function fail(message) { throw new StationError('KIRO_SESSION', message); }

function values(options) {
  return (options ?? []).flatMap((option) => typeof option.value === 'string' ? [option.value] : values(option.options));
}

export async function openKiroSession(client, { cwd, model, sessionId } = {}) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || typeof model !== 'string' || !model) {
    fail('Choose an approved Kiro worktree and an exact model ID.');
  }
  const hello = await client.request('initialize', { protocolVersion: 1, clientCapabilities: {},
    clientInfo: { name: 'superagent-environment', version: '1.4.0' } });
  if (hello?.protocolVersion !== 1) fail('Kiro did not negotiate the supported ACP protocol version.');
  if (sessionId && !hello.agentCapabilities?.loadSession) fail('This Kiro process cannot reload a prior session.');
  const requested = { cwd, mcpServers: [], ...(sessionId ? { sessionId } : {}) };
  const session = await client.request(sessionId ? 'session/load' : 'session/new', requested);
  const id = sessionId ?? session?.sessionId;
  if (typeof id !== 'string' || !id.length || id.length > 512) fail('Kiro did not return a usable session ID.');
  const option = session?.configOptions?.find(({ id }) => id === 'model');
  const availableModels = values(option?.options);
  if (!availableModels.includes(model)) fail(`Kiro did not offer the requested model ${model}. Select an available model.`);
  if (option.currentValue !== model) {
    const updated = await client.request('session/set_config_option', { sessionId: id, configId: 'model', value: model });
    if (updated?.configOptions?.find(({ id }) => id === 'model')?.currentValue !== model) {
      fail('Kiro did not confirm the requested model.');
    }
  }
  let busy = false;
  return Object.freeze({ id, model, availableModels,
    async prompt(text) {
      if (busy || typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 64 * 1024) {
        fail('Start one Kiro turn with a specific brief up to 64 KiB.');
      }
      busy = true;
      try { return await client.request('session/prompt', { sessionId: id, prompt: [{ type: 'text', text }] }); }
      catch (error) {
        if (error.code === 'TIMEOUT') await client.notify('session/cancel', { sessionId: id }).catch(() => {});
        throw error;
      }
      finally { busy = false; }
    },
    async cancel() { if (busy) await client.notify('session/cancel', { sessionId: id }); },
  });
}
