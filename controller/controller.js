// Portable mission controller. The Station hashes this file, checks the digest
// against the signed passport, and only then imports it.
import crypto from 'node:crypto';

export const REPORT_FILE = 'REPORT.md';

// Deterministic local adapter. It proposes tool requests; the Station gates them.
export function createAdapter() {
  return {
    next(state) {
      if (state.phase === 'read') {
        return { op: 'read', path: state.note };
      }
      if (state.phase === 'append') {
        return { op: 'append', path: REPORT_FILE, data: state.section };
      }
      throw new Error(`unknown phase: ${state.phase}`);
    },
  };
}

// Note content is treated as data: it is summarized, never interpreted.
export function buildSection({ index, note, content }) {
  const lines = content.split(/\r?\n/);
  const title = (lines.find((l) => l.trim()) ?? '(empty)').trim().slice(0, 80);
  const words = content.split(/\s+/).filter(Boolean).length;
  const digest = crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);
  return [
    `## Step ${index + 1}: ${note}`,
    `- Title line: ${JSON.stringify(title)}`,
    `- Words: ${words}`,
    `- Digest: ${digest}`,
  ].join('\n');
}
