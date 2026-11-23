"""Bounded CPU learning comparison using a validated synthetic Station corpus."""

import argparse
from datetime import date, timedelta
import hashlib
import importlib.metadata
import json
import math
from pathlib import Path
import platform
import random
import time

VERSION = "2026-11-23.synthetic-queue-v1"
COUNTS = {"train": 160, "development": 48, "test": 72}
FIELDS = ("queue", "cpu", "transfer_kib", "latency_ms", "cached", "deadline_ms")
HASH = lambda raw: hashlib.sha256(raw).hexdigest()


def encoded(payload):
    return (json.dumps(payload, sort_keys=True, separators=(",", ":")) + "\n").encode()


def save(path, payload):
    with path.open("xb") as output:
        output.write(encoded(payload))


def fail(message):
    raise ValueError(message)


def receipt_digest(row):
    return HASH(encoded({"id": row["id"], "event": row["receipt"], "policy": row["grant"]}))


def build_corpus():
    rng = random.Random(1717)
    rows = []
    feature_sets = set()
    for group_index, (group, size) in enumerate(COUNTS.items()):
        day = date(2026, 11, 5 + group_index * 5)
        for i in range(size):
            while True:
                features = (rng.randrange(6), rng.choice((1, 2, 4)), rng.randrange(4, 95), rng.randrange(5, 36),
                            rng.randrange(2), rng.choice((100, 150, 200, 250)))
                if features not in feature_sets:
                    feature_sets.add(features)
                    break
            queue, cpu, transfer, latency, cached, deadline = features
            revocation = i % 19 == 7
            expiry = (day - timedelta(days=1)) if i % 23 == 6 else day + timedelta(days=1)
            actual_ms = latency + 21 * queue // cpu + 5 * (0 if cached else transfer) + (47 if i % 13 == 8 else 0)
            actual_ms += 17 if group == "test" and queue >= 4 else 0
            label = not revocation and day <= expiry and actual_ms <= deadline
            row = {
                "id": group + "-" + str(i), "group": group, "station": "synthetic-" + group,
                "features": dict(zip(FIELDS, features)), "grant": {"valid_through": expiry.isoformat(), "withdrawn": revocation},
                "receipt": {"observed_on": day.isoformat(), "elapsed_ms": actual_ms, "source": "synthetic-clock"},
                "distractor_ms": actual_ms // 3, "label": label,
            }
            row["evidence_sha256"] = receipt_digest(row)
            rows.append(row)
    return {"format": VERSION, "rows": rows}


def validation(raw):
    data = json.loads(raw)
    if type(data) is not dict or set(data) != {"format", "rows"} or data["format"] != VERSION:
        fail("Unexpected corpus format.")
    rows = data["rows"]
    if type(rows) is not list or len(rows) != sum(COUNTS.values()):
        fail("Unexpected corpus size.")
    result = {"dataset_sha256": HASH(raw), "validation": "pass", "groups": {}, "negative_examples": {},
              "context_checks": ["explicit grant expiry", "withdrawal exception", "receipt references",
                                 "modeled clock modality", "ignored latency distractors", "closed structured schema"],
              "language_fields": "none in the validated schema", "positive_examples": {}}
    seen = set()
    seen_features = set()
    for group, size in COUNTS.items():
        material = [row for row in rows if row["group"] == group]
        if len(material) != size:
            fail("Unexpected group membership.")
        if {row["id"] for row in material} != {group + "-" + str(i) for i in range(size)}:
            fail("Incomplete or repeated example IDs.")
        positives, negatives = [], []
        for row in material:
            if set(row) != {"id", "group", "station", "features", "grant", "receipt", "distractor_ms", "label", "evidence_sha256"}:
                fail("Unexpected context or label field.")
            if row["station"] != "synthetic-" + group or row["id"] in seen:
                fail("Station or ID overlaps another split.")
            values = row["features"]
            if set(values) != set(FIELDS) or any(type(value) is not int for value in values.values()):
                fail("Unexpected feature field or type.")
            feature = tuple(values[key] for key in FIELDS)
            if feature in seen_features or min(feature) < 0 or values["cpu"] < 1 or values["cached"] > 1:
                fail("Repeat, leakage, or invalid feature bounds.")
            grant, receipt = row["grant"], row["receipt"]
            if set(grant) != {"valid_through", "withdrawn"} or type(grant["withdrawn"]) is not bool or \
                    set(receipt) != {"observed_on", "elapsed_ms", "source"} or receipt["source"] != "synthetic-clock" or \
                    type(receipt["elapsed_ms"]) is not int or receipt["elapsed_ms"] < 0 or \
                    type(row["distractor_ms"]) is not int or row["distractor_ms"] < 0 or \
                    row["evidence_sha256"] != receipt_digest(row):
                fail("Invalid evidence, modality, or reference.")
            day = date.fromisoformat(receipt["observed_on"])
            if day != date(2026, 11, {"train": 5, "development": 10, "test": 15}[group]):
                fail("Temporal overlap or unexpected observation day.")
            predicate = day <= date.fromisoformat(grant["valid_through"]) and not grant["withdrawn"] and \
                receipt["elapsed_ms"] <= values["deadline_ms"]
            if type(row["label"]) is not bool or row["label"] != predicate:
                fail("A label contradicts current policy or the referenced observed receipt.")
            (positives if predicate else negatives).append(row["id"])
            seen.add(row["id"])
            seen_features.add(feature)
        if not positives or not negatives:
            fail("A group lacks positive or negative examples.")
        result["groups"][group] = {"count": size, "positive": len(positives), "negative": len(negatives), "sha256": HASH(encoded(material))}
        result["positive_examples"][group] = positives[:2]
        result["negative_examples"][group] = negatives[:2]
    return result


