function main({ input, turn, last }) {
  if (turn === 0) return { type: 'command', name: 'usable-backup', input, state: {} };
  const { backupId, checklist, auditTag } = last.output;
  return { type: 'finish', output: { backupId, checklist, auditTag }, state: {} };
}
