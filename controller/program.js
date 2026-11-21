export function nextAction(role, snapshot, plan) {
  return plan(role, snapshot);
}

export function receipt(program, action, revision) {
  return 'Applied ' + action + ' to ' + program + ' at revision ' + revision + '.';
}
