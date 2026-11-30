"""Minimal stdlib SMTP submission client for PhysicsOS account decision notifications."""

from __future__ import annotations

import asyncio
import html
import logging
import smtplib
import ssl
from dataclasses import dataclass
from email.message import EmailMessage
from email.utils import formataddr, make_msgid
from urllib.parse import urljoin

from physicsos_api.core.config import Settings

logger = logging.getLogger(__name__)

_FONT_STACK = (
    "-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC',"
    "'Hiragino Sans GB','Microsoft YaHei',sans-serif"
)
_QQ_GROUP_NUMBER = "1129665992"
_QQ_GROUP_QR_PATH = "/physicsos/community/qq-group-1129665992.jpg"


@dataclass(frozen=True)
class MailConfig:
    host: str
    port: int
    user: str
    password: str
    from_name: str
    site_url: str


@dataclass(frozen=True)
class ApprovedNotice:
    to: str
    username: str
    display_name: str
    school_name: str


def read_mail_config(settings: Settings) -> MailConfig | None:
    """Resolve SMTP configuration from Settings, returning None when not configured."""
    try:
        user = (settings.resolved_smtp_user() or "").strip()
        password = (settings.resolved_smtp_password() or "").strip()
    except ValueError as exc:
        logger.warning("smtp_config_invalid: %s", exc)
        return None
    if not user or not password:
        return None
    host = (settings.smtp_host or "smtp.qq.com").strip() or "smtp.qq.com"
    port = settings.smtp_port if 1 <= settings.smtp_port <= 65535 else 465
    from_name = (settings.smtp_from_name or "PhysicsOS").strip() or "PhysicsOS"
    site_url = (
        (settings.public_url or "https://physics.dongsiwei.com").strip()
        or "https://physics.dongsiwei.com"
    )
    return MailConfig(
        host=host,
        port=port,
        user=user,
        password=password,
        from_name=from_name,
        site_url=site_url,
    )


def _detail_row(label: str, value: str, *, last: bool = False) -> str:
    pad_bottom = "0" if last else "14px"
    label_style = (
        f"padding:0 0 {pad_bottom} 0;font-size:13px;line-height:20px;"
        "color:#8a8f98;white-space:nowrap;vertical-align:top;width:88px;"
    )
    val_style = (
        f"padding:0 0 {pad_bottom} 0;font-size:14px;line-height:20px;"
        "color:#1b1f24;font-weight:600;vertical-align:top;word-break:break-all;"
    )
    return (
        "              <tr>\n"
        f'                <td style="{label_style}">{label}</td>\n'
        f'                <td style="{val_style}">{value}</td>\n'
        "              </tr>"
    )


