function main({ input, state, last }) {
  const goal = input.goal.trim();
  const id = 'recovery-' + input.project;
  if (state.phase === 0) {
    return { type: 'command', name: 'start-note', input: { id, title: goal }, state: { phase: 1 } };
  }
  if (state.phase === 1) {
    return { type: 'delegate', name: 'backup', input: { project: input.project }, state: { phase: 2 } };
  }
  if (state.phase === 2) {
    const { backupId, checklist } = last.output;
    return { type: 'command', name: 'save-note', input: { id, backupId, checklist }, state: { phase: 3 } };
  }
  return { type: 'finish', output: { id, backupId: last.output.backupId, status: last.output.status }, state };
}
