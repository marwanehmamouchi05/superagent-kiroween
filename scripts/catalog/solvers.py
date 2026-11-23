"""Independent solver benchmarks for the SuperAgent architecture catalog."""

import json
import platform
import sys
import time
from importlib.metadata import version

sys.path.insert(0, sys.argv[1])
from ortools.sat.python import cp_model
import z3


def solve_schedule(fixture):
    jobs = fixture["jobs"]
    pool = fixture["stations"]
    horizon = max(job["deadlineMs"] for job in jobs)
    plan = cp_model.CpModel()
    start = {job["id"]: plan.new_int_var(0, horizon, "start_" + job["id"]) for job in jobs}
    end = {job["id"]: plan.new_int_var(0, horizon, "end_" + job["id"]) for job in jobs}
    active = {job["id"]: plan.new_bool_var("active_" + job["id"]) for job in jobs}
    alternatives = {}
    by_station = {station["id"]: [] for station in pool}
    transfer = []
    for job in jobs:
        ident = job["id"]
        selected = []
        for offer in job["offers"]:
            station_id = offer["station"]
            label = ident + "_" + station_id
            use = plan.new_bool_var("use_" + label)
            alternatives[(ident, station_id)] = (use, offer)
            interval = plan.new_optional_interval_var(start[ident], offer["durationMs"], end[ident], use, label)
            by_station[station_id].append((interval, job))
            selected.append(use)
            transfer.append(use * offer["bytes"])
        plan.add(sum(selected) == active[ident])
        plan.add(end[ident] <= job["deadlineMs"]).only_enforce_if(active[ident])
        plan.add(end[ident] == 0).only_enforce_if(~active[ident])
        for prior in job["after"]:
            plan.add_implication(active[ident], active[prior])
            plan.add(end[prior] <= start[ident]).only_enforce_if(active[ident])

    for station in pool:
        reserved = by_station[station["id"]]
        intervals = [interval for interval, _ in reserved]
        if intervals:
            plan.add_cumulative(intervals, [1] * len(intervals), station["slots"])
            plan.add_cumulative(intervals, [job["cpu"] for _, job in reserved], station["cpu"])
            plan.add_cumulative(intervals, [job["memoryMiB"] for _, job in reserved], station["memoryMiB"])

    latest = plan.new_int_var(0, horizon, "makespan")
    plan.add_max_equality(latest, list(end.values()))
    transfer_unit = 1 + sum(max((offer["bytes"] for offer in job["offers"]), default=0) for job in jobs)
    plan.minimize((len(jobs) - sum(active.values())) * (horizon + 1) * transfer_unit + latest * transfer_unit + sum(transfer))
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = 1.0
    solver.parameters.num_workers = 1
    solver.parameters.random_seed = 821
    status = solver.solve(plan)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return {"status": solver.status_name(status)}
    assignments = []
    for (ident, station), (use, offer) in alternatives.items():
        if solver.boolean_value(use):
            assignments.append({
                "job": ident, "station": station, "startMs": solver.value(start[ident]),
                "endMs": solver.value(end[ident]), "bytes": offer["bytes"],
            })
    return {"status": solver.status_name(status), "assignments": assignments,
            "unscheduled": [ident for ident, on in active.items() if not solver.boolean_value(on)],
            "makespanMs": solver.value(latest), "bytes": sum(row["bytes"] for row in assignments)}


def check_policy(example):
    mode = example["operation"]
    owner, child, visa = z3.Bools("owner child visa")
    epoch, current = z3.Ints("epoch current")
    solver = z3.Solver()
    solver.set(timeout=500)
    solver.add(owner == (mode in example["principal"]), child == (mode in example["child"]), visa == example["visa"])
    solver.add(epoch == example["epoch"], current == example["current"])
    solver.add(z3.And(owner, child, visa, epoch == current))
    status = solver.check()
    return {"id": example["id"], "expected": example["expected"], "status": str(status),
            "permitted": True if status == z3.sat else False if status == z3.unsat else None}


def permission_proof():
    effect, scope, grant, ticket = z3.Bools("effect scope grant ticket")
    solver = z3.Solver()
    solver.set(timeout=500)
    solver.add(effect, z3.Not(scope), z3.Implies(effect, z3.And(scope, grant, ticket)))
    bounded = str(solver.check())
    weak = z3.Solver()
    weak.add(effect, z3.Not(scope), z3.Implies(effect, z3.And(grant, ticket)))
    status = str(weak.check())
    return {"bound": bounded, "missingScopeConstraint": status, "expected": ["unsat", "sat"]}


def measure(function, argument):
    samples = []
    for _ in range(4):
        wall = time.perf_counter_ns()
        cpu = time.process_time_ns()
        value = function(argument)
        samples.append({"result": value, "wallMicros": (time.perf_counter_ns() - wall) // 1000,
                        "cpuMicros": (time.process_time_ns() - cpu) // 1000})
    return samples


request = json.load(sys.stdin)
print(json.dumps({
    "platform": platform.platform(), "python": platform.python_version(),
    "versions": {"ortools": version("ortools"), "z3": version("z3-solver")},
    "cpSat": [{"id": fixture["id"], "samples": measure(solve_schedule, fixture)} for fixture in request["schedules"]],
    "smt": [measure(check_policy, example) for example in request["policies"]],
    "sat": measure(lambda _: permission_proof(), None),
}, allow_nan=False))
