"""Bounded, deterministic evidence for material claims (not a physics or semantic judge)."""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Iterator, Mapping
from typing import Literal, TypedDict

from physicsos_api.schemas import Citation

_ID = r"[A-Za-z0-9_][A-Za-z0-9._:-]{0,199}"
_TAG = rf"\[cite:{_ID}\]"
_CITE = re.compile(rf"\[cite:({_ID})\]")
# Remove malformed/unknown markers from presentation too. Only _CITE can establish a reference.
_DISPLAY_MARKER = re.compile(r"\[\s*cite\s*:[^\]\r\n]*(?:\]|$)", re.I | re.M)
_TAIL = re.compile(rf"(?P<tags>{_TAG}(?:[ \t]*{_TAG})*)[ \t]*(?P<stop>[。.])?$")
_CLOSERS = "”’」』\""
_END = rf"(?:[。！？!?]|\.(?=$|[\s{_CLOSERS}]|\[cite:))"
# Consume markers atomically (IDs can contain dots). A line break alone cannot detach a qualifier.
_BOUNDARY = re.compile(
    rf"{_TAG}(?:[ \t]*{_TAG})*(?=[ \t]*(?:\r?\n|$))|(?P<inline>{_TAG})"
    rf"|{_END}[{_CLOSERS}]*(?:(?:[ \t]*{_TAG})+(?:[ \t]*[。.])?)?"
)
_QUOTED = re.compile(r"(?:(?:资料|教材)?原文[：:]\s*)?(?:“([^“”]+)”|「([^「」]+)」|\"([^\"]+)\")")
_MAX_CARDS = 12


class SupportedClaim(TypedDict):
    claimIndex: int  # One-based, in answer order; never copy model prose into metadata.
    chunkIds: list[str]


class CitationEvidence(TypedDict):
    status: Literal["supported", "partial", "unverified"]
    claimCount: int
    supportedClaimCount: int
    retrievedCount: int
    claimedChunkIds: list[str]
    supportedClaims: list[SupportedClaim]


def material_references(records: Iterable[tuple[bool, str]]) -> tuple[dict[str, Citation], set[str]]:
    """Every exposed hit needs a stable access reference, even if the model never cites it."""
    seen: dict[str, Citation] = {}
    turn_ids: set[str] = set()
    for in_turn, content in records:
        items = json.loads(content)
        if not isinstance(items, list):
            raise ValueError("invalid material response")
        for item in items:
            if not isinstance(item, dict):
                raise ValueError("missing material reference")
            ref = Citation.model_validate(item.get("citation"))
            if item.get("excerpt", ref.quote) != ref.quote or seen.get(ref.chunk_id, ref) != ref:
                raise ValueError("inconsistent material reference")
            seen[ref.chunk_id] = ref
            if in_turn:
                turn_ids.add(ref.chunk_id)
    return seen, turn_ids


def strip_markers(text: str) -> str:
    return _DISPLAY_MARKER.sub("", text).strip()


def _units(text: str) -> Iterator[str]:
    start = 0
    for match in _BOUNDARY.finditer(text):
        if match["inline"]:
            continue
        if part := text[start : match.end()].strip():
            yield part
        start = match.end()
    if rest := text[start:].strip():
        yield rest


def _statement(value: str) -> str:
    # Do not fold case, signs, units, numbers, internal whitespace, questions or conditions.
    value = value.strip()
    return value[:-1].rstrip() if value.endswith(("。", ".")) else value


def _supports(claim: str, citation: Citation) -> bool:
    claim = _statement(claim)
    if len(claim) < 4 or not any(ch.isalpha() for ch in claim) or _DISPLAY_MARKER.search(claim):
        return False
    if claim.endswith(("?", "？")):
        return False
    if claim == _statement(citation.quote):
        return True
    # A bare assertion cannot cherry-pick a conditional, negated example, or corrected misconception.
    # For a literal quotation the provable claim is narrower: the source contains this whole sentence.
    quoted = _QUOTED.fullmatch(claim)
    if not quoted:
        return False
    excerpt = _statement(next(part for part in quoted.groups() if part is not None))
    return bool(excerpt) and any(excerpt == _statement(part) for part in _units(citation.quote))


def evaluate_citations(text: str, current: Mapping[str, Citation]) -> CitationEvidence:
    """Bind suffix markers to whole claims using freshly resolved, canonical source quotes only."""
    claimed: dict[str, None] = {}
    supported: list[SupportedClaim] = []
    count = 0
    for count, unit in enumerate(_units(text) if strip_markers(text) else (), start=1):
        tail = _TAIL.search(unit)
        if not tail:
            continue
        body = unit[: tail.start()].rstrip(" \t")
        if body.endswith(("\r", "\n")):
            continue
        ids = list(dict.fromkeys(_CITE.findall(tail["tags"])))
        # An unknown / extraneous marker in the same group is not a valid group of attributions.
        if not all(cid in current and _supports(body, current[cid]) for cid in ids):
            continue
        if len(claimed.keys() | set(ids)) > _MAX_CARDS:
            continue
        claimed.update(dict.fromkeys(ids))
        supported.append({"claimIndex": count, "chunkIds": ids})
    status: Literal["supported", "partial", "unverified"] = "unverified"
    if supported:
        status = "supported" if len(supported) == count else "partial"
    return {
        "status": status,
        "claimCount": count,
        "supportedClaimCount": len(supported),
        "retrievedCount": len(current),
        "claimedChunkIds": list(claimed),
        "supportedClaims": supported,
    }
