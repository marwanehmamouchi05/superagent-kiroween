import { createHash } from 'node:crypto';
import { keysAre } from '../backup-records.js';
import { recordDigest } from '../custody.js';
import { isDigest, isSlug } from '../platform/contracts.js';
import { openOperator } from '../operator-store.js';
import { StationError, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';

const FILE = 'repository-guidance.json';
const MAX_TEXT = 12 * 1024;
const REPOSITORY = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const PATH = /^[A-Za-z0-9_.\/-]{1,240}\.md$/;
function fail(message) { throw new StationError('GUIDANCE', message); }

function read(op) {
  if (!op.identity.has(FILE)) return {};
  const record = op.identity.readEnvelope(FILE, 'GUIDANCE', 'repository guidance');
  if (!op.identity.verifies(record) || record.payload.version !== 1) fail('Restore the approved guidance registry.');
  return record.payload.guides;
}

function validId(id) { return isSlug(id) && !(id in Object.prototype); }

function source(data) {
  if (!keysAre(data, ['id', 'repository', 'commit', 'file', 'sha256', 'license']) || !validId(data.id) || !isDigest(data.sha256) ||
      typeof data.commit !== 'string' || !/^[a-f0-9]{40}$/.test(data.commit) ||
      typeof data.license !== 'string' || !/^[A-Za-z0-9.+-]{1,64}$/.test(data.license) ||
      typeof data.file !== 'string' || !PATH.test(data.file) || data.file.split('/').some((part) => !part || part === '.' || part === '..')) {
    fail('Choose a public repository, full commit, Markdown file, SHA-256, and declared license.');
  }
  const repository = typeof data.repository === 'string' && REPOSITORY.exec(data.repository);
  if (!repository || repository.slice(1).some((part) => part === '.' || part === '..')) fail('Use the exact HTTPS GitHub repository address.');
  return `https://raw.githubusercontent.com/${repository[1]}/${repository[2]}/${data.commit}/${data.file}`;
}

async function fetchGuide(data, fetchImpl) {
  const url = source(data);
  let response;
  try { response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(10000) }); }
  catch { fail('The pinned repository file could not be reached.'); }
  if (!response.ok || !response.body) { await response.body?.cancel(); fail('The pinned repository file is unavailable.'); }
  let size = 0;
  const chunks = [];
  for await (const block of response.body) {
    size += block.length;
    if (size > MAX_TEXT) fail('Choose a guidance file of 12 KiB or less.');
    chunks.push(Buffer.from(block));
  }
  const bytes = Buffer.concat(chunks);
  if (createHash('sha256').update(bytes).digest('hex') !== data.sha256) fail('The repository file differs from the approved SHA-256.');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { fail('The approved guidance must be UTF-8 text.'); }
  if (!text.trim() || text.includes('\0')) fail('Choose a nonempty text guidance file.');
  return { ...data, url, text };
}

function metadata({ text, ...guide }) { return guide; }

export function approvedGuidance(op, ref) {
  if (!keysAre(ref, ['id', 'sha256']) || !validId(ref.id) || !isDigest(ref.sha256)) fail('Choose an exact approved guide ID and SHA-256.');
  const guide = read(op)[ref.id];
  if (!guide?.enabled || guide.sha256 !== ref.sha256) fail('Enable and select the exact reviewed repository guide.');
  return guide;
}

export async function guideAction(root, action, data, { fetchImpl = fetch } = {}) {
  const op = openOperator(root);
  if (action === 'guide-list') return Object.values(read(op)).map(metadata);
  if (action === 'guide-preview') return op.identity.sign({ type: 'repository-guide-preview', guide: await fetchGuide(data, fetchImpl) });
  return withStationLock(op.identity.file(FILE), () => {
    const guides = read(op);
    let guide;
    if (action === 'guide-approve') {
      const preview = data.preview;
      if (!op.identity.verifies(preview) || preview.payload.type !== 'repository-guide-preview' || !validId(preview.payload.guide?.id)) {
        fail('Approve the Station-signed repository text preview.');
      }
      const candidate = preview.payload.guide;
      const { enabled, ...prior } = guides[candidate.id] ?? {};
      if (enabled !== undefined && recordDigest(prior) !== recordDigest(candidate)) fail('Choose a new ID for a different guidance revision.');
      if (!guides[candidate.id] && Object.keys(guides).length >= 32) fail('The Station guidance registry is full.');
      guide = { ...candidate, enabled: true };
    } else if (action === 'guide-disable') {
      guide = { ...approvedGuidance(op, data), enabled: false };
    } else fail('Choose a supported repository guidance action.');
    guides[guide.id] = guide;
    writeAtomic(op.identity.file(FILE), JSON.stringify(op.identity.sign({ version: 1, guides })), 0o600);
    return metadata(guide);
  }, { waitMs: 1500 });
}
