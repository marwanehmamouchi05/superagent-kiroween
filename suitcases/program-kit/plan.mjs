// Carried program planner. Pure: no imports, I/O, ambient state, or randomness.
// Snapshot content is treated as data. Malformed input yields null.

const MAX_QUEUE = 1000;
const MAX_SERVICES = 100;
const MAX_WALLS = 144;
const MIN_SIZE = 3;
const MAX_SIZE = 12;
const MAX_ID_LENGTH = 32;

const VIEWS = ["timeline", "reviews"];
const SCALES = ["standard", "large"];
const PANELS = ["queue", "review", "systems"];
const QUEUE_STATUSES = ["active", "review", "ready"];
const SERVICE_STATUSES = ["ok", "degraded", "down"];
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const REVIEW_LAYOUT = { view: "reviews", scale: "large", order: ["review", "queue", "systems"] };
const DEFAULT_LAYOUT = { view: "timeline", scale: "standard", order: ["queue", "systems", "review"] };

// Neighbor order: up, left, down, right.
const STEPS = [
  { dx: 0, dy: -1 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 1, dy: 0 },
];

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPolicy(policy) {
  return isRecord(policy) && policy.version === 1;
}

function validQueue(queue) {
  if (!Array.isArray(queue) || queue.length > MAX_QUEUE) return false;
  return queue.every((item) => isRecord(item) && QUEUE_STATUSES.includes(item.status));
}

function countStatus(queue, status) {
  let count = 0;
  for (const item of queue) if (item.status === status) count += 1;
  return count;
}

// ---- interface-designer ----

function readLayout(layout) {
  if (!isRecord(layout)) return null;
  const { view, scale, order } = layout;
  if (!VIEWS.includes(view) || !SCALES.includes(scale)) return null;
  if (!Array.isArray(order) || order.length !== PANELS.length) return null;
  if (!order.every((name) => PANELS.includes(name))) return null;
  if (new Set(order).size !== PANELS.length) return null;
  return { view, scale, order: [...order] };
}

function planInterface(snapshot) {
  const current = readLayout(snapshot.layout);
  if (!current || !validQueue(snapshot.queue)) return null;
  const target = countStatus(snapshot.queue, "review") > 0 ? REVIEW_LAYOUT : DEFAULT_LAYOUT;
  const same =
    current.view === target.view &&
    current.scale === target.scale &&
    current.order.every((name, i) => name === target.order[i]);
  if (same) return null;
  return {
    kind: "layout",
    value: { view: target.view, scale: target.scale, order: [...target.order] },
  };
}

// ---- game-rival ----

function readCoord(value, size) {
  if (!isRecord(value)) return null;
  const { x, y } = value;
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (x < 0 || y < 0 || x >= size || y >= size) return null;
  return { x, y };
}

// Full BFS from a cell index, in STEPS order. Records the distance, parent,
// and first step of the path to every reachable cell.
function search(start, size, blocked) {
  const dist = new Map([[start, 0]]);
  const parent = new Map([[start, null]]);
  const first = new Map([[start, null]]);
  const queue = [start];
  for (let head = 0; head < queue.length; head += 1) {
    const cell = queue[head];
    const cx = cell % size;
    const cy = (cell - cx) / size;
    for (const { dx, dy } of STEPS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const next = ny * size + nx;
      if (blocked.has(next) || dist.has(next)) continue;
      dist.set(next, dist.get(cell) + 1);
      parent.set(next, cell);
      first.set(next, first.get(cell) ?? { x: nx, y: ny });
      queue.push(next);
    }
  }
  return { dist, parent, first };
}

// Optional exit: returns its cell index, or null when absent, invalid, or walled.
function readExit(value, size, blocked) {
  const exit = readCoord(value, size);
  if (!exit) return null;
  const cell = exit.y * size + exit.x;
  return blocked.has(cell) ? null : cell;
}

