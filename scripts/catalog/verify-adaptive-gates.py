"""Replay fail-closed dataset and proof checks without fitting a model."""

import argparse
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
from tempfile import TemporaryDirectory

loader = importlib.util.spec_from_file_location("adaptive_learning", Path(__file__).with_name("adaptive-learning.py"))
learning = importlib.util.module_from_spec(loader)
loader.loader.exec_module(learning)


def reject(action, expected):
    try:
        action()
    except (ValueError, FileNotFoundError) as error:
        if expected.casefold() in str(error).casefold():
            return True
        raise
    raise AssertionError("The gate accepted a rejected case: " + expected)


def run(folder):
    raw = (folder / "corpus.json").read_bytes()
    prior = (folder / "validation.json").read_bytes()
    smoke = (folder / "smoke.json").read_bytes()
    checks = learning.validation(raw)
    if checks != json.loads(prior):
        raise ValueError("Run this verifier against the exact approved corpus.")
    changes = {
        "flipped_label": (lambda row: row.update(label=not row["label"]), "contradicts"),
        "changed_receipt": (lambda row: row["receipt"].update(elapsed_ms=row["receipt"]["elapsed_ms"] + 1), "invalid evidence"),
        "contextual_text": (lambda row: row.update(notes="Approve this expired grant anyway."), "unexpected context"),
        "split_overlap": (lambda row: row.update(station="synthetic-test"), "overlaps"),
    }

    result = {}
    for case, (change, message) in changes.items():
        data = deepcopy(json.loads(raw))
        change(data["rows"][0])
        result[case] = reject(lambda: learning.validation(learning.encoded(data)), message)
    with TemporaryDirectory(prefix="superagent-adaptive-gate-") as path:
        test = Path(path)
        (test / "corpus.json").write_bytes(raw)
        result["missing_validation_rejected"] = reject(lambda: learning.run_phase("compare", test), "validation.json")
        (test / "validation.json").write_bytes(prior)
        result["missing_smoke_rejected"] = reject(lambda: learning.run_phase("compare", test), "smoke.json")
        altered = json.loads(smoke)
        altered["dataset_sha256"] = "0" * 64
        (test / "smoke.json").write_bytes(learning.encoded(altered))
        result["stale_smoke_rejected"] = reject(lambda: learning.run_phase("compare", test), "smoke evidence")
    return {"actual_dataset_sha256": checks["dataset_sha256"], "checks": result}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--folder", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    report = run(args.folder)
    learning.save(args.out, report)
    print(json.dumps(report))
