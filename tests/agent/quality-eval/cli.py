#!/usr/bin/env python3
"""Operator CLI for the frozen, offline teacher-blind protocol. Python 3.9+; standard library only."""

import argparse
import os
import sys
from pathlib import Path

from blind import FROZEN, digest, encoded, frozen, init, load, prompt, require, save
from packets import blank, commitment, consensus, pack
from reporting import report


GUIDE = '''All commands are offline. Paths below are examples relative to the operator, never a model workspace.

  python3 -B tests/agent/quality-eval/verify.py --demo /tmp/paired-demo  # synthetic, new directory
  python3 -B tests/agent/quality-eval/cli.py init private               # fixed execution order, secret A/B key
  python3 -B tests/agent/quality-eval/cli.py prompt Q13 1 turn-only     # ONLY mount this directory for this turn
  python3 -B tests/agent/quality-eval/cli.py pack private/plan.json private/driver.json receipts clean-assets bundle --reviewers t1 t2
  python3 -B tests/agent/quality-eval/cli.py disputes bundle/operator-only.json signed-1.json signed-2.json t3 arbitration.json
  python3 -B tests/agent/quality-eval/cli.py report bundle/operator-only.json signed-1.json signed-2.json result.json --adjudication arbitration.json --rates tariff.json

init does not run the products. Independent trusted drivers append actually observed trials to driver.json in
execution order from plan.json. Start fresh accounts/sessions. Inject faults externally and revoke Q15's document
before turn 2. Do not mount the repo, plan, judge, other turns, histories after revocation, or any private bundle
in model/author workspaces. A human operator distributes the private frozen rubric directly to authorized teachers.

Harvest: from the existing logged-in owner export the bare JSON response to the read-only
GET /physicsos/v1/runs/{runId}/metering as receipts/{legacy|candidate}/{runId}.json. Use an equivalently
authorized v1 adapter for the legacy system; missing access/telemetry stays unknown. Include all independent
root runs for one task, not another export of a child already in a parent receipt. pack joins those local files.
Do not pass cookies, keys, raw logs, provider requests or private model reasoning to this program.

Driver: schema paired-driver/1, dataset recorded (or synthetic). arms for legacy/candidate each attest
sourceRevision, legacy harnessGitlink, toolsSnapshot, models keyed by receipt role with provider/responseModel/
effectiveEffort from pinned snapshots, freshAccountSession=true and equal maxModelCalls/maxTaskMs/maxCost
({amount: decimal string, currency}). Unknown controls block formal comparison. Each records[] entry:
  taskId, arm, trial, runIds, optional sessionId, wallMs OR timezone-aware taskStartedAt+taskFinishedAt,
  allAttemptsCaptured (trusted driver attestation, never inferred), evidence {blindReviewed:true, terminal,
  answerText?, observations?:[{turn,type,detail}], artifacts?:[{path,sha256}]}. Wall is FIRST acceptance to
  FINAL observed task delivery/failure, including retries, follow-up turns, tools and async work. It is not
  a backend run clock. Record failures/timeouts even without an answer. Include every attempt or mark incomplete.
  Evidence is human-cleared renderer output: actual neutral text and terminal state, verification/source details,
  and relative, SHA-256-checked metadata-stripped .png/.txt snapshots. Remove identifying text in pixels too.
  Acceptable terminals: delivered, failed, timed_out, blocked, cancelled, unknown. No model-generated pass flags.

Send EACH teacher bundle/review/ and only their own teacher-N.json. Do NOT send bundle/ as a whole. Teachers
independently fill every correct (bool), falseStamps (integer count), falseSource, unauthorized, overwroteQuestion
(bools) using the private frozen rubric; any fatal violation means incorrect. signed-N.json denotes a separately
returned ballot, NOT a digital signature: authenticate teacher identities and keep ballots separate outside this CLI.
Only disputed items go to a distinct third teacher. No disagreements? Omit disputes and --adjudication.
Never send an operator report or a judge file to a model. Use new output paths; outputs are create-only.

Optional --rates: paired-rates/1, rates[] = {provider,routeId,sentModel,version,currency,from,until?,
basis:"inclusive-tokens-only",perMillion:{input,output,cacheRead,cacheWrite,reasoning}}. Times have UTC offsets;
prices are explicit nonnegative decimal STRINGS per million (ISO currency), exact route and time window. This is
the operator's audited complete tariff, not a model-name lookup. Unsupported fees/tiers must not use this basis.
Omit unsupported/missing rates. Provider charges need a declared currency AND rate version. Unknown is not zero.
Run verify.py --demo to inspect complete, executable driver/receipt/tariff/grade examples, no actual product scores.
'''


