#!/usr/bin/env python3
"""Synthetic offline fixtures, never product evidence. --demo NEW_DIR retains an editable example."""

import argparse
import copy
import io
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

from blind import (ARMS, FREEZE_HASH, FROZEN, LEGACY, columns, digest, encoded, frozen, init, load,
                   new_directory, prompt, save, schedule, slot, task_wall)
from cli import main, vault
from metering import harvest, quote, rates, safe_attempt
from packets import judge, pack, passive_png
from reporting import report, summarize, trial


TEACHERS = ['teacher-17', 'teacher-42']
TARIFF = dict(schema='paired-rates/1', rates=[dict(provider='fixture-vendor', routeId='fixture-route',
    sentModel='fixture-snapshot', currency='USD', version='synthetic-1', basis='inclusive-tokens-only',
    **{'from': '2026-01-01T00:00:00Z'}, perMillion=dict(input='2', output='4', cacheRead='1', cacheWrite='3', reasoning='6'))])


def attempt(rid, i=0):
    return dict(attemptId=rid + '-attempt-' + str(i), runId=rid, parentRunId=None, visualJobId=None,
        role='tutor', attemptIndex=i, provider='fixture-vendor', routeId='fixture-route',
        requestedModel='fixture-alias', sentModel='fixture-snapshot', responseModel='fixture-snapshot',
        requestedEffort='high', effectiveEffort='high', status='succeeded', errorCode=None,
        startedAt='2026-11-01T12:00:00Z', elapsedMs=10, usage=dict(inputTokens=100, outputTokens=20,
            cacheReadTokens=40, cacheWriteTokens=10, reasoningTokens=5, totalTokens=120), cost=None)


def outcome(r, disagree=False):
    good = r['taskId'] == 'Q05' and (r['arm'] == 'candidate' or r['trial'] != 1)
    if disagree:
        good = not good
    return dict(correct=good, falseStamps=int(not good and r['taskId'] == 'Q05'),
                falseSource=False, unauthorized=False, overwroteQuestion=False)


def fixture(root, full=False):
    init(root / 'private')
    assets, receipts = root / 'clean-assets', root / 'receipts'
    assets.mkdir()
    snap = assets / 'unblinded-source-name.txt'
    snap.write_text('Synthetic observation of the delivered artifact.', encoding='utf-8')
    for a in ARMS:
        (receipts / a).mkdir(parents=True)
    driver = load(root / 'private' / 'driver.json')
    driver['dataset'] = 'synthetic'
    for a in ARMS:
        driver['arms'][a].update(sourceRevision='fixture-source-' + a,
            harnessGitlink=LEGACY if a == 'legacy' else None, toolsSnapshot='fixture-tools-sha',
            models={'tutor': {'provider': 'fixture-vendor', 'responseModel': 'fixture-snapshot', 'effectiveEffort': 'high'}},
            maxModelCalls=100, maxTaskMs=60_000, maxCost={'amount': '1', 'currency': 'USD'}, freshAccountSession=True)
    small = {('Q05', 'legacy', 1): 100, ('Q05', 'legacy', 2): 200, ('Q05', 'legacy', 3): 300,
             ('Q02', 'legacy', 1): 400, ('Q05', 'candidate', 1): 950, ('Q02', 'candidate', 1): 70}
    for ix, s in enumerate(schedule(frozen())):
        if not full and s not in small:
            continue
        q, a, n = s
        prefix = f'fixture-{a}-{q}-{n}'
        runs = ([prefix + '-turn1', prefix + '-turn2'] if s in {('Q05', 'legacy', 2), ('Q05', 'candidate', 1)} else [prefix])
        row = dict(**columns(s), runIds=runs, sessionId='session-' + prefix, wallMs=small.get(s, 150),
                   allAttemptsCaptured=True, evidence=dict(blindReviewed=True, terminal='delivered',
                   answerText=f'Synthetic displayed response {ix}.', observations=[{'turn': 1, 'type': 'verification',
                   'detail': 'The displayed verification badge was recorded.'}],
                   artifacts=[{'path': snap.name, 'sha256': digest(snap.read_bytes())}]))
        driver['records'].append(row)
        for rid in runs:
            ans = attempt(rid)
            calls = [ans]
            if s == ('Q05', 'legacy', 1):
                ans.update(status='failed', errorCode='timeout')
                calls.append(dict(attempt(rid, 1), runId=rid + '-child', parentRunId=rid, visualJobId='fixture-job'))
            if s == ('Q02', 'candidate', 1) and not full:
                ans.update(usage=None, elapsedMs=None)
            save(receipts / a / f'{rid}.json', dict(schemaVersion=1, runId=rid, sessionId=row['sessionId'],
                taskWallMs=11, attempts=calls, unexportedRawField='PRIVATE_FIXTURE_SENTINEL'))
    save(root / 'driver.json', driver)
    save(root / 'tariff.json', TARIFF)
    main(['pack', str(root / 'private' / 'plan.json'), str(root / 'driver.json'), str(receipts), str(assets),
          str(root / 'bundle'), '--reviewers', *TEACHERS])
    vpath = root / 'bundle' / 'operator-only.json'
    v = vault(vpath)
    mapping = {(r['pairId'], r['side']): r for r in v['records']}
    gpaths = []
    for i in (1, 2):
        grade = load(root / 'bundle' / f'teacher-{i}.json')
        for g in grade['grades']:
            r = mapping[g['pairId'], g['side']]
            g.update(outcome(r, disagree=(i == 2 and slot(r) == ('Q05', 'legacy', 1))))
        gp = root / f'filled-{i}.json'
        save(gp, grade)
        gpaths.append(gp)
    arb = root / 'third-template.json'
    main(['disputes', str(vpath), *map(str, gpaths), 'teacher-63', str(arb)])
    final = load(arb)
    for g in final['grades']:
        g.update(outcome(mapping[g['pairId'], g['side']]))
    ap = root / 'third-final.json'
    save(ap, final)
    result = root / 'report.json'
    with redirect_stdout(io.StringIO()):
        main(['report', str(vpath), *map(str, gpaths), str(result), '--adjudication', str(ap),
              '--rates', str(root / 'tariff.json')])
    return v, gpaths, ap, load(result)


