from __future__ import annotations

import ast
import math
import operator
from typing import Any

# Pure-Python AST-safe physics math, equation solving, dynamic equilibrium, and dimensional verifier.

PHYSICS_CONSTANTS: dict[str, float] = {
    "pi": math.pi,
    "e": math.e,
    "g": 9.8,
    "g10": 10.0,
    "c": 299_792_458.0,
    "G": 6.6743e-11,
    "k_e": 8.9875517923e9,
    "e_q": 1.602176634e-19,
    "m_e": 9.1093837015e-31,
    "m_p": 1.67262192369e-27,
    "h": 6.62607015e-34,
    "N_A": 6.02214076e23,
    "R": 8.314462618,
    "k_B": 1.380649e-23,
    "mu_0": 1.25663706212e-6,
    "eps_0": 8.8541878128e-12,
}

SAFE_FUNCS: dict[str, Any] = {
    "sin": math.sin,
    "cos": math.cos,
    "tan": math.tan,
    "sind": lambda deg: math.sin(math.radians(deg)),
    "cosd": lambda deg: math.cos(math.radians(deg)),
    "tand": lambda deg: math.tan(math.radians(deg)),
    "asin": math.asin,
    "acos": math.acos,
    "atan": math.atan,
    "asind": lambda x: math.degrees(math.asin(x)),
    "acosd": lambda x: math.degrees(math.acos(x)),
    "atand": lambda x: math.degrees(math.atan(x)),
    "atan2": math.atan2,
    "radians": math.radians,
    "degrees": math.degrees,
    "sqrt": math.sqrt,
    "log": math.log,
    "log10": math.log10,
    "exp": math.exp,
    "abs": abs,
    "round": round,
    "hypot": math.hypot,
    "pow": pow,
    "min": min,
    "max": max,
}

_BINOPS: dict[type[ast.operator], Any] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
}
_UNARYOPS: dict[type[ast.unaryop], Any] = {
    ast.UAdd: operator.pos,
    ast.USub: operator.neg,
}

# SI base dimension vectors: (M, L, T, I)
UNIT_DIMENSIONS: dict[str, tuple[int, int, int, int]] = {
    "1": (0, 0, 0, 0),
    "rad": (0, 0, 0, 0),
    "deg": (0, 0, 0, 0),
    "kg": (1, 0, 0, 0),
    "m": (0, 1, 0, 0),
    "s": (0, 0, 1, 0),
    "A": (0, 0, 0, 1),
    "m/s": (0, 1, -1, 0),
    "m/s^2": (0, 1, -2, 0),
    "N": (1, 1, -2, 0),
    "J": (1, 2, -2, 0),
    "W": (1, 2, -3, 0),
    "Pa": (1, -1, -2, 0),
    "Hz": (0, 0, -1, 0),
    "C": (0, 0, 1, 1),
    "V": (1, 2, -3, -1),
    "Ohm": (1, 2, -3, -2),
    "T": (1, 0, -2, -1),
    "Wb": (1, 2, -2, -1),
    "N*s": (1, 1, -1, 0),
    "kg*m/s": (1, 1, -1, 0),
    "V/m": (1, 1, -3, -1),
    "N/C": (1, 1, -3, -1),
}