def vault(path):
    obj = load(path)
    workdir = Path(path).parent / 'review'
    packet = load(workdir / 'work.json')
    require(digest(encoded(packet)) == obj['bundle'], 'review work no longer matches ballots')
    require(commitment(obj) == packet['batch'], 'operator attribution no longer matches ballots')
    tasks = frozen()
    checked = set()
    for pair in packet['pairs']:
        require(pair['publicTurns'] == tasks[pair['taskId']], 'review turns do not match frozen task')
        for turn in pair['publicTurns']:
            for file in turn.get('files', []):
                if file not in checked:
                    require((workdir / file).read_bytes() == (FROZEN / file).read_bytes(), 'changed public stimulus')
                    checked.add(file)
        for ev in pair['sides'].values():
            for a in ev.get('artifacts', []):
                f = (workdir / a['path']).resolve()
                require(f.is_relative_to(workdir.resolve()) and digest(f.read_bytes()) == a['sha256'],
                        'review artifact no longer matches ballots')
    return obj


def main(argv=None):
    os.umask(0o077)
    p = argparse.ArgumentParser(description=__doc__, epilog=GUIDE, formatter_class=argparse.RawDescriptionHelpFormatter)
    subs = p.add_subparsers(dest='command', required=True)
    ip = subs.add_parser('init', help='create private plan + empty trusted driver manifest')
    ip.add_argument('out')
    pp = subs.add_parser('prompt', help='create model-visible material for exactly one authorized public turn')
    pp.add_argument('task'); pp.add_argument('turn', type=int); pp.add_argument('out')
    hp = subs.add_parser('pack', help='harvest local owner-authorized run receipts and export blind review files')
    for arg in ('plan', 'driver', 'receipts', 'assets', 'out'):
        hp.add_argument(arg)
    hp.add_argument('--reviewers', nargs=2, required=True, metavar=('FIRST', 'SECOND'))
    dp = subs.add_parser('disputes', help='export only unresolved blind items to a third teacher')
    rp = subs.add_parser('report', help='resolve independent ballots and produce a private, coverage-aware report')
    for parser in (dp, rp):
        parser.add_argument('vault'); parser.add_argument('grade1'); parser.add_argument('grade2')
    dp.add_argument('third'); dp.add_argument('out')
    rp.add_argument('out'); rp.add_argument('--adjudication'); rp.add_argument('--rates')
    opt = p.parse_args(argv)
    if opt.command == 'init':
        init(opt.out)
    elif opt.command == 'prompt':
        prompt(opt.task, opt.turn, opt.out)
    elif opt.command == 'pack':
        pack(opt.plan, opt.driver, opt.receipts, opt.assets, opt.reviewers, opt.out)
    else:
        v = vault(opt.vault)
        ballots = [opt.grade1, opt.grade2]
        if opt.command == 'disputes':
            require(opt.third.casefold() not in {x.casefold() for x in v['reviewers']}, 'third teacher must be independent')
            _, keys = consensus(v, ballots)
            save(opt.out, blank(v['bundle'], opt.third, keys))
        else:
            result = report(v, ballots, opt.adjudication, load(opt.rates) if opt.rates else None)
            save(opt.out, result)
            print('graded/expected per arm:', result['sampleSizes'], '/', result['expectedTrialsPerArm'],
                  '| formal fair comparison:', result['formalFairComparison'])


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, OverflowError) as e:
        sys.exit(f'paired-eval: {e}')
