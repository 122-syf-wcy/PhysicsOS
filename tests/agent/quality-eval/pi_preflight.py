#!/usr/bin/env python3
"""Private, offline Python-vs-Pi registration and metering preflight. No grading or HTTP."""

import argparse
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from blind import (ARMS as V1_ARMS, FREEZE_HASH, TRIALS, columns, count, digest, encoded, frozen,
                   ident, load, require, save, schedule, slot, task_wall, timestamp)
from metering import amount, currency, decimal, declared, harvest, rates, short
from reporting import trial as metered_trial


ARMS = ("python", "pi")
TERMINALS = ("delivered", "failed", "timed_out", "blocked", "cancelled", "unknown")
PROFILE = ("provider", "sentModel", "responseModel", "effectiveEffort")
COMMON = ("models", "toolsSnapshot", "verificationSnapshot", "maxModelCalls", "maxTaskMs", "maxCost")


def fields(obj, required, label, optional=()):
    require(isinstance(obj, dict) and set(required) <= obj.keys() <= set(required) | set(optional),
            f"unexpected or missing fields in {label}")


def pinned(value, label):
    short(value, label)
    require(declared(value), f"{label} must be pinned")


def normalize_arm(cfg):
    fields(cfg, (*COMMON, "sourceRevision", "freshAccountSession"), "arm controls")
    for key in ("sourceRevision", "toolsSnapshot", "verificationSnapshot"):
        pinned(cfg[key], key)
    require(cfg["freshAccountSession"] is True, "fresh account and session policy must be attested")
    for key in ("maxModelCalls", "maxTaskMs"):
        require(count(cfg[key], key) > 0, f"{key} must be positive")
    models = cfg["models"]
    require(isinstance(models, dict) and models, "pin at least one metering role")
    for role, model in models.items():
        ident(role, "metering role")
        fields(model, PROFILE, "model profile")
        for key in PROFILE:
            pinned(model[key], key)
    cap = cfg["maxCost"]
    fields(cap, ("amount", "currency"), "cost budget")
    return dict(cfg, maxCost=dict(amount=amount(decimal(cap["amount"])), currency=currency(cap["currency"])))


def registration(controls, registered_at):
    fields(controls, ("schema", "dataset", "taskIds", "arms"), "controls")
    require(controls["schema"] == "python-pi-controls/2" and controls["dataset"] in ("synthetic", "recorded"),
            "invalid controls schema or dataset")
    timestamp(registered_at)
    available, tasks = frozen(), controls["taskIds"]
    require(isinstance(tasks, list) and tasks and all(isinstance(q, str) and q in available for q in tasks)
            and len(set(tasks)) == len(tasks), "taskIds must be distinct frozen tasks")
    fields(controls["arms"], ARMS, "controls arms")
    arms = {arm: normalize_arm(controls["arms"][arm]) for arm in ARMS}
    for key in COMMON:
        require(arms["python"][key] == arms["pi"][key], f"controls differ: {key}")
    # Reuse the frozen shuffle only. The v1 arm names never leave this order construction.
    order = [dict(columns(s), arm=ARMS[V1_ARMS.index(s[1])]) for s in schedule(tasks)]
    body = dict(schema="python-pi-registration/2", freeze=FREEZE_HASH, registeredAt=registered_at,
                controls=dict(controls, taskIds=sorted(tasks), arms=arms), order=order)
    return dict(body, registrationId=digest(encoded(body)))


def observe(row, reg, receipts, roots, sessions, attempt_ids, tariff):
    arm = row["arm"]
    cfg = reg["controls"]["arms"][arm]
    require(row["terminal"] in TERMINALS, "invalid task terminal")
    require(row.get("observedBackend") in (*ARMS, "mixed", None), "invalid observed backend")
    require(all(type(row[k]) is bool for k in ("controlsApplied", "allAttemptsCaptured")),
            "trial attestations must be boolean")
    ids, sid = row["runIds"], row.get("sessionId")
    require(isinstance(ids, list), "runIds must be a list (empty if no root was observed)")
    if sid is not None:
        ident(sid, "driver session ID")
        require((arm, sid) not in sessions, "driver session reused across trials")
        sessions.add((arm, sid))

    runs = []
    for run_id in ids:
        ident(run_id, "driver run ID")
        require((arm, run_id) not in roots, "root run mapped more than once")
        roots.add((arm, run_id))
        run = harvest(receipts, arm, run_id, attempt_ids)
        require(sid is None or run["sessionId"] is None or sid == run["sessionId"],
                "driver and metering session IDs disagree")
        runs.append(run)

    blockers = set()
    if row.get("observedBackend") != arm:
        blockers.add("backend_unconfirmed_or_different")
    if not row["controlsApplied"]:
        blockers.add("registered_controls_not_attested")
    if sid is None or any(not r["receiptMissing"] and r["sessionId"] is None for r in runs):
        blockers.add("unknown_session_attribution")
    if row["terminal"] == "unknown":
        blockers.add("unknown_task_terminal")
    registered_at = timestamp(reg["registeredAt"])
    start, end = row.get("taskStartedAt"), row.get("taskFinishedAt")
    if start is None:
        blockers.add("unknown_task_start")
    elif timestamp(start) < registered_at:
        blockers.add("task_predates_registration")
    if end is None:
        blockers.add("unknown_task_finish")
    else:
        timestamp(end)
    wall = task_wall(row if start is not None and end is not None else {"wallMs": row.get("wallMs")})
    if wall is None:
        blockers.add("unknown_wall_time")
    elif wall > cfg["maxTaskMs"]:
        blockers.add("wall_time_budget_exceeded")

    metered = metered_trial(dict(row, runs=runs, wallMs=wall), None, tariff)
    attempts = metered["attempts"]
    sent = [a for a in attempts if a["status"] != "not_sent"]
    cost_issues = set(metered["costUnknownReasons"])
    if not runs:
        cost_issues.add("no_root_run")
    if any(a["status"] == "unknown" for a in attempts):
        cost_issues.add("attempt_outcome_unknown")
    cost = metered["cost"] if not cost_issues else None
    blockers.update(cost_issues)
    if len(attempts) > cfg["maxModelCalls"]:
        blockers.add("model_call_budget_exceeded")
    if cost is not None and (cost["currency"] != cfg["maxCost"]["currency"] or
                             decimal(cost["amount"]) > decimal(cfg["maxCost"]["amount"])):
        blockers.add("cost_budget_exceeded_or_currency_differs")
    if not sent:
        blockers.add("no_observed_model_send")
    for a in sent:
        model = cfg["models"].get(a["role"], {})
        if a["effortStatus"] != "applied" or any(not declared(a[k]) or a[k] != model.get(k) for k in PROFILE):
            blockers.add("model_or_effective_effort_unconfirmed_or_different")
        if a["usageStatus"] != "reported":
            blockers.add("unknown_attempt_usage")
        if a["startedAt"] is not None and timestamp(a["startedAt"]) < registered_at:
            blockers.add("attempt_predates_registration")
    return dict(row, runs=runs, wallMs=wall, cost=cost, costUnknownReasons=sorted(cost_issues),
                blockers=sorted(blockers))


