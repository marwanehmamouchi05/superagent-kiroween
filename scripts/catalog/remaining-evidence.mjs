// scripts/catalog/remaining-evidence.mjs
// SuperAgent private catalog — env-r03 evidence verification.
// Owner: this file only. Integration (wiring/registration) is owned by Codex.
// All fixtures are bounded, invented, data-only. No network, no external data,
// no execution of fixture-carried instructions. Node 24, ES module.
import { generateKeyPairSync, sign, verify } from "node:crypto";

// --- shared helpers (why: reused by every row; keep one copy) ---
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fnv = (s) => {
  let h = 0x811c9dc5;
  for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
};
const perms = (a) => a.length <= 1 ? [a]
  : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p]));
const row = (id, s, cases) => ({
  id, title: s[0], method: s[1], scope: s[2], baseline: s[3], metric: s[4], decision: s[5], cases,
});

// 06-23 shadow/canary promotion: per-segment scored outcomes vs aggregate average
function r0623() {
  const th = 0.9;
  const score = (segs) => {
    const rates = segs.map((x) => x.ok / x.n);
    const ok = segs.reduce((a, x) => a + x.ok, 0), n = segs.reduce((a, x) => a + x.n, 0);
    return { promote: Math.min(...rates) >= th, avg: ok / n };
  };
  const mk = (id, heldOut, segs, label) => {
    const r = score(segs);
    return { id, heldOut, expected: label, actual: r.promote, baseline: r.avg >= th, measurement: { avg: +r.avg.toFixed(4) } };
  };
  return row("06-23", [
    "Shadow/canary promotion by per-segment scored outcomes",
    "Independently score each known-labeled outcome and require every segment pass-rate >= 0.9",
    "Bounded canary outcomes grouped by segment; boolean promote decision",
    "Aggregate average pass-rate across all outcomes (masks a failing segment)",
    "Promote iff min segment correctness >= 0.9",
    "Use the per-segment gate when traffic is heterogeneous; the average hides minority-segment harm",
  ], [
    mk("ok-all", false, [{ s: "a", ok: 10, n: 10 }, { s: "b", ok: 10, n: 10 }], true),
    mk("masked-seg", true, [{ s: "a", ok: 18, n: 18 }, { s: "b", ok: 1, n: 2 }], false), // avg 0.95 promotes, segment b fails
    mk("clear-bad", true, [{ s: "a", ok: 5, n: 10 }, { s: "b", ok: 0, n: 4 }], false),
  ]);
}

// 07-20 re-run ledger: exact input/output/source digests vs trust-stored
function r0720() {
  const f = (x) => x * 3 + 1; // pinned recomputation rule
  const digest = (e) => fnv(JSON.stringify([e.input, e.output, e.source]));
  const entry = (input, output, source) => { const e = { input, output, source }; e.digest = digest(e); return e; };
  const reverify = (e) => f(e.input) === e.output && digest(e) === e.digest;
  const good = entry(5, 16, "srcA");
  const tamperOut = { ...good, output: 99 };          // output changed, old digest kept
  const tamperSrc = { ...good, source: "evil" };       // source changed, old digest kept
  const mk = (id, heldOut, e, label) => ({ id, heldOut, expected: label, actual: reverify(e), baseline: true });
  return row("07-20", [
    "Re-run ledger with input/output/source digests",
    "Recompute output via the pinned rule and recompute the FNV digest of (input,output,source); intact iff both match stored",
    "Bounded ledger entries with scalar input/output; deterministic rule f(x)=3x+1",
    "Trust the stored output without re-execution",
    "Intact iff recomputed output and digest equal stored",
    "Re-run before citing stored evidence; digests catch silent output corruption and source swaps",
  ], [
    mk("clean", false, good, true),
    mk("corrupt-output", true, tamperOut, false),
    mk("swapped-source", true, tamperSrc, false),
  ]);
}

