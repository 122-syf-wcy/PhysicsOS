"""Offline operator primitives. Nothing in this directory belongs on a model's path."""

import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import tempfile
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path


FROZEN = Path(__file__).resolve().parents[1] / 'blind-v1'
FREEZE_HASH = '57ca93888d55eeb3c939407a4ff9ecd37dc90d5c71c7328df546fecf0d91f671'
LEGACY = '477b4f420553e8a52c2fbccc464d7561b239c443'
SEED = 20261126
ARMS = ('legacy', 'candidate')
TRIALS = (1, 2, 3)
FILES = ('incline.png', 'two-pages.pdf')
ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,159}\Z')


def require(ok, message):
    if not ok:
        raise ValueError(message)


def ident(value, what):
    require(isinstance(value, str) and ID.fullmatch(value), f'invalid {what}')
    return value


def count(value, what):
    require(type(value) is int and 0 <= value < 2**63, f'invalid {what}')
    return value


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encoded(obj):
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, sort_keys=True,
                      separators=(',', ':')).encode()


def load(path):
    def unique(items):
        obj = {}
        for k, v in items:
            require(k not in obj, 'duplicate JSON key')
            obj[k] = v
        return obj
    with Path(path).open(encoding='utf-8') as f:
        return json.load(f, object_pairs_hook=unique,
                         parse_constant=lambda _: require(False, 'non-finite JSON value'))


def target(path):
    path = Path(path).resolve()
    require(not path.is_relative_to(FROZEN), 'never write into blind-v1')
    return path


def save(path, obj):
    path = target(path)
    data = json.dumps(obj, ensure_ascii=False, allow_nan=False, indent=2) + '\n'
    with open(path, 'x', encoding='utf-8', opener=lambda p, f: os.open(p, f, 0o600)) as f:
        f.write(data)


@contextmanager
def new_directory(path):
    path = target(path)
    require(not path.exists(), 'output must be a new directory')
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    stage = Path(tempfile.mkdtemp(dir=path.parent, prefix='.paired-'))
    try:
        yield stage
        require(not path.exists(), 'output already exists')
        stage.rename(path)
    finally:
        if stage.exists():
            shutil.rmtree(stage)


def frozen():
    manifest = FROZEN / 'freeze.json'
    require(digest(manifest.read_bytes()) == FREEZE_HASH, 'changed freeze manifest')
    for name, sha in load(manifest)['sha256'].items():
        require(digest((FROZEN / name).read_bytes()) == sha, f'changed frozen file: {name}')
    return {t['id']: t['turns'] for t in load(FROZEN / 'inputs.json')['tasks']}


def schedule(tasks):
    slots = [(q, a, n) for q in tasks for a in ARMS for n in TRIALS]
    return sorted(slots, key=lambda s: digest(encoded([SEED, *s])))


def slot(row):
    return row['taskId'], row['arm'], row['trial']


def columns(s):
    return dict(zip(('taskId', 'arm', 'trial'), s))


def init(path):
    slots = schedule(frozen())
    arm = dict(sourceRevision=None, harnessGitlink=None, models=None, toolsSnapshot=None,
               maxModelCalls=None, maxTaskMs=None, maxCost=None, freshAccountSession=None)
    with new_directory(path) as out:
        save(out / 'plan.json', dict(schema='paired-plan/1', freeze=FREEZE_HASH, seed=SEED,
                                     blindKey=secrets.token_hex(32), order=list(map(columns, slots))))
        save(out / 'driver.json', dict(schema='paired-driver/1', dataset='recorded',
                                       arms={a: arm for a in ARMS}, records=[]))


def read_plan(path, tasks):
    p = load(path)
    require(p.get('schema') == 'paired-plan/1' and p.get('freeze') == FREEZE_HASH and
            p.get('seed') == SEED and p.get('order') == list(map(columns, schedule(tasks))),
            'plan does not match frozen design')
    require(re.fullmatch('[0-9a-f]{64}', p['blindKey']), 'invalid private blind key')
    return bytes.fromhex(p['blindKey'])


def blind_id(key, purpose, *parts):
    return hmac.new(key, encoded([purpose, *parts]), hashlib.sha256).hexdigest()


def prompt(task, turn, path):
    # Run in the operator workspace. Mount ONLY this one new directory for a model.
    tasks = frozen()
    require(task in tasks and 1 <= turn <= len(tasks[task]), 'unknown public turn')
    data = tasks[task][turn - 1]
    name = {('Q13', 1): '甲', ('Q14', 1): '乙', ('Q15', 1): '丙', ('Q16', 1): '乙'}.get((task, turn))
    docs = [] if name is None else [{'title': f'课堂摘录{name}',
                                     'text': load(FROZEN / 'judge.json')['documents'][name]}]
    with new_directory(path) as out:
        files = data.get('files', [])
        for file in files:
            require(file in FILES, 'unexpected public attachment')
            (out / file).write_bytes((FROZEN / file).read_bytes())
        save(out / 'prompt.json', dict(text=data['text'], files=files, excerpts=docs))


def timestamp(value):
    require(isinstance(value, str), 'expected timestamp with UTC offset')
    t = datetime.fromisoformat(value.replace('Z', '+00:00'))
    require(t.utcoffset() is not None, 'timestamp must specify its UTC offset')
    return t


def task_wall(record):
    ms = record.get('wallMs')
    if ms is not None:
        count(ms, 'driver wallMs')
    start, end = record.get('taskStartedAt'), record.get('taskFinishedAt')
    if start is not None or end is not None:
        span = timestamp(end) - timestamp(start)
        measured = span // timedelta(milliseconds=1)
        count(measured, 'end-to-end interval')
        require(ms is None or measured == ms, 'driver wall clocks disagree')
        ms = measured
    return ms  # No fallback to a sum of service clocks, even for a one-turn task.
