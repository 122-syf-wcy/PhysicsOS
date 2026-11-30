from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import create_async_engine

from physicsos_api.app import create_app
from physicsos_api.core.config import Settings
from physicsos_api.core.db import Database
from physicsos_api.db.base import Base
from physicsos_api.identity.models import AuthAccountDeletion, AuthApiToken, AuthSchool, AuthSession, AuthUser
from physicsos_api.identity.provider import SESSION_COOKIE_NAME, NativeIdentityProvider, sha256_hex
from physicsos_api.teaching.models import ActivityBucket

pytestmark = pytest.mark.asyncio

_BASE_URL = "https://testserver"
_RANKING_URL = "/physicsos/admin/activity/v1/schools"
_OWNER_HEADER = "x-physicsos-activity-owner"
_FIRST_DAY, _LAST_DAY, _LATER_DAY = "2025-03-01", "2025-03-02", "2025-03-03"
_SUPER, _MANAGER, _VISITOR = "alpha:platform-admin", "alpha:school-admin", "alpha:visit-only"
_DISABLED, _DELETED, _TEACHER = "alpha:disabled-admin", "alpha:deleted-admin", "beta:teacher"
_BEARER = "pso_ranking-fixture-token"
_AVATAR_IDS = (
    "silver-greeting", "indigo-reader", "butterfly-light", "pendulum", "batik-star", "mountain-sound",
    "lens-maker", "copper-drum", "green-wave", "red-embroidery", "silver-moon", "discovery",
)
_LEGACY_INDIGO = "/physicsos/avatars/indigo-reader.png"


def _catalog_path(avatar_id: str) -> str:
    return f"/physicsos/avatars/guizhou-v1/{avatar_id}-192.webp"


def _cookie_token(owner_key: str) -> str:
    return "ranking-fixture-cookie-" + owner_key.replace(":", "-")


def _user(owner_key: str, avatar_url: str | None = None, **fields: str) -> AuthUser:
    school_id, username = owner_key.split(":", 1)
    return AuthUser(
        owner_key=owner_key, id=f"fixture-user-{school_id}-{username}", school_id=school_id,
        username=username, display_name=f"Fixture person {username}", email=f"{username}@example.invalid",
        password_hash="unused-fixture-hash", avatar_url=avatar_url, **fields,
    )


def _bucket(
    owner_key: str, day: str = _LAST_DAY, *, school_id: str | None = None, shard: int = 0,
    visits: int = 0, opens: int = 0, uses: int = 0,
) -> ActivityBucket:
    return ActivityBucket(
        id=f"{owner_key}:{day}:{shard}", owner_key=owner_key,
        school_id=school_id or owner_key.split(":", 1)[0],
        day=day, shard=shard, visits=visits, opens=opens, uses=uses,
    )


