from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import struct
import time
from collections.abc import Mapping
from typing import Any

from argon2.low_level import Type as Argon2Type
from argon2.low_level import hash_secret_raw
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

_POOL_SALT = b"physicsos.model-pool.v1"
_POOL_INFO = b"aes-256-gcm/key-material"
_POOL_IV_BYTES = 12
_MIN_SECRET_CHARS = 16

_ARGON2_MEMORY_KIB = 65_536
_ARGON2_TIME_COST = 3
_ARGON2_PARALLELISM = 4
_ARGON2_TAG_LEN = 32
_ARGON2_RECORD_RE = re.compile(
    r"^argon2id\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$"
)

_BEARER_RE = re.compile(r"Bearer\s+\S+", re.IGNORECASE)
_SK_RE = re.compile(r"sk-[A-Za-z0-9._-]{6,}")


class CryptoError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def tail_of(value: str) -> str:
    return value if len(value) <= 4 else value[-4:]


def redact_secrets(text: str, max_len: int = 300) -> str:
    collapsed = " ".join(text.split())
    redacted = _SK_RE.sub("sk-[redacted]", _BEARER_RE.sub("Bearer [redacted]", collapsed))
    return redacted if len(redacted) <= max_len else f"{redacted[:max_len]}…"


def derive_pool_cipher_key(secret: str) -> bytes:
    """Derive 32-byte AES-256-GCM key bit-for-bit compatible with Harness model-pool-host."""
    trimmed = secret.strip()
    if len(trimmed) < _MIN_SECRET_CHARS:
        raise CryptoError("POOL_SECRET_TOO_WEAK", f"模型池加密密钥至少需要 {_MIN_SECRET_CHARS} 个字符")
    hkdf = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=_POOL_SALT,
        info=_POOL_INFO,
    )
    return hkdf.derive(trimmed.encode("utf-8"))


def seal_pool_secret(key: bytes, plaintext: str) -> dict[str, str]:
    """Seal an API key with AES-256-GCM in the exact `{iv, tag, data, tail}` wire format."""
    iv = secrets.token_bytes(_POOL_IV_BYTES)
    combined = AESGCM(key).encrypt(iv, plaintext.encode("utf-8"), None)
    ciphertext, tag = combined[:-16], combined[-16:]
    return {
        "iv": base64.b64encode(iv).decode("ascii"),
        "tag": base64.b64encode(tag).decode("ascii"),
        "data": base64.b64encode(ciphertext).decode("ascii"),
        "tail": tail_of(plaintext),
    }


def open_pool_secret(key: bytes, sealed: Mapping[str, Any]) -> str:
    """Decrypt a `{iv, tag, data}` sealed secret; fails closed on mismatch or corruption."""
    try:
        iv = base64.b64decode(str(sealed["iv"]), validate=True)
        tag = base64.b64decode(str(sealed["tag"]), validate=True)
        data = base64.b64decode(str(sealed["data"]), validate=True)
        plaintext = AESGCM(key).decrypt(iv, data + tag, None).decode("utf-8")
        if not plaintext.strip():
            raise ValueError("empty plaintext")
        return plaintext
    except Exception as error:
        raise CryptoError(
            "KEY_DECRYPT_FAILED",
            "密钥解密失败：部署密钥已更换或数据损坏，请在后台重新录入该 key",
        ) from error


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> bytes:
    padding = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(encoded + padding)


def hash_password(password: str) -> str:
    """Hash a password in Harness auth-host PHC-style argon2id format."""
    nonce = secrets.token_bytes(16)
    digest = hash_secret_raw(
        secret=password.encode("utf-8"),
        salt=nonce,
        time_cost=_ARGON2_TIME_COST,
        memory_cost=_ARGON2_MEMORY_KIB,
        parallelism=_ARGON2_PARALLELISM,
        hash_len=_ARGON2_TAG_LEN,
        type=Argon2Type.ID,
        version=19,
    )
    return (
        f"argon2id$v=19$m={_ARGON2_MEMORY_KIB},t={_ARGON2_TIME_COST},"
        f"p={_ARGON2_PARALLELISM}${_b64url_encode(nonce)}${_b64url_encode(digest)}"
    )


def verify_password(password: str, stored: str) -> bool:
    """Verify a password against Harness auth-host PHC-style argon2id record (constant-time)."""
    match = _ARGON2_RECORD_RE.fullmatch(stored)
    if match is None:
        return False
    version = int(match.group(1))
    memory_kib = int(match.group(2))
    time_cost = int(match.group(3))
    parallelism = int(match.group(4))
    if version != 19 or memory_kib < 8 or time_cost < 1 or parallelism < 1:
        return False
    try:
        nonce = _b64url_decode(match.group(5))
        expected = _b64url_decode(match.group(6))
        if len(nonce) < 8 or len(expected) < 16:
            return False
        actual = hash_secret_raw(
            secret=password.encode("utf-8"),
            salt=nonce,
            time_cost=time_cost,
            memory_cost=memory_kib,
            parallelism=parallelism,
            hash_len=len(expected),
            type=Argon2Type.ID,
            version=version,
        )
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def generate_totp_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).rstrip(b"=").decode("ascii")


def _decode_base32(value: str) -> bytes:
    cleaned = re.sub(r"[\s-]+", "", value.upper()).rstrip("=")
    if not cleaned or re.search(r"[^A-Z2-7]", cleaned):
        raise ValueError("invalid base32 value")
    padding = "=" * (-len(cleaned) % 8)
    return base64.b32decode(cleaned + padding, casefold=False)


def totp_code(secret: str, *, at_ms: int | None = None, digits: int = 6) -> str:
    if not 6 <= digits <= 8:
        raise ValueError("TOTP digits must be between 6 and 8")
    now_ms = int(time.time() * 1000) if at_ms is None else at_ms
    counter = now_ms // 1000 // 30
    key = _decode_base32(secret)
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code_int = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % (10**digits)
    return f"{code_int:0{digits}d}"


def verify_totp_code(secret: str, code: str, *, at_ms: int | None = None, step_drift: int = 1) -> bool:
    if not re.fullmatch(r"\d{6}", code):
        return False
    now_ms = int(time.time() * 1000) if at_ms is None else at_ms
    for offset in range(-step_drift, step_drift + 1):
        expected = totp_code(secret, at_ms=now_ms + offset * 30_000)
        if hmac.compare_digest(code, expected):
            return True
    return False


def sha256_hex(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def new_session_token() -> str:
    return _b64url_encode(secrets.token_bytes(32))


def new_api_token() -> tuple[str, str]:
    raw = f"pso_{_b64url_encode(secrets.token_bytes(32))}"
    return raw, sha256_hex(raw)


def new_invite_code() -> tuple[str, str]:
    raw = f"inv_{_b64url_encode(secrets.token_bytes(24))}"
    return raw, sha256_hex(raw)