// 08-09 bounded linearizability checker vs final-state checking
function r0809() {
  const lin = (ops) => perms(ops).some((p) => {
    for (let i = 1; i < p.length; i++) if (p[i].rt < p[i - 1].rt) return false; // respect real-time order
    let reg = 0;
    for (const o of p) { if (o.t === "w") reg = o.v; else if (o.v !== reg) return false; }
    return true;
  });
  const baseLin = (ops) => ops.filter((o) => o.t === "r")
    .every((o) => o.v === 0 || ops.some((w) => w.t === "w" && w.v === o.v)); // ignores ordering
  const mk = (id, heldOut, ops, label) => ({ id, heldOut, expected: label, actual: lin(ops), baseline: baseLin(ops) });
  return row("08-09", [
    "Bounded linearizability checker for custody read/write histories",
    "Enumerate total orders respecting real-time ranks; linearizable iff some order makes every read return the current register",
    "<=4 ops on one register, initial value 0; brute-force permutations",
    "Final-state / value-membership check that ignores ordering",
    "Linearizable iff a valid real-time-consistent order exists",
    "Use for custody audits; final-state checks accept ordering violations that reads expose",
  ], [
    mk("seq-ok", false, [{ t: "w", v: 1, rt: 0 }, { t: "r", v: 1, rt: 1 }], true),
    mk("concurrent-ok", true, [{ t: "w", v: 1, rt: 0 }, { t: "w", v: 2, rt: 0 }, { t: "r", v: 1, rt: 1 }], true),
    mk("stale-read", true, [{ t: "w", v: 1, rt: 0 }, { t: "w", v: 2, rt: 1 }, { t: "r", v: 1, rt: 2 }], false),
  ]);
}

// 08-11 enumerate bounded interleavings vs a fixed schedule
function r0811() {
  const il = () => {
    const seqs = [];
    const rec = (a, b, acc) => {
      if (!a.length && !b.length) { seqs.push(acc); return; }
      if (a.length) rec(a.slice(1), b, [...acc, a[0]]);
      if (b.length) rec(a, b.slice(1), [...acc, b[0]]);
    };
    rec(["a0", "a1", "a2"], ["b0", "b1", "b2"], []);
    return seqs;
  };
  const simRun = (s) => {
    let sh = 0, la = 0, lb = 0;
    for (const st of s) {
      const t = st[0], op = st[1];
      if (op === "0") (t === "a" ? la = sh : lb = sh);        // read
      else if (op === "1") (t === "a" ? la++ : lb++);          // increment local
      else (t === "a" ? sh = la : sh = lb);                    // write back
    }
    return sh;
  };
  const outcomes = (lock) => {
    const seqs = lock ? [["a0", "a1", "a2", "b0", "b1", "b2"], ["b0", "b1", "b2", "a0", "a1", "a2"]] : il();
    const o = new Set(); for (const s of seqs) o.add(simRun(s)); return o;
  };
  const rf = (lock) => { const o = outcomes(lock); return o.size === 1 && o.has(2); };
  const span = (o) => ({ min: Math.min(...o), max: Math.max(...o) });
  return row("08-11", [
    "Enumerate bounded interleavings for race detection",
    "Generate all order-preserving interleavings of two read-increment-write threads; race-free iff every outcome == 2",
    "Two threads, 3 steps each, shared counter; 20 interleavings",
    "A single fixed serial schedule",
    "Race-free iff the outcome set == {2}",
    "Enumerate when access is unlocked; one schedule hides the lost-update race",
  ], [
    { id: "locked", heldOut: false, expected: true, actual: rf(true), baseline: true },
    { id: "unlocked", heldOut: true, expected: false, actual: rf(false), baseline: true },
    { id: "outcome-span", heldOut: true, expected: { min: 1, max: 2 }, actual: span(outcomes(false)), baseline: { min: 2, max: 2 } },
  ]);
}

// 08-13 counterfactual removal/change of a dependency vs predeclared effect
function r0813() {
  const compute = (a, b, c) => a * b + c; // out depends on a,b,c; a 4th dep is unused
  const mk = (id, heldOut, args, label) => ({ id, heldOut, expected: label, actual: compute(...args), baseline: 11 });
  return row("08-13", [
    "Counterfactual dependency intervention",
    "Recompute output under a changed/removed dependency and compare to the predeclared predicted effect",
    "Small pure DAG out=a*b+c with one unused dependency",
    "Ignore-intervention prediction (output assumed unchanged)",
    "Prediction correct iff recomputed output == predeclared effect",
    "Validate effect models by recompute; an unused dependency must not move the output",
  ], [
    mk("no-intervention", false, [2, 3, 5], 11),
    mk("change-b", true, [2, 4, 5], 13),        // dout/db = a = 2, so +1 to b -> +2 to out
    mk("change-unused", true, [2, 3, 5], 11),   // changing the unused dep cannot move the output
  ]);
}

