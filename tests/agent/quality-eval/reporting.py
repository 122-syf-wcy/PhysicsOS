"""Descriptive observed cohorts and the separate, fail-closed frozen comparison."""

from collections import Counter, defaultdict
from decimal import Decimal, localcontext

from blind import ARMS, LEGACY, SEED, columns, frozen, require, slot
from metering import amount, currency, decimal, declared, quote, rates
from packets import judge


def fraction(n, d):
    return {'numerator': n, 'denominator': d, 'rate': n / d if d else None}


def ratio_money(n, d):
    with localcontext() as ctx:
        ctx.prec = 18
        return amount(n / d)


def money(n, code):
    return {'amount': amount(n), 'currency': code}


def total(values):
    return sum(values) if values and None not in values else None


def trial(row, grade, tariff):
    rs = row['runs']
    audit, currencies, sums = [], set(), defaultdict(Decimal)
    reasons = set()
    if not row['allAttemptsCaptured']:
        reasons.add('driver_did_not_attest_attempt_coverage')
    if any(r['receiptMissing'] for r in rs):
        reasons.add('missing_authorized_receipt')
    if any(not r['attempts'] for r in rs):
        reasons.add('empty_attempt_ledger')
    ledger_complete = not reasons
    for r in rs:
        for a in r['attempts']:
            cost, reason = quote(a, tariff)
            if reason:
                reasons.add(reason)
            if a['status'] == 'pending':
                reasons.add('attempt_pending')
                ledger_complete = False
            if (a['cost'] or {}).get('currency'):
                currencies.add(a['cost']['currency'])
            if cost:
                currencies.add(cost['currency'])
                sums[cost['currency']] += Decimal(cost['amount'])
            audit.append(dict(a, pricedCost=cost, costUnknownReason=reason, receiptRunId=r['runId']))
    if len(currencies) > 1:
        reasons.add('mixed_currencies')
    code = next(iter(currencies)) if len(currencies) == 1 else None
    cost = money(sums[code], code) if not reasons and code else None
    # Model time is client-measured call duration, not provider GPU time. Parallel calls may overlap.
    model_calls = [a['elapsedMs'] for a in audit if a['status'] != 'not_sent']
    return dict(**columns(slot(row)), grade=grade, terminal=row['terminal'], wallMs=row['wallMs'],
                taskStartedAt=row.get('taskStartedAt'), taskFinishedAt=row.get('taskFinishedAt'),
                runs=[{k: v for k, v in r.items() if k != 'attempts'} for r in rs],
                attempts=audit, summedAttemptMs=total([a['elapsedMs'] for a in audit]) if ledger_complete else None,
                summedModelCallMs=total(model_calls) if ledger_complete else None,
                cost=cost, currencies=sorted(currencies), knownSubtotals={c: amount(v) for c, v in sums.items()},
                costUnknownReasons=sorted(reasons))


