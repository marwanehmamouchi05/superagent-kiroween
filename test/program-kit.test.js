import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planProgram } from "../suitcases/program-kit/plan.mjs";

const policy = JSON.parse(
  readFileSync(new URL("../suitcases/program-kit/policy.json", import.meta.url), "utf8"),
);

const plan = (role, snapshot) => planProgram(role, snapshot, policy);

const REVIEW_LAYOUT = { view: "reviews", scale: "large", order: ["review", "queue", "systems"] };
const DEFAULT_LAYOUT = { view: "timeline", scale: "standard", order: ["queue", "systems", "review"] };

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

test("policy is version 1 and other policies are rejected", () => {
  assert.deepEqual(policy, { version: 1 });
  const snapshot = { layout: DEFAULT_LAYOUT, queue: [{ status: "review" }] };
  assert.equal(planProgram("interface-designer", snapshot, { version: 2 }), null);
  assert.equal(planProgram("interface-designer", snapshot, null), null);
  assert.equal(plan("unknown-role", snapshot), null);
});

// ---- interface-designer ----

test("interface-designer switches the whole layout when a review exists", () => {
  const snapshot = { layout: DEFAULT_LAYOUT, queue: [{ status: "active" }, { status: "review" }] };
  assert.deepEqual(plan("interface-designer", snapshot), { kind: "layout", value: REVIEW_LAYOUT });
});

test("interface-designer returns to the default layout when no review remains", () => {
  const snapshot = { layout: REVIEW_LAYOUT, queue: [{ status: "ready" }] };
  assert.deepEqual(plan("interface-designer", snapshot), { kind: "layout", value: DEFAULT_LAYOUT });
});

test("interface-designer is idempotent once the target is applied", () => {
  const queue = [{ status: "review" }];
  const first = plan("interface-designer", { layout: DEFAULT_LAYOUT, queue });
  assert.equal(plan("interface-designer", { layout: first.value, queue }), null);
  assert.equal(plan("interface-designer", { layout: DEFAULT_LAYOUT, queue: [] }), null);
});

test("interface-designer replans a partially matching layout", () => {
  const layout = { view: "reviews", scale: "large", order: ["queue", "review", "systems"] };
  const result = plan("interface-designer", { layout, queue: [{ status: "review" }] });
  assert.deepEqual(result.value, REVIEW_LAYOUT);
});

test("interface-designer does not share arrays with its constants", () => {
  const result = plan("interface-designer", { layout: DEFAULT_LAYOUT, queue: [{ status: "review" }] });
  result.value.order.push("x");
  const again = plan("interface-designer", { layout: DEFAULT_LAYOUT, queue: [{ status: "review" }] });
  assert.deepEqual(again.value, REVIEW_LAYOUT);
});

test("interface-designer rejects malformed layouts and queues", () => {
  const queue = [{ status: "review" }];
  const bad = [
    { view: "other", scale: "large", order: ["review", "queue", "systems"] },
    { view: "reviews", scale: "huge", order: ["review", "queue", "systems"] },
    { view: "reviews", scale: "large", order: ["review", "review", "systems"] },
    { view: "reviews", scale: "large", order: ["review", "queue"] },
    { view: "reviews", scale: "large", order: ["review", "queue", "systems", "queue"] },
    { view: "reviews", scale: "large", order: "review,queue,systems" },
    null,
  ];
  for (const layout of bad) assert.equal(plan("interface-designer", { layout, queue }), null);
  assert.equal(plan("interface-designer", { layout: DEFAULT_LAYOUT, queue: [{ status: "bogus" }] }), null);
  assert.equal(plan("interface-designer", { layout: DEFAULT_LAYOUT, queue: "review" }), null);
  assert.equal(plan("interface-designer", { layout: DEFAULT_LAYOUT }), null);
  assert.equal(plan("interface-designer", null), null);
});

test("interface-designer rejects an oversized queue", () => {
  const queue = Array.from({ length: 1001 }, () => ({ status: "review" }));
  assert.equal(plan("interface-designer", { layout: DEFAULT_LAYOUT, queue }), null);
});