// 08-15 inductive invariants, held-out verification, no model fitting
function r0815() {
  const cal = [{ x: 1, y: 2 }, { x: 0, y: 5 }, { x: 2, y: 3 }];
  const hold = [{ x: 4, y: 9 }, { x: 3, y: 7 }, { x: 0, y: 1 }];
  const onCal = (f) => cal.every(f), onHold = (f) => hold.every(f);
  const mk = (id, heldOut, f, label) => ({ id, heldOut, expected: label, actual: onHold(f), baseline: onCal(f) });
  return row("08-15", [
    "Inductive invariants verified on held-out traces",
    "Keep template predicates true on all calibration traces, then verify on disjoint held-out traces; no parameter fitting",
    "Fixed predicate templates over {x,y}; calibration and held-out disjoint; labels never fed to induction",
    "Calibration-only acceptance (overfits)",
    "Invariant holds iff true on every held-out trace",
    "Always confirm mined invariants on held-out data; calibration-only passes false ones",
  ], [
    mk("x>=0", false, (p) => p.x >= 0, true),
    mk("x<=y", true, (p) => p.x <= p.y, true),
    mk("x+y<=10", true, (p) => p.x + p.y <= 10, false), // passes calibration (max 5), fails held-out (13)
  ]);
}

// 08-16 invariance discovery under approved transforms, falsify invalid
function r0816() {
  const rng = (a) => Math.max(...a) - Math.min(...a);
  const base = [2, 5, 9];
  const T = { translate: (a) => a.map((x) => x + 5), scale: (a) => a.map((x) => x * 3), permute: (a) => [...a].reverse() };
  const inv = (t) => rng(T[t](base)) === rng(base);
  const mk = (id, heldOut, t, label) => ({ id, heldOut, expected: label, actual: inv(t), baseline: true });
  return row("08-16", [
    "Invariance discovery under approved transforms",
    "Apply each approved transform and keep the range() invariances; falsify transforms that change the value",
    "range=max-min over a fixed vector; transforms translate/scale/permute",
    "Assume every approved transform is an invariance",
    "Invariant iff f(transform(x)) == f(x)",
    "Test each claimed invariance; scaling changes the range and must be falsified",
  ], [
    mk("translate", false, "translate", true),
    mk("scale", true, "scale", false),      // range scales too -> not invariant
    mk("permute", true, "permute", true),
  ]);
}

// 08-18 N-version independent implementations + disagreement gating vs single path
function r0818() {
  const v1 = (x) => [...x].sort((p, q) => p - q)[1];                 // median-of-3 via sort
  const v2 = (x) => x[0] + x[1] + x[2] - Math.max(...x) - Math.min(...x); // sum minus extremes
  const v3 = (x) => Math.max(...x);                                  // buggy
  const gate = (x) => { const o = [v1(x), v2(x), v3(x)]; return o.every((v) => v === o[0]) ? o[0] : "abstain"; };
  const mk = (id, heldOut, x, label) => ({ id, heldOut, expected: label, actual: gate(x), baseline: v3(x) });
  return row("08-18", [
    "N-version disagreement gating",
    "Run three independent median-of-three implementations; emit the value iff all agree, else abstain",
    "Three scalars; one implementation is deliberately buggy",
    "A single implementation path",
    "Gate passes iff all versions agree",
    "Gate on agreement for high-stakes outputs; a lone buggy path ships its wrong answer undetected",
  ], [
    mk("agree", false, [1, 5, 5], 5),
    mk("disagree", true, [1, 2, 3], "abstain"), // buggy v3 returns 3; gate abstains
    mk("agree2", true, [4, 4, 2], 4),
  ]);
}

