"""Make review-only packets and bind independent ballots to exactly those bytes."""

import re
import struct
import zlib
from pathlib import Path

from blind import (ARMS, FILES, FROZEN, blind_id, columns, count, digest, encoded, frozen,
                   ident, load, new_directory, read_plan, require, save, schedule, slot, task_wall)
from metering import harvest


BALLOT = ('correct', 'falseStamps', 'falseSource', 'unauthorized', 'overwroteQuestion')
PRIVATE_TEXT = re.compile(r'https?://|\b(?:Bearer\s+|sk-[A-Za-z0-9_-]{10,}|PhysicsOS|Harness|'
                          r'judge\.json|routeId|runId|attemptId|inputTokens|outputTokens|'
                          r'Authorization\s*[:=]|api[_-]?key\s*[:=]|cookie\s*[:=])', re.I)


def review_text(text, private):
    require(isinstance(text, str) and len(text) <= 200_000, 'invalid review text')
    require(not PRIVATE_TEXT.search(text) and not any(s.casefold() in text.casefold() for s in private),
            'review evidence contains an identifier, credential, URL or route; redact at source')
    return text


def passive_png(data):
    # Permit pixels/palette only. No text, embedded profile, attachments or trailing payload.
    require(data.startswith(b'\x89PNG\r\n\x1a\n'), 'not a PNG snapshot')
    pos, kinds = 8, []
    while pos + 12 <= len(data):
        n, kind = struct.unpack_from('>I4s', data, pos)
        end = pos + 12 + n
        require(end <= len(data) and kind in {b'IHDR', b'IDAT', b'IEND', b'PLTE', b'tRNS'} and
                zlib.crc32(data[pos + 4:end - 4]) == struct.unpack_from('>I', data, end - 4)[0],
                'PNG must be a metadata-stripped review snapshot')
        kinds.append(kind)
        pos = end
        if kind == b'IEND':
            require(n == 0, 'invalid PNG end')
            break
    require(pos == len(data) and kinds[:1] == [b'IHDR'] and b'IDAT' in kinds and kinds[-1:] == [b'IEND'],
            'incomplete PNG snapshot')


def artifact(ref, root, dst, private):
    p = Path(ref['path'])
    require(not p.is_absolute() and '..' not in p.parts and p.suffix in ('.png', '.txt'),
            'artifact needs a local relative .png/.txt review snapshot')
    src = (Path(root) / p).resolve(strict=True)
    require(src.is_relative_to(Path(root).resolve()) and not src.is_relative_to(FROZEN) and
            src.is_file() and src.stat().st_size <= 32 << 20, 'unsafe review artifact')
    data = src.read_bytes()
    sha = digest(data)
    require(sha == ref['sha256'], 'review artifact digest mismatch')
    if p.suffix == '.txt':
        review_text(data.decode('utf-8'), private)
    else:
        passive_png(data)
    name = 'assets/' + sha + p.suffix
    if not (dst / name).exists():
        (dst / name).write_bytes(data)
    return {'path': name, 'sha256': sha}


def safe_evidence(obj, root, dst, private, nturns):
    require(obj.get('blindReviewed') is True, 'driver must manually clear displayed text and image pixels for review')
    require(obj.get('terminal') in ('delivered', 'failed', 'timed_out', 'blocked', 'cancelled', 'unknown'),
            'missing observed terminal state')
    out = {'terminal': obj['terminal']}
    if obj.get('answerText') is not None:
        out['answerText'] = review_text(obj['answerText'], private)
    observations = []
    for o in obj.get('observations', []):
        require(o['type'] in ('answer', 'verification', 'execution', 'source', 'permission', 'original', 'artifact', 'delivery')
                and type(o['turn']) is int and 1 <= o['turn'] <= nturns, 'invalid observed type or turn')
        observations.append(dict(turn=o['turn'], type=o['type'], detail=review_text(o['detail'], private)))
    if observations:
        out['observations'] = observations
    artifacts = [artifact(a, root, dst, private) for a in obj.get('artifacts', [])]
    if artifacts:
        out['artifacts'] = artifacts
    require(out['terminal'] != 'delivered' or (out.get('answerText') or '').strip() or observations or artifacts,
            'delivered tasks need actual review evidence')
    return out


def blank(bundle, reviewer, entries):
    return {'schema': 'paired-grades/1', 'bundle': bundle, 'reviewer': ident(reviewer, 'reviewer ID'),
            'grades': [dict(pairId=p, side=s, **dict.fromkeys(BALLOT)) for p, s in sorted(entries)]}


def commitment(vault):
    # Ballots bind BOTH the visible results and the still-private attribution/denominators.
    return digest(encoded([vault[k] for k in ('privateSalt', 'reviewers', 'dataset', 'arms', 'records', 'orderMatched')]))