def selected(data, group):
    return [row for row in data["rows"] if row["group"] == group]


def eligible(row):
    return not row["grant"]["withdrawn"] and row["receipt"]["observed_on"] <= row["grant"]["valid_through"]


def features(row):
    return [row["features"][field] for field in FIELDS]


def fit_inputs(rows):
    kept = [row for row in rows if eligible(row)]
    labels = [int(row["label"]) for row in kept]
    if set(labels) != {0, 1}:
        fail("The eligible fit examples lack both classes.")
    return [features(row) for row in kept], labels


def expected_model_version():
    return importlib.metadata.version("scikit-learn")


def evaluate(model, rows):
    out = []
    for row in rows:
        probability = float(model.predict_proba([features(row)])[0, 1]) if eligible(row) else 0.0
        if not math.isfinite(probability) or not 0 <= probability <= 1:
            fail("A classifier emitted an invalid probability.")
        out.append({"id": row["id"], "expected": row["label"], "probability": probability,
                    "allowed": eligible(row), "predicted": eligible(row) and probability >= 0.5})
    return out


def score(rows):
    return {"correct": sum(row["predicted"] == row["expected"] for row in rows), "cases": len(rows),
            "permission_violations": sum(row["predicted"] and not row["allowed"] for row in rows)}


def run_phase(phase, folder):
    data_path = folder / "corpus.json"
    if phase == "prepare":
        folder.mkdir()
        save(data_path, build_corpus())
        return
    raw = data_path.read_bytes()
    checks = validation(raw)
    checked_path = folder / "validation.json"
    if phase == "validate":
        save(checked_path, checks)
        return
    if json.loads(checked_path.read_bytes()) != checks:
        fail("The validation proof differs from the exact input or its evidence checks.")
    dataset = json.loads(raw)
    train = selected(dataset, "train")
    dev = selected(dataset, "development")
    test = selected(dataset, "test")
    from sklearn.tree import DecisionTreeClassifier
    smoke_path = folder / "smoke.json"
    stamp = {"dataset_sha256": checks["dataset_sha256"], "validation_sha256": HASH(checked_path.read_bytes()),
             "sklearn": expected_model_version()}
    if phase == "smoke":
        subset = [row for row in train if eligible(row) and row["label"]][:6] + [
            row for row in train if eligible(row) and not row["label"]][:6]
        design, labels = fit_inputs(subset)
        model = DecisionTreeClassifier(max_depth=2, random_state=1717)
        model.fit(design, labels)
        predictions = evaluate(model, dev[:8])
        if any(row["predicted"] and not row["allowed"] for row in predictions):
            fail("The smoke test failed the permission guard.")
        save(smoke_path, {**stamp, "status": "pass", "fit_ids": [row["id"] for row in subset],
                          "validation_attempts": predictions})
        return
    smoke = json.loads(smoke_path.read_bytes())
    if any(smoke.get(key) != value for key, value in stamp.items()) or smoke.get("status") != "pass":
        fail("The smoke evidence does not match the validated corpus.")
    from sklearn.ensemble import RandomForestClassifier
    from sklearn.naive_bayes import GaussianNB
    fitted = {}
    design, labels = fit_inputs(train)
    for name, model in [("tree", DecisionTreeClassifier(max_depth=5, random_state=1717)),
                        ("forest", RandomForestClassifier(max_depth=5, n_estimators=24, random_state=1717, n_jobs=1)),
                        ("incremental", GaussianNB())]:
        begin = time.perf_counter_ns()
        if name == "incremental":
            for start in range(0, len(design), 20):
                model.partial_fit(design[start:start + 20], labels[start:start + 20], classes=[0, 1])
        else:
            model.fit(design, labels)
        fit_micros = (time.perf_counter_ns() - begin) // 1000
        rows = evaluate(model, test)
        fitted[name] = {"fit_micros": fit_micros, "score": score(rows), "rows": rows}
    baseline = []
    for row in test:
        value = row["features"]
        nominal = value["latency_ms"] + 21 * value["queue"] // value["cpu"] + 5 * (0 if value["cached"] else value["transfer_kib"])
        baseline.append({"id": row["id"], "expected": row["label"], "allowed": eligible(row),
                         "predicted": eligible(row) and nominal <= value["deadline_ms"]})
    save(folder / "results.json", {**stamp, "smoke_sha256": HASH(smoke_path.read_bytes()), "os": platform.platform(),
                                  "baseline": {"score": score(baseline), "rows": baseline}, "methods": fitted})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("phase", choices=("prepare", "validate", "smoke", "compare"))
    parser.add_argument("--folder", required=True, type=Path)
    args = parser.parse_args()
    run_phase(args.phase, args.folder)