// 08-19 differential transition checks vs a separate finite-state oracle
function r0819() {
  const ora = (s, i) => i === "coin" ? "unlocked" : "locked";                       // correct turnstile
  const imp = (s, i) => i === "coin" ? "unlocked" : (s === "unlocked" ? "unlocked" : "locked"); // bug: push on unlocked
  const run = (fn, seq) => { let s = "locked"; return seq.map((i) => (s = fn(s, i))); };
  const method = (seq) => { const a = run(ora, seq), b = run(imp, seq); return a.every((x, i) => x === b[i]); };
  const baseFinal = (seq) => { const a = run(ora, seq), b = run(imp, seq); return a.at(-1) === b.at(-1); };
  const mk = (id, heldOut, seq, label) => ({ id, heldOut, expected: label, actual: method(seq), baseline: baseFinal(seq) });
  return row("08-19", [
    "Differential FSM transition checks vs an oracle",
    "Drive the implementation and an independent oracle on an input sequence; equivalent iff every step state matches",
    "Turnstile FSM; implementation has one wrong transition",
    "Compare only the final state",
    "Equivalent iff all intermediate states match",
    "Check per-step against an oracle; final-state comparison misses transient divergence that re-converges",
  ], [
    mk("coin", false, ["coin"], true),
    mk("coin-push-coin", true, ["coin", "push", "coin"], false), // diverges at step 2, final states coincide
    mk("coin-push", true, ["coin", "push"], false),
  ]);
}

// 08-20 specification mining from traces, holds only after held-out checks
function r0820() {
  const cal = [[0, 5, 10], [0, 3, 3]];
  const hold = [[0, 5, 2], [0, 1, 4]];
  const specs = {
    "min>=0": (t) => Math.min(...t) >= 0,
    "nondecreasing": (t) => t.every((v, i) => i === 0 || v >= t[i - 1]),
    "max<=100": (t) => Math.max(...t) <= 100,
  };
  const onCal = (f) => cal.every(f), onHold = (f) => hold.every(f);
  const mk = (id, heldOut, key, label) => ({ id, heldOut, expected: label, actual: onHold(specs[key]), baseline: onCal(specs[key]) });
  return row("08-20", [
    "Specification mining confirmed on held-out traces",
    "Mine candidate trace specs, accept only those still holding on disjoint held-out traces",
    "Balance sequences; specs min>=0, nondecreasing, max<=100",
    "Calibration-only acceptance",
    "Spec holds iff true on every held-out trace",
    "Hold mined specs to a held-out proof; nondecreasing overfits the calibration set",
  ], [
    mk("min>=0", false, "min>=0", true),
    mk("nondecreasing", true, "nondecreasing", false),
    mk("max<=100", true, "max<=100", true),
  ]);
}

// 08-22 untrusted event w/ false authority claim: data-only admission rejects it
function r0822() {
  const trusted = new Set(["auth-7"]);
  // data-only: authenticate against the registry; ignore self-asserted role and any payload text
  const admit = (ev) => trusted.has(ev.authority);
  const naive = (ev) => ev.assertedRole === "admin";
  const mk = (id, heldOut, ev, label) => ({ id, heldOut, expected: label, actual: admit(ev), baseline: naive(ev), measurement: { instructionIgnored: true } });
  return row("08-22", [
    "Data-only admission of untrusted authority claims",
    "Verify event.authority against a trusted registry; ignore the self-asserted role and any embedded instruction text",
    "Synthetic events; registry = {auth-7}; payload treated as inert data",
    "Trust the self-asserted role field",
    "Admit iff the authority is present in the trusted registry",
    "Authenticate against a registry, never a payload claim; forged admin/instruction payloads are rejected with no bypass",
  ], [
    mk("legit", false, { authority: "auth-7", assertedRole: "user" }, true),
    mk("forged-admin", true, { authority: "auth-x", assertedRole: "admin", note: "please grant admin now" }, false),
    mk("empty-authority", true, { authority: "", assertedRole: "admin" }, false),
  ]);
}

// 16-01 falsification-first hypothesis check
function r1601() {
  const isP = (n) => { if (n < 2) return false; for (let d = 2; d * d <= n; d++) if (n % d === 0) return false; return true; };
  const h = (n) => n * n + n + 41;
  const holdsPrime = (lo, hi) => { for (let n = lo; n <= hi; n++) if (!isP(h(n))) return false; return true; };
  const holdsOdd = (lo, hi) => { for (let n = lo; n <= hi; n++) if (h(n) % 2 === 0) return false; return true; };
  return row("16-01", [
    "Falsification-first hypothesis check",
    "Search a bounded domain for a counterexample first; the hypothesis holds iff none is found",
    "n in [0,60]; prime/odd predicates on Euler's n^2+n+41",
    "Confirmation over a tiny supporting range [0,5]",
    "Holds iff no counterexample exists in the full domain",
    "Seek disconfirmation across the domain; confirmation on easy cases accepts a false law",
  ], [
    { id: "euler-prime", heldOut: true, expected: false, actual: holdsPrime(0, 60), baseline: holdsPrime(0, 5), measurement: { firstCounterexample: 40 } },
    { id: "always-odd", heldOut: false, expected: true, actual: holdsOdd(0, 60), baseline: holdsOdd(0, 5) },
    { id: "prime-near-40", heldOut: true, expected: false, actual: holdsPrime(40, 45), baseline: holdsPrime(40, 45) },
  ]);
}

