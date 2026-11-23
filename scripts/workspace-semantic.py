"""Score approved local evidence using the evaluation's pinned CPU encoder."""
import argparse
import hashlib
import json
import runpy
import sys
from pathlib import Path

MAX_INPUT = 1_048_576
MAX_DOCUMENTS = 128


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--tokenizer", required=True, type=Path)
    args = parser.parse_args()
    encoder = runpy.run_path(str(Path(__file__).with_name("catalog") / "memory-retrieval.py"))
    if hashlib.sha256(args.model.read_bytes()).hexdigest() != encoder["MODEL_SHA"]:
        raise ValueError("The MiniLM model digest does not match the approved profile")
    if hashlib.sha256(args.tokenizer.read_bytes()).hexdigest() != encoder["TOKENIZER_SHA"]:
        raise ValueError("The MiniLM tokenizer digest does not match the approved profile")
    received = sys.stdin.buffer.read(MAX_INPUT + 1)
    if len(received) > MAX_INPUT:
        raise ValueError("The evidence input exceeds the encoder limit")
    request = json.loads(received)
    query = request["query"]
    documents = request["documents"]
    if type(query) is not str or type(documents) is not list or len(documents) > MAX_DOCUMENTS:
        raise ValueError("Expected a query and bounded document list")
    if not all(type(document) is str for document in documents):
        raise ValueError("Evidence inputs must be text")
    if not documents:
        print("[]")
        return
    encode = encoder["load_encoder"](args.model, args.tokenizer)
    vector = encode([query])[0]
    scores = []
    for offset in range(0, len(documents), 12):
        page = encode(documents[offset:offset + 12])
        scores.extend(max(-1.0, min(1.0, float(score))) for score in page @ vector)
    print(json.dumps(scores, separators=(",", ":"), allow_nan=False))


if __name__ == "__main__":
    main()
