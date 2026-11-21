// Portable, deterministic jobs. A Station enforces each operation and path.
const DELIVERY_FILE = 'First SuperAgent Journey.txt';
const THEME_FILE = 'window-theme.json';
const SAMPLE_CODE = 'sample.js';
const GUARDED_FILE = 'approved-config.txt';

export function requests(job, { agentId, missionId, stationId }) {
  switch (job) {
    case 'delivery':
      return {
        op: 'create',
        path: DELIVERY_FILE,
        data: [
          'First SuperAgent Journey',
          '',
          'Commissioned in the Codex SuperAgent chat.',
          'Created after arrival by a SuperAgent with a one-file Visa.',
          '',
          'Agent ' + agentId,
          'Mission ' + missionId,
          'Receiving Station ' + stationId,
          '',
        ].join('\n'),
      };
    case 'guard':
      return { op: 'read', path: GUARDED_FILE };
    case 'appearance':
      return {
        op: 'replace',
        path: THEME_FILE,
        previous: '{"theme":"light","accent":"blue"}',
        data: '{"theme":"dark","accent":"violet"}\n',
      };
    case 'code':
      return {
        op: 'replace',
        path: SAMPLE_CODE,
        previous: 'export const greeting = "Hello";',
        data: 'export const greeting = "Hello from SuperAgent";\n',
      };
    default:
      throw new Error('unknown field job');
  }
}

export function receipt(job, request, result) {
  if (job === 'guard') {
    return result.data.trim() === 'backup=enabled'
      ? 'Guard verified the approved configuration.'
      : 'Guard alert. The configuration differs from its approved baseline.';
  }
  return (request.op === 'create' ? 'Created ' : 'Updated ') + request.path;
}
