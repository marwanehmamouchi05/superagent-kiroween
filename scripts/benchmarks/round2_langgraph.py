"""Round 2 durable fixed-worker restore baseline: LangGraph StateGraph with SqliteSaver.

Synthetic local fixtures only. Driven by scripts/benchmark-round2-restore.mjs, which supplies
fixture copies and a spec taken from the shipped SuperAgent builder sample and verifies the
result independently. Each node appends an fsync'd journal line so re-execution is observable.
"""
import argparse
import hashlib
import importlib.metadata
import json
import os
import shutil
import sqlite3
import sys
from typing import Optional, TypedDict

from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, START, StateGraph


class RestoreState(TypedDict, total=False):
    catalog: list
    rejected: list
    backupId: Optional[str]
    older: bool
    restoredSha256: Optional[str]
    probeValue: Optional[str]
    firstPath: Optional[str]


def emit(kind, **fields):
    sys.stdout.write(json.dumps({"event": kind, "pid": os.getpid(), **fields}) + "\n")
    sys.stdout.flush()


def sha256(path):
    with open(path, "rb") as handle:
        return hashlib.sha256(handle.read()).hexdigest()


def build(args, spec):
    journal = os.path.join(args.work, "journal.jsonl")

    def record(node, **fields):
        with open(journal, "a", encoding="utf-8") as handle:
            handle.write(json.dumps({"node": node, "pid": os.getpid(), **fields}) + "\n")
            handle.flush()
            os.fsync(handle.fileno())

    def catalog(state):
        # Same entries, ordering and copies the SuperAgent Catalog Station approves: newest first.
        entries = sorted(spec["catalog"], key=lambda e: e["createdAt"], reverse=True)
        record("catalog", order=[e["backupId"] for e in entries])
        return {"catalog": entries, "rejected": []}

    def check_newest(state):
        newest = state["catalog"][0]
        actual = sha256(os.path.join(args.fixtures, newest["copies"][0], newest["file"]))
        status = "verified" if actual == newest["checksum"] else "checksum-mismatch"
        record("check_newest", backupId=newest["backupId"], status=status)
        return {"rejected": [newest["backupId"]] if status == "checksum-mismatch" else []}

    def restore_older(state):
        target = [e for e in state["catalog"] if e["backupId"] not in state["rejected"]][0]
        staging = os.path.join(args.work, "restore-trials")
        os.makedirs(staging, exist_ok=True)
        final = os.path.join(staging, "restored-" + target["backupId"] + ".sqlite")
        # Idempotent effect: an already committed, checksum-matching restore is reused.
        reused = os.path.exists(final) and sha256(final) == target["checksum"]
        if not reused:
            source = None
            for copy in target["copies"]:
                candidate = os.path.join(args.fixtures, copy, target["file"])
                if os.path.exists(candidate) and sha256(candidate) == target["checksum"]:
                    source = candidate
                    break
            if source is None:
                raise RuntimeError("No verified copy of " + target["backupId"])
            temp = final + ".partial-" + str(os.getpid())
            shutil.copyfile(source, temp)
            os.replace(temp, final)
        connection = sqlite3.connect("file:" + final.replace("\\", "/") + "?mode=ro", uri=True)
        try:
            row = connection.execute("SELECT value FROM restore_probe WHERE id = ?", (spec["probe"]["id"],)).fetchone()
        finally:
            connection.close()
        value = row[0] if row else None
        if value != spec["probe"]["value"]:
            raise RuntimeError("Probe mismatch")
        record("restore_older", backupId=target["backupId"], reusedEffect=reused)
        return {"backupId": target["backupId"], "older": target["backupId"] == "older",
                "restoredSha256": sha256(final), "probeValue": value}

    def search(state):
        names = sorted(os.listdir(os.path.join(args.fixtures, "approved-library")))
        matches = [n for n in names if state.get("backupId") and n.startswith(state["backupId"] + "-")]
        record("search", matches=matches[:1])
        return {"firstPath": matches[0] if matches else None}

    graph = StateGraph(RestoreState)
    graph.add_node("catalog", catalog)
    graph.add_node("check_newest", check_newest)
    graph.add_node("restore_older", restore_older)
    graph.add_node("search", search)
    graph.add_edge(START, "catalog")
    graph.add_edge("catalog", "check_newest")
    graph.add_edge("check_newest", "restore_older")
    graph.add_conditional_edges("restore_older", lambda s: "search" if s.get("older") else END, ["search", END])
    graph.add_edge("search", END)
    return graph


def write_result(args, values):
    path = os.path.join(args.work, "result.json")
    body = json.dumps({k: values.get(k) for k in ("backupId", "older", "restoredSha256", "probeValue", "firstPath", "rejected")},
                      sort_keys=True)
    if os.path.exists(path):
        with open(path, encoding="utf-8") as handle:
            if handle.read() == body:
                return path, False
    with open(path + ".partial", "w", encoding="utf-8") as handle:
        handle.write(body)
    os.replace(path + ".partial", path)
    return path, True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--versions", action="store_true")
    for name in ("--spec", "--fixtures", "--work", "--checkpoints", "--thread"):
        parser.add_argument(name)
    parser.add_argument("--phase", choices=["start", "resume"])
    parser.add_argument("--wait-release", action="store_true")
    args = parser.parse_args()
    if args.versions:
        emit("versions", python=sys.version.split()[0], langgraph=importlib.metadata.version("langgraph"),
             checkpointSqlite=importlib.metadata.version("langgraph-checkpoint-sqlite"))
        return
    with open(args.spec, encoding="utf-8") as handle:
        spec = json.load(handle)
    connection = sqlite3.connect(args.checkpoints, check_same_thread=False)
    app = build(args, spec).compile(checkpointer=SqliteSaver(connection), interrupt_before=["restore_older"])
    config = {"configurable": {"thread_id": args.thread}}
    if args.phase == "start":
        app.invoke({}, config)
        snap = app.get_state(config)
        emit("checkpoint", next=list(snap.next), rejected=snap.values.get("rejected"),
             checkpointId=snap.config["configurable"].get("checkpoint_id"))
        if not args.wait_release:
            sys.stdin.read()  # Hold at the durable checkpoint until the harness terminates this worker.
            return
        if sys.stdin.readline().strip() != "release":
            emit("aborted")
            return
    else:
        snap = app.get_state(config)
        emit("resuming", next=list(snap.next), checkpointId=snap.config["configurable"].get("checkpoint_id"))
    app.invoke(None, config)
    path, written = write_result(args, app.get_state(config).values)
    connection.close()
    emit("result", file=path, written=written)


if __name__ == "__main__":
    main()
