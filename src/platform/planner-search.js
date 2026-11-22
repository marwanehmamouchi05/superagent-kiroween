// Goal planner search.
//
// findPlan must stay self-contained: the controller embeds it in the QuickJS
// sandbox with findPlan.toString(), so it may not reference imports, module
// bindings or host-only globals. Every helper lives inside the function body.
//
// Semantics (see .kiro/specs/superagent-planner/design.md):
// - facts and goal map atom -> boolean. An atom missing from the state is
//   unknown. A requirement or goal entry is met only by the same boolean, so
//   unknown never satisfies true or false, and false is distinct from unknown.
// - effects map atom -> boolean | null. A boolean sets the observation and
//   null forgets it, making the atom unknown again.
// - Plans are ranked by lower cost, then fewer actions, then the
//   lexicographic order of action indices in the input array.
// - A plan may use at most maxSteps actions and at most maxCost total cost.
//   'unreachable' means no plan exists within those bounds.
// - maxStates bounds the number of search states held in memory, counting the
//   initial state. 'limit' means that bound stopped the search before it could
//   prove the best plan or prove that none exists.
// - Different numbers of turns to the same facts are kept as separate labels
//   unless one is no worse in both cost and turns, so a cheaper-longer path and
//   a more expensive-shorter path to the same facts both survive.
// - Inputs are never mutated. The caller validates them.

export function findPlan({ facts, goal, actions, maxSteps, maxCost, maxStates }) {
  function entriesOf(map) {
    if (map === null || map === undefined) return [];
    const keys = Object.keys(map).sort();
    const entries = [];
    for (let i = 0; i < keys.length; i += 1) entries.push([keys[i], map[keys[i]]]);
    return entries;
  }

  function satisfied(state, entries) {
    for (let i = 0; i < entries.length; i += 1) {
      if (state.get(entries[i][0]) !== entries[i][1]) return false;
    }
    return true;
  }

  function apply(state, effects) {
    const next = new Map(state);
    for (let i = 0; i < effects.length; i += 1) {
      const atom = effects[i][0];
      const value = effects[i][1];
      if (value === null) next.delete(atom);
      else next.set(atom, value);
    }
    return next;
  }

  function keyOf(state) {
    const atoms = Array.from(state.keys()).sort();
    const parts = [];
    for (let i = 0; i < atoms.length; i += 1) parts.push([atoms[i], state.get(atoms[i])]);
    return JSON.stringify(parts);
  }

  function comparePaths(a, b) {
    const length = Math.min(a.length, b.length);
    for (let i = 0; i < length; i += 1) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return a.length - b.length;
  }

  // Total search order: cost, then turns, then action order.
  function compare(a, b) {
    if (a.cost !== b.cost) return a.cost - b.cost;
    if (a.steps !== b.steps) return a.steps - b.steps;
    return comparePaths(a.path, b.path);
  }

  // a dominates b (same facts) when every extension of b is matched by an
  // extension of a that is no worse and fits the same step and cost caps.
  function dominates(a, b) {
    if (a.cost > b.cost || a.steps > b.steps) return false;
    if (a.cost < b.cost || a.steps < b.steps) return true;
    return comparePaths(a.path, b.path) < 0;
  }

  const heap = [];

  function push(node) {
    heap.push(node);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (compare(heap[i], heap[parent]) >= 0) break;
      const swap = heap[i];
      heap[i] = heap[parent];
      heap[parent] = swap;
      i = parent;
    }
  }

  function pop() {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const left = 2 * i + 1;
        const right = left + 1;
        let best = i;
        if (left < heap.length && compare(heap[left], heap[best]) < 0) best = left;
        if (right < heap.length && compare(heap[right], heap[best]) < 0) best = right;
        if (best === i) break;
        const swap = heap[i];
        heap[i] = heap[best];
        heap[best] = swap;
        i = best;
      }
    }
    return top;
  }

  function miss(status) {
    return { status, actions: [], cost: null };
  }

  if (!(maxStates >= 1)) return miss('limit');

  const model = [];
  for (let i = 0; i < actions.length; i += 1) {
    model.push({
      id: actions[i].id,
      cost: actions[i].cost,
      requires: entriesOf(actions[i].requires),
      effects: entriesOf(actions[i].effects),
    });
  }
  const goalEntries = entriesOf(goal);

  const initial = new Map();
  const factEntries = entriesOf(facts);
  for (let i = 0; i < factEntries.length; i += 1) {
    if (typeof factEntries[i][1] === 'boolean') initial.set(factEntries[i][0], factEntries[i][1]);
  }

  // Non-dominated labels per set of facts, both queued and already expanded.
  const frontier = new Map();
  const start = { state: initial, cost: 0, steps: 0, path: [], dead: false };
  frontier.set(keyOf(initial), [start]);
  push(start);
  let stored = 1;
  // Best-ranked label that maxStates forced the search to discard.
  let dropped = null;

  while (heap.length > 0) {
    const node = pop();
    if (node.dead) continue;
    // Every plan from here on ranks after a discarded label that might have
    // led to a better plan, so the result can no longer be proven.
    if (dropped !== null && compare(dropped, node) < 0) return miss('limit');
    if (satisfied(node.state, goalEntries)) {
      const ids = [];
      for (let i = 0; i < node.path.length; i += 1) ids.push(model[node.path[i]].id);
      return { status: 'found', actions: ids, cost: node.cost };
    }
    if (node.steps >= maxSteps) continue;

    for (let index = 0; index < model.length; index += 1) {
      const action = model[index];
      const cost = node.cost + action.cost;
      if (cost > maxCost) continue;
      if (!satisfied(node.state, action.requires)) continue;

      const state = apply(node.state, action.effects);
      const key = keyOf(state);
      const child = { state, cost, steps: node.steps + 1, path: node.path.concat([index]), dead: false };
      const labels = frontier.get(key) || [];

      let dominated = false;
      for (let i = 0; i < labels.length; i += 1) {
        if (dominates(labels[i], child)) {
          dominated = true;
          break;
        }
      }
      if (dominated) continue;

      if (stored >= maxStates) {
        if (dropped === null || compare(child, dropped) < 0) {
          dropped = { cost: child.cost, steps: child.steps, path: child.path };
        }
        continue;
      }

      const kept = [];
      for (let i = 0; i < labels.length; i += 1) {
        if (dominates(child, labels[i])) labels[i].dead = true;
        else kept.push(labels[i]);
      }
      kept.push(child);
      frontier.set(key, kept);
      stored += 1;
      push(child);
    }
  }

  return miss(dropped === null ? 'unreachable' : 'limit');
}