def preflight(reg, observations, receipts, tariff=None):
    expected = registration(reg["controls"], reg["registeredAt"])
    require(encoded(reg) == encoded(expected), "registration changed or is not canonical")
    fields(observations, ("schema", "dataset", "registrationId", "records"), "observations")
    dataset = reg["controls"]["dataset"]
    require(observations["schema"] == "python-pi-observations/2" and observations["dataset"] == dataset
            and observations["registrationId"] == reg["registrationId"] and isinstance(observations["records"], list),
            "observations must match the registration and dataset")
    tariff = rates(tariff)
    planned = list(map(slot, reg["order"]))
    by_slot, roots, sessions, attempt_ids = {}, set(), set(), set()
    for row in observations["records"]:
        fields(row, ("taskId", "arm", "trial", "terminal", "runIds", "controlsApplied", "allAttemptsCaptured"),
               "trial", ("sessionId", "observedBackend", "taskStartedAt", "taskFinishedAt", "wallMs"))
        s = slot(row)
        require(isinstance(s[0], str) and s[1] in ARMS and type(s[2]) is int and s in planned and s not in by_slot,
                "unknown or duplicate registered slot")
        by_slot[s] = observe(row, reg, receipts, roots, sessions, attempt_ids, tariff)

    pairs = []
    for q in reg["controls"]["taskIds"]:
        for n in TRIALS:
            sides = {arm: by_slot.get((q, arm, n)) for arm in ARMS}
            issues = [f"{arm}:{b}" for arm, row in sides.items()
                      for b in (row["blockers"] if row is not None else ["missing_trial"])]
            pairs.append(dict(taskId=q, trial=n, arms=sides, blockers=issues))
    passed = sum(not p["blockers"] for p in pairs)
    blockers = []
    if dataset != "recorded":
        blockers.append("synthetic_fixture_not_product_evidence")
    if list(by_slot) != [s for s in planned if s in by_slot]:
        blockers.append("driver_order_not_registered_schedule")
    if passed != len(pairs):
        blockers.append("incomplete_or_blocked_pairs")
    counts = dict(expectedPairs=len(pairs), observedPairs=sum(all(p["arms"].values()) for p in pairs),
                  pairsPassingChecks=passed, arms={})
    for arm in ARMS:
        observed = Counter(row["terminal"] for row in by_slot.values() if row["arm"] == arm)
        counts["arms"][arm] = dict(expectedTrials=len(pairs), observedTrials=sum(observed.values()),
                                  deliveredTrials=observed["delivered"],
                                  nonDeliveredTerminalTrials=sum(observed[t] for t in TERMINALS[1:-1]),
                                  unknownTerminalTrials=observed["unknown"])
    return dict(schema="python-pi-preflight/2", dataset=dataset, registrationId=reg["registrationId"],
                preflightPassed=not blockers, blockers=blockers, counts=counts, pairs=pairs)


def save_new(path, obj):
    require(not Path(path).is_symlink(), "output path must not be a symlink")
    save(path, obj)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    register = sub.add_parser("register", help="validate and seal controls before isolated collection")
    register.add_argument("controls")
    register.add_argument("out")
    check = sub.add_parser("check", help="join locally saved metering receipts and write a private audit")
    for arg in ("registration", "observations", "receipts", "out"):
        check.add_argument(arg)
    check.add_argument("--rates", help="optional audited paired-rates/1 file")
    opt = parser.parse_args(argv)
    if opt.command == "register":
        reg = registration(load(opt.controls), datetime.now(timezone.utc).isoformat())
        save_new(opt.out, reg)
        print("registered pairs:", len(reg["order"]) // len(ARMS), "| dataset:", reg["controls"]["dataset"])
        return 0
    report = preflight(load(opt.registration), load(opt.observations), opt.receipts, load(opt.rates) if opt.rates else None)
    save_new(opt.out, report)
    counts = report["counts"]
    print("pairs passing checks:", counts["pairsPassingChecks"], "/", counts["expectedPairs"],
          "| preflight:", "passed" if report["preflightPassed"] else "blocked", "| dataset:", report["dataset"])
    return 0 if report["preflightPassed"] else 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError) as error:
        sys.exit(f"python-pi-preflight: {error}")
