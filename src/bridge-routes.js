// Operator-approved backup origins for one paired Bridge Station. Each origin
// follows the same HTTPS or loopback HTTP rule as the primary endpoint. Route
// priority is the configured order, and a route grants no authority by itself.
import { endpointUrl } from './recovery-policy.js';
import { StationError } from './station.js';

export const MAX_BRIDGE_ALTERNATES = 3;

export function alternateBridgeOrigins(value, primary) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_BRIDGE_ALTERNATES) {
    throw new StationError('CONFIG', `list up to ${MAX_BRIDGE_ALTERNATES} backup Bridge origins`);
  }
  const urls = value.map((origin) => {
    if (typeof origin !== 'string') throw new StationError('CONFIG', 'provide each backup Bridge origin as a URL');
    return endpointUrl(origin, 'Bridge');
  });
  const main = primary === undefined ? undefined : endpointUrl(primary, 'Bridge');
  if (urls.includes(main) || new Set(urls).size !== urls.length) {
    throw new StationError('CONFIG', 'use distinct origins for the primary and backup Bridge routes');
  }
  return urls;
}