async def _seed(db: Database) -> None:
    excluded = [
        AuthSchool(id="inactive", name="Inactive School", status="disabled"),
        AuthSchool(id="review", name="School Under Review", review_state="pending"),
        AuthSchool(id="merged", name="Merged School", extra_json={"mergedInto": "alpha"}),
        AuthSchool(id="alias", name="Historical Alias", extra_json={"rosterAliasOf": "alpha"}),
        AuthSchool(id="archived", name="Archived School", extra_json={"archivedAt": "2025-02-01"}),
    ]
    users = {
        user.owner_key: user for user in [
            _user(_SUPER, _catalog_path("discovery"), role="SUPER_ADMIN"),
            _user(_MANAGER, role="SCHOOL_ADMIN"),
            _user(_VISITOR, _catalog_path("silver-greeting") + "?v=1"),
            _user("alpha:current-pupil", _catalog_path("silver-greeting")),
            _user("alpha:legacy-pupil", _LEGACY_INDIGO),
            _user(_DISABLED, _catalog_path("discovery"), role="SCHOOL_ADMIN", status="disabled"),
            _user(_DELETED, _catalog_path("discovery"), role="SCHOOL_ADMIN"),
            _user("beta:current-pupil", _catalog_path("pendulum")),
            _user(_TEACHER, "/physicsos/avatars/pendulum.png", role="TEACHER"),
            _user("beta:no-activity-pupil", _catalog_path("batik-star")),
            _user("beta:absolute-avatar-pupil", _BASE_URL + _LEGACY_INDIGO),
            *[_user(f"alder:pupil-{i}", _catalog_path("copper-drum")) for i in range(2)],
            *[_user(f"{school.id}:excluded-pupil", _catalog_path("discovery")) for school in excluded],
        ]
    }
    now = datetime.now(UTC)
    async with db.sessions.begin() as session:
        session.add_all([
            AuthSchool(
                id="alpha", name="Former Alpha Name", logo_url="/logos/alpha.svg",
                extra_json={"canonicalName": "  Ｚeta Academy  "},
            ),
            AuthSchool(
                id="beta", name="  Beacon School  ", logo_url="https://assets.example.invalid/beta.png",
                extra_json={"canonicalName": "  "},
            ),
            AuthSchool(id="alder", name="beacon school", logo_url=_BASE_URL + "/logos/alder.webp"),
            AuthSchool(id="empty", name="  "),
            *excluded,
            *users.values(),
            AuthAccountDeletion(id="fixture-deletion", owner_key=_DELETED, user_id=users[_DELETED].id,
                                school_id="alpha", completed_at=now),
            AuthApiToken(token_hash=sha256_hex(_BEARER), id="fixture-api-token", owner_key=_SUPER,
                         user_id=users[_SUPER].id, school_id="alpha", username=users[_SUPER].username,
                         name="Ranking fixture"),
        ])
        for key in (_SUPER, _MANAGER, _VISITOR, _DISABLED, _DELETED, _TEACHER):
            user = users[key]
            session.add(AuthSession(
                token_hash=sha256_hex(_cookie_token(key)), id=f"fixture-session-{user.id}",
                owner_key=key, user_id=user.id, school_id=user.school_id, username=user.username,
                expires_at=now + timedelta(days=1),
            ))
        session.add_all([
            _bucket("alpha:current-pupil", _FIRST_DAY, visits=1, opens=1, uses=1),
            _bucket("alpha:current-pupil", visits=2, opens=1, uses=2),
            _bucket("alpha:current-pupil", shard=1, opens=1, uses=3),
            _bucket(_VISITOR, visits=4),
            _bucket("beta:current-pupil", _FIRST_DAY, visits=2, opens=1, uses=4),
            _bucket(_TEACHER, visits=1, opens=2, uses=2),
            _bucket("alder:pupil-0", _LATER_DAY, visits=2, opens=3, uses=9),
            # Historical buckets must not reintroduce excluded accounts or schools.
            *[_bucket(key, visits=90, opens=90, uses=90) for key in (_SUPER, _DISABLED, _DELETED)],
            *[_bucket(f"{school.id}:excluded-pupil", visits=90, opens=90, uses=90) for school in excluded],
            _bucket("alpha:current-pupil", school_id="beta", shard=2, uses=90),
        ])


@pytest_asyncio.fixture
async def ranking_client(tmp_path: Path) -> AsyncIterator[httpx.AsyncClient]:
    dsn = f"sqlite+aiosqlite:///{tmp_path / 'activity-ranking.db'}"
    settings = Settings(
        environment="test", database_url=dsn, blob_storage_dir=tmp_path / "blobs",
        public_url=_BASE_URL, trusted_hosts=("testserver",), require_physics_runtime=False,
    )
    engine = create_async_engine(dsn, execution_options={"schema_translate_map": {"physicsos_product": None}})
    db = Database(settings, engine=engine)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all, tables=[
                AuthSchool.__table__, AuthUser.__table__, AuthAccountDeletion.__table__,
                AuthSession.__table__, AuthApiToken.__table__, ActivityBucket.__table__,
            ])
        await _seed(db)
        app = create_app(settings, database=db, auth_provider=NativeIdentityProvider(db))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=_BASE_URL) as client:
            yield client
    finally:
        await engine.dispose()


def _owner_header(owner_key: str) -> str:
    school_id, username = owner_key.split(":", 1)
    return quote(json.dumps({"schoolId": school_id, "username": username}))


