"""Allowlisted v1 metering receipts; no HTTP client, provider adapters or default prices."""

import re
from datetime import timedelta
from decimal import Decimal, getcontext
from pathlib import Path

from blind import count, ident, load, require, timestamp


getcontext().prec = 160
USAGE = ('inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'totalTokens')
STATUS = {'pending', 'succeeded', 'rejected', 'not_sent', 'failed', 'unknown', 'cancelled'}
RATE_KEYS = ('input', 'output', 'cacheRead', 'cacheWrite', 'reasoning')
ROUTE = ('provider', 'routeId', 'sentModel')


def decimal(value):
    require(isinstance(value, str) and re.fullmatch(r'(?:0|[1-9][0-9]{0,71})(?:\.[0-9]{1,36})?', value),
            'money/rates must be nonnegative plain decimal strings')
    return Decimal(value)


def amount(d):
    return format(d.normalize(), 'f')


def currency(value):
    require(isinstance(value, str) and re.fullmatch('[A-Z]{3}', value) and value not in ('XXX', 'UNK'),
            'explicit currency code required')
    return value


def short(value, what):
    require(isinstance(value, str) and 0 < len(value) <= 250 and value == value.strip()
            and all(c.isprintable() for c in value), f'invalid {what}')
    return value


def declared(value):
    return isinstance(value, str) and bool(value.strip()) and value.casefold() not in ('unknown', 'n/a', 'null', 'unavailable')


def rates(table):
    if table is None:
        return []
    require(table.get('schema') == 'paired-rates/1' and isinstance(table['rates'], list), 'unsupported rates file')
    for r in table['rates']:
        for k in (*ROUTE, 'version'):
            short(r[k], k)
            require(declared(r[k]), f'no concrete rate field: {k}')
        currency(r['currency'])
        start = timestamp(r['from'])
        require(not r.get('until') or timestamp(r['until']) > start, 'invalid rate validity interval')
        require(r['basis'] == 'inclusive-tokens-only' and set(r['perMillion']) == set(RATE_KEYS),
                'declare the complete inclusive token-only tariff; unsupported fees must remain unknown')
        for k in RATE_KEYS:
            decimal(r['perMillion'][k])
    return table['rates']


def safe_attempt(a):
    require(isinstance(a, dict), 'invalid attempt')
    result = {k: (short(a[k], k) if a.get(k) is not None else None) for k in (
        'runId', 'parentRunId', 'visualJobId', 'role', 'provider', 'routeId', 'requestedModel',
        'sentModel', 'responseModel', 'requestedEffort', 'effectiveEffort', 'effortStatus',
        'routeVersion', 'tariffVersion', 'errorCode')}
    result['attemptId'] = ident(a['attemptId'], 'attempt ID')
    require(a['status'] in STATUS, 'unknown attempt status')
    result['status'] = a['status']
    for k in ('attemptIndex', 'elapsedMs'):
        result[k] = count(a[k], k) if a.get(k) is not None else None
    result['startedAt'] = a.get('startedAt')
    result['endedAtFromElapsed'] = None
    if result['startedAt'] is not None:
        started = timestamp(result['startedAt'])
        if result['elapsedMs'] is not None:
            result['endedAtFromElapsed'] = (started + timedelta(milliseconds=result['elapsedMs'])).isoformat()
    u = {} if a.get('usage') is None else a['usage']
    require(isinstance(u, dict), 'invalid usage')
    result['usage'] = {k: count(u[k], k) if u.get(k) is not None else None for k in USAGE}
    result['usageStatus'] = 'reported' if all(result['usage'][k] is not None for k in USAGE[:2]) else 'unknown'
    cost = a.get('cost')
    if cost is not None:
        require(isinstance(cost, dict) and cost.get('source') == 'provider', 'invalid provider charge source')
        if cost.get('amount') is not None:
            decimal(cost['amount'])
        if cost.get('currency') is not None:
            currency(cost['currency'])
        if cost.get('rateVersion') is not None:
            short(cost['rateVersion'], 'rateVersion')
        cost = {k: cost.get(k) for k in ('amount', 'currency', 'source', 'rateVersion')}
    return dict(result, cost=cost)


def harvest(root, arm, rid, seen):
    """Read a saved, same-account GET /physicsos/v1/runs/{rid}/metering, never a model transcript."""
    base = (Path(root) / arm).resolve()
    require(base.is_relative_to(Path(root).resolve()), 'receipt arm escapes export directory')
    path = base / (ident(rid, 'driver run ID') + '.json')
    require(not path.is_symlink(), 'symlink receipt not permitted')
    if not path.exists():
        return dict(runId=rid, sessionId=None, receiptMissing=True, taskWallMs=None,
                    createdAt=None, completedAt=None, attempts=[])
    obj = load(path)
    require(type(obj.get('schemaVersion')) is int and obj['schemaVersion'] == 1 and obj.get('runId') == rid,
            'receipt version or driver run ID mismatch')
    sid = ident(obj['sessionId'], 'receipt session ID') if obj.get('sessionId') is not None else None
    require(isinstance(obj.get('attempts'), list), 'receipt must explicitly contain attempts')
    attempts = [safe_attempt(a) for a in obj['attempts']]
    # Children returned by the authorized root may include authors/subagents. No unrelated calls.
    linked = {rid}
    while True:
        children = {a['runId'] for a in attempts if a['runId'] and a['parentRunId'] in linked}
        if children <= linked:
            break
        linked |= children
    for a in attempts:
        require(a['runId'] in linked or (a['runId'] is None and a['parentRunId'] in linked),
                'attempt not linked to requested run')
        require(a['attemptId'] not in seen, 'duplicate attemptId; export each physical call only once')
        seen.add(a['attemptId'])
    wall = obj.get('taskWallMs', obj.get('taskElapsedMs'))
    if 'taskWallMs' in obj and 'taskElapsedMs' in obj:
        require(obj['taskWallMs'] == obj['taskElapsedMs'], 'conflicting service wall clocks')
    if wall is not None:
        count(wall, 'service wallMs')
    start, end = obj.get('createdAt'), obj.get('completedAt')
    for t in (start, end):
        if t is not None:
            timestamp(t)
    require(start is None or end is None or timestamp(start) <= timestamp(end), 'reversed run timestamps')
    return dict(runId=rid, sessionId=sid, receiptMissing=False, taskWallMs=wall,
                createdAt=start, completedAt=end, attempts=attempts)


def quote(a, tariff):
    """Return (money, reason). Never create a zero for a failure, not-sent, or a missing receipt."""
    raw = a['cost'] or {}
    version = a.get('tariffVersion')
    if raw.get('rateVersion') and version and raw['rateVersion'] != version:
        return None, 'conflicting_rate_versions'
    version = raw.get('rateVersion') or version
    if a['status'] == 'pending':
        return None, 'attempt_pending'
    if raw.get('amount') is not None and raw.get('currency') and declared(raw.get('rateVersion')):
        return dict(raw), None
    if not a['startedAt']:
        return None, 'missing_rate_timestamp'
    start = timestamp(a['startedAt'])
    choices = [r for r in tariff if all(a[k] == r[k] for k in ROUTE) and
               (version is None or version == r['version']) and timestamp(r['from']) <= start and
               (not r.get('until') or start < timestamp(r['until']))]
    require(len(choices) < 2, 'ambiguous rate versions for this attempt')
    if not choices:
        return None, 'no_applicable_versioned_rate_or_charge'
    r = choices[0]
    if raw.get('currency') and raw['currency'] != r['currency']:
        return None, 'receipt_tariff_currency_mismatch'
    u, p = a['usage'], {k: decimal(v) for k, v in r['perMillion'].items()}
    i, o = u['inputTokens'], u['outputTokens']
    if i is None or o is None:
        return None, 'unknown_usage'
    cr, cw, reasoning = [u[k] for k in ('cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens')]
    if ((cr or 0) + (cw or 0) > i or (reasoning or 0) > o or
            (u['totalTokens'] is not None and u['totalTokens'] != i + o)):
        return None, 'inconsistent_inclusive_usage'
    # input/output ALREADY include cache and reasoning. Reprice only the differential;
    # a missing detail is immaterial iff its declared unit rate equals its parent rate.
    value = i * p['input'] + o * p['output']
    for n, detail, parent in ((cr, 'cacheRead', 'input'), (cw, 'cacheWrite', 'input'),
                              (reasoning, 'reasoning', 'output')):
        if p[detail] != p[parent]:
            if n is None:
                return None, 'unknown_' + detail + '_usage'
            value += n * (p[detail] - p[parent])
    value /= 1_000_000
    if raw.get('amount') is not None and decimal(raw['amount']) != value:
        return None, 'unversioned_charge_disagrees_with_tariff'
    return dict(amount=amount(value), currency=r['currency'], rateVersion=r['version'],
                source='operator_tariff'), None
