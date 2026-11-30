# Python vs Pi: private v2 preflight

This is offline M5 preparation, not a product comparison, a model runner, or permission to run or deploy anything. It reads only local files. Do not supply production data, secrets, cookies, model prompts or raw logs. Keep the operator directory outside the checkout and away from model, author and reviewer workspaces.

The [frozen v1 protocol](../blind-v1/protocol.md) and its old Harness-vs-candidate primary comparison are unchanged. This tool reuses the frozen public task IDs, seed/shuffle and three trials per task per arm, but does not emit `paired-driver/1` or use the v1 `legacy`/`candidate` labels for Python/Pi. The existing `pack` requires a root run for every row (including failures), and its formal report requires the frozen Harness gitlink. Do not invent run IDs, put Python in the Harness arm, or pass v2 output to `pack`.

## 1. Register the cohort before collection

Use Python 3.9+ and a private directory you already created. Both subcommands require a new output file, create it with mode `0600`, and refuse to write into `blind-v1`.

```sh
python3 -B tests/agent/quality-eval/pi_preflight.py register "$PRIVATE/controls.json" "$PRIVATE/registration.json"
```

Example `controls.json` for a **synthetic** dry run:

```json
{
  "schema": "python-pi-controls/2",
  "dataset": "synthetic",
  "taskIds": ["Q05"],
  "arms": {
    "python": {
      "sourceRevision": "fixture-python",
      "toolsSnapshot": "fixture-tools-v1",
      "verificationSnapshot": "fixture-verifier-v1",
      "freshAccountSession": true,
      "models": {"main": {"provider": "fixture-vendor", "sentModel": "fixture-snapshot", "responseModel": "fixture-snapshot", "effectiveEffort": "high"}},
      "maxModelCalls": 5,
      "maxTaskMs": 3000,
      "maxCost": {"amount": "1.00", "currency": "USD"}
    },
    "pi": {
      "sourceRevision": "fixture-pi",
      "toolsSnapshot": "fixture-tools-v1",
      "verificationSnapshot": "fixture-verifier-v1",
      "freshAccountSession": true,
      "models": {"main": {"provider": "fixture-vendor", "sentModel": "fixture-snapshot", "responseModel": "fixture-snapshot", "effectiveEffort": "high"}},
      "maxModelCalls": 5,
      "maxTaskMs": 3000,
      "maxCost": {"amount": "1.00", "currency": "USD"}
    }
  }
}
```

Use identifiable immutable source, tool and verification revisions. Register a common model profile per metering `role` for every permitted model call, including background calls and retries. Pin the actual provider snapshot in `responseModel`, the pinned selector sent to the provider in `sentModel`, and the effective (not requested) effort. Equal aliases, unpublished defaults and unknown effort do not establish a match. The operator must confirm the pins externally; the tool only compares declared and observed fields. `maxModelCalls` conservatively limits metered attempts including retries and `not_sent` reservations; `maxTaskMs` limits end-to-end task wall time; `maxCost` is a decimal string and currency. The offline check does not enforce live limits.

`taskIds` is the preselected scope, not a filter applied after seeing outcomes. Use identical stimuli and permissions and fresh isolated accounts/sessions on both sides. Register a separate cohort if controls change; do not rewrite a preregistration. The private registration records `registeredAt`, `order`, and a content-bound `registrationId`. Archive it before executing any trials; its hash and local timestamp are not a signature or proof of isolation. Use `recorded` only for actually observed, separately authorized isolation runs; mock responses and deterministic stand-ins are always `synthetic`.

## 2. Link trials to already exported receipts

Prepare `observations.json` with `schema: "python-pi-observations/2"`, the same `dataset` and `registrationId`, and a `records` array in the registered order. Missing slots remain visible; do not reorder the observations or fill missing trials with invented data. Each row has:

- `taskId`, `arm` (`python` or `pi`) and `trial` (1, 2, or 3) from `order`.
- `observedBackend` (`python`, `pi`, `mixed`, or `null`) as independently observed across the trial, not inferred from the planned side or the shared Python gateway. `controlsApplied` is the trusted driver attestation of the registered executable/settings, tool and verifier versions, permissions, fresh isolation and limits; the GET receipt cannot attest those. Both `controlsApplied` and `allAttemptsCaptured` are required booleans. Set the latter true only if all attempts, retries, follow-ups and async work were accounted for.
- `sessionId` when known and `runIds`: the observed independent root IDs, including any additional accepted roots for the same task. A failed trial without a known root uses `[]`, never a fabricated ID. Do not separately list a child already accounted for in a root receipt.
- `terminal`: `delivered`, `failed`, `timed_out`, `blocked`, `cancelled` or `unknown`. Keep failed and timed-out rows. `taskStartedAt` and `taskFinishedAt` have UTC offsets; record first acceptance through final observed delivery/failure, not the service clock of a single run. Missing times block preflight. Optional `wallMs` must agree with the measured whole milliseconds when timestamps are present.

In a separately authorized collection, the owning isolated test account may export the bare JSON from `GET /physicsos/v1/runs/{runId}/metering` to `receipts/<python|pi>/<runId>.json`. The preflight never performs that request or accepts credentials. It uses the existing receipt parser to check the root, linked attempts and duplicate attempt IDs, and checks the receipt session against the driver. Missing exports, empty ledgers and attempts without sufficient telemetry block the pair; malformed or misattributed receipts fail the command. Metering must substantiate the pinned model and an `applied` effective effort on every sent attempt. Roles that do not report effective effort (for example an uninstrumented author route) remain blocked, even if configured the same way.

```sh
python3 -B tests/agent/quality-eval/pi_preflight.py check \
  "$PRIVATE/registration.json" "$PRIVATE/observations.json" "$PRIVATE/receipts" "$PRIVATE/preflight.json"
```

Optionally pass `--rates "$PRIVATE/rates.json"` with an audited, complete `paired-rates/1` tariff as defined by `cli.py --help`. This reuses the v1 receipt pricing and trial aggregation: a versioned provider charge or applicable versioned tariff can price an observed failed attempt, but absent/partial/pending/unknown telemetry is not a zero charge. Unavailable totals are `null` with reasons; there is no conversion between currencies.

## 3. Interpret the private result

`check` returns `0` only for a recorded cohort that passes all preflight checks. `2` with a newly written report means the cohort is blocked, including any synthetic cohort. Input and write errors return `1`; existing outputs are never overwritten. Check the per-pair and batch `blockers`; do not treat the absence of a malformed-input error as a pass.

`observedPairs` counts pairs with both rows, even when a trial failed. `pairsPassingChecks` counts pairs with no trial-level blockers, even in a synthetic sample; batch blockers (including order, incomplete scope and synthetic provenance) determine `preflightPassed`. Per-arm `deliveredTrials`, `nonDeliveredTerminalTrials` and `unknownTerminalTrials` are observed terminal counts, not correctness. Missing rows are the difference between `expectedTrials` and `observedTrials`. A known failed outcome can pass the structural checks if the controls and telemetry are complete. It is still not a delivered task.

A preflight pass is not teaching quality, approval, or a release gate. Real collection requires separate authorization, a preregistered metric and non-regression plan, and two independent teachers with adjudication before unblinding. The operator-only JSON includes session/run IDs and model/charge metadata; it is never a review packet.

## Offline checks

```sh
python3 -B tests/agent/quality-eval/test_pi_preflight.py
python3 -B tests/agent/quality-eval/verify.py
```