async def _get(
    client: httpx.AsyncClient, *, actor: str | None = _SUPER, headers: dict[str, str] | None = None,
    **params: str | int,
) -> httpx.Response:
    request_headers = dict(headers or {})
    if actor is not None:
        request_headers["Cookie"] = f"{SESSION_COOKIE_NAME}={_cookie_token(actor)}"
    return await client.get(
        _RANKING_URL, headers=request_headers, params={"days": 2, "to": _LAST_DAY, **params},
    )


def _ok(response: httpx.Response) -> dict[str, Any]:
    assert response.status_code == 200, response.text
    payload = response.json()
    assert isinstance(payload, dict)
    return payload


def _school_ranks(payload: dict[str, Any]) -> list[tuple[str, int]]:
    return [(row["schoolId"], row["rank"]) for row in payload["rows"]]


async def test_school_ranking_names_logos_and_eligible_activity(ranking_client: httpx.AsyncClient) -> None:
    result = _ok(await _get(ranking_client))
    assert result["scope"] == "platform"
    assert (result["from"], result["to"]) == (_FIRST_DAY, _LAST_DAY)
    rows = {row["schoolId"]: row for row in result["rows"]}
    assert {key: row["schoolName"] for key, row in rows.items()} == {
        "alpha": "Ｚeta Academy", "beta": "Beacon School", "alder": "beacon school", "empty": "empty",
    }
    assert {key: row["schoolLogoUrl"] for key, row in rows.items() if "schoolLogoUrl" in row} == {
        "alpha": "/logos/alpha.svg", "alder": "/logos/alder.webp",
    }

    # Alpha has three positive-use buckets but one active user; the visitor is not active.
    fields = ("visits", "opens", "uses", "activeUsers")
    assert {key: tuple(row[field] for field in fields) for key, row in rows.items()} == {
        "alpha": (7, 3, 6, 1), "beta": (3, 3, 6, 2), "alder": (0, 0, 0, 0), "empty": (0, 0, 0, 0),
    }
    assert result["overview"] == {
        "visits": 10, "opens": 6, "uses": 12, "activeUsers": 3, "schools": 4, "adoptedUsers": 7,
    }


async def test_school_ranking_avatars_are_current_aggregates(ranking_client: httpx.AsyncClient) -> None:
    wide_response = await _get(ranking_client)
    wide = _ok(wide_response)
    later = _ok(await _get(ranking_client, days=1, to=_LATER_DAY))
    assert later["overview"] == {
        "visits": 2, "opens": 3, "uses": 9, "activeUsers": 1, "schools": 4, "adoptedUsers": 7,
    }

    snapshots = []
    for result in (wide, later):
        by_school = {}
        for row in result["rows"]:
            avatars = dict(row["avatars"])
            assert avatars.pop("asOf") == result["updatedAt"]
            by_school[row["schoolId"]] = avatars
        snapshots.append(by_school)
    assert snapshots[0] == snapshots[1]

    expected = {
        "alpha": (4, 2, 2, {"silver-greeting": 1, "indigo-reader": 1}),
        "beta": (4, 3, 1, {"pendulum": 2, "batik-star": 1}),
        "alder": (2, 2, 0, {"copper-drum": 2}),
        "empty": (0, 0, 0, {}),
    }
    for school_id, (eligible, adopted, other, counts) in expected.items():
        avatars = snapshots[0][school_id]
        total_users = (avatars["eligibleUsers"], avatars["adoptedUsers"], avatars["otherUsers"])
        assert total_users == (eligible, adopted, other)
        assert [(entry["id"], entry["path"], entry["users"]) for entry in avatars["distribution"]] == [
            (avatar_id, _catalog_path(avatar_id), counts.get(avatar_id, 0)) for avatar_id in _AVATAR_IDS
        ]

    for private_value in ("current-pupil", "legacy-pupil", "visit-only", _LEGACY_INDIGO, "?v=1"):
        assert private_value not in wide_response.text


