export function nextCapability({ offers, mission, catalog, attempts }) {
  const declined = new Set(attempts.map(({ pin, target }) => pin + ':' + target));
  const available = (capability, target) => offers.filter(({ pin, capabilities }) =>
    capabilities.includes(capability) && !declined.has(pin + ':' + target));
  if (mission.kind === 'search') {
    const offer = available('library.search.v1', 'search')[0];
    return offer && { pin: offer.pin, capability: 'library.search.v1', input: mission.input, target: 'search' };
  }
  if (!catalog) {
    const offer = available('backup.catalog.v1', 'catalog')[0];
    return offer && {
      pin: offer.pin, capability: 'backup.catalog.v1', input: { project: mission.input.project }, target: 'catalog',
    };
  }
  for (const backup of [...catalog.backups].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
    const candidates = available('backup.restore.sqlite.v1', backup.backupId);
    for (const pin of backup.copies) {
      if (candidates.some((offer) => offer.pin === pin)) {
        return {
          pin, capability: 'backup.restore.sqlite.v1', target: backup.backupId,
          input: { ...mission.input, backupId: backup.backupId, checksum: backup.checksum },
        };
      }
    }
  }
}