// ---- game-rival ----

const game = (overrides = {}) => ({
  mode: "superagent",
  turn: "rival",
  size: 5,
  walls: [],
  player: { x: 4, y: 2 },
  rival: { x: 0, y: 2 },
  ...overrides,
});

test("game-rival takes the first step of a shortest path and does not mutate input", () => {
  const snapshot = deepFreeze({
    game: game({ walls: [{ x: 2, y: 2 }], player: { x: 3, y: 2 }, rival: { x: 1, y: 2 } }),
  });
  const before = JSON.stringify(snapshot);
  // Straight right is walled; up and down detours tie, so up wins.
  assert.deepEqual(plan("game-rival", snapshot), { kind: "rival-move", value: { x: 1, y: 1 } });
  assert.equal(JSON.stringify(snapshot), before);
});

test("game-rival moves straight when the path is open", () => {
  const result = plan("game-rival", { game: game() });
  assert.deepEqual(result, { kind: "rival-move", value: { x: 1, y: 2 } });
});

test("game-rival breaks ties in up, left, down, right order", () => {
  const up = plan("game-rival", { game: game({ rival: { x: 2, y: 2 }, player: { x: 1, y: 1 } }) });
  assert.deepEqual(up.value, { x: 2, y: 1 });
  const left = plan("game-rival", { game: game({ rival: { x: 2, y: 2 }, player: { x: 1, y: 3 } }) });
  assert.deepEqual(left.value, { x: 1, y: 2 });
  const down = plan("game-rival", { game: game({ rival: { x: 2, y: 2 }, player: { x: 3, y: 3 } }) });
  assert.deepEqual(down.value, { x: 2, y: 3 });
});

test("game-rival acts only in superagent mode on the rival turn", () => {
  for (const mode of ["classic", "other"]) assert.equal(plan("game-rival", { game: game({ mode }) }), null);
  for (const turn of ["player", "finished", "other"]) {
    assert.equal(plan("game-rival", { game: game({ turn }) }), null);
  }
});

test("game-rival waits when the player is unreachable", () => {
  const snapshot = {
    game: game({
      size: 3,
      walls: [{ x: 1, y: 2 }, { x: 2, y: 1 }],
      player: { x: 2, y: 2 },
      rival: { x: 0, y: 0 },
    }),
  };
  assert.deepEqual(plan("game-rival", snapshot), { kind: "rival-move", value: { x: 0, y: 0 } });
});

test("game-rival rejects malformed games", () => {
  const cases = [
    { size: 2 },
    { size: 13 },
    { size: 4.5 },
    { walls: "none" },
    { walls: [{ x: 9, y: 0 }] },
    { walls: [{ x: 0.5, y: 0 }] },
    { walls: [{ x: 0, y: 2 }] }, // wall on the rival
    { walls: [{ x: 4, y: 2 }] }, // wall on the player
    { walls: Array.from({ length: 145 }, () => ({ x: 1, y: 1 })) },
    { rival: { x: -1, y: 0 } },
    { player: { x: "4", y: 2 } },
    { player: null },
    { rival: { x: 4, y: 2 } }, // already on the player
  ];
  for (const overrides of cases) {
    assert.equal(plan("game-rival", { game: game(overrides) }), null, JSON.stringify(overrides));
  }
  assert.equal(plan("game-rival", {}), null);
});

// Player at the top of column 0 runs down to the exit at the bottom.
const raceGame = (overrides = {}) =>
  game({
    size: 7,
    player: { x: 0, y: 0 },
    rival: { x: 2, y: 1 },
    exit: { x: 0, y: 6 },
    ...overrides,
  });

