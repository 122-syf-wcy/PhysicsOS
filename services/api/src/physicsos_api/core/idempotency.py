from __future__ import annotations

import hashlib


def idempotency_key(legacy_key: str, payload: bytes) -> str:
    """Compute a stable SHA-256 idempotency digest over legacy_key and payload hash."""
    payload_digest = hashlib.sha256(payload).hexdigest().encode("ascii")
    return hashlib.sha256(legacy_key.encode("utf-8") + b"\0" + payload_digest).hexdigest()