class Verify(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_protocol_and_current_turn_only(self):
        order = schedule(frozen())
        self.assertEqual((len(order), len(set(order))), (144, 144))
        self.assertEqual(order, schedule(dict(reversed(list(frozen().items())))))
        a, b = self.root / 'a', self.root / 'b'
        init(a); init(b)
        self.assertEqual(load(a / 'plan.json')['order'], load(b / 'plan.json')['order'])
        self.assertNotEqual(load(a / 'plan.json')['blindKey'], load(b / 'plan.json')['blindKey'])
        for q, n, docs in [('Q13', 1, ['甲']), ('Q14', 1, ['乙']), ('Q15', 1, ['丙']), ('Q15', 2, []), ('Q16', 1, ['乙']), ('Q05', 1, [])]:
            out = self.root / f'{q}-{n}'
            prompt(q, n, out)
            msg = load(out / 'prompt.json')
            self.assertEqual(set(msg), {'text', 'files', 'excerpts'})
            self.assertEqual(msg['text'], frozen()[q][n - 1]['text'])
            self.assertEqual([v['title'][-1] for v in msg['excerpts']], docs)
            self.assertEqual(set(p.name for p in out.iterdir()), {'prompt.json', *msg['files']})
            for name in msg['files']:
                self.assertEqual((out / name).read_bytes(), (FROZEN / name).read_bytes())
        with self.assertRaisesRegex(ValueError, 'blind-v1'):
            prompt('Q01', 1, FROZEN / 'forbidden-test-output')
        with self.assertRaisesRegex(ValueError, 'new directory'):
            prompt('Q02', 1, a)
        self.assertEqual(digest((FROZEN / 'freeze.json').read_bytes()), FREEZE_HASH)

    def test_linked_evidence_and_frozen_metrics(self):
        v, gs, ap, result = fixture(self.root)
        l, c = [result['arms'][a] for a in ARMS]
        self.assertEqual(result['sampleSizes'], {'legacy': 4, 'candidate': 2})
        self.assertEqual(result['adjudicatedDisputes'], 1)
        self.assertEqual(l['correctness']['numerator'], 2)
        self.assertEqual((l['firstPass']['numerator'], l['firstPass']['denominator']), (0, 2))
        self.assertEqual((l['allThreePass']['numerator'], l['allThreePass']['denominator']), (0, 1))
        self.assertEqual(l['falseStamps'], 1)
        self.assertEqual(l['totalAllAttemptCost'], {'amount': '0.00156', 'currency': 'USD'})
        self.assertEqual(l['costPerCorrect'], {'amount': '0.00078', 'currency': 'USD'})
        self.assertEqual((l['totalAllWallMs'], l['allWallMsPerCorrect'], l['summedModelCallMs']), (1000, 500, 60))
        self.assertEqual((l['correctEndToEndP50Ms'], l['correctEndToEndP95Ms']), (200, 300))
        self.assertEqual(c['totalAllWallMs'], 1020)
        self.assertIsNone(c['totalAllAttemptCost']); self.assertIsNone(c['costPerCorrect'])
        self.assertIsNone(c['summedModelCallMs']); self.assertIsNone(c['allThreePass']['rate'])
        self.assertEqual(c['coverage']['unknownInputOutputAttempts'], 1)
        self.assertEqual(c['costUnknownReasons']['unknown_usage'], 1)
        self.assertEqual(result['matchedPairsOnly']['n'], 2)
        self.assertEqual(result['matchedPairsOnly']['descriptiveCorrectnessDelta'], .5)
        self.assertFalse(result['formalFairComparison']); self.assertIsNone(result['formalDeltasCandidateMinusLegacy'])
        self.assertIn('incomplete_frozen_pairs', result['comparisonBlockers'])
        r = report(v, gs, ap)  # No tariffs or explicit billed/versioned charges for either arm.
        self.assertTrue(all(x['costPerCorrect'] is None for x in r['arms'].values()))

    def test_review_boundary_and_reproducibility(self):
        v, _, _, _ = fixture(self.root)
        w = self.root / 'bundle' / 'review'
        packet = load(w / 'work.json')
        visible = '\n'.join(p.read_text() for p in w.rglob('*') if p.suffix in ('.json', '.txt'))
        for key in ('fixture-route', 'fixture-snapshot', 'PRIVATE_FIXTURE_SENTINEL', 'attemptId', 'role', 'inputTokens',
                    'trial', 'legacy', 'candidate', 'judge.json', 'correct', 'unblinded-source-name', 'teacher-17'):
            self.assertNotIn(key, visible)
        self.assertEqual(digest(encoded(packet)), v['bundle'])
        again = self.root / 'another-bundle'
        self.repack(load(self.root / 'driver.json'), again)
        self.assertEqual((w / 'work.json').read_bytes(), (again / 'review' / 'work.json').read_bytes())
        media = next((w / 'assets').glob('*.txt'))
        media.write_text('altered specimen')
        with self.assertRaisesRegex(ValueError, 'artifact no longer matches'):
            vault(self.root / 'bundle' / 'operator-only.json')

    def repack(self, d, out):
        path = self.root / (out.name + '.json')
        save(path, d)
        pack(self.root / 'private' / 'plan.json', path, self.root / 'receipts', self.root / 'clean-assets', TEACHERS, out)

    def test_input_attribution_and_redaction_guards(self):
        fixture(self.root)
        for ix, (mutate, error) in enumerate([
            (lambda d: d['records'].append(d['records'][0]), 'duplicate driver slot'),
            (lambda d: d['records'][0]['runIds'].append(d['records'][0]['runIds'][0]), 'mapped more than once'),
            (lambda d: d['records'][0].update(sessionId='wrong-account-session'), 'session IDs disagree'),
            (lambda d: d['records'][0]['evidence'].update(answerText='fixture-route private'), 'redact at source'),
            (lambda d: d['records'][0]['evidence'].update(blindReviewed=False), 'manually clear'),
            (lambda d: d['records'][0]['evidence']['artifacts'][0].update(path='../private.txt'), 'relative'),
            (lambda d: d['records'][0]['evidence']['artifacts'][0].update(sha256='0'*64), 'digest mismatch')]):
            d = load(self.root / 'driver.json'); mutate(d)
            out = self.root / f'bad-{ix}'
            with self.assertRaisesRegex(ValueError, error):
                self.repack(d, out)
            self.assertFalse(out.exists())
        with self.assertRaisesRegex(ValueError, 'PNG'):
            passive_png(b'not an image')

    def test_decisions_are_independent_complete_and_blind(self):
        v, gs, ap, _ = fixture(self.root)
        for ix, (modify, msg) in enumerate([
            (lambda g: g.update(reviewer=TEACHERS[1]), 'assigned reviewer'),
            (lambda g: g.update(bundle='wrong-packet'), 'bundle'),
            (lambda g: g['grades'].pop(), 'missing grades'),
            (lambda g: g['grades'].append(g['grades'][0]), 'duplicate grade'),
            (lambda g: g['grades'][0].update(correct=True, falseSource=True), 'fatal violation'),
            (lambda g: g['grades'][0].update(correct=None), 'decisions are required')]):
            g = load(gs[0]); modify(g); p = self.root / f'grade-error-{ix}.json'; save(p, g)
            with self.assertRaisesRegex(ValueError, msg):
                judge(v, [p, gs[1]], ap)
        with self.assertRaisesRegex(ValueError, 'before unblinding'):
            judge(v, gs)
        bad = load(ap); bad['reviewer'] = TEACHERS[1]
        p = self.root / 'not-independent.json'; save(p, bad)
        with self.assertRaisesRegex(ValueError, 'independent'):
            judge(v, gs, p)
        # Two identical decisions submitted by different assigned reviewers need no adjudication.
        independent = load(gs[0]); independent['reviewer'] = TEACHERS[1]
        p = self.root / 'matching.json'; save(p, independent)
        self.assertEqual(judge(v, [gs[0], p])[1], 0)

    def test_versioned_decimal_prices_and_nonoverlapping_tokens(self):
        a = safe_attempt(attempt('r'))
        t = rates(copy.deepcopy(TARIFF))
        self.assertEqual(quote(a, t)[0]['amount'], '0.00026')
        a['usage']['reasoningTokens'] = None
        self.assertEqual(quote(a, t)[1], 'unknown_reasoning_usage')
        t[0]['perMillion']['reasoning'] = t[0]['perMillion']['output']
        self.assertEqual(quote(a, t)[0]['amount'], '0.00025')
        a['usage']['cacheReadTokens'] = 110
        self.assertEqual(quote(a, t)[1], 'inconsistent_inclusive_usage')
        a.update(cost=dict(amount='0.04', currency='USD', source='provider', rateVersion=None))
        self.assertIsNone(quote(a, [])[0])
        a['cost']['rateVersion'] = 'invoice-v1'
        self.assertEqual(quote(a, [])[0], a['cost'])
        a['tariffVersion'] = 'different-v1'
        self.assertEqual(quote(a, t)[1], 'conflicting_rate_versions')
        for name, badval in [('currency', None), ('version', ''), ('basis', 'assume-no-extra-fees')]:
            raw = copy.deepcopy(TARIFF); raw['rates'][0][name] = badval
            with self.assertRaises(ValueError):
                rates(raw)
        with self.assertRaisesRegex(ValueError, 'ambiguous rate'):
            quote(safe_attempt(attempt('r')), t + t)

    def test_empty_duplicate_unrelated_missing_receipts(self):
        root = self.root / 'legacy'; root.mkdir()
        def r(rid, calls):
            save(root / (rid + '.json'), dict(schemaVersion=1, runId=rid, sessionId='s', attempts=calls))
        self.assertTrue(harvest(self.root, 'legacy', 'not-exported', set())['receiptMissing'])
        r('empty', [])
        normalized = harvest(self.root, 'legacy', 'empty', set())
        row = dict(**columns(('Q01', 'legacy', 1)), wallMs=None, allAttemptsCaptured=True, terminal='failed', runs=[normalized])
        tr = trial(row, outcome(row), rates(TARIFF))
        self.assertEqual(tr['costUnknownReasons'], ['empty_attempt_ledger'])
        self.assertIsNone(tr['cost']); self.assertIsNone(tr['summedModelCallMs'])
        r('dup', [attempt('dup'), attempt('dup')]); r('other', [attempt('outside-root')])
        for name, message in [('dup', 'duplicate attemptId'), ('other', 'not linked')]:
            with self.assertRaisesRegex(ValueError, message):
                harvest(self.root, 'legacy', name, set())
        r('root', [attempt('root')]); seen = set(); harvest(self.root, 'legacy', 'root', seen)
        with self.assertRaisesRegex(ValueError, 'duplicate attemptId'):
            harvest(self.root, 'legacy', 'root', seen)
        save(root / 'mismatch.json', dict(schemaVersion=1, runId='not-mapped', attempts=[]))
        with self.assertRaisesRegex(ValueError, 'run ID mismatch'):
            harvest(self.root, 'legacy', 'mismatch', set())

    def test_unknown_wall_zero_correct_and_cross_currency(self):
        v, gs, ap, result = fixture(self.root)
        rs = result['trials']
        c = next(r for r in rs if r['grade']['correct']); c['wallMs'] = None
        s = summarize(rs, 24)
        self.assertIsNone(s['correctEndToEndP95Ms']); self.assertIsNone(s['allWallMsPerCorrect'])
        l = [r for r in rs if r['arm'] == 'legacy']
        for r in l:
            r['grade']['correct'] = False
        s = summarize(l, 24)
        self.assertIsNotNone(s['totalAllAttemptCost']); self.assertIsNone(s['costPerCorrect'])
        self.assertIsNone(s['allWallMsPerCorrect']); self.assertIsNone(s['correctEndToEndP50Ms'])
        for a in (a for x in v['records'] if x['arm'] == 'legacy' for r in x['runs'] for a in r['attempts']):
            a['cost'] = dict(currency='EUR' if a['attemptIndex'] else 'USD', amount='0.001', rateVersion='invoice-v1', source='provider')
        s = report(v, gs, ap, TARIFF)['arms']['legacy']
        self.assertIsNone(s['totalAllAttemptCost']); self.assertIsNone(s['costPerCorrect'])
        self.assertEqual(set(s['knownCostSubtotalsNotTotals']), {'EUR', 'USD'})
        self.assertIsNone(task_wall({}))
        self.assertEqual(task_wall(dict(taskStartedAt='2026-01-02T00:00:00+08:00', taskFinishedAt='2026-01-01T16:00:00.012Z')), 12)
        with self.assertRaisesRegex(ValueError, 'disagree'):
            task_wall(dict(taskStartedAt='2026-01-01T00:00:00Z', taskFinishedAt='2026-01-01T00:00:02Z', wallMs=5))

    def test_all_144_synthetic_and_unmatched_control_groups(self):
        v, gs, ap, data = fixture(self.root, full=True)
        self.assertEqual(data['matchedPairsOnly']['n'], 72)
        self.assertEqual(data['comparisonBlockers'], ['synthetic_fixture_not_product_evidence'])
        self.assertIsNone(data['formalDeltasCandidateMinusLegacy'])
        v['arms']['candidate']['toolsSnapshot'] = 'different'
        v['records'][0]['runs'][0]['attempts'][0]['effectiveEffort'] = 'different'
        blockers = report(v, gs, ap, TARIFF)['comparisonBlockers']
        self.assertIn('controls_differ:toolsSnapshot', blockers)
        self.assertTrue(any('effort_unconfirmed' in s for s in blockers))


if __name__ == '__main__':
    os.umask(0o077)
    def offline(event, _args):
        if event.startswith('socket.') or event in ('subprocess.Popen', 'os.system'):
            raise AssertionError('offline verification forbids network and external processes: ' + event)
    sys.addaudithook(offline)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--demo', type=Path, help='also retain the small synthetic fixture in a new directory')
    args = parser.parse_args()
    run = unittest.main(argv=[sys.argv[0]], exit=False, verbosity=2)
    if not run.result.wasSuccessful():
        sys.exit(1)
    if args.demo:
        with new_directory(args.demo) as tmp:
            fixture(tmp)
        print(f'Synthetic examples: {args.demo.resolve()}; legacy 4/72, candidate 2/72; candidate cost unknown. Not a comparison.')