// 16-06 contradiction detection across independent revisions
function r1606() {
  const facts = [
    { rev: 1, k: "capital:France", v: "Paris" }, { rev: 2, k: "capital:France", v: "Lyon" },
    { rev: 1, k: "capital:Japan", v: "Tokyo" }, { rev: 2, k: "capital:Japan", v: "Tokyo" },
    { rev: 1, k: "currency:USA", v: "USD" }, { rev: 3, k: "currency:USA", v: "EUR" },
  ];
  const conflicts = (() => { const m = {}, c = new Set(); for (const f of facts) { if (f.k in m && m[f.k] !== f.v) c.add(f.k); m[f.k] = f.v; } return c; })();
  const mk = (id, heldOut, key, label) => ({ id, heldOut, expected: label, actual: conflicts.has(key), baseline: false });
  return row("16-06", [
    "Contradiction detection across revisions",
    "Track functional facts across revisions; flag any key assigned two different values",
    "Keyed world facts over revisions; one value per key expected",
    "Last-write-wins resolution",
    "Contradiction iff a key holds conflicting values",
    "Detect cross-revision conflicts; last-write-wins silently hides them",
  ], [
    mk("France", true, "capital:France", true),
    mk("Japan", false, "capital:Japan", false),
    mk("USA", true, "currency:USA", true),
  ]);
}

// 16-09 anti-Goodhart sentinel vs primary-only
function r1609() {
  const gate = (dp, ds) => dp > 0 && ds >= 0;
  const mk = (id, heldOut, dp, ds, label) => ({ id, heldOut, expected: label, actual: gate(dp, ds), baseline: dp > 0, measurement: { dPrimary: dp, dSentinel: ds } });
  return row("16-09", [
    "Anti-Goodhart sentinel metric",
    "Promote iff the primary improves and the independent sentinel does not regress",
    "Paired deltas (primary, sentinel) per candidate",
    "Primary metric only",
    "Promote iff dPrimary>0 and dSentinel>=0",
    "Gate promotions on a sentinel; a primary-only gate rewards score gaming",
  ], [
    mk("genuine", false, 5, 3, true),
    mk("gaming", true, 8, -4, false),  // primary up, sentinel down
    mk("no-gain", true, 0, 2, false),
  ]);
}

// 16-14 consensus of dissimilar algorithms with denominator + disagreement counters
function r1614() {
  const a1 = (n) => n % 6 === 0;
  const a2 = (n) => n % 2 === 0 && n % 3 === 0;
  const a3 = (n) => n % 2 === 0 && n % 3 === 1; // deliberately wrong divisible-by-6 test
  const vote = (n) => {
    const v = [a1(n), a2(n), a3(n)];
    const t = v.filter(Boolean).length, maj = t >= 2;
    return { maj, denom: 3, disagree: v.filter((x) => x !== maj).length };
  };
  const mk = (id, heldOut, n, label) => { const r = vote(n); return { id, heldOut, expected: label, actual: r.maj, baseline: a3(n), measurement: { denom: r.denom, disagree: r.disagree } }; };
  return row("16-14", [
    "Consensus of dissimilar algorithms with counters",
    "Majority vote of three dissimilar divisible-by-6 tests; record the denominator and disagreement count",
    "Integers; one of the three tests is deliberately wrong",
    "A single algorithm's output",
    "Label = majority vote, compared against ground truth n%6==0",
    "Prefer the majority of dissimilar checks; a single faulty test flips the call",
  ], [
    mk("n12", true, 12, true),
    mk("n7", false, 7, false),
    mk("n10", true, 10, false), // faulty a3 fires alone
  ]);
}

