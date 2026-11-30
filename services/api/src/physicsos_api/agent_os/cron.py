from __future__ import annotations

from datetime import UTC, datetime, timedelta


def _parse_field(expr: str, min_val: int, max_val: int) -> set[int]:
    expr = expr.strip()
    if not expr:
        raise ValueError("empty cron field")
    values: set[int] = set()
    for part in expr.split(","):
        part = part.strip()
        step = 1
        if "/" in part:
            base, step_s = part.split("/", 1)
            step = int(step_s)
            if step <= 0:
                raise ValueError("cron step must be positive")
        else:
            base = part
        if base == "*":
            start, end = min_val, max_val
        elif "-" in base:
            s_raw, e_raw = base.split("-", 1)
            start, end = int(s_raw), int(e_raw)
        else:
            start = end = int(base)
        if start < min_val or end > max_val or start > end:
            raise ValueError(f"cron value out of range [{min_val}, {max_val}]: {part}")
        for val in range(start, end + 1, step):
            values.add(val)
    if not values:
        raise ValueError(f"empty cron range: {expr}")
    return values


def validate_cron(cron_expr: str) -> tuple[set[int], set[int], set[int], set[int], set[int]]:
    parts = cron_expr.strip().split()
    if len(parts) != 5:
        raise ValueError("Cron 表达式必须包含 5 段（分 时 日 月 周），例如 '0 20 * * *'")
    minutes = _parse_field(parts[0], 0, 59)
    hours = _parse_field(parts[1], 0, 23)
    doms = _parse_field(parts[2], 1, 31)
    months = _parse_field(parts[3], 1, 12)
    # Standard cron allows 0 or 7 for Sunday
    raw_dows = _parse_field(parts[4], 0, 7)
    dows = {0 if d == 7 else d for d in raw_dows}
    return minutes, hours, doms, months, dows


def next_cron_run(cron_expr: str, after: datetime | None = None) -> datetime:
    """Compute the next UTC trigger datetime matching a standard 5-field cron expression."""
    minutes, hours, doms, months, dows = validate_cron(cron_expr)
    base = (after or datetime.now(UTC)).astimezone(UTC).replace(second=0, microsecond=0) + timedelta(minutes=1)
    # Bounded search up to 366 days ahead (guaranteed fast termination)
    limit = base + timedelta(days=366)
    cur = base
    while cur <= limit:
        if cur.month not in months:
            # Advance to first day of next month
            if cur.month == 12:
                cur = cur.replace(year=cur.year + 1, month=1, day=1, hour=0, minute=0)
            else:
                cur = cur.replace(month=cur.month + 1, day=1, hour=0, minute=0)
            continue
        # Python weekday(): Monday=0..Sunday=6 -> Cron: Sunday=0, Monday=1..Saturday=6
        cron_dow = (cur.weekday() + 1) % 7
        if cur.day not in doms or cron_dow not in dows:
            cur = (cur + timedelta(days=1)).replace(hour=0, minute=0)
            continue
        if cur.hour not in hours:
            cur = (cur + timedelta(hours=1)).replace(minute=0)
            continue
        if cur.minute not in minutes:
            cur = cur + timedelta(minutes=1)
            continue
        return cur
    raise ValueError(f"无法在一年内匹配到下一个触发时间：{cron_expr}")


def describe_cron_zh(cron_expr: str) -> str:
    parts = cron_expr.strip().split()
    if len(parts) != 5:
        return cron_expr
    minute, hour, dom, month, dow = parts
    if minute.startswith("*/") and hour == "*" and dom == "*" and month == "*" and dow == "*":
        return f"每 {minute[2:]} 分钟"
    if minute == "0" and hour.startswith("*/") and dom == "*" and month == "*" and dow == "*":
        return f"每 {hour[2:]} 小时"
    if dom == "*" and month == "*" and dow == "*" and minute.isdigit() and hour.isdigit():
        return f"每天 {int(hour):02d}:{int(minute):02d}"
    dow_names = {"0": "周日", "1": "周一", "2": "周二", "3": "周三", "4": "周四", "5": "周五", "6": "周六", "7": "周日"}
    if dom == "*" and month == "*" and dow in dow_names and minute.isdigit() and hour.isdigit():
        return f"每{dow_names[dow]} {int(hour):02d}:{int(minute):02d}"
    return f"Cron ({cron_expr})"
