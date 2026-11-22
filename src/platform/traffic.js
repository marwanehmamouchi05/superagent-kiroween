const counts = { bridge: { sent: 0, received: 0 }, lighthouse: { sent: 0, received: 0 } };

export function countTraffic(channel, direction, bytes) {
  counts[channel][direction] += bytes;
}

export function trafficMetrics() {
  return structuredClone(counts);
}