function planRival(snapshot) {
  const game = snapshot.game;
  if (!isRecord(game)) return null;
  if (game.mode !== "superagent" || game.turn !== "rival") return null;

  const size = game.size;
  if (!Number.isInteger(size) || size < MIN_SIZE || size > MAX_SIZE) return null;
  if (!Array.isArray(game.walls) || game.walls.length > MAX_WALLS) return null;

  const rival = readCoord(game.rival, size);
  const player = readCoord(game.player, size);
  if (!rival || !player) return null;

  const blocked = new Set();
  for (const wall of game.walls) {
    const cell = readCoord(wall, size);
    if (!cell) return null;
    blocked.add(cell.y * size + cell.x);
  }
  if (blocked.has(rival.y * size + rival.x) || blocked.has(player.y * size + player.x)) return null;
  if (rival.x === player.x && rival.y === player.y) return null;

  const wait = { kind: "rival-move", value: { x: rival.x, y: rival.y } };
  const goal = player.y * size + player.x;
  const start = rival.y * size + rival.x;
  const fromRival = search(start, size, blocked);

  // Intercept: aim for the earliest cell on the player's route to the exit
  // that the rival can reach no later than the player does (rival moves first).
  const exitCell = readExit(game.exit, size, blocked);
  if (exitCell !== null) {
    const fromPlayer = search(goal, size, blocked);
    if (fromPlayer.dist.has(exitCell)) {
      const route = [];
      for (let cell = exitCell; cell !== null; cell = fromPlayer.parent.get(cell)) route.push(cell);
      route.reverse();
      for (let k = 1; k < route.length; k += 1) {
        const distance = fromRival.dist.get(route[k]);
        if (distance === undefined || distance > k + 1) continue;
        if (distance === 0) return wait;
        const step = fromRival.first.get(route[k]);
        return { kind: "rival-move", value: { x: step.x, y: step.y } };
      }
    }
  }

  // Direct pursuit, or a wait when the player cannot be reached.
  const chase = fromRival.first.get(goal);
  return chase ? { kind: "rival-move", value: { x: chase.x, y: chase.y } } : wait;
}

// ---- studio-governor ----

function readServices(services) {
  if (!Array.isArray(services) || services.length > MAX_SERVICES) return null;
  const seen = new Set();
  const result = [];
  for (const service of services) {
    if (!isRecord(service)) return null;
    const { id, status } = service;
    if (typeof id !== "string" || id.length > MAX_ID_LENGTH || !SLUG.test(id)) return null;
    if (!SERVICE_STATUSES.includes(status) || seen.has(id)) return null;
    seen.add(id);
    result.push({ id, status });
  }
  return result;
}

function sameBrief(prior, next) {
  if (!isRecord(prior)) return false;
  if (prior.ready !== next.ready || prior.pendingReviews !== next.pendingReviews) return false;
  const list = prior.attention;
  if (!Array.isArray(list) || list.length !== next.attention.length) return false;
  return list.every(
    (entry, i) =>
      isRecord(entry) && entry.id === next.attention[i].id && entry.status === next.attention[i].status,
  );
}

function planStudio(snapshot) {
  const services = readServices(snapshot.services);
  if (!services || !validQueue(snapshot.queue)) return null;
  const prior = snapshot.brief;
  if (prior !== null && !isRecord(prior)) return null;

  const attention = services
    .filter((service) => service.status !== "ok")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const brief = {
    ready: services.length - attention.length,
    attention,
    pendingReviews: countStatus(snapshot.queue, "review"),
  };
  if (prior !== null && sameBrief(prior, brief)) return null;
  return { kind: "staff-brief", value: brief };
}

// ---- entry point ----

export function planProgram(role, snapshot, policy) {
  try {
    if (!isPolicy(policy) || !isRecord(snapshot)) return null;
    switch (role) {
      case "interface-designer":
        return planInterface(snapshot);
      case "game-rival":
        return planRival(snapshot);
      case "studio-governor":
        return planStudio(snapshot);
      default:
        return null;
    }
  } catch {
    return null;
  }
}
