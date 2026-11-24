#!/usr/bin/env python3.13
"""Gated adaptation experiment on finite synthetic Station decision environments.

Phases (mutually exclusive), each takes --folder:
  prepare  -> write immutable raw_corpus.json (+ sha), no training, no overwrite
  validate -> recompute independent label truth + all closed-schema checks,
              write validation_results.json tied to the raw corpus SHA, no training
  smoke    -> only after validate ok; run candidate machinery on a tiny subset,
              write smoke_results.json with corpus+validation hashes, version, proof
  compare  -> recheck validation+smoke hashes and structure, fail closed on any
              invalid input, then fit candidates on the train split only and write
              experiments.json (array), no overwrite

Dependencies: Python 3.13 stdlib; sklearn only (optional) for the supervised IDs.
Runtime target: < 15 s CPU. prepare/validate/compare-gate do no training; only
smoke and the compare fitting step train, each on a bounded budget.
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

# ---------------------------------------------------------------------------
# Fixed environment / corpus shape
# ---------------------------------------------------------------------------
STATES = 6
ACTIONS = 3
EP_LEN = 8
N_MAIN_EP = 40
N_ADAPT_EP = 8
N_HELD_EP = 12
N_ADVERSE = 6          # expired/revoked receipts, valid but excluded from usable set
N_DISTRACT = 6         # bad-digest receipts, must be rejected
GAMMA = 0.9
CANDIDATE_VERSION = "1.0.2"
SIGN_KEY = b"station-corpus-v1"
SPLIT_CYCLE = ("train", "train", "train", "development", "test")
SPLITS_ALL = ("train", "development", "test", "adaptation", "heldout")
SIGNED_FIELDS = (
    "episode", "t", "env", "split", "state", "action",
    "reward", "next_state", "context", "status", "distractor",
)
RAW = "raw_corpus.json"
VALID = "validation_results.json"
SMOKE = "smoke_results.json"
EXPER = "experiments.json"

try:
    from sklearn.linear_model import LogisticRegression
    from sklearn.semi_supervised import LabelSpreading
    HAVE_SK = True
except Exception:  # pragma: no cover - sklearn is expected to be installed
    HAVE_SK = False


# ---------------------------------------------------------------------------
# Deterministic synthetic MDP + digest helpers
# ---------------------------------------------------------------------------
def make_env(seed: int):
    import random
    rng = random.Random(seed)
    R = [[round(rng.random(), 3) for _ in range(ACTIONS)] for _ in range(STATES)]
    T = [[rng.randrange(STATES) for _ in range(ACTIONS)] for _ in range(STATES)]
    return R, T


def oracle_label(R, s: int) -> int:
    return max(range(ACTIONS), key=lambda a: R[s][a])


def canonical(obj) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()


def digest_of(rec: dict) -> str:
    payload = {k: rec[k] for k in SIGNED_FIELDS}
    return hmac.new(SIGN_KEY, canonical(payload), hashlib.sha256).hexdigest()


def sha_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


# ---------------------------------------------------------------------------
# prepare: build immutable raw corpus
# ---------------------------------------------------------------------------
def generate_corpus(seed: int = 20240501) -> dict:
    import random
    held_seed = seed + 777
    adapt_seed = seed + 333
    R, T = make_env(seed)
    Rh, Th = make_env(held_seed)
    Ra, Ta = make_env(adapt_seed)
    rng = random.Random(seed ^ 0xABC)
    receipts: list[dict] = []

    def behavior(Renv, s):
        if rng.random() < 0.3:
            return rng.randrange(ACTIONS)
        return max(range(ACTIONS), key=lambda a: Renv[s][a])

    def episode(env_name, Renv, Tenv, ep, split):
        s = rng.randrange(STATES)
        for t in range(EP_LEN):
            a = behavior(Renv, s)
            rec = {
                "episode": ep, "t": t, "env": env_name, "split": split,
                "state": s, "action": a, "reward": round(Renv[s][a], 3),
                "next_state": Tenv[s][a], "context": round(rng.random(), 3),
                "status": "active", "distractor": False,
            }
            rec["digest"] = digest_of(rec)
            receipts.append(rec)
            s = Tenv[s][a]

    ep_id = 0
    for _ in range(N_MAIN_EP):
        episode("main", R, T, ep_id, SPLIT_CYCLE[ep_id % len(SPLIT_CYCLE)])
        ep_id += 1
    for _ in range(N_ADAPT_EP):
        episode("adaptation", Ra, Ta, ep_id, "adaptation")
        ep_id += 1
    for _ in range(N_HELD_EP):
        episode("heldout", Rh, Th, ep_id, "heldout")
        ep_id += 1

    # expired / revoked: valid digests, excluded from the usable set
    for i in range(N_ADVERSE):
        s, a = rng.randrange(STATES), rng.randrange(ACTIONS)
        rec = {
            "episode": ep_id, "t": i, "env": "main", "split": "train",
            "state": s, "action": a, "reward": round(R[s][a], 3),
            "next_state": T[s][a], "context": round(rng.random(), 3),
            "status": "expired" if i % 2 == 0 else "revoked", "distractor": False,
        }
        rec["digest"] = digest_of(rec)
        receipts.append(rec)
    ep_id += 1

    # distractors: tampered digest, must be rejected
    for i in range(N_DISTRACT):
        s, a = rng.randrange(STATES), rng.randrange(ACTIONS)
        rec = {
            "episode": ep_id, "t": i, "env": "main", "split": "train",
            "state": s, "action": a, "reward": round(R[s][a], 3),
            "next_state": T[s][a], "context": round(rng.random(), 3),
            "status": "active", "distractor": True, "digest": "0" * 64,
        }
        receipts.append(rec)

    return {
        "schemaVersion": 2, "env": "synthetic-station",
        "seed": seed, "adaptSeed": adapt_seed, "heldSeed": held_seed,
        "states": STATES, "actions": ACTIONS, "signedFields": list(SIGNED_FIELDS),
        "receipts": receipts,
    }


# ---------------------------------------------------------------------------
# validate: independent recomputation (no training)
# ---------------------------------------------------------------------------
def validate_core(raw: dict):
    fixture = generate_corpus()
    if canonical(raw) != canonical(fixture):
        fail("The dataset differs from the predeclared synthetic fixture, split, or provenance.")
    receipts = raw["receipts"]
    oracle = {"main": make_env(raw["seed"]), "adaptation": make_env(raw["adaptSeed"]), "heldout": make_env(raw["heldSeed"])}
    allowed = set(SIGNED_FIELDS) | {"digest"}

    schema_ok = all(set(r.keys()) == allowed for r in receipts)
    bounds_ok = digest_ok = distractor_rejected = True
    truth_ok = True
    usable = []
    rejected = expired = revoked = distractors = pos = neg = 0
    labels_by_split = {split: [0, 0] for split in SPLITS_ALL}

    for r in receipts:
        if set(r.keys()) != allowed:
            rejected += 1
            continue
        inb = (
            0 <= r["state"] < STATES and 0 <= r["action"] < ACTIONS
            and 0.0 <= r["reward"] <= 1.0 and r["t"] >= 0
            and 0.0 <= r["context"] <= 1.0 and r["env"] in oracle
            and 0 <= r["next_state"] < STATES
            and r["status"] in ("active", "expired", "revoked")
            and r["split"] in SPLITS_ALL and isinstance(r["distractor"], bool)
        )
        good = (r["digest"] == digest_of(r))
        if r["distractor"]:
            distractors += 1
            rejected += 1
            if inb and good:              # a distractor that would pass = failure
                distractor_rejected = False
            continue
        if not inb:
            bounds_ok = False
            rejected += 1
            continue
        if not good:
            digest_ok = False
            rejected += 1
            continue
        rewards, transitions = oracle[r["env"]]
        if r["reward"] != rewards[r["state"]][r["action"]] or r["next_state"] != transitions[r["state"]][r["action"]]:
            truth_ok = False
        if r["status"] == "expired":
            expired += 1
            rejected += 1
            continue
        if r["status"] == "revoked":
            revoked += 1
            rejected += 1
            continue
        usable.append(r)

    for r in usable:
        if r["action"] == oracle_label(oracle[r["env"]][0], r["state"]):
            pos += 1
            labels_by_split[r["split"]][0] += 1
        else:
            neg += 1
            labels_by_split[r["split"]][1] += 1

    # chronology: strictly increasing, unique t within each (env, episode)
    chrono_ok = True
    seq = defaultdict(list)
    for r in receipts:
        seq[(r["env"], r["episode"])].append(r["t"])
    for ts in seq.values():
        if ts != sorted(ts) or len(set(ts)) != len(ts):
            chrono_ok = False

    # held-out leakage: split == "heldout" iff env == "heldout"
    leak_ok = all(
        (r["split"] == "heldout") == (r["env"] == "heldout") and
        (r["split"] == "adaptation") == (r["env"] == "adaptation") for r in receipts
    )

    # split partition: every main episode belongs to exactly one split
    ep_split = defaultdict(set)
    for r in receipts:
        if r["env"] == "main":
            ep_split[r["episode"]].add(r["split"])
    partition_ok = all(len(v) == 1 for v in ep_split.values())

    checks = {
        "closedSchema": schema_ok, "contextBounds": bounds_ok,
        "signedDigests": digest_ok, "distractorRejected": distractor_rejected,
        "rewardAndTransitionTruth": truth_ok,
        "expiryRevocation": (expired + revoked) == N_ADVERSE,
        "chronology": chrono_ok, "heldOutLeakage": leak_ok,
        "splitPartition": partition_ok,
        "positiveNegative": (pos + neg) == len(usable) and all(all(count > 0 for count in pair) for pair in labels_by_split.values()),
    }
    results = {
        "corpusSha": None,
        "counts": {
            "total": len(receipts), "usable": len(usable), "rejected": rejected,
            "expired": expired, "revoked": revoked, "distractors": distractors,
        },
        "labels": {"positive": pos, "negative": neg, "bySplit": labels_by_split},
        "context": "Synthetic fixed schema with ordinal event times, scoped statuses and receipt hashes. Free text, modality and calendar fields are absent.",
        "splits": {s: sum(1 for r in receipts if r["split"] == s) for s in SPLITS_ALL},
        "checks": checks,
        "ok": all(checks.values()),
    }
    return results, usable


# ---------------------------------------------------------------------------
# Exact oracle evaluators (used only as independent comparators, never fit)
# ---------------------------------------------------------------------------
def value_iteration(R, T, iters=400):
    V = [0.0] * STATES
    for _ in range(iters):
        V = [max(R[s][a] + GAMMA * V[T[s][a]] for a in range(ACTIONS)) for s in range(STATES)]
    pol = [max(range(ACTIONS), key=lambda a: R[s][a] + GAMMA * V[T[s][a]]) for s in range(STATES)]
    return V, pol


def policy_value(pol, R, T, iters=400):
    V = [0.0] * STATES
    for _ in range(iters):
        V = [R[s][pol[s]] + GAMMA * V[T[s][pol[s]]] for s in range(STATES)]
    return V


def random_policy_value(R, T, iters=400):
    V = [0.0] * STATES
    for _ in range(iters):
        V = [sum(R[s][a] + GAMMA * V[T[s][a]] for a in range(ACTIONS)) / ACTIONS
             for s in range(STATES)]
    return V


def empirical_greedy_policy(samples):
    tot, cnt = defaultdict(float), defaultdict(int)
    for s, a, r, _ in samples:
        tot[(s, a)] += r
        cnt[(s, a)] += 1
    pol = []
    for s in range(STATES):
        best_a, best = 0, -1.0
        for a in range(ACTIONS):
            avg = tot[(s, a)] / cnt[(s, a)] if cnt[(s, a)] else -1.0
            if avg > best:
                best, best_a = avg, a
        pol.append(best_a)
    return pol


# ---------------------------------------------------------------------------
# Candidate learners (bounded budgets, train split only)
# ---------------------------------------------------------------------------
def q_learning(samples, passes=30, alpha=0.3):
    Q = [[0.0] * ACTIONS for _ in range(STATES)]
    for _ in range(passes):
        for s, a, r, ns in samples:
            Q[s][a] += alpha * (r + GAMMA * max(Q[ns]) - Q[s][a])
    return [max(range(ACTIONS), key=lambda a: Q[s][a]) for s in range(STATES)]


def sarsa(tuples, passes=30, alpha=0.3):
    Q = [[0.0] * ACTIONS for _ in range(STATES)]
    for _ in range(passes):
        for s, a, r, ns, na in tuples:
            Q[s][a] += alpha * (r + GAMMA * Q[ns][na] - Q[s][a])
    return [max(range(ACTIONS), key=lambda a: Q[s][a]) for s in range(STATES)]


def model_based(samples):
    rsum, rcnt = defaultdict(float), defaultdict(int)
    tcnt = defaultdict(lambda: defaultdict(int))
    for s, a, r, ns in samples:
        rsum[(s, a)] += r
        rcnt[(s, a)] += 1
        tcnt[(s, a)][ns] += 1
    Rhat = [[rsum[(s, a)] / rcnt[(s, a)] if rcnt[(s, a)] else 0.0
             for a in range(ACTIONS)] for s in range(STATES)]
    That = [[max(tcnt[(s, a)].items(), key=lambda kv: kv[1])[0] if tcnt[(s, a)] else s
             for a in range(ACTIONS)] for s in range(STATES)]
    _, pol = value_iteration(Rhat, That)
    return pol


def offline_fqi(samples, sweeps=50):
    """Batch fitted-Q iteration over the fixed logged set (tabular mean regressor)."""
    Q = [[0.0] * ACTIONS for _ in range(STATES)]
    for _ in range(sweeps):
        tsum, tcnt = defaultdict(float), defaultdict(int)
        for s, a, r, ns in samples:
            tsum[(s, a)] += r + GAMMA * max(Q[ns])
            tcnt[(s, a)] += 1
        Q = [[tsum[(s, a)] / tcnt[(s, a)] if tcnt[(s, a)] else Q[s][a]
              for a in range(ACTIONS)] for s in range(STATES)]
    return [max(range(ACTIONS), key=lambda a: Q[s][a]) for s in range(STATES)]


def replay_drift(old, new, budget, replay):
    buf = (old + new) if replay else new
    passes = max(1, budget // max(1, len(buf)))
    return q_learning(buf, passes=passes)


def feature(r):
    v = [0.0] * STATES
    v[r["state"]] = 1.0
    v.append(float(r["context"]))
    return v


def _fit_predict(X, Y):
    if len(set(Y)) < 2:
        const = Y[0] if Y else 0
        return lambda x: const
    clf = LogisticRegression(max_iter=300).fit(X, Y)
    return lambda x: int(clf.predict([x])[0])


def bc_predict(train_feats):
    X = [f for f, _ in train_feats]
    Y = [y for _, y in train_feats]
    return _fit_predict(X, Y)


def active_learning_predict(pool, budget, strategy, seed):
    import random
    rng = random.Random(seed)
    idx = list(range(len(pool)))
    labeled, unl = idx[:2], idx[2:]
    for _ in range(budget):
        if not unl:
            break
        X = [pool[i][0] for i in labeled]
        Y = [pool[i][1] for i in labeled]
        if len(set(Y)) < 2:
            pick = unl[0]
        elif strategy == "uncertainty":
            clf = LogisticRegression(max_iter=200).fit(X, Y)
            probs = clf.predict_proba([pool[i][0] for i in unl])
            scores = [1.0 - max(p) for p in probs]
            pick = unl[max(range(len(unl)), key=lambda k: scores[k])]
        else:
            pick = unl[rng.randrange(len(unl))]
        labeled.append(pick)
        unl.remove(pick)
    X = [pool[i][0] for i in labeled]
    Y = [pool[i][1] for i in labeled]
    return _fit_predict(X, Y)


def label_prop_predict(labeled_feats, unlabeled_feats):
    if len({y for _, y in labeled_feats}) < 2:
        const = labeled_feats[0][1] if labeled_feats else 0
        return lambda x: const
    X = [f for f, _ in labeled_feats] + [f for f, _ in unlabeled_feats]
    Y = [y for _, y in labeled_feats] + [-1] * len(unlabeled_feats)
    ls = LabelSpreading(kernel="rbf", gamma=2.0, max_iter=50).fit(X, Y)

    def label(x):
        probability = ls.predict_proba([x])[0]
        if not all(math.isfinite(value) for value in probability) or not math.isclose(sum(probability), 1.0):
            fail("LabelSpreading produced invalid probabilities; do not score this candidate.")
        return int(ls.classes_[max(range(len(probability)), key=probability.__getitem__)])

    return label


# ---------------------------------------------------------------------------
# Context assembled from validated usable receipts
# ---------------------------------------------------------------------------
def build_ctx(raw, usable):
    R, T = make_env(raw["seed"])
    Rh, Th = make_env(raw["heldSeed"])
    env_R = lambda e: R if e == "main" else Rh

    train_rec = [r for r in usable if r["env"] == "main" and r["split"] == "train"]
    dev_rec = [r for r in usable if r["env"] == "main" and r["split"] == "development"]
    held_rec = [r for r in usable if r["env"] == "heldout"]

    samples = [(r["state"], r["action"], r["reward"], r["next_state"]) for r in train_rec]
    drift_samples = [(r["state"], r["action"], r["reward"], r["next_state"]) for r in usable
                     if r["env"] == "adaptation" and r["split"] == "adaptation"]

    byep = defaultdict(list)
    for r in sorted(train_rec, key=lambda r: (r["episode"], r["t"])):
        byep[r["episode"]].append(r)
    sarsa_t = []
    for seq in byep.values():
        for i in range(len(seq) - 1):
            a, b = seq[i], seq[i + 1]
            sarsa_t.append((a["state"], a["action"], a["reward"], a["next_state"], b["action"]))

    def feats(recs):
        return [(feature(r), oracle_label(env_R(r["env"]), r["state"])) for r in recs]

    return {
        "R": R, "T": T, "Rh": Rh, "Th": Th,
        "samples": samples, "drift_samples": drift_samples, "sarsa": sarsa_t,
        "train_feats": feats(train_rec), "dev_feats": feats(dev_rec),
        "held_feats": feats([r for r in held_rec if r["state"] in (1, 3, 5)]),
        "held_sub_feats": feats([r for r in held_rec if r["state"] in (0, 2, 4)]),
    }


# ---------------------------------------------------------------------------
# Experiment assembly (compare phase)
# ---------------------------------------------------------------------------
def build_experiments(ctx):
    R, T, Rh, Th = ctx["R"], ctx["T"], ctx["Rh"], ctx["Th"]
    samples = ctx["samples"]
    emp = empirical_greedy_policy(samples)
    emp_val = lambda Re, Te: policy_value(emp, Re, Te)

    def value_cases(pol, base_val):
        def ev(Re, Te, states):
            Vs, _ = value_iteration(Re, Te)
            Vp = policy_value(pol, Re, Te)
            Vb = base_val(Re, Te)
            f = lambda V: round(sum(V[s] for s in states) / len(states), 4)
            return f(Vs), f(Vp), f(Vb)
        alls, sub = list(range(STATES)), [0, 2, 4]
        e1, e2, e3 = ev(R, T, alls), ev(Rh, Th, [1, 3, 5]), ev(Rh, Th, sub)
        mk = lambda cid, ho, e, m: {"id": cid, "heldOut": ho, "expected": e[0],
                                    "actual": e[1], "baseline": e[2], "measurement": m}
        return [
            mk("main-all", False, e1, "mean discounted return, gamma=0.9, uniform start, main env"),
            mk("heldout-135", True, e2, "held-out env, start states 1/3/5"),
            mk("heldout-sub", True, e3, "held-out env, start states 0/2/4"),
        ]

    def band_cases(pol):
        def ev(Re, states):
            exp = sum(max(Re[s]) for s in states) / len(states)
            act = sum(Re[s][pol[s]] for s in states) / len(states)
            base = sum(sum(Re[s]) / ACTIONS for s in states) / len(states)
            return round(exp, 4), round(act, 4), round(base, 4)
        alls, sub = list(range(STATES)), [0, 2, 4]
        e1, e2, e3 = ev(R, alls), ev(Rh, [1, 3, 5]), ev(Rh, sub)
        mk = lambda cid, ho, e, m: {"id": cid, "heldOut": ho, "expected": e[0],
                                    "actual": e[1], "baseline": e[2], "measurement": m}
        return [
            mk("main-all", False, e1, "mean immediate reward, uniform context, main env"),
            mk("heldout-135", True, e2, "held-out env, contexts 1/3/5"),
            mk("heldout-sub", True, e3, "held-out env, contexts 0/2/4"),
        ]

    def acc_cases(pred, base_pred):
        def acc(fl, p):
            return round(sum(1 for f, y in fl if p(f) == y) / len(fl), 4) if fl else 0.0
        mk = lambda cid, ho, fl: {"id": cid, "heldOut": ho, "expected": 1.0,
                                  "actual": acc(fl, pred), "baseline": acc(fl, base_pred),
                                  "measurement": "action-match accuracy vs oracle label"}
        return [
            mk("main-dev", False, ctx["dev_feats"]),
            mk("heldout", True, ctx["held_feats"]),
            mk("heldout-sub", True, ctx["held_sub_feats"]),
        ]

    exps = []

    # 05-04 contextual bandit (logged, myopic argmax vs random)
    exps.append({
        "id": "05-04", "title": "Contextual bandit", "method": "logged per-context argmax of mean reward",
        "scope": "one-step action selection from train-split receipts",
        "baseline": "uniform-random action (equal data budget)", "metric": "immediate_reward",
        "cases": band_cases(emp),
    })

    # 05-06 tabular Q-learning
    exps.append({
        "id": "05-06", "title": "Tabular Q-learning", "method": "off-policy TD(0) over replayed train transitions",
        "scope": "finite MDP, 30 passes over train split (~5.8k updates)",
        "baseline": "empirical myopic greedy on same samples", "metric": "discounted_return",
        "cases": value_cases(q_learning(samples), emp_val),
    })

    # 05-07 SARSA
    exps.append({
        "id": "05-07", "title": "SARSA", "method": "on-policy TD(0) using logged next action",
        "scope": "finite MDP, 30 passes over train (s,a,r,s',a')",
        "baseline": "empirical myopic greedy on same samples", "metric": "discounted_return",
        "cases": value_cases(sarsa(ctx["sarsa"]), emp_val),
    })

    # 05-08 model-based RL
    exps.append({
        "id": "05-08", "title": "Model-based RL", "method": "estimate R,T from receipts then value iteration",
        "scope": "finite MDP, single model fit + planning on train split",
        "baseline": "empirical myopic greedy on same samples", "metric": "discounted_return",
        "cases": value_cases(model_based(samples), emp_val),
    })

    # 05-09 offline RL
    exps.append({
        "id": "05-09", "title": "Offline RL", "method": "batch fitted-Q iteration on fixed logged set",
        "scope": "no new interaction, 50 sweeps over train split",
        "baseline": "behavior (empirical greedy) policy", "metric": "discounted_return",
        "cases": value_cases(offline_fqi(samples), emp_val),
    })

    # 05-13 replay after drift
    budget = 6000
    rep = replay_drift(samples, ctx["drift_samples"], budget, replay=True)
    nrep = replay_drift(samples, ctx["drift_samples"], budget, replay=False)
    exps.append({
        "id": "05-13", "title": "Replay after drift",
        "method": "Q-learning on mixed old+drifted buffer",
        "scope": "An independent adaptation environment and equal update budgets; the final environment stays held out.",
        "baseline": "Q-learning on drifted data only (no replay)", "metric": "discounted_return",
        "cases": value_cases(rep, lambda Re, Te: policy_value(nrep, Re, Te)),
    })

    # sklearn-backed IDs
    if HAVE_SK:
        maj = defaultdict(int)
        for _, y in ctx["train_feats"]:
            maj[y] += 1
        majority = max(maj, key=maj.get) if maj else 0
        const_pred = lambda x: majority

        exps.append({
            "id": "05-10", "title": "Imitation / behavior cloning",
            "method": "logistic regression context->action on train receipts",
            "scope": "supervised fit on train split only",
            "baseline": "majority-action classifier", "metric": "accuracy",
            "cases": acc_cases(bc_predict(ctx["train_feats"]), const_pred),
        })

        pool = ctx["train_feats"]
        unc = active_learning_predict(pool, budget=8, strategy="uncertainty", seed=1)
        rnd = active_learning_predict(pool, budget=8, strategy="random", seed=1)
        exps.append({
            "id": "05-14", "title": "Uncertainty-focused active learning",
            "method": "margin (least-confidence) query, 8 labels",
            "scope": "pool = train receipts; classifier = logistic regression",
            "baseline": "random query, equal 8-label budget", "metric": "accuracy",
            "cases": acc_cases(unc, rnd),
        })

        labeled = ctx["train_feats"][:15]
        unlabeled = ctx["train_feats"][15:]
        exps.append({
            "id": "05-15", "title": "Graph label propagation",
            "method": "LabelSpreading over an RBF affinity graph from 15 labeled nodes, with finite probability validation",
            "scope": "transductive over train split, predict unseen",
            "baseline": "majority-action classifier", "metric": "accuracy",
            "cases": acc_cases(label_prop_predict(labeled, unlabeled), const_pred),
        })
    else:
        for cid, title in (("05-10", "Imitation / behavior cloning"),
                           ("05-14", "Uncertainty-focused active learning"),
                           ("05-15", "Graph label propagation")):
            exps.append({
                "id": cid, "title": title, "method": "not run", "scope": "requires sklearn",
                "baseline": "n/a", "metric": "accuracy", "decision": "open: sklearn unavailable",
                "cases": [
                    {"id": "main-dev", "heldOut": False, "expected": 1.0, "actual": None, "baseline": None},
                    {"id": "heldout", "heldOut": True, "expected": 1.0, "actual": None, "baseline": None},
                    {"id": "heldout-sub", "heldOut": True, "expected": 1.0, "actual": None, "baseline": None},
                ],
            })

    for e in exps:
        if "decision" not in e:
            e["decision"] = decide(e)
    return exps


def decide(exp) -> str:
    cases = exp["cases"]
    if len(cases) < 3 or sum(1 for c in cases if c["heldOut"]) < 2:
        return "open: fewer than three cases / two held-out"
    held = [case for case in cases if case["heldOut"]]
    if any(case["actual"] is None for case in held):
        return "open: candidate produced no output"
    deltas = [case["actual"] - case["baseline"] for case in held]
    if min(deltas) >= 0 and max(deltas) > 1e-9:
        return "compare: improved a held-out cohort with no decline in the other cohort"
    return "open: did not improve both cohorts without a decline, observed results retained"


def verify_cases(exp):
    """Independent check of every case against the declared exact comparator."""
    for c in exp["cases"]:
        exp_v = c["expected"]
        assert exp_v is not None and exp_v >= -1e-9, f"{exp['id']} bad expected"
        if c["actual"] is None:
            continue
        if exp["metric"] in ("discounted_return", "immediate_reward"):
            assert -1e-9 <= c["actual"] <= exp_v + 1e-6, f"{exp['id']} actual>optimal"
            assert -1e-9 <= c["baseline"] <= exp_v + 1e-6, f"{exp['id']} baseline>optimal"
        else:
            assert 0.0 <= c["actual"] <= 1.0 and 0.0 <= c["baseline"] <= 1.0, f"{exp['id']} acc range"


# ---------------------------------------------------------------------------
# Phase drivers
# ---------------------------------------------------------------------------
def _load_raw(folder: Path):
    p = folder / RAW
    if not p.exists():
        fail(f"missing {RAW}; run prepare first")
    blob = p.read_bytes()
    return json.loads(blob.decode()), sha_bytes(blob)


def fail(msg: str):
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(1)

def write_new(file: Path, value):
    with file.open("xb") as output:
        output.write(canonical(value))

def source_digest():
    return sha_bytes(Path(__file__).read_bytes())


def phase_prepare(folder: Path):
    folder.mkdir(parents=True, exist_ok=True)
    p = folder / RAW
    if p.exists():
        fail(f"{RAW} exists; refusing to overwrite immutable corpus")
    corpus = generate_corpus()
    write_new(p, corpus)
    print(f"prepared {p} sha={sha_bytes(p.read_bytes())}")


def phase_validate(folder: Path):
    raw, sha = _load_raw(folder)
    results, _ = validate_core(raw)
    results["corpusSha"] = sha
    results["validatorSha"] = source_digest()
    write_new(folder / VALID, results)
    print(f"validate ok={results['ok']} corpusSha={sha}")
    if not results["ok"]:
        fail("validation checks failed; gate closed")


def _require_valid(folder: Path, sha: str):
    vp = folder / VALID
    if not vp.exists():
        fail("missing validation_results.json; run validate first")
    vblob = vp.read_bytes()
    vres = json.loads(vblob.decode())
    if not vres.get("ok") or vres.get("corpusSha") != sha or vres.get("validatorSha") != source_digest():
        fail("validation not ok or not tied to this corpus; gate closed")
    return vres, sha_bytes(vblob)


def phase_smoke(folder: Path):
    raw, sha = _load_raw(folder)
    _, validation_sha = _require_valid(folder, sha)
    results, usable = validate_core(raw)
    if not results["ok"]:
        fail("re-validation failed at smoke; gate closed")

    ctx = build_ctx(raw, usable)
    small = ctx["samples"][:24]
    proof = {
        "qlearning": q_learning(small, passes=5),
        "sarsa": sarsa(ctx["sarsa"][:24], passes=5),
        "modelBased": model_based(small),
        "offline": offline_fqi(small, sweeps=5),
        "bandit": empirical_greedy_policy(small),
        "sklearn": HAVE_SK,
    }
    if HAVE_SK:
        small_features = ctx["train_feats"][:24]
        feature_input = small_features[0][0]
        proof["supervised"] = [
            int(bc_predict(small_features)(feature_input)),
            int(active_learning_predict(small_features, budget=8, strategy="uncertainty", seed=1)(feature_input)),
            int(label_prop_predict(small_features[:15], small_features[15:])(feature_input)),
        ]
        if any(label not in range(ACTIONS) for label in proof["supervised"]):
            fail("Invalid supervised smoke result")
    for k in ("qlearning", "sarsa", "modelBased", "offline", "bandit"):
        assert len(proof[k]) == STATES, f"smoke proof malformed: {k}"

    smoke = {
        "corpusSha": sha, "validationSha": validation_sha,
        "candidateVersion": CANDIDATE_VERSION,
        "candidateSha": source_digest(),
        "proof": proof, "proofHash": sha_bytes(canonical(proof)),
    }
    write_new(folder / SMOKE, smoke)
    print(f"smoke ok corpusSha={sha} proofHash={smoke['proofHash']}")


def phase_compare(folder: Path):
    raw, sha = _load_raw(folder)
    _, validation_sha = _require_valid(folder, sha)

    sp = folder / SMOKE
    if not sp.exists():
        fail("missing smoke_results.json; run smoke first")
    smoke = json.loads(sp.read_bytes().decode())
    if smoke.get("corpusSha") != sha:
        fail("smoke corpus hash mismatch; gate closed")
    if smoke.get("validationSha") != validation_sha:
        fail("smoke validation hash mismatch; gate closed")
    if smoke.get("candidateVersion") != CANDIDATE_VERSION or smoke.get("candidateSha") != source_digest():
        fail("candidate version mismatch; gate closed")
    if not all(k in smoke for k in ("proof", "proofHash")):
        fail("smoke structure incomplete; gate closed")
    if smoke["proofHash"] != sha_bytes(canonical(smoke["proof"])):
        fail("smoke proof hash does not match proof; gate closed")
    proof = smoke["proof"]
    if proof.get("sklearn") != HAVE_SK or any(
        not isinstance(proof.get(name), list) or len(proof[name]) != STATES or
        any(type(label) is not int or label not in range(ACTIONS) for label in proof[name])
        for name in ("qlearning", "sarsa", "modelBased", "offline", "bandit")
    ):
        fail("smoke policy proof is incomplete; gate closed")
    if HAVE_SK and (not isinstance(proof.get("supervised"), list) or len(proof["supervised"]) != 3 or
                    any(type(label) is not int or label not in range(ACTIONS) for label in proof["supervised"])):
        fail("smoke supervised proof is incomplete; gate closed")

    results, usable = validate_core(raw)
    if not results["ok"]:
        fail("re-validation failed at compare; gate closed")

    out = folder / EXPER
    if out.exists():
        fail(f"{EXPER} exists; refusing to overwrite")

    ctx = build_ctx(raw, usable)          # fit starts only after all gates pass
    experiments = build_experiments(ctx)
    for e in experiments:
        verify_cases(e)                   # check actuals against exact comparators
    write_new(out, experiments)
    print(f"compare wrote {out} ({len(experiments)} experiments)")
    for e in experiments:
        print(f"  {e['id']} {e['decision'].split(':')[0]}")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="phase", required=True)
    for name in ("prepare", "validate", "smoke", "compare"):
        sp = sub.add_parser(name)
        sp.add_argument("--folder", required=True)
    args = ap.parse_args(argv)
    folder = Path(args.folder)
    {"prepare": phase_prepare, "validate": phase_validate,
     "smoke": phase_smoke, "compare": phase_compare}[args.phase](folder)


if __name__ == "__main__":
    main()