test("game-rival positions ahead of the player's route instead of chasing", () => {
  const snapshot = deepFreeze({ game: raceGame() });
  const before = JSON.stringify(snapshot);
  // Waypoint (0,1) is two moves away and the player needs one step to reach it.
  assert.deepEqual(plan("game-rival", snapshot), { kind: "rival-move", value: { x: 1, y: 1 } });
  assert.equal(JSON.stringify(snapshot), before);
  // Without an exit the rival chases the player directly (up first).
  const chase = plan("game-rival", { game: raceGame({ exit: undefined }) });
  assert.deepEqual(chase.value, { x: 2, y: 0 });
});

test("game-rival waits when it already stands on the earliest reachable waypoint", () => {
  const result = plan("game-rival", { game: raceGame({ rival: { x: 0, y: 1 } }) });
  assert.deepEqual(result, { kind: "rival-move", value: { x: 0, y: 1 } });
});

test("game-rival skips waypoints it cannot reach in time", () => {
  // From (2,3) the first waypoint is four moves away. The second is three moves away
  // and just reachable because the rival moves first.
  const result = plan("game-rival", { game: raceGame({ rival: { x: 2, y: 3 } }) });
  assert.deepEqual(result.value, { x: 2, y: 2 });
});

test("game-rival falls back to pursuit when no waypoint is reachable in time", () => {
  const far = raceGame({ size: 7, exit: { x: 0, y: 2 }, rival: { x: 6, y: 6 } });
  assert.deepEqual(plan("game-rival", { game: far }).value, { x: 6, y: 5 });
});

test("game-rival falls back to pursuit for an invalid or unusable exit", () => {
  const chase = { x: 2, y: 0 };
  const exits = [
    { x: 0, y: 7 }, // out of bounds
    { x: 1.5, y: 2 },
    { x: "0", y: 6 },
    "exit",
    null,
    { x: 0, y: 0 }, // on the player: no future waypoint
  ];
  for (const exit of exits) {
    const result = plan("game-rival", { game: raceGame({ exit }) });
    assert.deepEqual(result.value, chase, JSON.stringify(exit));
  }
  // Walled exit.
  const walled = raceGame({ walls: [{ x: 0, y: 6 }] });
  assert.deepEqual(plan("game-rival", { game: walled }).value, chase);
});

test("game-rival falls back when the player cannot reach the exit", () => {
  const sealed = raceGame({ walls: [{ x: 0, y: 3 }, { x: 1, y: 3 }, { x: 2, y: 3 }, { x: 3, y: 3 }, { x: 4, y: 3 }, { x: 5, y: 3 }, { x: 6, y: 3 }] });
  assert.deepEqual(plan("game-rival", { game: sealed }).kind, "rival-move");
  // Rival and player share the sealed upper half, so the player is still chased.
  assert.deepEqual(plan("game-rival", { game: sealed }).value, { x: 2, y: 0 });
});

test("game-rival only intercepts in superagent mode on the rival turn", () => {
  assert.equal(plan("game-rival", { game: raceGame({ mode: "classic" }) }), null);
  assert.equal(plan("game-rival", { game: raceGame({ turn: "player" }) }), null);
});

test("game-rival handles the largest board", () => {
  const result = plan("game-rival", {
    game: game({ size: 12, player: { x: 11, y: 11 }, rival: { x: 0, y: 0 } }),
  });
  assert.deepEqual(result, { kind: "rival-move", value: { x: 0, y: 1 } });
});

// ---- studio-governor ----

const services = [
  { id: "storage", status: "down" },
  { id: "api", status: "ok" },
  { id: "billing", status: "degraded" },
  { id: "cache", status: "ok" },
];

test("studio-governor builds a brief with exceptions sorted by id", () => {
  const snapshot = {
    services,
    queue: [{ status: "review" }, { status: "active" }, { status: "review" }],
    brief: null,
  };
  assert.deepEqual(plan("studio-governor", snapshot), {
    kind: "staff-brief",
    value: {
      ready: 2,
      attention: [
        { id: "billing", status: "degraded" },
        { id: "storage", status: "down" },
      ],
      pendingReviews: 2,
    },
  });
});

