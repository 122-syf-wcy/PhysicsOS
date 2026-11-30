from __future__ import annotations

import re
from collections.abc import Sequence

_FORMULA_OR_QUANTITY = re.compile(
    r"(\$\$[^$]{1,200}\$\$|\$[^$]{1,120}\$|[A-Za-z_][A-Za-z0-9_]{0,8}\s*=\s*[^\s，。,;；]{1,40})"
)


def build_compaction_summary(
    turns: Sequence[tuple[str, str]],
    *,
    prior_summary: str | None = None,
    max_chars: int = 3_600,
) -> str:
    """Summarize older turns while preserving physics formulas, quantities, and key conclusions."""
    sections: list[str] = []
    if prior_summary and prior_summary.strip():
        sections.append(prior_summary.strip()[:1_200])

    formulas: list[str] = []
    bullets: list[str] = []
    for question, answer in turns:
        q_clean = " ".join(question.split())
        a_clean = " ".join(answer.split())
        for match in _FORMULA_OR_QUANTITY.findall(f"{q_clean} {a_clean}"):
            token = match.strip()
            if token and token not in formulas:
                formulas.append(token)
        bullets.append(f"- 问：{q_clean[:140]}｜答：{a_clean[:180]}")

    if formulas:
        sections.append("关键公式与物理量：" + "；".join(formulas[:16]))
    if bullets:
        sections.append("历史对话要点：\n" + "\n".join(bullets[-12:]))

    combined = "\n\n".join(part for part in sections if part).strip()
    return combined[:max_chars]
