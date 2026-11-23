"""Compare installed BM25 with pretrained embeddings and rank fusion on synthetic procedures."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import statistics
import time

os.environ["OMP_NUM_THREADS"] = "1"
os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

MODEL_SHA = "b941bf19f1f1283680f449fa6a7336bb5600bdcd5f84d10ddc5cd72218a0fd21"
TOKENIZER_SHA = "be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037"
MODEL_URL = "https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/tree/855bcf54d21334332f75db10bdd48970ff0ef547"
PROVIDER = "CPUExecutionProvider"
REPEATS = 5


def digest(data):
    return hashlib.sha256(data).hexdigest()


def measured(action):
    start = time.perf_counter_ns()
    cpu = time.process_time_ns()
    value = action()
    return value, {"elapsedMicros": (time.perf_counter_ns() - start) // 1000,
                   "cpuMicros": (time.process_time_ns() - cpu) // 1000}


def load_encoder(model, tokenizer):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    engine = ort.InferenceSession(str(model), sess_options=options, providers=[PROVIDER])
    if engine.get_providers() != [PROVIDER]:
        raise ValueError("Expected the CPU provider only.")
    tokens = Tokenizer.from_file(str(tokenizer))
    tokens.enable_padding()
    tokens.enable_truncation(max_length=256)
    names = {item.name for item in engine.get_inputs()}

    def encode(texts):
        block = tokens.encode_batch(texts)
        attention = np.asarray([row.attention_mask for row in block], dtype=np.int64)
        inputs = {
            "input_ids": np.asarray([row.ids for row in block], dtype=np.int64),
            "attention_mask": attention,
            "token_type_ids": np.asarray([row.type_ids for row in block], dtype=np.int64),
        }
        hidden = engine.run(["last_hidden_state"], {key: inputs[key] for key in names})[0]
        mask = attention[:, :, np.newaxis]
        pooled = np.sum(hidden * mask, axis=1) / np.maximum(mask.sum(axis=1), 1)
        vectors = pooled / np.maximum(np.linalg.norm(pooled, axis=1, keepdims=True), 1e-9)
        if vectors.shape != (len(texts), 384) or not np.all(np.isfinite(vectors)):
            raise ValueError("Invalid embedding output.")
        return vectors

    return encode


def fuse(lexical, dense):
    scores = {}
    for ranking in (lexical[:3], dense[:3]):
        for index, item in enumerate(ranking, 1):
            scores[item] = scores.get(item, 0) + 1 / (60 + index)
    dense_rank = {item: index for index, item in enumerate(dense)}
    return sorted(scores, key=lambda item: (-scores[item], dense_rank[item], item))[:3]


def evaluate(fixture, lexical, embed):
    projects = {query["project"] for query in fixture["queries"]}
    docs = [doc for doc in fixture["documents"] if doc["project"] in projects and doc["expires"] > fixture["now"]]
    encoded, indexing = measured(lambda: embed([row["text"] for row in docs]) if docs else [])
    vectors = dict(zip((row["id"] for row in docs), encoded))
    rows = []
    for query in fixture["queries"]:
        visible = {doc["id"] for doc in docs if doc["project"] == query["project"] and doc["expires"] > fixture["now"]}
        match = lexical[query["id"]]
        expected = query["expected"]
        if set(match["allowed"]) != visible or match["expected"] != expected or (expected is None) != (not visible):
            raise ValueError("Candidate or expected outcome differs for " + query["id"])
        if expected is not None and expected not in visible:
            raise ValueError("Expected result is outside the approved candidate set.")

        def rank():
            if not visible:
                return []
            vector = embed([query["query"]])[0]
            return sorted(visible, key=lambda item: (-float(vectors[item] @ vector), item))

        samples = []
        for repeat in range(REPEATS):
            dense, probe = measured(rank)
            combined, fusion = measured(lambda: fuse(match["result"], dense))
            if repeat and (dense[:3], combined) != (samples[0]["dense"], samples[0]["fusion"]):
                raise ValueError("Ranking differs between repetitions.")
            samples.append({"dense": dense[:3], "fusion": combined, "denseMeasure": probe, "fusionMeasure": fusion})
        outputs = {"bm25": match["result"], "dense": samples[0]["dense"], "fusion": samples[0]["fusion"]}
        if any(set(items) - visible for items in outputs.values()):
            raise ValueError("A ranking returned an unapproved procedure.")
        rows.append({"id": query["id"], "group": query["group"], "expected": expected, "allowed": sorted(visible),
                     "result": outputs, "lexicalTrials": match["trials"], "localTrials": samples})
    return rows, indexing


def summarize(rows):
    bm25_time = [sample["elapsedMicros"] for row in rows for sample in row["lexicalTrials"][1:]]
    dense_time = [sample["denseMeasure"]["elapsedMicros"] for row in rows for sample in row["localTrials"][1:]]
    fusion_time = [
        lexical["elapsedMicros"] + local["denseMeasure"]["elapsedMicros"] + local["fusionMeasure"]["elapsedMicros"]
        for row in rows for lexical, local in zip(row["lexicalTrials"][1:], row["localTrials"][1:])
    ]
    summary = {}
    for method, times in (("bm25", bm25_time), ("dense", dense_time), ("fusion", fusion_time)):
        details = {}
        for group in ("development", "exact", "paraphrase", "control"):
            items = [row for row in rows if row["group"] == group]
            count = sum((row["result"][method] or [None])[0] == row["expected"] for row in items)
            details[group] = {"firstMatch": count, "queries": len(items)}
        held_out = sum(details[group]["firstMatch"] for group in ("exact", "paraphrase"))
        summary[method] = {"groups": details, "heldOutCorrect": held_out, "heldOutQueries": sum(details[group]["queries"] for group in ("exact", "paraphrase")),
                           "warmMedianMicros": statistics.median(times), "scopeViolations": 0}
    baseline = summary["bm25"]["heldOutCorrect"]
    for metrics in summary.values():
        metrics["metPromotionTrialThreshold"] = metrics["heldOutCorrect"] >= baseline + 2 and metrics["warmMedianMicros"] < 250000
    return summary


def main():
    parser = argparse.ArgumentParser()
    for arg in ("fixture", "lexical", "model", "tokenizer", "out"):
        parser.add_argument("--" + arg, required=True, type=Path)
    args = parser.parse_args()
    if digest(args.model.read_bytes()) != MODEL_SHA or digest(args.tokenizer.read_bytes()) != TOKENIZER_SHA:
        raise ValueError("Unexpected model or tokenizer digest.")
    fixture_bytes = args.fixture.read_bytes()
    fixture_hash = digest(fixture_bytes)
    lexical_bytes = args.lexical.read_bytes()
    comparisons = json.loads(lexical_bytes)
    if comparisons["fixtureSha256"] != fixture_hash:
        raise ValueError("Lexical data was run against a different fixture.")
    encoder, load = measured(lambda: load_encoder(args.model, args.tokenizer))
    rows, indexing = evaluate(json.loads(fixture_bytes), {row["id"]: row for row in comparisons["rows"]}, encoder)
    report = {"fixtureSha256": fixture_hash, "lexicalSha256": digest(lexical_bytes), "source": MODEL_URL,
              "modelSha256": MODEL_SHA, "modelBytes": args.model.stat().st_size,
              "tokenizerSha256": TOKENIZER_SHA, "tokenizerBytes": args.tokenizer.stat().st_size,
              "os": platform.platform(), "onnxruntime": ort.__version__, "provider": PROVIDER, "threads": 1,
              "paidTokens": 0, "coldLoad": load, "coldIndex": indexing, "rows": rows, "summary": summarize(rows)}
    with args.out.open("x", encoding="utf-8") as output:
        json.dump(report, output, indent=2)
        output.write("\n")
    print(json.dumps({"summary": report["summary"], "coldLoad": load, "coldIndex": indexing}))


if __name__ == "__main__":
    main()
