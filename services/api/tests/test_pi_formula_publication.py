from __future__ import annotations

import pytest

from physicsos_api.agent.pi_dialogue import _publication

MAXWELL = r"""麦克斯韦方程组的微分形式如下。设 $\rho$ 为电荷密度，$\mathbf{J}$ 为电流密度。

$$
\begin{aligned}
\nabla \cdot \mathbf{E} &= \frac{\rho}{\varepsilon_0} \\[4pt]
\nabla \cdot \mathbf{B} &= 0 \\[4pt]
\nabla \times \mathbf{E} &= -\frac{\partial \mathbf{B}}{\partial t} \\[4pt]
\nabla \times \mathbf{B} &= \mu_0\mathbf{J}+\mu_0\varepsilon_0\frac{\partial \mathbf{E}}{\partial t}
\end{aligned}
$$
""".strip()


def test_maxwell_equations_keep_latex_spacing_without_claiming_numeric_verification() -> None:
    answer = _publication(MAXWELL + "[cite:invented]", [])
    assert answer["content"] == MAXWELL
    assert answer["evidenceStatus"] == "unverified"
    assert answer["citations"] == []
    assert answer["citationEvidence"]["claimedChunkIds"] == []


def test_layout_length_does_not_join_symbols_on_the_next_line() -> None:
    equation = r"$$\begin{aligned} x &= 0\\[-0.25em] t &= y\end{aligned}$$"
    assert _publication(equation, [])["content"] == equation


def test_symbolic_exercise_coefficient_is_not_a_unit() -> None:
    exercise = r"平衡时合力为零，沿绳的方向可得 $F = 2 \cdot T$。"
    assert _publication(exercise, [])["content"] == exercise


@pytest.mark.parametrize("text", ["可在 3D 实验室搜索共点力平衡。", "推荐3D实验：观察力的方向。"])
def test_3d_experiment_label_is_not_a_measurement(text: str) -> None:
    answer = _publication(text, [])
    assert answer["content"] == text
    assert answer["evidenceStatus"] == "unverified"


@pytest.mark.parametrize("claim", [
    "偶极矩为 3D。", "偶极矩为 3 D。", "偶极矩为 13D 实验结果。", "速度为 73.19 m/s。", "独立核验通过。",
])
def test_3d_experiment_label_does_not_exempt_other_claims(claim: str) -> None:
    answer = _publication(f"可在 3D 实验室搜索本题。{claim}", [])
    assert answer["content"] == "这轮没有可核验的量值回执。请提供原题或明确要核对的物理量。"
    assert answer["evidenceStatus"] == "unverified"


@pytest.mark.parametrize(
    "claim",
    [
        "速度为 73.19 m/s。",
        r"$$\begin{aligned} v &= 73.19\,\mathrm{m/s}\\[4pt] t &= y\end{aligned}$$",
        r"$$\begin{aligned} C &= 5\,\mathrm{pF}\\[4pt] x &= y\end{aligned}$$",
        "独立核验通过。",
    ],
    ids=["prose-measurement", "math-measurement", "unsupported-unit", "claimed-verification"],
)
def test_typography_does_not_exempt_unverified_measurements_or_proof_claims(claim: str) -> None:
    answer = _publication(f"{MAXWELL}\n\n{claim}", [])
    assert answer["content"] == "这轮没有可核验的量值回执。请提供原题或明确要核对的物理量。"
    assert answer["evidenceStatus"] == "unverified"
    assert answer["citations"] == []
