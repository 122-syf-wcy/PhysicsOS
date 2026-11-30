from __future__ import annotations

import pytest

from physicsos_api.agent.models import normalize_openai_base_url
from physicsos_api.core.crypto import (
    CryptoError,
    derive_pool_cipher_key,
    generate_totp_secret,
    hash_password,
    new_api_token,
    new_invite_code,
    new_session_token,
    open_pool_secret,
    redact_secrets,
    seal_pool_secret,
    sha256_hex,
    totp_code,
    verify_password,
    verify_totp_code,
)


def test_pool_hkdf_aes_gcm_roundtrip_and_fail_closed() -> None:
    secret = "super-secret-deployment-key-0123456789"
    key = derive_pool_cipher_key(secret)
    assert len(key) == 32
    sealed = seal_pool_secret(key, "synthetic-provider-fixture-9876")
    assert sealed["tail"] == "9876"
    assert set(sealed.keys()) == {"iv", "tag", "data", "tail"}
    assert open_pool_secret(key, sealed) == "synthetic-provider-fixture-9876"

    wrong_key = derive_pool_cipher_key("another-secret-deployment-key-987654321")
    with pytest.raises(CryptoError) as exc_info:
        open_pool_secret(wrong_key, sealed)
    assert exc_info.value.code == "KEY_DECRYPT_FAILED"

    with pytest.raises(CryptoError) as weak_exc:
        derive_pool_cipher_key("short")
    assert weak_exc.value.code == "POOL_SECRET_TOO_WEAK"


def test_argon2id_phc_format_and_verification() -> None:
    encoded = hash_password("PhysicsOS#2026!")
    assert encoded.startswith("argon2id$v=19$m=65536,t=3,p=4$")
    assert verify_password("PhysicsOS#2026!", encoded) is True
    assert verify_password("WrongPassword", encoded) is False
    assert verify_password("PhysicsOS#2026!", "malformed-hash") is False


def test_totp_and_opaque_credentials() -> None:
    # RFC 6238 SHA-1 test vector: ASCII "12345678901234567890" -> base32 GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
    rfc_secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    assert totp_code(rfc_secret, at_ms=59_000, digits=8) == "94287082"
    assert totp_code(rfc_secret, at_ms=1_111_111_109_000, digits=8) == "07081804"

    secret = generate_totp_secret()
    now_ms = 1_760_000_000_000
    code = totp_code(secret, at_ms=now_ms)
    assert len(code) == 6
    assert verify_totp_code(secret, code, at_ms=now_ms) is True
    assert verify_totp_code(secret, code, at_ms=now_ms + 30_000) is True
    assert verify_totp_code(secret, "000000", at_ms=now_ms) is (code == "000000")

    raw_api, hash_api = new_api_token()
    assert raw_api.startswith("pso_")
    assert sha256_hex(raw_api) == hash_api
    raw_inv, hash_inv = new_invite_code()
    assert raw_inv.startswith("inv_")
    assert sha256_hex(raw_inv) == hash_inv
    assert len(new_session_token()) >= 40


def test_normalize_base_url_and_redact() -> None:
    assert normalize_openai_base_url("https://ultrarouter.org") == "https://ultrarouter.org/v1"
    assert normalize_openai_base_url("https://ultrarouter.org/") == "https://ultrarouter.org/v1"
    assert normalize_openai_base_url("https://api.example.com/v1/") == "https://api.example.com/v1"
    assert (
        normalize_openai_base_url("https://api.example.com/openai/v2/") == "https://api.example.com/openai/v2"
    )
    assert "sk-[redacted]" in redact_secrets("failed auth Bearer tok123 sk-abcdef123456")
    assert "Bearer [redacted]" in redact_secrets("failed auth Bearer tok123 sk-abcdef123456")