def summarize(rows, expected_tasks):
    n = len(rows)
    yes = [r for r in rows if r['grade']['correct']]
    first = [r for r in rows if r['trial'] == 1]
    by_q = defaultdict(list)
    for r in rows:
        by_q[r['taskId']].append(r['grade']['correct'])
    threes = [v for v in by_q.values() if len(v) == 3]
    wall = total([r['wallMs'] for r in rows])
    clocks = sorted(r['wallMs'] for r in yes if r['wallMs'] is not None)
    percentiles = bool(yes) and len(clocks) == len(yes)
    currencies = {c for r in rows for c in r['currencies']}
    charges = defaultdict(Decimal)
    for r in rows:
        for c, v in r['knownSubtotals'].items():
            charges[c] += Decimal(v)
    cost = unit = None
    if n and all(r['cost'] is not None for r in rows) and len(currencies) == 1:
        code = next(iter(currencies))
        cost = money(charges[code], code)
        if yes:
            unit = {'currency': code, 'amount': ratio_money(charges[code], len(yes))}
    attempts = [a for r in rows for a in r['attempts']]
    known = sum(a['usage']['inputTokens'] is not None and a['usage']['outputTokens'] is not None for a in attempts)
    profiles = Counter((a['role'], a['provider'], a['responseModel'], a['effectiveEffort']) for a in attempts)
    reasons = Counter(reason for r in rows for reason in r['costUnknownReasons'])
    if len(currencies) > 1:
        reasons['mixed_currencies'] = max(reasons['mixed_currencies'], 1)
    return dict(scope='observed graded task-trials only; missing trials are not failures or free runs',
        coverage=dict(expectedTrials=expected_tasks * 3, gradedTrials=n, distinctTasks=len(by_q),
            firstTrials=len(first), completeTriplets=len(threes), wallMeasuredTrials=sum(r['wallMs'] is not None for r in rows),
            correctlyGradedWallSamples=len(clocks), fullyPricedTrials=sum(r['cost'] is not None for r in rows),
            missingReceipts=sum(run['receiptMissing'] for r in rows for run in r['runs']),
            attempts=len(attempts), knownInputOutputAttempts=known, unknownInputOutputAttempts=len(attempts) - known,
            attemptsByStatus=dict(Counter(a['status'] for a in attempts))),
        correctness=fraction(len(yes), n), firstPass=fraction(sum(r['grade']['correct'] for r in first), len(first)),
        allThreePass=fraction(sum(all(v) for v in threes), len(threes)),
        falseStamps=sum(r['grade']['falseStamps'] for r in rows) if n else None,
        totalAllWallMs=wall, allWallMsPerCorrect=wall / len(yes) if yes and wall is not None else None,
        correctEndToEndP50Ms=clocks[(len(clocks) * 50 - 1) // 100] if percentiles else None,
        correctEndToEndP95Ms=clocks[(len(clocks) * 95 - 1) // 100] if percentiles else None,
        summedAttemptMs=total([r['summedAttemptMs'] for r in rows]),
        summedModelCallMs=total([r['summedModelCallMs'] for r in rows]),
        totalAllAttemptCost=cost, costPerCorrect=unit, costUnknownReasons=dict(reasons),
        knownCostSubtotalsNotTotals={c: amount(v) for c, v in charges.items()},
        rateVersions=sorted({a['pricedCost']['rateVersion'] for a in attempts if a['pricedCost']}),
        actualModelGroups=[dict(role=g[0], provider=g[1], responseModel=g[2], effectiveEffort=g[3], attempts=n)
                           for g, n in profiles.items()])


def control_issues(vault, rows):
    issues = set()
    arms = vault['arms']
    if arms['legacy'].get('harnessGitlink') != LEGACY:
        issues.add('frozen_legacy_preset_not_attested')
    if not vault['orderMatched']:
        issues.add('driver_order_not_frozen_schedule')
    common = ('models', 'toolsSnapshot', 'maxModelCalls', 'maxTaskMs', 'maxCost')
    for name in common:
        if arms['legacy'].get(name) != arms['candidate'].get(name):
            issues.add('controls_differ:' + name)
    for arm in ARMS:
        cfg = arms[arm]
        for name in ('sourceRevision', 'toolsSnapshot'):
            if not declared(cfg.get(name)):
                issues.add(f'{arm}:missing_{name}')
        if cfg.get('freshAccountSession') is not True:
            issues.add(f'{arm}:fresh_account_session_not_attested')
        for name in ('maxModelCalls', 'maxTaskMs'):
            if type(cfg.get(name)) is not int or cfg[name] <= 0:
                issues.add(f'{arm}:missing_{name}')
        cap, cap_amount = cfg.get('maxCost'), None
        if not isinstance(cap, dict):
            issues.add(f'{arm}:no_currency_budget')
        else:
            currency(cap.get('currency'))
            cap_amount = decimal(cap.get('amount'))
        models = cfg.get('models')
        if not isinstance(models, dict) or not models:
            models = {}
            issues.add(f'{arm}:no_pinned_model_profiles')
        sessions = set()
        for r in (r for r in rows if r['arm'] == arm):
            ids = {s['sessionId'] for s in r['runs']}
            if len(ids) != 1 or None in ids or ids & sessions:
                issues.add(f'{arm}:missing_or_reused_session')
            sessions |= ids
            if r['terminal'] == 'unknown':
                issues.add(f'{arm}:unknown_task_terminal')
            if (type(cfg.get('maxTaskMs')) is int and r['wallMs'] is not None and r['wallMs'] > cfg['maxTaskMs'] or
                type(cfg.get('maxModelCalls')) is int and len(r['attempts']) > cfg['maxModelCalls']):
                issues.add(f'{arm}:observed_budget_overrun')
            if cap_amount is not None and r['cost'] is not None:
                if cap['currency'] != r['cost']['currency'] or Decimal(r['cost']['amount']) > cap_amount:
                    issues.add(f'{arm}:cost_budget_not_matched')
            for a in r['attempts']:
                if a['status'] == 'not_sent':
                    continue
                model = models.get(a['role'])
                if (a['effortStatus'] not in (None, 'applied') or not isinstance(model, dict) or
                    any(not declared(a[k]) or a[k] != model.get(k) for k in
                    ('provider', 'responseModel', 'effectiveEffort'))):
                    issues.add(f'{arm}:actual_model_or_effort_unconfirmed_or_different')
    return issues


def report(vault, ballots, adjudication=None, table=None):
    tasks = frozen()
    grades, disputes = judge(vault, ballots, adjudication)
    tariff = rates(table)
    rows = [trial(r, grades[r['pairId'], r['side']], tariff) for r in vault['records']]
    arms = {arm: summarize([r for r in rows if r['arm'] == arm], len(tasks)) for arm in ARMS}
    lookup = {slot(r): r['grade']['correct'] for r in rows}
    paired = Counter()
    for q in tasks:
        for n in (1, 2, 3):
            l, c = (lookup.get((q, arm, n)) for arm in ARMS)
            k = ('missingBoth' if c is None and l is None else 'candidateOnlyObserved' if l is None else
                 'legacyOnlyObserved' if c is None else 'bothCorrect' if l and c else
                 'candidateOnlyCorrect' if c else 'legacyOnlyCorrect' if l else 'bothWrong')
            paired[k] += 1
    matched = sum(paired[k] for k in ('bothCorrect', 'candidateOnlyCorrect', 'legacyOnlyCorrect', 'bothWrong'))
    issues = control_issues(vault, rows)
    if vault['dataset'] != 'recorded':
        issues.add('synthetic_fixture_not_product_evidence')
    if matched != len(tasks) * 3:
        issues.add('incomplete_frozen_pairs')
    for a, data in arms.items():
        if data['costPerCorrect'] is None:
            issues.add(a + ':cost_per_correct_unknown_or_undefined')
        if data['allWallMsPerCorrect'] is None or data['summedModelCallMs'] is None:
            issues.add(a + ':time_unknown_or_undefined')
        if data['coverage']['unknownInputOutputAttempts']:
            issues.add(a + ':unknown_attempt_usage')
    l, c = arms['legacy'], arms['candidate']
    if l['totalAllAttemptCost'] and c['totalAllAttemptCost'] and l['totalAllAttemptCost']['currency'] != c['totalAllAttemptCost']['currency']:
        issues.add('cross_currency_comparison_not_allowed')
    delta = None
    if not issues:
        delta = {k: c[k] - l[k] for k in ('falseStamps', 'allWallMsPerCorrect', 'correctEndToEndP50Ms', 'correctEndToEndP95Ms')}
        delta.update({k: c[k]['rate'] - l[k]['rate'] for k in ('correctness', 'firstPass', 'allThreePass')})
        delta['costPerCorrect'] = money(Decimal(c['costPerCorrect']['amount']) - Decimal(l['costPerCorrect']['amount']),
                                        c['costPerCorrect']['currency'])
    return dict(schema='paired-report/1', dataset=vault['dataset'], freezeSeed=SEED, bundle=vault['bundle'],
        adjudicatedDisputes=disputes, formalFairComparison=not issues, comparisonBlockers=sorted(issues),
        sampleSizes={a: s['coverage']['gradedTrials'] for a, s in arms.items()}, expectedTrialsPerArm=len(tasks) * 3,
        arms=arms, matchedPairsOnly=dict(n=matched, outcomes=dict(paired),
            descriptiveCorrectnessDelta=(paired['candidateOnlyCorrect'] - paired['legacyOnlyCorrect']) / matched if matched else None),
        formalDeltasCandidateMinusLegacy=delta,
        interpretation=('Only recorded, fully matched protocol cohorts and complete comparable telemetry can have formal deltas. '
            'Use the displayed denominators; unequal or missing samples are not a product comparison. Missing cost is unknown, not free. '
            'Costs include failed/retried calls. Wall is first acceptance through final delivery per task, summed across tasks; '
            'summedModelCallMs is elapsed call time, not wall time or provider compute. Percentiles use nearest rank among all correct trials. '
            'Currency amounts are decimal strings; per-correct quotients use 18 significant digits.'),
        trials=rows)
