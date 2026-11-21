// The portable controller consumes verified Station metadata.
export function nextStation({ offers, catalog, attempted }) {
  const available = new Map(offers.map((offer) => [offer.pin, offer]));
  const seen = new Set(attempted);
  if (!catalog) {
    const offer = offers.find(({ pin, operation }) => operation === 'catalog' && !seen.has(pin));
    return offer && { pin: offer.pin, operation: 'catalog' };
  }
  for (const { backupId, expected, copies } of catalog.backups) {
    for (const pin of copies) {
      const offer = available.get(pin);
      if (!seen.has(pin) && offer?.operation === 'verify' && offer.backupIds.includes(backupId)) {
        return { pin, operation: 'verify', backupId, expected, report: 'match-and-digest' };
      }
    }
  }
}

export function visitOperation(scope) {
  return scope.operation === 'catalog' ? 'backup-catalog' : 'backup-verify';
}