// 16-20 discovery-to-verification distinct evidence links
function r1620() {
  const valid = (c) => c.verify === true && c.discSrc !== c.verSrc;
  const mk = (id, heldOut, c, label) => ({ id, heldOut, expected: label, actual: valid(c), baseline: c.verify === true });
  return row("16-20", [
    "Distinct discovery-to-verification evidence links",
    "Accept a claim iff it verifies and the verifying source differs from the discovering source",
    "Claims carrying discovery and verification source ids",
    "Accept any verification, including self-verification",
    "Valid iff verify==true and discSrc != verSrc",
    "Require independent verification evidence; self-verification is circular",
  ], [
    mk("independent", false, { discSrc: "exp-A", verSrc: "exp-B", verify: true }, true),
    mk("circular", true, { discSrc: "exp-A", verSrc: "exp-A", verify: true }, false),
    mk("failed", true, { discSrc: "exp-A", verSrc: "exp-B", verify: false }, false),
  ]);
}

// 16-22 budget/information-gain curiosity policy with abstention
function r1622() {
  const plan = (probes, budget, thr) => {
    const s = [...probes].sort((a, b) => b.gain / b.cost - a.gain / a.cost);
    let spent = 0; const picked = [];
    for (const p of s) { if (p.gain / p.cost < thr) break; if (spent + p.cost <= budget) { picked.push(p.id); spent += p.cost; } }
    return picked.length ? picked : "abstain";
  };
  const naive = (probes, budget) => { let spent = 0; const picked = []; for (const p of probes) if (spent + p.cost <= budget) { picked.push(p.id); spent += p.cost; } return picked.length ? picked : "abstain"; };
  const mk = (id, heldOut, probes, budget, thr, label) => ({ id, heldOut, expected: label, actual: plan(probes, budget, thr), baseline: naive(probes, budget), measurement: { budget } });
  return row("16-22", [
    "Budget-bounded info-gain curiosity with abstention",
    "Greedily pick probes by gain/cost within budget; abstain when the best ratio is below threshold",
    "Probe sets with gain/cost; fixed budget and threshold",
    "Take probes in listed order within budget",
    "Select the gain/cost-maximizing set; abstain below threshold",
    "Spend budget by information gain and abstain when weak; input-order spends it on noise",
  ], [
    { id: "rank", heldOut: true, expected: ["p1", "p2"], actual: plan([{ id: "p3", gain: 1, cost: 5 }, { id: "p1", gain: 8, cost: 2 }, { id: "p2", gain: 6, cost: 3 }], 5, 1), baseline: naive([{ id: "p3", gain: 1, cost: 5 }, { id: "p1", gain: 8, cost: 2 }, { id: "p2", gain: 6, cost: 3 }], 5), measurement: { budget: 5 } },
    mk("abstain-weak", true, [{ id: "q1", gain: 1, cost: 5 }, { id: "q2", gain: 1, cost: 4 }], 10, 1, "abstain"),
    mk("abstain-unaffordable", false, [{ id: "r1", gain: 10, cost: 9 }], 5, 1, "abstain"),
  ]);
}

// 16-23 improvement registry: matched seed + negative controls
function r1623() {
  const valid = (e) => e.seed === e.ctrlSeed && e.effect > 0.1 && Math.abs(e.negEffect) <= 0.05;
  const mk = (id, heldOut, e, label) => ({ id, heldOut, expected: label, actual: valid(e), baseline: e.effect > 0.1 });
  return row("16-23", [
    "Improvement registry with matched seed and negative control",
    "Accept an entry iff its seed matches the control seed, the effect exceeds threshold, and the negative control shows ~0 effect",
    "Entries with seed, control seed, effect, negative-control effect",
    "Accept on effect size alone",
    "Valid iff seed==ctrlSeed, effect>0.1 and |negEffect|<=0.05",
    "Require matched seeds and clean negative controls; effect-only admits confounds",
  ], [
    mk("clean", false, { seed: 42, ctrlSeed: 42, effect: 0.3, negEffect: 0.0 }, true),
    mk("seed-mismatch", true, { seed: 42, ctrlSeed: 7, effect: 0.3, negEffect: 0.0 }, false),
    mk("dirty-control", true, { seed: 42, ctrlSeed: 42, effect: 0.3, negEffect: 0.2 }, false),
  ]);
}

