from __future__ import annotations

import re
from typing import Any
from unicodedata import normalize
from urllib.parse import urlsplit

from sqlalchemy import and_, case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from physicsos_api.identity.models import AuthAccountDeletion, AuthSchool, AuthUser
from physicsos_api.teaching.models import ActivityBucket

# Keep IDs and labels in sync with the product-ui Guizhou v1 avatar catalog.
_AVATARS = (
    ("silver-greeting", "银饰迎新"), ("indigo-reader", "靛蓝读书"),
    ("butterfly-light", "蝶光绣纹"), ("pendulum", "摆球探索"),
    ("batik-star", "蜡染星图"), ("mountain-sound", "山水听音"),
    ("lens-maker", "透镜小匠"), ("copper-drum", "铜鼓节律"),
    ("green-wave", "青绿涟漪"), ("red-embroidery", "绛红绣纹"),
    ("silver-moon", "银月静思"), ("discovery", "灵感发现"),
)
_AVATAR_PATHS = {
    avatar_id: (f"/physicsos/avatars/guizhou-v1/{avatar_id}-192.webp", f"/physicsos/avatars/{avatar_id}.png")
    for avatar_id, _ in _AVATARS
}
_LOGO_PATH = re.compile(
    r"/(?:[a-z0-9_-]+/)*[a-z0-9_-][a-z0-9_.-]*\.(?:avif|gif|jpe?g|png|webp|svg)", re.ASCII | re.I,
)
_ACTIVITY_FIELDS = ("visits", "opens", "uses", "activeUsers")
_INELIGIBLE_SCHOOL_MARKERS = ("mergedInto", "rosterAliasOf", "archivedAt")


def _logo_path(value: str | None, public_url: str) -> str | None:
    if not value:
        return None
    value = value.strip()
    if _LOGO_PATH.fullmatch(value):
        return value
    try:
        source, site = urlsplit(value), urlsplit(public_url)
    except ValueError:
        return None
    if (
        source.scheme in {"http", "https"} and source.scheme == site.scheme
        and source.netloc.lower() == site.netloc.lower()
        and not source.query and not source.fragment
        and _LOGO_PATH.fullmatch(source.path)
    ):
        return source.path
    return None


def _name_key(value: str) -> str:
    return normalize("NFKC", value).casefold()


async def query_school_ranking(
    session: AsyncSession, *, school_id: str | None, start_day: str, end_day: str,
    as_of: str, public_url: str, q: str | None, page: int, page_size: int, sort: str, order: str,
) -> dict[str, Any]:
    school_query = select(
        AuthSchool.id.label("school_id"), AuthSchool.name, AuthSchool.logo_url, AuthSchool.extra_json,
    ).where(
        AuthSchool.status == "active", AuthSchool.review_state.is_(None),
        *(AuthSchool.extra_json[key].as_string().is_(None) for key in _INELIGIBLE_SCHOOL_MARKERS),
    )
    if school_id is not None:
        school_query = school_query.where(AuthSchool.id == school_id)
    schools = school_query.cte("ranking_schools")
    eligible = select(AuthUser.school_id, AuthUser.owner_key, AuthUser.avatar_url).join(
        schools, schools.c.school_id == AuthUser.school_id,
    ).where(
        AuthUser.status == "active", AuthUser.role != "SUPER_ADMIN",
        ~select(AuthAccountDeletion.id).where(AuthAccountDeletion.owner_key == AuthUser.owner_key).exists(),
    ).cte("ranking_accounts")

    # Aggregate the two sources separately so a user's activity never multiplies their avatar count.
    activity = select(
        ActivityBucket.school_id,
        func.sum(ActivityBucket.visits).label("visits"),
        func.sum(ActivityBucket.opens).label("opens"),
        func.sum(ActivityBucket.uses).label("uses"),
        func.count(case((ActivityBucket.uses > 0, ActivityBucket.owner_key)).distinct()).label("activeUsers"),
    ).join(
        eligible,
        and_(
            eligible.c.school_id == ActivityBucket.school_id,
            eligible.c.owner_key == ActivityBucket.owner_key,
        ),
    ).where(
        ActivityBucket.day.between(start_day, end_day),
    ).group_by(ActivityBucket.school_id).subquery()
    avatars = select(
        eligible.c.school_id,
        func.count().label("eligible_users"),
        *(func.count().filter(eligible.c.avatar_url.in_(paths)).label(avatar_id)
          for avatar_id, paths in _AVATAR_PATHS.items()),
    ).group_by(eligible.c.school_id).subquery()
    statement = select(
        schools, *(activity.c[name] for name in _ACTIVITY_FIELDS),
        avatars.c.eligible_users, *(avatars.c[avatar_id] for avatar_id, _ in _AVATARS),
    ).select_from(schools).outerjoin(activity, activity.c.school_id == schools.c.school_id).outerjoin(
        avatars, avatars.c.school_id == schools.c.school_id,
    )

    rows = []
    overview = {key: 0 for key in (*_ACTIVITY_FIELDS, "schools", "adoptedUsers")}
    for row in (await session.execute(statement)).mappings():
        metadata = row["extra_json"]
        canonical = metadata.get("canonicalName") if isinstance(metadata, dict) else None
        canonical_name = canonical.strip() if isinstance(canonical, str) else ""
        school_name = canonical_name or row["name"].strip() or row["school_id"]
        logo = _logo_path(row["logo_url"], public_url)
        counts = {key: row[key] or 0 for key in _ACTIVITY_FIELDS}
        distribution = [
            {
                "id": avatar_id, "label": label, "path": _AVATAR_PATHS[avatar_id][0],
                "users": row[avatar_id] or 0,
            }
            for avatar_id, label in _AVATARS
        ]
        adopted = sum(item["users"] for item in distribution)
        eligible_users = row["eligible_users"] or 0
        rows.append({
            "schoolId": row["school_id"], "schoolName": school_name,
            **({"schoolLogoUrl": logo} if logo is not None else {}),
            **counts,
            "avatars": {
                "asOf": as_of, "eligibleUsers": eligible_users, "adoptedUsers": adopted,
                "otherUsers": eligible_users - adopted, "distribution": distribution,
            },
        })
        for key, count in counts.items():
            overview[key] += count
        overview["schools"] += 1
        overview["adoptedUsers"] += adopted

    # Uses alone determines rank. School ID always breaks ties in the display order.
    rows.sort(key=lambda row: (-row["uses"], row["schoolId"]))
    rank, previous_uses = 0, None
    for index, row in enumerate(rows, start=1):
        if row["uses"] != previous_uses:
            rank, previous_uses = index, row["uses"]
        row["rank"] = rank

    needle = _name_key((q or "").strip())
    matches = [
        row for row in rows
        if needle in _name_key(row["schoolName"]) or needle in _name_key(row["schoolId"])
    ]
    sort_key = sort if sort in {*_ACTIVITY_FIELDS, "adoptedUsers", "schoolName"} else "uses"
    ascending = order == "asc"

    def sort_value(row: dict[str, Any]) -> int | str:
        if sort_key == "schoolName":
            return _name_key(row["schoolName"])
        if sort_key == "adoptedUsers":
            return int(row["avatars"]["adoptedUsers"])
        return int(row[sort_key])

    matches.sort(key=lambda row: row["schoolId"])
    matches.sort(key=sort_value, reverse=not ascending)
    offset = (page - 1) * page_size
    return {
        "scope": "school" if school_id is not None else "platform",
        "total": len(matches), "page": page, "pageSize": page_size,
        "sort": sort_key, "order": "asc" if ascending else "desc",
        "overview": overview, "rows": matches[offset : offset + page_size],
    }