def build_approved_email(config: MailConfig, notice: ApprovedNotice) -> EmailMessage:
    """Compose the PhysicsOS branded approval email (plain text + HTML)."""
    site_base = config.site_url.rstrip("/") + "/"
    group_qr_url = urljoin(site_base, _QQ_GROUP_QR_PATH.lstrip("/"))
    password_hint = "你在注册时设置的密码"

    subject = f"PhysicsOS 账号已通过审核：{notice.school_name}"
    text_body = "\n".join(
        [
            f"{notice.display_name} 同学，你好：",
            "",
            f"你申请的学校「{notice.school_name}」已经通过 PhysicsOS 管理员审核，",
            "你的账号也已开通，现在可以登录了。",
            "",
            f"登录地址：{config.site_url}",
            f"账号：{notice.username}",
            f"密码：{password_hint}",
            "",
            "如果忘记了密码，可以在登录页点「忘记密码」提交重置申请，",
            "管理员处理后会与你联系。",
            "",
            f"欢迎加入 PhysicsOS 公益QQ群：{_QQ_GROUP_NUMBER}，与老师和同学一起交流物理学习。",
            f"群二维码：{group_qr_url}",
            "",
            "—— PhysicsOS",
        ]
    )

    esc_name = html.escape(notice.display_name, quote=True)
    esc_school = html.escape(notice.school_name, quote=True)
    esc_username = html.escape(notice.username, quote=True)
    esc_site = html.escape(config.site_url, quote=True)
    esc_qr = html.escape(group_qr_url, quote=True)

    rows_html = "\n".join(
        [
            _detail_row("学校", esc_school),
            _detail_row("账号", esc_username),
            _detail_row("密码", password_hint, last=True),
        ]
    )

    card_style = (
        "width:100%;max-width:600px;background-color:#ffffff;"
        "border-radius:16px;overflow:hidden;box-shadow:0 1px 3px rgba(16,24,40,0.08);"
    )
    band_style = (
        "padding:26px 32px;background-color:#0f172a;"
        "background-image:linear-gradient(135deg,#111c33 0%,#1d3557 100%);"
    )
    brand_style = (
        f"font-family:{_FONT_STACK};font-size:18px;line-height:24px;"
        "font-weight:700;color:#ffffff;letter-spacing:0.2px;"
    )
    badge_style = (
        f"padding:6px 12px;border-radius:999px;background-color:#e7f6ec;"
        f"font-family:{_FONT_STACK};font-size:12px;line-height:16px;"
        "font-weight:600;color:#1a7f43;"
    )
    cta_style = (
        f"display:inline-block;padding:13px 28px;font-family:{_FONT_STACK};"
        "font-size:14px;line-height:20px;font-weight:600;color:#ffffff;"
        "text-decoration:none;border-radius:10px;"
    )
    qr_td_style = (
        f"padding:24px 32px 0 32px;font-family:{_FONT_STACK};"
        "font-size:14px;line-height:24px;color:#344054;"
    )
    note_style = (
        f"padding-top:18px;font-family:{_FONT_STACK};"
        "font-size:13px;line-height:22px;color:#6b7280;"
    )
    footer_style = (
        f"padding:24px 32px 28px 32px;font-family:{_FONT_STACK};"
        "font-size:12px;line-height:18px;color:#98a2b3;"
    )
    creds_box = (
        "background-color:#f7f9fc;border:1px solid #e6eaf2;border-radius:12px;"
    )

    html_body = "\n".join(
        [
            "<!doctype html>",
            '<html lang="zh-CN">',
            "<head>",
            '<meta charset="utf-8">',
            '<meta name="viewport" content="width=device-width,initial-scale=1">',
            '<meta name="color-scheme" content="light only">',
            "<title>PhysicsOS 账号已通过审核</title>",
            "</head>",
            '<body style="margin:0;padding:0;background-color:#eef1f6;-webkit-text-size-adjust:100%;">',
            '  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">',
            "    你申请的学校已通过审核，账号可以登录了。",
            "  </div>",
            '  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"',
            '         style="background-color:#eef1f6;">',
            "    <tr>",
            '      <td align="center" style="padding:32px 16px;">',
            '        <table role="presentation" width="600" cellpadding="0" cellspacing="0"',
            f'               border="0" style="{card_style}">',
            "          <tr>",
            f'            <td style="{band_style}">',
            '              <table role="presentation" width="100%" cellpadding="0"',
            '                     cellspacing="0" border="0">',
            "                <tr>",
            f'                  <td style="{brand_style}">PhysicsOS</td>',
            f'                  <td align="right" style="font-family:{_FONT_STACK};',
            '                      font-size:12px;line-height:18px;color:#9fb3d1;">账号审核结果</td>',
            "                </tr>",
            "              </table>",
            "            </td>",
            "          </tr>",
            "          <tr>",
            '            <td style="padding:32px 32px 0 32px;">',
            '              <table role="presentation" cellpadding="0" cellspacing="0" border="0">',
            f'                <tr><td style="{badge_style}">已通过审核</td></tr>',
            "              </table>",
            "            </td>",
            "          </tr>",
            "          <tr>",
            f'            <td style="padding:18px 32px 0 32px;font-family:{_FONT_STACK};">',
            '              <h1 style="margin:0;font-size:22px;line-height:32px;',
            '                  font-weight:700;color:#0f172a;">欢迎加入 PhysicsOS</h1>',
            '              <p style="margin:12px 0 0 0;font-size:14px;line-height:24px;',
            '                 color:#4a5568;">',
            f'                {esc_name} 同学，你好：你申请的学校「',
            f'<strong style="color:#1b1f24;font-weight:600;">{esc_school}</strong>',
            "」已经通过平台管理员审核，账号也已开通，现在可以登录了。",
            "              </p>",
            "            </td>",
            "          </tr>",
            "          <tr>",
            '            <td style="padding:24px 32px 0 32px;">',
            '              <table role="presentation" width="100%" cellpadding="0" cellspacing="0"',
            f'                     border="0" style="{creds_box}">',
            "                <tr>",
            f'                  <td style="padding:20px 20px 18px 20px;font-family:{_FONT_STACK};">',
            '                    <table role="presentation" width="100%" cellpadding="0"',
            '                           cellspacing="0" border="0">',
            rows_html,
            "                    </table>",
            "                  </td>",
            "                </tr>",
            "              </table>",
            "            </td>",
            "          </tr>",
            "          <tr>",
            '            <td align="left" style="padding:24px 32px 0 32px;">',
            '              <table role="presentation" cellpadding="0" cellspacing="0" border="0">',
            "                <tr>",
            '                  <td align="center" style="border-radius:10px;background-color:#2563eb;">',
            f'                    <a href="{esc_site}" style="{cta_style}">进入 PhysicsOS</a>',
            "                  </td>",
            "                </tr>",
            "              </table>",
            f'              <p style="margin:14px 0 0 0;font-family:{_FONT_STACK};',
            '                 font-size:12px;line-height:20px;color:#8a8f98;">',
            f'                按钮无法点击时，请打开 <a href="{esc_site}"',
            f'                   style="color:#2563eb;text-decoration:none;">{esc_site}</a>',
            "              </p>",
            "            </td>",
            "          </tr>",
            "          <tr>",
            f'            <td style="{qr_td_style}">',
            f'              <p style="margin:0 0 12px;">欢迎加入 PhysicsOS 公益QQ群：'
            f"<strong>{_QQ_GROUP_NUMBER}</strong>，与老师和同学一起交流物理学习。</p>",
            f'              <img src="{esc_qr}" width="240"',
            f'                   alt="PhysicsOS 公益QQ群 {_QQ_GROUP_NUMBER} 二维码"',
            '                   style="display:block;width:240px;max-width:100%;height:auto;border:0;">',
            f'              <p style="margin:8px 0 0;font-size:12px;">'
            f"如邮件未显示图片，可直接搜索群号 {_QQ_GROUP_NUMBER}。</p>",
            "            </td>",
            "          </tr>",
            "          <tr>",
            '            <td style="padding:24px 32px 0 32px;">',
            '              <table role="presentation" width="100%" cellpadding="0" cellspacing="0"',
            '                     border="0" style="border-top:1px solid #e6eaf2;">',
            "                <tr>",
            f'                  <td style="{note_style}">',
            "                    忘记了密码？在登录页点「忘记密码」提交重置申请，"
            "管理员处理后会与你联系。<br>",
            "                    这封邮件由系统自动发送，请勿直接回复。",
            "                  </td>",
            "                </tr>",
            "              </table>",
            "            </td>",
            "          </tr>",
            "          <tr>",
            f'            <td style="{footer_style}">PhysicsOS 物理学习平台</td>',
            "          </tr>",
            "        </table>",
            "      </td>",
            "    </tr>",
            "  </table>",
            "</body>",
            "</html>",
        ]
    )

    msg = EmailMessage()
    domain = config.user.split("@", 1)[1] if "@" in config.user else "physicsos.local"
    msg["From"] = formataddr((config.from_name, config.user))
    msg["To"] = notice.to
    msg["Subject"] = subject
    msg["Message-ID"] = make_msgid(domain=domain)
    msg.set_content(text_body, subtype="plain", charset="utf-8", cte="base64")
    msg.add_alternative(html_body, subtype="html", charset="utf-8", cte="base64")
    return msg