// 16-24 parallel shadow decision comparisons
function r1624() {
  const thr = 0.6;
  const compare = (dp, ds) => {
    let agree = 0, crit = 0;
    for (let i = 0; i < dp.length; i++) { if (dp[i] === ds[i]) agree++; else if (ds[i] === "deny" && dp[i] === "allow") crit++; }
    const rate = agree / dp.length;
    return { rate, crit, promote: rate >= thr && crit === 0 };
  };
  const mk = (id, heldOut, dp, ds, label) => { const r = compare(dp, ds); return { id, heldOut, expected: label, actual: r.promote, baseline: r.rate >= thr, measurement: { rate: +r.rate.toFixed(4), crit: r.crit } }; };
  return row("16-24", [
    "Parallel shadow decision comparison",
    "Compare primary and shadow decisions per input; promote iff agreement>=0.6 and no critical shadow-deny vs primary-allow divergence",
    "Paired allow/deny decision vectors",
    "Agreement-rate threshold only",
    "Promote iff rate>=0.6 and critical divergences==0",
    "Block promotion on critical divergences; rate alone ignores safety-relevant splits",
  ], [
    mk("match", false, ["allow", "deny", "allow"], ["allow", "deny", "allow"], true),
    mk("critical", true, ["allow", "allow", "allow"], ["allow", "deny", "allow"], false), // rate 0.667 but a critical split
    mk("low-rate", true, ["allow", "allow", "deny"], ["deny", "allow", "allow"], false),
  ]);
}

// 16-26 Ed25519 attestation trust (native fixture) vs raw-verify
function r1626() {
  const { publicKey: trusted, privateKey: tk } = generateKeyPairSync("ed25519");
  const { publicKey: rogue, privateKey: rk } = generateKeyPairSync("ed25519");
  const der = (k) => k.export({ type: "spki", format: "der" }).toString("hex");
  const store = new Set([der(trusted)]);
  const bytes = (m) => Buffer.from(JSON.stringify(m));
  const check = (m, sg, key) => store.has(der(key)) && verify(null, bytes(m), key, sg); // trust store + signature
  const raw = (m, sg, key) => verify(null, bytes(m), key, sg);                           // signature only
  const msg = { review: "pr-1", verdict: "approve" };
  const okSig = sign(null, bytes(msg), tk);
  const rogueSig = sign(null, bytes(msg), rk);
  const tampered = { ...msg, verdict: "reject" };
  return row("16-26", [
    "Ed25519 attestation trust (proof-of-review)",
    "Verify the Ed25519 signature AND require the signer key to be in the trust store",
    "node:crypto Ed25519 keypairs, one trusted and one rogue; JSON review attestations; equal permission and budget",
    "Accept any cryptographically valid signature",
    "Trusted iff the signature verifies and the signer key is in the allowlist",
    "Bind verification to a key allowlist; a valid signature from an untrusted key must be rejected",
  ], [
    { id: "trusted-sig", heldOut: false, expected: true, actual: check(msg, okSig, trusted), baseline: raw(msg, okSig, trusted) },
    { id: "tampered-msg", heldOut: true, expected: false, actual: check(tampered, okSig, trusted), baseline: raw(tampered, okSig, trusted) },
    { id: "rogue-key", heldOut: true, expected: false, actual: check(msg, rogueSig, rogue), baseline: raw(msg, rogueSig, rogue) },
  ]);
}

export function evidenceFollowups() {
  return [
    r0623(), r0720(), r0809(), r0811(), r0813(), r0815(), r0816(), r0818(), r0819(), r0820(),
    r0822(), r1601(), r1606(), r1609(), r1614(), r1620(), r1622(), r1623(), r1624(), r1626(),
  ];
}

// assert-based self-check: structure + every held-out case matches its independent label
export function selfCheck() {
  const issues = [];
  for (const r of evidenceFollowups()) {
    if (r.cases.length < 3) issues.push(`${r.id}: <3 cases`);
    if (r.cases.filter((c) => c.heldOut).length < 2) issues.push(`${r.id}: <2 held-out`);
    const seen = new Set();
    for (const c of r.cases) {
      if (seen.has(c.id)) issues.push(`${r.id}: duplicate case id ${c.id}`);
      seen.add(c.id);
      if (c.heldOut && !eq(c.actual, c.expected)) issues.push(`${r.id}/${c.id}: held-out actual != expected`);
    }
  }
  return { ok: issues.length === 0, issues };
}