async def test_school_ranking_keeps_ranks_across_search_and_pages(ranking_client: httpx.AsyncClient) -> None:
    baseline = _ok(await _get(ranking_client))
    assert _school_ranks(baseline) == [("alpha", 1), ("beta", 1), ("alder", 3), ("empty", 3)]

    for query, matches in [("  zETA  ", [("alpha", 1)]), ("AlDeR", [("alder", 3)]), ("no-match", [])]:
        result = _ok(await _get(ranking_client, q=query))
        assert result["total"] == len(matches)
        assert _school_ranks(result) == matches
        assert result["overview"] == baseline["overview"]

    for order, expected in (
        ("asc", [("alder", 3), ("beta", 1), ("empty", 3), ("alpha", 1)]),
        ("desc", [("alpha", 1), ("empty", 3), ("alder", 3), ("beta", 1)]),
    ):
        result = _ok(await _get(ranking_client, sort="schoolName", order=order))
        assert (result["sort"], result["order"]) == ("schoolName", order)
        assert _school_ranks(result) == expected

    for order, expected in (
        ("desc", [("beta", 1), ("alder", 3), ("alpha", 1), ("empty", 3)]),
        ("asc", [("empty", 3), ("alder", 3), ("alpha", 1), ("beta", 1)]),
    ):
        for page in (1, 2):
            result = _ok(await _get(ranking_client, sort="adoptedUsers", order=order, page=page, pageSize=2))
            assert (result["sort"], result["order"]) == ("adoptedUsers", order)
            assert (result["page"], result["pageSize"], result["total"]) == (page, 2, 4)
            offset = (page - 1) * 2
            assert _school_ranks(result) == expected[offset:offset + 2]
            assert result["overview"] == baseline["overview"]


async def test_school_ranking_checks_cookie_scope_and_owner_header(ranking_client: httpx.AsyncClient) -> None:
    manager_header = {_OWNER_HEADER: _owner_header(_MANAGER)}
    for params in ({}, {"schoolId": "alpha"}):
        own = _ok(await _get(ranking_client, actor=_MANAGER, headers=manager_header, **params))
        assert (own["scope"], own["total"], _school_ranks(own)) == ("school", 1, [("alpha", 1)])
        assert own["overview"] == {
            "visits": 7, "opens": 3, "uses": 6, "activeUsers": 1, "schools": 1, "adoptedUsers": 2,
        }

    beta = _ok(await _get(ranking_client, schoolId="beta", headers={_OWNER_HEADER: _owner_header(_SUPER)}))
    assert (beta["scope"], beta["total"], _school_ranks(beta)) == ("school", 1, [("beta", 1)])

    denied = await _get(ranking_client, actor=_MANAGER, headers=manager_header, schoolId="beta")
    assert denied.status_code == 403 and denied.json()["error"]["code"] == "FORBIDDEN"
    for actor in (_VISITOR, _TEACHER):
        denied = await _get(ranking_client, actor=actor, headers={_OWNER_HEADER: _owner_header(actor)})
        assert denied.status_code == 403 and denied.json()["error"]["code"] == "FORBIDDEN"

    for actor in (None, _DISABLED, _DELETED):
        expected_owner = _owner_header(actor or _MANAGER)
        denied = await _get(ranking_client, actor=actor, headers={_OWNER_HEADER: expected_owner})
        assert denied.status_code == 401

    for wrong_owner in (_SUPER, "beta:school-admin"):
        wrong_header = {_OWNER_HEADER: _owner_header(wrong_owner)}
        denied = await _get(ranking_client, actor=_MANAGER, headers=wrong_header)
        assert denied.status_code == 401 and denied.json()["error"]["code"] == "ACCOUNT_CHANGED"
    malformed = await _get(ranking_client, actor=_MANAGER, headers={_OWNER_HEADER: "not-json"})
    assert malformed.status_code == 400 and malformed.json()["error"]["code"] == "BAD_ACCOUNT_HEADER"

    bearer = await _get(ranking_client, actor=None, headers={"Authorization": f"Bearer {_BEARER}"})
    assert bearer.status_code == 403 and bearer.json()["error"]["code"] == "COOKIE_ONLY"
