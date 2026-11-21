export function watchRequest() {
  return { op: 'log-snapshot', path: '.' };
}

export function receipt(count) {
  return `Recorded ${count} signed security alerts.`;
}
