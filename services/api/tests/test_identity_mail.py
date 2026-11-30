from __future__ import annotations

from email.message import EmailMessage
from pathlib import Path
from typing import Any

import pytest
from pydantic import SecretStr

from physicsos_api.core.config import Settings
from physicsos_api.identity import mail


def test_read_mail_config_returns_none_when_unconfigured() -> None:
    settings = Settings(database_url=SecretStr("sqlite+aiosqlite:///:memory:"))
    assert mail.read_mail_config(settings) is None


def test_read_mail_config_reads_private_secret_files(tmp_path: Path) -> None:
    user_file = tmp_path / "smtp_user"
    pass_file = tmp_path / "smtp_pass"
    user_file.write_text("noreply@qq.com\n", encoding="utf-8")
    pass_file.write_text("auth-code-123\n", encoding="utf-8")
    user_file.chmod(0o600)
    pass_file.chmod(0o600)

    settings = Settings(
        database_url=SecretStr("sqlite+aiosqlite:///:memory:"),
        smtp_user_file=user_file,
        smtp_password_file=pass_file,
        smtp_host="smtp.qq.com",
        smtp_port=465,
        public_url="https://physics.dongsiwei.com",
    )
    cfg = mail.read_mail_config(settings)
    assert cfg is not None
    assert cfg.host == "smtp.qq.com"
    assert cfg.port == 465
    assert cfg.user == "noreply@qq.com"
    assert cfg.password == "auth-code-123"
    assert cfg.site_url == "https://physics.dongsiwei.com"


def test_build_approved_email_escapes_html_and_includes_qr() -> None:
    cfg = mail.MailConfig(
        host="smtp.qq.com",
        port=465,
        user="noreply@qq.com",
        password="secret",
        from_name="PhysicsOS",
        site_url="https://physics.dongsiwei.com",
    )
    msg = mail.build_approved_email(
        cfg,
        mail.ApprovedNotice(
            to="student@example.com",
            username="flying",
            display_name="jt<script>",
            school_name="武汉理工大学",
        ),
    )
    assert msg["Subject"] == "PhysicsOS 账号已通过审核：武汉理工大学"
    assert msg["To"] == "student@example.com"
    plain_part = msg.get_body(preferencelist=("plain",))
    html_part = msg.get_body(preferencelist=("html",))
    assert plain_part is not None
    assert html_part is not None
    plain_text = plain_part.get_content()
    html_text = html_part.get_content()
    assert "武汉理工大学" in plain_text
    assert "1129665992" in plain_text
    assert "jt&lt;script&gt;" in html_text
    assert "https://physics.dongsiwei.com/physicsos/community/qq-group-1129665992.jpg" in html_text


@pytest.mark.asyncio
async def test_send_approval_email_success_and_best_effort_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    sent_messages: list[EmailMessage] = []

    def fake_send(
        config: mail.MailConfig,
        message: EmailMessage,
        *,
        socket_timeout_seconds: float = 20.0,
    ) -> None:
        assert config.host == "smtp.qq.com"
        assert socket_timeout_seconds == 20.0
        sent_messages.append(message)

    monkeypatch.setattr(mail, "send_mail_sync", fake_send)
    settings = Settings(
        database_url=SecretStr("sqlite+aiosqlite:///:memory:"),
        smtp_user=SecretStr("sender@qq.com"),
        smtp_password=SecretStr("app-password"),
    )
    notice = mail.ApprovedNotice(
        to="student@example.com",
        username="flying",
        display_name="jt",
        school_name="武汉理工大学",
    )
    ok, err = await mail.send_approval_email(settings, notice)
    assert ok is True
    assert err is None
    assert len(sent_messages) == 1

    def failing_send(*_args: Any, **_kwargs: Any) -> None:
        raise RuntimeError("smtp auth failed")

    monkeypatch.setattr(mail, "send_mail_sync", failing_send)
    ok2, err2 = await mail.send_approval_email(settings, notice)
    assert ok2 is False
    assert err2 is not None and "smtp auth failed" in err2