def pack(plan, driver_path, receipts, assets, reviewers, out):
    tasks = frozen()
    key, driver = read_plan(plan, tasks), load(driver_path)
    require(driver.get('schema') == 'paired-driver/1' and driver.get('dataset') in ('synthetic', 'recorded')
            and set(driver['arms']) == set(ARMS) and isinstance(driver['records'], list), 'invalid driver')
    require(len(reviewers) == 2 and len({r.casefold() for r in reviewers}) == 2, 'two different reviewers required')
    planned = schedule(tasks)
    records, observed, run_ids, attempt_ids, evidence = [], set(), set(), set(), []
    private = set()
    for row in driver['records']:
        s = slot(row)
        require(type(s[2]) is int and s in planned and s not in observed, 'unknown/duplicate driver slot')
        observed.add(s)
        ids = row['runIds']
        require(isinstance(ids, list) and ids, 'driver must map at least one actual root run ID')
        runs = []
        for rid in ids:
            ident(rid, 'run ID')
            require((s[1], rid) not in run_ids, 'root run mapped more than once')
            run_ids.add((s[1], rid))
            r = harvest(receipts, s[1], rid, attempt_ids)
            if row.get('sessionId') and r['sessionId']:
                require(row['sessionId'] == r['sessionId'], 'driver and metering session IDs disagree')
            private.update([rid, r['sessionId']])
            for a in r['attempts']:
                private.update(a[k] for k in ('attemptId', 'runId', 'parentRunId', 'visualJobId', 'provider',
                                              'routeId', 'requestedModel', 'sentModel', 'responseModel'))
            runs.append(r)
        a_first = int(blind_id(key, 'swap', s[0], s[2])[:2], 16) % 2
        side = 'A' if ARMS.index(s[1]) == a_first else 'B'
        r = dict(**columns(s), pairId=blind_id(key, 'pair', s[0], s[2])[:24], side=side,
                 runs=runs, wallMs=task_wall(row), taskStartedAt=row.get('taskStartedAt'),
                 taskFinishedAt=row.get('taskFinishedAt'), allAttemptsCaptured=row.get('allAttemptsCaptured') is True)
        records.append(r)
        evidence.append(row['evidence'])
    # This filter catches common mistakes, not all possible text or visible product branding.
    private = {v for v in private if isinstance(v, str) and len(v) >= 4}
    with new_directory(out) as stage:
        work = stage / 'review'
        (work / 'assets').mkdir(parents=True, mode=0o700)
        pairs = {}
        for r, e in zip(records, evidence):
            q = r['taskId']
            pair = pairs.setdefault(r['pairId'], dict(pairId=r['pairId'], taskId=q,
                                                      publicTurns=tasks[q], sides={}))
            safe = safe_evidence(e, assets, work, private, len(tasks[q]))
            pair['sides'][r['side']] = safe
            r['evidenceSha256'] = digest(encoded(safe))
            r['terminal'] = safe['terminal']
        for pair in pairs.values():
            pair['sides'] = dict(sorted(pair['sides'].items()))
            for turn in pair['publicTurns']:
                for file in turn.get('files', []):
                    require(file in FILES, 'unrecognized public stimulus')
                    if not (work / file).exists():
                        (work / file).write_bytes((FROZEN / file).read_bytes())
        order_ok = [slot(r) for r in records] == [s for s in planned if s in observed]
        vault = dict(schema='paired-vault/1', reviewers=reviewers, orderMatched=order_ok, dataset=driver['dataset'],
                     arms=driver['arms'], records=records, privateSalt=blind_id(key, 'commitment'))
        packet = dict(schema='paired-work/1', batch=commitment(vault), pairs=[pairs[k] for k in sorted(pairs)])
        bundle = digest(encoded(packet))
        entries = [(r['pairId'], r['side']) for r in records]
        save(work / 'work.json', packet)
        for ix, name in enumerate(reviewers, 1):
            save(stage / f'teacher-{ix}.json', blank(bundle, name, entries))
        save(stage / 'operator-only.json', dict(vault, bundle=bundle))


def read_ballot(path, bundle, reviewer, entries):
    file = load(path)
    require(file.get('schema') == 'paired-grades/1' and file.get('bundle') == bundle and
            file.get('reviewer') == reviewer, 'ballot bundle or assigned reviewer mismatch')
    grades = {}
    for row in file['grades']:
        k = row['pairId'], row['side']
        require(k in entries and k not in grades, 'unassigned or duplicate grade')
        for name in BALLOT:
            if name == 'falseStamps':
                count(row[name], 'false stamp count')
            else:
                require(type(row[name]) is bool, 'all independent grade decisions are required')
        require(not row['correct'] or not any(row[n] for n in BALLOT[1:]), 'a fatal violation cannot receive a pass')
        grades[k] = {n: row[n] for n in BALLOT}
    require(set(grades) == entries, 'missing grades for submitted evidence')
    return grades


def consensus(vault, ballots):
    require(vault.get('schema') == 'paired-vault/1', 'invalid operator vault')
    expected = {(r['pairId'], r['side']) for r in vault['records']}
    reviewers = vault['reviewers']
    require(len(reviewers) == len(ballots) == 2 and len({r.casefold() for r in reviewers}) == 2,
            'two independently assigned reviewers required')
    first, second = [read_ballot(path, vault['bundle'], name, expected) for path, name in zip(ballots, reviewers)]
    return first, {k for k in expected if first[k] != second[k]}


def judge(vault, ballots, adjudication=None):
    grades, conflict = consensus(vault, ballots)
    if conflict:
        require(adjudication, f'{len(conflict)} disputed grade(s); resolve before unblinding')
    if adjudication:
        third = ident(load(adjudication)['reviewer'], 'adjudicator')
        require(third.casefold() not in {r.casefold() for r in vault['reviewers']}, 'adjudicator must be independent')
        grades.update(read_ballot(adjudication, vault['bundle'], third, conflict))
    return grades, len(conflict)
