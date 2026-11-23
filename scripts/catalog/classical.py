"""Native small PDDL and answer-set checks using synthetic approved work."""

import json
import logging
from importlib.metadata import version
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import time

sys.path.insert(0, sys.argv[1])
from clingo import Control
from pyperplan.planner import search_plan
from pyperplan.search import breadth_first_search

logging.getLogger().setLevel(logging.ERROR)

DOMAIN = """
(define (domain backups)
  (:requirements :strips)
  (:predicates (available ?copy) (matches ?copy) (opened ?copy) (verified))
  (:action verify :parameters (?copy)
    :precondition (and (available ?copy) (matches ?copy))
    :effect (opened ?copy))
  (:action report :parameters (?copy)
    :precondition (opened ?copy)
    :effect (verified)))
"""

FIXTURES = [
    {"id": "newest-valid", "available": ["recent"], "matched": ["recent"], "expected": ["(verify recent)", "(report recent)"]},
    {"id": "fallback", "available": ["older", "recent"], "matched": ["older"], "expected": ["(verify older)", "(report older)"]},
    {"id": "absent", "available": [], "matched": ["recent"], "expected": None},
    {"id": "mismatch", "available": ["recent", "older"], "matched": [], "expected": None},
]

ASP_CASES = [
    {"id": "recent", "trusted": ["recent", "older"], "confirmed": ["recent", "older"], "revoked": [], "expected": ["recent"]},
    {"id": "fallback", "trusted": ["recent", "older"], "confirmed": ["older"], "revoked": [], "expected": ["older"]},
    {"id": "revoked", "trusted": ["recent", "older"], "confirmed": ["recent", "older"], "revoked": ["recent"], "expected": ["older"]},
    {"id": "unknown", "trusted": ["recent"], "confirmed": ["older"], "revoked": [], "expected": []},
]

def timed(call):
    times = []
    for _ in range(4):
        start = time.perf_counter_ns()
        cpu = time.process_time_ns()
        result = call()
        times.append({"elapsedMicros": (time.perf_counter_ns() - start) // 1000,
                      "cpuMicros": (time.process_time_ns() - cpu) // 1000, "result": result})
    return times


with TemporaryDirectory(prefix="creator-catalog-pddl-") as directory:
    domain_file = Path(directory) / "backups.pddl"
    domain_file.write_text(DOMAIN, encoding="utf8")
    pddl = []
    for fixture in FIXTURES:
        facts = (["(available " + item + ")" for item in fixture["available"]] +
                 ["(matches " + item + ")" for item in fixture["matched"]])
        problem = "(define (problem check) (:domain backups) (:objects recent older) (:init " + " ".join(facts) + ") (:goal (verified)))"
        problem_file = Path(directory) / "check.pddl"
        problem_file.write_text(problem, encoding="utf8")

        def solve():
            solution = search_plan(str(domain_file), str(problem_file), breadth_first_search, None)
            return None if solution is None else [operation.name for operation in solution]

        pddl.append({**fixture, "samples": timed(solve), "program": problem})

asp = []
rules = """
#defined revoked/1.
newer(recent,older).
eligible(C) :- trusted(C), confirmed(C), not revoked(C).
dominated(C) :- newer(H,C), eligible(H).
selected(C) :- eligible(C), not dominated(C).
#show selected/1.
"""

for fixture in ASP_CASES:
    facts = "".join(name + "(" + item + ").\n" for name in ("trusted", "confirmed", "revoked") for item in fixture[name])
    source = facts + rules
    def solve():
        ctl = Control(["0"])
        ctl.add("base", [], source)
        ctl.ground([("base", [])])
        with ctl.solve(yield_=True) as models:
            return sorted(sorted(str(symbol.arguments[0]) for symbol in model.symbols(shown=True)) for model in models)
    asp.append({**fixture, "samples": timed(solve), "program": source})

print(json.dumps({
    "versions": {"pyperplan": version("pyperplan"), "clingo": version("clingo")},
    "pddl": pddl, "asp": asp,
}, allow_nan=False))
