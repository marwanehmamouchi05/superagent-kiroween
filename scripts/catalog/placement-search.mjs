import { trials } from './experiments.mjs';

const budget = 128;
const width = 8;
const seeds = [42, 328, 1729, 2027];
const fixtures = [
  { id: 'sparse', quota: [3, 3, 3], offers: [[0, 1, 2, 6], [0, 1, 1, 3], [0, 2, 1, 4], [1, 2, 9, 2],
    [1, 2, 2, 3], [0, 2, 1, 5], [1, 2, 2, 6], [0, 1, 1, 2]] },
  { id: 'skewed', quota: [2, 2, 4], offers: [[0, 2, 1, 4], [0, 1, 2, 7], [0, 2, 2, 4], [0, 2, 2, 7],
    [1, 2, 2, 6], [0, 2, 4, 7], [1, 2, 4, 6], [0, 2, 2, 4]] },
  { id: 'held-out', quota: [1, 3, 4], offers: [[0, 1, 1, 2], [0, 2, 1, 3], [0, 1, 2, 8], [1, 2, 1, 7],
    [1, 2, 1, 6], [1, 2, 1, 3], [0, 2, 2, 3], [0, 2, 1, 4]] },
];

function random(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}
function objective(fixture, mask) {
  const occupancy = [0, 0, 0];
  let cost = 0;
  for (const [index, offer] of fixture.offers.entries()) {
    const part = (mask >> index) & 1;
    occupancy[offer[part]]++;
    cost += offer[2 + part];
  }
  const over = occupancy.reduce((sum, load, station) => sum + Math.max(0, load - fixture.quota[station]), 0);
  return { cost, over, score: over * 100 + cost };
}
function probabilitiesToMask(probabilities, draw) {
  return probabilities.reduce((mask, p, index) => mask | ((draw() < p ? 1 : 0) << index), 0);
}
function evalBudget(fixture) {
  let evaluations = 0;
  let best;
  return {
    compare(mask) {
      if (++evaluations > budget) throw Error('Placement trial exceeded its registered fitness budget.');
      const result = { mask, ...objective(fixture, mask) };
      if (!best || result.score < best.score) best = result;
      return result.score;
    },
    outcome() { return { ...best, evaluations }; },
  };
}
const maskLimit = 1 << width;

function randomSearch(compare, draw) {
  for (let count = 0; count < budget; count++) compare(Math.floor(draw() * maskLimit));
}
function genetic(compare, draw) {
  let population = Array.from({ length: 16 }, () => Math.floor(draw() * maskLimit));
  for (let round = 0; round < 8; round++) {
    const ranked = population.map((mask) => ({ mask, score: compare(mask) })).sort((a, b) => a.score - b.score);
    const elite = ranked.slice(0, 6);
    population = Array.from({ length: 16 }, (_, index) => {
      if (index < 2) return elite[index].mask;
      const a = elite[Math.floor(draw() * elite.length)].mask;
      const b = elite[Math.floor(draw() * elite.length)].mask;
      const cut = (1 << (1 + Math.floor(draw() * (width - 1)))) - 1;
      const child = (a & cut) | (b & ~cut);
      return draw() < 0.4 ? child ^ (1 << Math.floor(draw() * width)) : child;
    });
  }
}
function particles(compare, draw) {
  const swarm = Array.from({ length: 16 }, () => ({ mask: Math.floor(draw() * maskLimit), velocity: Array(width).fill(0),
    best: null, score: Infinity }));
  let leader;
  for (let round = 0; round < 8; round++) {
    for (const particle of swarm) {
      const score = compare(particle.mask);
      if (score < particle.score) { particle.best = particle.mask; particle.score = score; }
      if (!leader || score < leader.score) leader = { mask: particle.mask, score };
    }
    for (const particle of swarm) {
      particle.velocity = particle.velocity.map((v, i) => {
        const part = (candidate) => (candidate >> i) & 1;
        return 0.7 * v + 1.5 * draw() * (part(particle.best) - part(particle.mask)) +
          1.5 * draw() * (part(leader.mask) - part(particle.mask));
      });
      particle.mask = probabilitiesToMask(particle.velocity.map((v) => 1 / (1 + Math.exp(-v))), draw);
    }
  }
}
function ants(compare, draw) {
  let choices = Array.from({ length: width }, () => [1, 1]);
  for (let round = 0; round < 8; round++) {
    const candidates = Array.from({ length: 16 }, () => {
      const mask = probabilitiesToMask(choices.map(([a, b]) => b / (a + b)), draw);
      return { mask, score: compare(mask) };
    }).sort((a, b) => a.score - b.score);
    choices = choices.map(([a, b], index) => {
      const reinforced = [0, 0];
      for (const { mask, score } of candidates.slice(0, 4)) reinforced[(mask >> index) & 1] += 12 / (1 + score);
      return [0.66 * a + reinforced[0] + 0.05, 0.66 * b + reinforced[1] + 0.05];
    });
  }
}
function tabu(compare, draw) {
  let current = Math.floor(draw() * maskLimit);
  const memory = [];
  for (let round = 0; round < 16; round++) {
    const neighbors = Array.from({ length: width }, (_, index) => {
      const mask = current ^ (1 << index);
      return { mask, score: compare(mask) };
    }).sort((a, b) => a.score - b.score);
    memory.push(current);
    if (memory.length > 5) memory.shift();
    current = (neighbors.find(({ mask }) => !memory.includes(mask)) ?? neighbors[0]).mask;
  }
}
function distribution(compare, draw) {
  let probabilities = Array(width).fill(0.5);
  for (let round = 0; round < 8; round++) {
    const population = Array.from({ length: 16 }, () => {
      const mask = probabilitiesToMask(probabilities, draw);
      return { mask, score: compare(mask) };
    }).sort((a, b) => a.score - b.score).slice(0, 5);
    probabilities = probabilities.map((previous, index) => {
      const means = population.reduce((sum, { mask }) => sum + ((mask >> index) & 1), 0) / population.length;
      return Math.max(0.06, Math.min(0.94, 0.33 * previous + 0.67 * means));
    });
  }
}

export async function placementSearch() {
  const implementations = { random: randomSearch, genetic, particles, ants, tabu, distribution };
  return trials(() => fixtures.map((fixture) => {
    const greedy = fixture.offers.reduce((mask, [, , left, right], i) => mask | (Number(right < left) << i), 0);
    const exact = Array.from({ length: maskLimit }, (_, mask) => objective(fixture, mask)).reduce((a, b) => b.score < a.score ? b : a);
    const techniques = Object.fromEntries(Object.entries(implementations).map(([id, run]) => [id, seeds.map((seed) => {
      const bench = evalBudget(fixture);
      run(bench.compare, random(seed));
      return { seed, ...bench.outcome() };
    })]));
    return { id: fixture.id, quota: fixture.quota, offers: fixture.offers, greedy: objective(fixture, greedy), exact, techniques };
  }), 4);
}