def send_mail_sync(
    config: MailConfig,
    message: EmailMessage,
    *,
    socket_timeout_seconds: float = 20.0,
) -> None:
    """Deliver one message synchronously via SMTPS (465) or STARTTLS (other ports)."""
    ctx = ssl.create_default_context()
    if config.port == 465:
        with smtplib.SMTP_SSL(
            config.host, config.port, timeout=socket_timeout_seconds, context=ctx
        ) as client:
            client.login(config.user, config.password)
            client.send_message(message, from_addr=config.user, to_addrs=[str(message["To"])])
    else:
        with smtplib.SMTP(config.host, config.port, timeout=socket_timeout_seconds) as client:
            client.ehlo()
            client.starttls(context=ctx)
            client.ehlo()
            client.login(config.user, config.password)
            client.send_message(message, from_addr=config.user, to_addrs=[str(message["To"])])


async def send_approval_email(
    settings: Settings,
    notice: ApprovedNotice,
    *,
    socket_timeout_seconds: float = 20.0,
) -> tuple[bool, str | None]:
    """Best-effort send an approval notice; never raises so account activation is never rolled back."""
    recipient = notice.to.strip()
    if not recipient or "@" not in recipient or "\r" in recipient or "\n" in recipient:
        return False, "收件邮箱格式无效"
    config = read_mail_config(settings)
    if config is None:
        return False, "未配置发信邮箱，未发送通知"
    message = build_approved_email(
        config,
        ApprovedNotice(
            to=recipient,
            username=notice.username,
            display_name=notice.display_name,
            school_name=notice.school_name,
        ),
    )
    try:
        await asyncio.to_thread(
            send_mail_sync,
            config,
            message,
            socket_timeout_seconds=socket_timeout_seconds,
        )
        return True, None
    except Exception as exc:
        err = f"{type(exc).__name__}: {exc}"[:200]
        logger.warning(
            "smtp_approval_mail_failed host=%s port=%s recipient_domain=%s err=%s",
            config.host,
            config.port,
            recipient.split("@", 1)[-1],
            err,
        )
        return False, err
