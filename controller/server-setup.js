export function setupRequest() {
  return { op: 'provision', path: '.' };
}

export function receipt({ service, port, release }) {
  return `Verified ${service} ${release} on loopback port ${port}.`;
}