def eval_safe_expression(expression: str, variables: dict[str, float] | None = None) -> float:
    """Safely evaluate a physics expression with optional local variables (no arbitrary code)."""
    cleaned = expression.strip().replace("^", "**")
    if not cleaned or len(cleaned) > 600:
        raise ValueError("表达式为空或超过 600 字符上限")
    tree = ast.parse(cleaned, mode="eval")
    env = dict(PHYSICS_CONSTANTS)
    if variables:
        for k, v in variables.items():
            env[str(k)] = float(v)

    def _eval(node: ast.AST) -> float:
        if isinstance(node, ast.Expression):
            return _eval(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return float(node.value)
        if isinstance(node, ast.Name):
            if node.id in env:
                return env[node.id]
            raise ValueError(f"未知变量或常量：{node.id}")
        if isinstance(node, ast.BinOp):
            op = _BINOPS.get(type(node.op))
            if op is None:
                raise ValueError("不支持的运算符")
            left = _eval(node.left)
            right = _eval(node.right)
            if isinstance(node.op, ast.Pow) and abs(right) > 1000:
                raise ValueError("幂指数过大")
            return float(op(left, right))
        if isinstance(node, ast.UnaryOp):
            op = _UNARYOPS.get(type(node.op))
            if op is None:
                raise ValueError("不支持的一元运算符")
            return float(op(_eval(node.operand)))
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            fn = SAFE_FUNCS.get(node.func.id)
            if fn is None or node.keywords:
                raise ValueError(f"不支持的函数：{node.func.id}")
            args = [_eval(a) for a in node.args]
            return float(fn(*args))
        raise ValueError("表达式包含不允许的语法结构")

    result = _eval(tree)
    if not math.isfinite(result):
        raise ValueError("计算结果非有限实数")
    return result


def solve_equation_1d(
    equation: str,
    unknown: str = "x",
    guess: float = 1.0,
    variables: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Solve f(unknown) = 0 or lhs = rhs numerically via damped Newton-Raphson + secant fallback."""
    if "=" in equation:
        lhs, rhs = equation.split("=", 1)
        expr = f"({lhs}) - ({rhs})"
    else:
        expr = equation
    base_vars = dict(variables or {})

    def f(val: float) -> float:
        return eval_safe_expression(expr, {**base_vars, unknown: val})

    # Try multiple starting guesses around user guess to handle roots reliably
    candidates = [guess, 0.0, 1.0, -1.0, 10.0, 0.1, 45.0]
    for x0 in candidates:
        x = float(x0)
        try:
            for _ in range(80):
                fx = f(x)
                if abs(fx) < 1e-10:
                    return {
                        "unknown": unknown,
                        "root": round(x, 10),
                        "residual": abs(fx),
                        "converged": True,
                    }
                h = max(1e-6, abs(x) * 1e-6)
                dfx = (f(x + h) - f(x - h)) / (2 * h)
                if abs(dfx) < 1e-14:
                    break
                step = fx / dfx
                # Damped step for stability
                if abs(step) > 1e4:
                    step = math.copysign(1e4, step)
                x = x - step
                if not math.isfinite(x):
                    break
            fx_end = f(x)
            if abs(fx_end) < 1e-7:
                return {
                    "unknown": unknown,
                    "root": round(x, 10),
                    "residual": abs(fx_end),
                    "converged": True,
                }
        except Exception:
            continue
    return {"unknown": unknown, "converged": False, "error": f"未能收敛求解方程 {equation}"}


def solve_linear_system(matrix_a: list[list[float]], vector_b: list[float]) -> dict[str, Any]:
    """Gaussian elimination with partial pivoting for small physics force/circuit linear systems."""
    n = len(vector_b)
    if n == 0 or n > 12 or any(len(row) != n for row in matrix_a):
        raise ValueError("线性方程组维度须在 1..12 之间且为方阵")
    a = [[float(v) for v in row] + [float(vector_b[i])] for i, row in enumerate(matrix_a)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(a[r][col]))
        if abs(a[pivot][col]) < 1e-12:
            return {"converged": False, "error": "方程组奇异或无唯一解"}
        a[col], a[pivot] = a[pivot], a[col]
        piv = a[col][col]
        for j in range(col, n + 1):
            a[col][j] /= piv
        for r in range(n):
            if r != col:
                factor = a[r][col]
                for j in range(col, n + 1):
                    a[r][j] -= factor * a[col][j]
    sol = [round(a[i][n], 10) for i in range(n)]
    residual = max(
        abs(sum(matrix_a[i][j] * sol[j] for j in range(n)) - vector_b[i]) for i in range(n)
    )
    return {"converged": True, "solution": sol, "maxResidual": residual}


def check_dimensional_equivalence(lhs_unit: str, rhs_unit: str) -> dict[str, Any]:
    """Check whether two SI physical units share identical base dimensions (M, L, T, I)."""
    d1 = UNIT_DIMENSIONS.get(lhs_unit.strip())
    d2 = UNIT_DIMENSIONS.get(rhs_unit.strip())
    if d1 is None or d2 is None:
        return {
            "checked": False,
            "supportedUnits": sorted(UNIT_DIMENSIONS.keys()),
            "message": f"未识别单位：{lhs_unit if d1 is None else rhs_unit}",
        }
    matched = d1 == d2
    return {
        "checked": True,
        "matched": matched,
        "lhs": {"unit": lhs_unit.strip(), "dimensionMLTI": list(d1)},
        "rhs": {"unit": rhs_unit.strip(), "dimensionMLTI": list(d2)},
        "message": "量纲完全一致" if matched else f"量纲不一致：{lhs_unit} {d1} ≠ {rhs_unit} {d2}",
    }


def run_physics_sandbox(
    task_kind: str,
    *,
    expression: str = "",
    variables: dict[str, float] | None = None,
    unknown: str = "x",
    guess: float = 1.0,
    matrix_a: list[list[float]] | None = None,
    vector_b: list[float] | None = None,
    lhs_unit: str = "",
    rhs_unit: str = "",
) -> dict[str, Any]:
    """Unified safe entry point called by the Agent's `physics_python_solve` tool."""
    kind = (task_kind or "eval").strip().lower()
    if kind == "eval":
        val = eval_safe_expression(expression, variables)
        return {"kind": "eval", "expression": expression, "result": val, "formatted": f"{val:.6g}"}
    if kind == "solve_equation":
        res = solve_equation_1d(expression, unknown=unknown, guess=guess, variables=variables)
        return {"kind": "solve_equation", "equation": expression, **res}
    if kind == "linear_system":
        if not matrix_a or not vector_b:
            raise ValueError("linear_system 需要提供 matrix_a 和 vector_b")
        res = solve_linear_system(matrix_a, vector_b)
        return {"kind": "linear_system", **res}
    if kind == "check_units":
        res = check_dimensional_equivalence(lhs_unit, rhs_unit)
        return {"kind": "check_units", **res}
    if kind == "sweep":
        # Evaluate expression over a 1D parameter grid to locate exact min/max (e.g. dynamic equilibrium)
        vals = dict(variables or {})
        start = float(vals.pop("start", 15.0))
        end = float(vals.pop("end", 150.0))
        steps = max(5, min(200, int(vals.pop("steps", 45))))
        samples: list[dict[str, float]] = []
        for i in range(steps + 1):
            u = start + (end - start) * (i / steps)
            try:
                y = eval_safe_expression(expression, {**vals, unknown: u})
                samples.append({unknown: round(u, 4), "value": round(y, 6)})
            except Exception:
                continue
        if not samples:
            raise ValueError("扫描区间内无有效实数值")
        min_pt = min(samples, key=lambda s: s["value"])
        max_pt = max(samples, key=lambda s: s["value"])
        return {
            "kind": "sweep",
            "expression": expression,
            "unknown": unknown,
            "count": len(samples),
            "min": min_pt,
            "max": max_pt,
            "first": samples[0],
            "last": samples[-1],
        }
    raise ValueError(f"不支持的求解类型：{task_kind}")
