#!/usr/bin/env python3
"""Offline synthetic tests; no product runs or scores."""

import copy
import io
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import timedelta
from pathlib import Path

from blind import load, save, timestamp
from pi_preflight import main, preflight, registration
from verify import TARIFF, attempt


REG_TIME = "2026-11-01T11:59:59Z"


def controls():
    common = dict(toolsSnapshot="fixture-tools", verificationSnapshot="fixture-verifier", freshAccountSession=True,
                  maxModelCalls=5, maxTaskMs=3000, maxCost=dict(amount="1.00", currency="USD"),
                  models={"main": dict(provider="fixture-vendor", sentModel="fixture-snapshot",
                                       responseModel="fixture-snapshot", effectiveEffort="high")})
    return dict(schema="python-pi-controls/2", dataset="synthetic", taskIds=["Q05"],
                arms={arm: dict(copy.deepcopy(common), sourceRevision=f"fixture-{arm}") for arm in ("python", "pi")})


def call(run_id, index=0, **kwargs):
    return dict(dict(attempt(run_id, index), role="main", effortStatus="applied"), **kwargs)


class TestPiPreflight(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.receipts = self.root / "receipts"
        self.reg = registration(controls(), REG_TIME)

    def rows(self, reg=None):
        reg = self.reg if reg is None else reg
        start = timestamp(reg["registeredAt"]) + timedelta(seconds=1)
        end = start + timedelta(seconds=2)
        for s in reg["order"]:
            stem = f"fixture-{s['arm']}-{s['trial']}"
            yield dict(s, runIds=[stem + "-root"], sessionId=stem + "-session", terminal="delivered",
                       observedBackend=s["arm"], controlsApplied=True, allAttemptsCaptured=True,
                       taskStartedAt=start.isoformat(), taskFinishedAt=end.isoformat())

    def observations(self, rows, reg=None):
        reg = self.reg if reg is None else reg
        return dict(schema="python-pi-observations/2", dataset="synthetic", registrationId=reg["registrationId"],
                    records=list(rows))

    def receipt(self, row, calls=None, run_id=None, **metadata):
        rid = run_id or row["runIds"][0]
        parent = self.receipts / row["arm"]
        parent.mkdir(parents=True, exist_ok=True)
        obj = dict(schemaVersion=1, runId=rid, sessionId=row["sessionId"], taskWallMs=17,
                   attempts=[call(rid)] if calls is None else calls, privateFixtureField="not exported")
        save(parent / (rid + ".json"), dict(obj, **metadata))

    def check(self, rows, reg=None, tariff=TARIFF):
        reg = self.reg if reg is None else reg
        return preflight(reg, self.observations(rows, reg), self.receipts, tariff)

    def test_preregistration_rejects_unequal_or_unknown_controls(self):
        for name, value in [("toolsSnapshot", "other-tools"), ("verificationSnapshot", "other-verifier"),
                            ("maxModelCalls", 6), ("maxTaskMs", 3001),
                            ("maxCost", dict(amount="1", currency="EUR"))]:
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, f"controls differ: {name}"):
                c = controls()
                c["arms"]["pi"][name] = value
                registration(c, REG_TIME)
        for name, value in [("effectiveEffort", "low"), ("sentModel", "floating-alias"),
                            ("responseModel", "different-snapshot"), ("provider", "different-vendor")]:
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "controls differ: models"):
                c = controls()
                c["arms"]["pi"]["models"]["main"][name] = value
                registration(c, REG_TIME)
        c = controls()
        c["arms"]["pi"]["models"]["main"]["effectiveEffort"] = "unknown"
        with self.assertRaisesRegex(ValueError, "must be pinned"):
            registration(c, REG_TIME)
        c = controls()
        c["arms"]["pi"]["maxCost"]["amount"] = "1.0"
        self.assertEqual(registration(c, REG_TIME), self.reg)

    def test_all_synthetic_pairs_link_roots_and_charge_failed_attempts(self):
        rows = list(self.rows())
        for row in rows:
            if (row["arm"], row["trial"]) == ("python", 1):
                row["terminal"] = "failed"
                rid = row["runIds"][0]
                row["runIds"].append(rid + "-turn-2")
                self.receipt(row, [call(rid, status="failed"), call(rid, 1, runId=rid + "-child", parentRunId=rid)])
                self.receipt(row, run_id=row["runIds"][1])
            else:
                self.receipt(row)
        result = self.check(rows)
        self.assertEqual(result["blockers"], ["synthetic_fixture_not_product_evidence"])
        self.assertFalse(result["preflightPassed"])
        self.assertEqual(result["counts"]["pairsPassingChecks"], 3)
        self.assertEqual(result["counts"]["observedPairs"], 3)
        arm = result["counts"]["arms"]["python"]
        self.assertEqual((arm["observedTrials"], arm["deliveredTrials"], arm["nonDeliveredTerminalTrials"]), (3, 2, 1))
        failed = result["pairs"][0]["arms"]["python"]
        self.assertEqual(failed["wallMs"], 2000)
        self.assertEqual(failed["cost"], dict(amount="0.00078", currency="USD"))
        self.assertEqual([r["runId"] for r in failed["runs"]], failed["runIds"])
        self.assertNotIn("privateFixtureField", failed["runs"][0])

    def test_missing_receipts_and_pre_run_failure_stay_unknown(self):
        rows = [r for r in self.rows() if r["trial"] == 1]
        pi = next(r for r in rows if r["arm"] == "pi")
        pi.update(terminal="failed", runIds=[], allAttemptsCaptured=False)
        result = self.check(rows)
        pair = result["pairs"][0]
        self.assertEqual(result["counts"]["observedPairs"], 1)
        self.assertEqual(result["counts"]["pairsPassingChecks"], 0)
        self.assertIn("python:missing_authorized_receipt", pair["blockers"])
        self.assertIn("pi:no_root_run", pair["blockers"])
        self.assertTrue(pair["arms"]["python"]["runs"][0]["receiptMissing"])
        self.assertTrue(all(side["cost"] is None for side in pair["arms"].values()))
        self.assertEqual(result["counts"]["arms"]["pi"]["nonDeliveredTerminalTrials"], 1)
        self.assertIn("pi:missing_trial", result["pairs"][1]["blockers"])

    def test_failed_attempt_without_usage_has_no_invented_charge(self):
        row = next(self.rows())
        row["terminal"] = "timed_out"
        del row["taskFinishedAt"]
        self.receipt(row, [call(row["runIds"][0], status="failed", usage=None)])
        pair = next(p for p in self.check([row])["pairs"] if p["trial"] == row["trial"])
        record = pair["arms"][row["arm"]]
        self.assertIsNone(record["cost"])
        self.assertIsNone(record["wallMs"])
        self.assertIn("unknown_usage", record["costUnknownReasons"])
        self.assertIn("unknown_attempt_usage", record["blockers"])
        self.assertIn("unknown_task_finish", record["blockers"])

    def test_unresolved_attempt_blocks_despite_reported_charge(self):
        for row, status, reason in zip(self.rows(), ("pending", "unknown"),
                                       ("attempt_pending", "attempt_outcome_unknown")):
            with self.subTest(status=status):
                row["terminal"] = "cancelled"
                self.receipt(row, [call(row["runIds"][0], status=status, cost=dict(
                    amount="0.003", currency="USD", source="provider", rateVersion="fixture-charge"))])
                pair = next(p for p in self.check([row])["pairs"] if p["trial"] == row["trial"])
                record = pair["arms"][row["arm"]]
                self.assertIsNone(record["cost"])
                self.assertIn(reason, record["costUnknownReasons"])
                self.assertIn(reason, record["blockers"])

    def test_observed_backend_model_and_effort_drift_block_a_pair(self):
        rows = [r for r in self.rows() if r["trial"] == 1]
        for row in rows:
            if row["arm"] == "python":
                self.receipt(row, [call(row["runIds"][0], responseModel="fixture-drift")])
            else:
                row.update(observedBackend="python", controlsApplied=False)
                self.receipt(row, [call(row["runIds"][0], effortStatus="unsupported")])
        pair = self.check(rows)["pairs"][0]
        for arm in ("python", "pi"):
            self.assertIn(f"{arm}:model_or_effective_effort_unconfirmed_or_different", pair["blockers"])
        self.assertIn("pi:backend_unconfirmed_or_different", pair["blockers"])
        self.assertIn("pi:registered_controls_not_attested", pair["blockers"])

    def test_bad_receipt_session_or_attempt_link_is_rejected(self):
        row1, row2, *_ = self.rows()
        self.receipt(row1, sessionId="different-session")
        with self.assertRaisesRegex(ValueError, "session IDs disagree"):
            self.check([row1])
        self.receipt(row2, [call("unrelated-run")])
        with self.assertRaisesRegex(ValueError, "attempt not linked"):
            self.check([row2])

    def test_duplicate_root_session_and_cross_arm_attempt_are_rejected(self):
        rows = list(self.rows())
        row = rows[0]
        rid = row["runIds"][0]
        with self.assertRaisesRegex(ValueError, "root run mapped more than once"):
            self.check([dict(row, runIds=[rid, rid])])
        same_arm = next(r for r in rows[1:] if r["arm"] == row["arm"])
        with self.assertRaisesRegex(ValueError, "driver session reused"):
            self.check([row, dict(same_arm, sessionId=row["sessionId"])])
        other_arm = next(r for r in rows if r["arm"] != row["arm"])
        duplicate = call(rid)
        self.receipt(row, [duplicate])
        self.receipt(other_arm, [dict(duplicate, runId=other_arm["runIds"][0])])
        with self.assertRaisesRegex(ValueError, "duplicate attemptId"):
            self.check([row, other_arm])

    def test_observed_attempt_wall_and_cost_overruns_block(self):
        c = controls()
        for cfg in c["arms"].values():
            cfg.update(maxModelCalls=1, maxTaskMs=1999, maxCost=dict(amount="0.0001", currency="USD"))
        reg = registration(c, REG_TIME)
        row = next(self.rows(reg))
        rid = row["runIds"][0]
        self.receipt(row, [call(rid), call(rid, 1)])
        pair = next(p for p in self.check([row], reg)["pairs"] if p["trial"] == row["trial"])
        self.assertEqual(set(pair["arms"][row["arm"]]["blockers"]), {
            "model_call_budget_exceeded", "wall_time_budget_exceeded", "cost_budget_exceeded_or_currency_differs"})

    def test_registration_dataset_order_and_time_are_bound(self):
        rows = list(self.rows())
        observations = self.observations(rows)
        wrong = dict(observations, dataset="recorded")
        with self.assertRaisesRegex(ValueError, "match the registration and dataset"):
            preflight(self.reg, wrong, self.receipts)
        with self.assertRaisesRegex(ValueError, "registration changed"):
            preflight(dict(self.reg, order=list(reversed(self.reg["order"]))), observations, self.receipts)
        self.assertIn("driver_order_not_registered_schedule", self.check(reversed(rows))["blockers"])
        row = dict(rows[0], taskStartedAt="2026-11-01T11:58:00Z", taskFinishedAt="2026-11-01T11:58:01Z")
        self.receipt(row, [call(row["runIds"][0], startedAt="2026-11-01T11:58:00Z")])
        pair = next(p for p in self.check([row])["pairs"] if p["trial"] == row["trial"])
        self.assertIn(f"{row['arm']}:task_predates_registration", pair["blockers"])
        self.assertIn(f"{row['arm']}:attempt_predates_registration", pair["blockers"])

    def test_cli_outputs_are_create_only_and_private(self):
        source, registered, observed, result = [self.root / name for name in ("controls", "reg", "obs", "result")]
        save(source, controls())
        argv = ["register", str(source), str(registered)]
        dangling = self.root / "dangling"
        dangling.symlink_to(self.root / "absent")
        with self.assertRaisesRegex(ValueError, "must not be a symlink"):
            main([*argv[:-1], str(dangling)])
        with redirect_stdout(io.StringIO()):
            self.assertEqual(main(argv), 0)
            with self.assertRaises(FileExistsError):
                main(argv)
            reg = load(registered)
            save(observed, self.observations([], reg))
            args = ["check", *map(str, (registered, observed, self.receipts, result))]
            self.assertEqual(main(args), 2)
            with self.assertRaises(FileExistsError):
                main(args)
        self.assertEqual(registered.stat().st_mode & 0o777, 0o600)
        self.assertEqual(result.stat().st_mode & 0o777, 0o600)
        self.assertEqual(load(result)["counts"]["pairsPassingChecks"], 0)


if __name__ == "__main__":
    def offline(event, _args):
        if event.startswith("socket.") or event in ("subprocess.Popen", "os.system"):
            raise AssertionError("offline preflight tests forbid network and external processes: " + event)

    sys.addaudithook(offline)
    unittest.main(verbosity=2)
