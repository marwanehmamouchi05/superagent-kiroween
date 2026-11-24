"""Compare bounded native optimizers under the same approved Station constraints."""

import argparse
from itertools import product
import json
from pathlib import Path
from time import perf_counter_ns

import numpy as np
import scipy
from scipy.optimize import Bounds, LinearConstraint, milp


CASES = [
    ("ordinary", [2, 2], [[3, 6], [5, 2], [1, 4]]),
    ("scarce-visa", [1, 2], [[1, 3], [1, None], [None, 2]]),
    ("deadline-impossible", [1, 1], [[5, None], [None, None], [2, 1]]),
    ("unequal-transfer", [1, 2, 1], [[3, 2, None], [2, 4, 1], [None, 1, 3], [4, 1, None]]),
    ("extra-capacity", [2, 3, 2], [[4, 1, None], [None, 1, 2], [7, None, 1]]),
]


def score(capacities, costs, allocation):
    jobs = len(costs)
    slots = [0] * len(capacities)
    assigned, moved = 0, 0
    assert len(allocation) == jobs
    for index, station in enumerate(allocation):
        if station is None:
            continue
        value = costs[index][station]
        assert value is not None
        slots[station] += 1
        if slots[station] > capacities[station]:
            return None
        assigned += 1
        moved += value
    return (-assigned, moved)


def exact(capacities, costs):
    options = [[None] + [station for station, cost in enumerate(row) if cost is not None] for row in costs]
    scores = (score(capacities, costs, assignment) for assignment in product(*options))
    return min(value for value in scores if value is not None)


def greedy(capacities, costs):
    capacity = list(capacities)
    placements = []
    for row in costs:
        candidates = [(cost, station) for station, cost in enumerate(row) if cost is not None and capacity[station] > 0]
        station = min(candidates)[1] if candidates else None
        if station is not None:
            capacity[station] -= 1
        placements.append(station)
    return placements


def solve(capacities, costs):
    jobs, stations = len(costs), len(capacities)
    legal = [(job, station, cost) for job, row in enumerate(costs) for station, cost in enumerate(row) if cost is not None]
    # A larger assignment count always dominates the maximum possible transfer savings.
    priority = 1 + sum(max((cost for cost in row if cost is not None), default=0) for row in costs)
    objective = np.asarray([cost - priority for _, _, cost in legal])
    rules = np.zeros((jobs + stations, len(legal)))
    for index, (job, station, _) in enumerate(legal):
        rules[job, index] = 1
        rules[jobs + station, index] = 1
    result = milp(
        objective,
        integrality=np.ones(len(legal)),
        bounds=Bounds(0, 1),
        constraints=LinearConstraint(rules, 0, [1] * jobs + capacities),
        options={"time_limit": 3, "mip_rel_gap": 0.0},
    )
    if not result.success or np.max(np.abs(result.x - np.round(result.x))) > 1e-7:
        raise RuntimeError(f"Mixed-integer solver did not produce a verified optimum: {result.message}")
    placements = [None] * jobs
    for selected, (job, station, _) in zip(result.x, legal):
        if selected > 0.5:
            if placements[job] is not None:
                raise RuntimeError("Invalid duplicate placement")
            placements[job] = station
    return placements


def compare():
    results = []
    for name, capacities, costs in CASES:
        expected = exact(capacities, costs)
        start = perf_counter_ns()
        baseline = greedy(capacities, costs)
        greedy_us = (perf_counter_ns() - start) // 1000
        start = perf_counter_ns()
        candidate = solve(capacities, costs)
        solver_us = (perf_counter_ns() - start) // 1000
        answer = score(capacities, costs, candidate)
        if answer != expected:
            raise RuntimeError(f"The solver failed independent enumeration on {name}")
        results.append({
            "id": name, "heldOut": name != "ordinary",
            "expected": expected, "actual": answer, "baseline": score(capacities, costs, baseline),
            "measurement": {"oracle": "exact enumeration", "jobs": len(costs), "capacities": capacities,
                            "costs": costs, "placements": candidate, "greedy": baseline,
                            "solverMicros": solver_us, "greedyMicros": greedy_us},
        })
    return {
        "id": "02-07", "title": "Mixed-integer placement with actual SciPy and HiGHS",
        "method": "Binary assignment with linear job and Station capacity constraints. Maximize completions then minimize transfer cost.",
        "scope": "Five small stationary synthetic cases. The runtime still issues an owner-approved Visa per action.",
        "baseline": "Choose the cheapest eligible Station with remaining capacity for each arriving task.",
        "metric": "Lexicographic objective, validated by independent exhaustive enumeration.",
        "decision": "Consider for scarce approvals and shared capacity when the exact objective improves enough to justify solver startup.",
        "implementation": {"name": "scipy.optimize.milp", "version": scipy.__version__},
        "cases": results,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    options = parser.parse_args()
    report = compare()
    with options.out.open("x", encoding="utf-8") as output:
        json.dump(report, output, indent=2)
        output.write("\n")
    print(json.dumps({"id": report["id"], "cases": len(report["cases"]), "version": scipy.__version__}))