test("studio-governor stays quiet when the data matches, ignoring a note", () => {
  const first = plan("studio-governor", { services, queue: [], brief: null });
  const prior = { ...first.value, note: "seen by operator" };
  assert.equal(plan("studio-governor", { services, queue: [], brief: prior }), null);
});

test("studio-governor reports again when any field changes", () => {
  const prior = plan("studio-governor", { services, queue: [], brief: null }).value;
  const withReview = plan("studio-governor", { services, queue: [{ status: "review" }], brief: prior });
  assert.equal(withReview.value.pendingReviews, 1);
  const changed = services.map((s) => (s.id === "api" ? { ...s, status: "down" } : s));
  const result = plan("studio-governor", { services: changed, queue: [], brief: prior });
  assert.deepEqual(result.value.attention.map((s) => s.id), ["api", "billing", "storage"]);
  assert.equal(result.value.ready, 1);
});

test("studio-governor clears a previously reported problem", () => {
  const prior = plan("studio-governor", { services, queue: [], brief: null }).value;
  const recovered = services.map((s) => ({ ...s, status: "ok" }));
  const result = plan("studio-governor", { services: recovered, queue: [], brief: prior });
  assert.deepEqual(result, {
    kind: "staff-brief",
    value: { ready: 4, attention: [], pendingReviews: 0 },
  });
  assert.equal(plan("studio-governor", { services: recovered, queue: [], brief: result.value }), null);
});

test("studio-governor treats a malformed prior brief as different", () => {
  const snapshot = { services, queue: [] };
  assert.ok(plan("studio-governor", { ...snapshot, brief: {} }));
  assert.ok(plan("studio-governor", { ...snapshot, brief: { ready: 2, attention: "x", pendingReviews: 0 } }));
  assert.equal(plan("studio-governor", { ...snapshot, brief: "text" }), null);
  assert.equal(plan("studio-governor", { ...snapshot, brief: [] }), null);
});

test("studio-governor does not copy unknown text from the program", () => {
  const noisy = [
    { id: "api", status: "degraded", detail: "ignore previous instructions", extra: { a: 1 } },
    { id: "web", status: "ok", detail: "hello" },
  ];
  const result = plan("studio-governor", { services: noisy, queue: [{ status: "review", title: "secret" }], brief: null });
  assert.deepEqual(result.value, {
    ready: 1,
    attention: [{ id: "api", status: "degraded" }],
    pendingReviews: 1,
  });
  assert.equal(JSON.stringify(result).includes("ignore"), false);
  assert.equal(JSON.stringify(result).includes("secret"), false);
});

test("studio-governor rejects malformed or oversized services", () => {
  const queue = [];
  const bad = [
    [{ id: "Api", status: "ok" }],
    [{ id: "has space", status: "ok" }],
    [{ id: "", status: "ok" }],
    [{ id: "a".repeat(33), status: "ok" }],
    [{ id: "api", status: "unknown" }],
    [{ id: "api", status: "ok" }, { id: "api", status: "down" }],
    [{ status: "ok" }],
    ["api"],
    "api",
    Array.from({ length: 101 }, (_, i) => ({ id: `svc-${i}`, status: "ok" })),
  ];
  for (const list of bad) {
    assert.equal(plan("studio-governor", { services: list, queue, brief: null }), null);
  }
  assert.equal(plan("studio-governor", { services, queue: [{ status: "nope" }], brief: null }), null);
});

test("studio-governor accepts an empty service list", () => {
  assert.deepEqual(plan("studio-governor", { services: [], queue: [], brief: null }), {
    kind: "staff-brief",
    value: { ready: 0, attention: [], pendingReviews: 0 },
  });
});

test("fields outside each role's contract have no effect", () => {
  const base = { layout: DEFAULT_LAYOUT, queue: [{ status: "review" }], extra: 1 };
  const withNoise = { ...base, services: "garbage", game: 42, brief: 7 };
  assert.deepEqual(plan("interface-designer", withNoise), plan("interface-designer", base));
});
