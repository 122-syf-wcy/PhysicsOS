"""Source-bound, private problem facts. No I/O, OCR, solver or author/model calls.

The caller authenticates the stem, selected pages, teacher revisions and confirmations.
``solve_knowns`` is optional server-owned PhysicsSemanticIR vocabulary, never evidence.
Only confirmed rows in a locked bundle may be handed to an author; pending text is private.
A lock identifies the supplied conditions, not a proof that a problem is solvable.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections.abc import Iterable, Mapping
from copy import deepcopy
from dataclasses import dataclass
from typing import Any

from physicsos_api.agent.answer_verification import _NUM_RE, _UNIT_RE, _numeric, _plain, _unit

Row = dict[str, Any]
Inputs = Iterable[Mapping[str, Any]]
_VERSION = "problem-facts/1"


@dataclass(frozen=True)
class _Quantity:
    key: str
    unit: str
    names: str
    symbols: str = ""
    expected: float | None = None  # For engine extensions, the source must ALSO match this value.


# IR keys/units where available. The actual source chooses the role, never the matched model.
_QUANTITIES = (
    _Quantity("mass", "kg", r"质量|mass", "m"),
    _Quantity(
        "initial_velocity", "m/s", r"初速度|初速率|起始速度|初始速度|initial (?:velocity|speed)", "v_?0"
    ),
    _Quantity("final_velocity", "m/s", r"末速度|末速率|最终速度|final (?:velocity|speed)", "v_?f"),
    _Quantity("horizontal_speed", "m/s", r"水平(?:方向的?)?(?:速度|分速度)", "v_?x"),
    _Quantity("velocity", "m/s", r"速度|速率|velocity|speed", "v"),
    _Quantity("gravity", "m/s^2", r"重力加速度|gravitational acceleration", "g"),
    _Quantity("acceleration", "m/s^2", r"加速度|acceleration", "a"),
    _Quantity("time", "s", r"时间|时长|历时|经过|用时|time", "t"),
    _Quantity("height", "m", r"高度|离地高|height", "h"),
    _Quantity("distance", "m", r"距离|路程|distance"),
    _Quantity("displacement", "m", r"位移|displacement", "Δx"),
    _Quantity("length", "m", r"长度|length", "L"),
    _Quantity("radius", "m", r"半径|radius", "r"),
    _Quantity("incline_angle", "deg", r"斜面(?:的)?(?:倾角|角度|夹角)|倾角|incline angle"),
    _Quantity("launch_angle", "deg", r"发射角|抛射角|抛角|仰角|launch angle"),
    _Quantity("angle", "deg", r"角度|夹角|angle", "θ|α|β"),
    _Quantity("applied_force", "N", r"作用力|外力|拉力|推力|恒力|applied force|force", "F"),
    _Quantity("net_force", "N", r"合外力|合力|net force"),
    _Quantity("friction_force", "N", r"摩擦力|friction(?:al)? force"),
    _Quantity("normal_force", "N", r"支持力|法向力|normal force"),
    _Quantity("friction_coefficient", "1", r"(?:动|静)?摩擦(?:因数|系数)|coefficient of friction", "μ"),
    _Quantity(
        "magnetic_field_strength", "T", r"磁感应强度|磁通密度|磁场强度|磁场大小|magnetic flux density", "B"
    ),
    _Quantity("electric_field_strength", "V/m", r"电场强度|电场大小|场强|electric field strength", "E"),
    _Quantity("charge", "C", r"电荷量|电量|charge", "q"),
    _Quantity("voltage", "V", r"电压|voltage", "U"),
    _Quantity("current", "A", r"电流|current", "I"),
    _Quantity("resistance", "Ohm", r"电阻|resistance", "R"),
)
_BY_KEY = {q.key: q for q in _QUANTITIES}
_TARGET_NAMES = {
    **{q.key: q.names for q in _QUANTITIES},
    "force": r"受力|力的大小",
    "trajectory": r"轨迹|trajectory",
    "period": r"周期|period",
    "kinetic_energy": r"动能|kinetic energy",
    "rotation_direction": r"旋转方向|偏转方向",
    "magnetic_force": r"洛伦兹力|磁场力",
    "electric_force": r"静电力|电场力",
    "max_height": r"最大高度|最高点(?:的)?高度",
    "range": r"水平射程|射程",
    "flight_time": r"飞行时间",
    "velocity_direction": r"速度方向|运动方向",
    "electric_field_direction": r"电场方向",
    "magnetic_field_direction": r"磁场方向",
    "net_force_direction": r"(?:合外力|合力)(?:的)?方向",
    "applied_force_direction": r"(?:拉力|推力|外力|作用力|恒力)(?:的)?方向",
}


def _names(pattern: str) -> str:
    # Chinese words need no whitespace boundary; 'mass' must not match 'biomass'.
    return rf"(?<![A-Za-z])(?i:{pattern})(?![A-Za-z])"


def _alias(q: _Quantity) -> str:
    symbol = rf"|(?<![A-Za-z0-9_])(?:{q.symbols})(?![A-Za-z0-9_])" if q.symbols else ""
    return rf"(?:{_names(q.names)}{symbol})"


_LINK = r"(?:\s|的|大小|数值|为|是|等于|取|[=：:()（）])*"
_CLAUSES = re.compile(r"[，。；;！!？?\n]|,(?!\d)|(?<!\d)\.(?=\s|$)|(?<=\d)\.(?=\s+[A-Z])")
_NON_STEM = re.compile(
    r"(?:^|[\n。；;？?])\s*(?:(?:参考答案|答案解析|答案|解析|解答|解|作者自述|作者自报|生成场景|场景描述|"
    r"answer key|solution)\s*[:：]|[（(][A-D][）)]|[A-D][．.、])",
    re.I,
)
_ASK = re.compile(
    r"(?:试求|求出|求解|求|试计算|计算|试确定|试判断|判断|求证|what is\b|find\b|determine\b|calculate\b)",
    re.I,
)
_ASK_END = re.compile(
    r"(?:多大|多少|几何|如何|怎样|是什么|是多少|为什么|是否|吗|\bhow (?:much|long|far|fast))", re.I
)
_UNCERTAIN = re.compile(
    r"可能|大约|(?<!条)约(?:为|等于|是|\s*\d)|近似|上下限|至少|至多|大于|小于|不超过|不小于|不低于|"
    r"不等于|不是|并非|(?:未|没(?:有)?)(?:注明|明确|说|给|说明|提供|提及|写)|未知|不确定|有待|待确认|"
    r"不详|不清|不一定|不能确定|"
    r"介于|范围|分别|或者?|[±≈≠<>≤≥~～–—]|\d\s*,\s*\d{3}\b|\b(?:approximately|about|between|unknown|or)\b",
    re.I,
)
_EXPLORE = re.compile(
    r"如果|假如|假设|假若|要是|倘若|若(?:把|将|是|改|换|取|为)?|试试|试试看|试一试|看看|试着|"
    r"探索|不妨|试想|尝试|试算|演示一下|模拟一下|比较一下|对比一下|换个例子|会不会|会怎样|会如何|"
    r"会怎么样|会发生|能否|可否|是否|吗|如何变化|怎样变化|有何变化|有什么(?:变化|影响)|观察|探究|"
    r"看一下|试一下|演示参数|保留原题|不(?:要)?(?:改动|修改|改变|改)原题|[?？]|"
    r"\b(?:what if|suppose|assuming|try|could we|would)\b",
    re.I,
)
_IMAGE_CUE = re.compile(
    r"如(?:下)?图|见(?:下|上|附|题)?图|(?:图|图像|图片|示意图|曲线图)中|"
    r"图示|图所示|读图|根据.{0,4}图|diagram|as shown",
    re.I,
)
_MARK = re.compile(
    r"(?:现在(?:应为|改为|为|是)?|现(?:改)?为|(?:更正|纠正|修正|校正|修改|调整|修改后|应改|改|换)(?:为|成)|"
    r"应(?:为|是)|而是|正确(?:的)?是|changed to|should be|now)\s*[:：]?\s*",
    re.I,
)
_REST = re.compile(
    r"(?:[从由]静止(?:状态)?(?:释放|出发|开始|下滑|滑下|运动|落下|沿)|静止(?:释放|出发)|"
    r"初始(?:时刻|时)?(?:处于|为)?静止|开始时静止|starts? from rest|initially at rest)",
    re.I,
)
_SURFACE = r"(?:斜面|平面|水平面|接触面|表面|地面|桌面|轨道|冰面|水平(?:地面|桌面|轨道|木板)|木板)"
_BODY_LABEL = re.compile(r"(?:小球|小车|木块|物块|物体|滑块|粒子|斜面)\s*([A-D甲乙丙丁])(?!\w)", re.ASCII)
_STRUCTURE = re.compile(
    r"弹簧|滑轮|碰撞|相撞|相碰|碰后|碰前|叠放|叠在|叠块|双体|多体|"
    r"(?:两|二|三|四|多|[2-9])\s*(?:个|辆|颗|块|只|台)?(?:完全)?(?:相同的?|不同的?)?"
    r"(?:物体|小球|小车|木块|物块|滑块|粒子|质点|重物)|(?:甲与乙|甲和乙|甲、乙)|"
    r"\b(?:springs?|pulleys|pulley|collis(?:ion|ions)|collid(?:e|es|ing)|multi[- ]body|"
    r"two (?:bodies|balls|blocks|carts|particles))\b",
    re.I,
)
_HORIZONTAL_REFERENCE = re.compile(r"(?:相对(?:于)?|与|和|同|以)\s*(?:该|此)?\s*$")
_ASSUMPTIONS = (
    ("surface_geometry", "inclined", r"斜面|斜坡|倾斜(?:的)?(?:平面|木板|轨道)|inclined (?:plane|surface)"),
    (
        "surface_geometry",
        "horizontal",
        r"水平(?:的)?(?:光滑|粗糙)?(?:平面|面|地面|桌面|接触面|冰面|木板|轨道)|"
        r"(?:桌面|木板|轨道)(?:是|呈|为|保持)水平|horizontal (?:surface|plane|track|bench)",
    ),
    (
        "frictionless_surface",
        True,
        rf"光滑(?:的)?{_SURFACE}|{_SURFACE}(?:是|为|均|足够|均为|是个)?光滑|"
        r"无摩擦|(?:不计|不考虑|忽略)(?:接触面|表面|一切)?摩擦|摩擦(?:力)?可忽略|frictionless",
    ),
    ("frictionless_surface", False, rf"粗糙(?:的)?{_SURFACE}|{_SURFACE}(?:是|为)?粗糙|有摩擦|rough surface"),
    (
        "no_air_resistance",
        True,
        r"(?:忽略|不计|不考虑|无)空气阻力|空气阻力(?:忽略不计|可忽略)|no air resistance",
    ),
    ("ignore_gravity", True, r"(?:忽略|不计|不考虑)重力(?!加速度)|重力(?:忽略不计|可忽略)|neglect gravity"),
    ("uniform_magnetic_field", True, r"匀强磁场|均匀磁场|uniform magnetic field"),
    ("uniform_electric_field", True, r"匀强电场|均匀电场|uniform electric field"),
    ("constant_velocity", True, r"匀速直线(?:运动)?|constant velocity"),
    ("constant_acceleration", True, r"匀(?:加|减)速直线(?:运动)?|constant acceleration"),
    ("charge_sign", "negative", r"带负电|负电荷(?!量)"),
    ("charge_sign", "positive", r"带正电|正电荷(?!量)"),
    (
        "velocity_perpendicular_B",
        True,
        r"速度(?:方向)?与磁场(?:方向)?(?:相互)?垂直|垂直(?:于)?磁场方向(?:射入|进入)",
    ),
    ("velocity_parallel_B", True, r"速度(?:方向)?与磁场(?:方向)?(?:相互)?平行"),
)
_INTO_OUT = (
    ("into_page", r"(?:(?:垂直于?)?纸面向[里内]|向纸[里内]|进入纸面|into the page)"),
    ("out_of_page", r"(?:(?:垂直于?)?纸面向外|向纸外|穿出纸面|out of the page)"),
)
_PLANAR = (
    ("right", r"(?:水平)?向右"),
    ("left", r"(?:水平)?向左"),
    ("up", r"(?:竖直|垂直)?向上"),
    ("down", r"(?:竖直|垂直)?向下"),
)
_DIRECTIONS = (
    ("magnetic_field_direction", r"磁感应强度|磁场(?:强度)?", _INTO_OUT + _PLANAR),
    ("electric_field_direction", r"电场(?:强度)?|(?<!磁)场强", _PLANAR),
    ("initial_velocity_direction", r"初速度|初始速度", _PLANAR),
    ("velocity_direction", r"(?<![加末初始角分])速度|(?<![初末])速率", _PLANAR),
    ("net_force_direction", r"合外力|合力", _PLANAR),
    ("applied_force_direction", r"拉力|推力|外力|作用力|恒力", _PLANAR),
)
_DIR_ENTITY = re.compile("|".join(f"(?P<{key}>{pattern})" for key, pattern, _ in _DIRECTIONS))
_AXES = {key: values for key, _, values in _DIRECTIONS}
_DIR_LINK = r"\s*(?:的?方向|的?方位)?\s*(?:为|是|指)?\s*"
_END_AXIS = r"(?![上下左右内外前后东南西北斜偏]|\s*[+-]?\d+(?:\.\d+)?\s*(?:°|度|rad|deg))"
_DIR_SIGNAL = re.compile(
    r"方向|方位|朝向|斜向|偏向|(?:向|朝|往|偏)[东西南北上下左右内外里前后]|偏[转离]|东南|西南|东北|西北|"
    r"沿(?:着)?(?:斜面|斜坡|轨道|[xyXY]轴)|顺时针|逆时针|同向|反向|纸面|向纸[里内外]|"
    r"into the page|out of the page",
    re.I,
)
_DIR_RELATION = re.compile(r"夹角|平行|垂直|成角|呈角|(?:成|呈|偏)\s*[-+.\d]|\d\s*(?:°|deg\b|rad\b)")


def _digest(value: object) -> str:
    return hashlib.sha256(
        json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    ).hexdigest()


@dataclass(frozen=True)
class _Evidence:
    source: str
    ref: Row | None = None

    def row(self, kind: str, key: str, value: object, unit: str, excerpt: str) -> Row:
        row: Row = dict(
            kind=kind,
            key=key,
            value=value,
            unit=unit,
            source=self.source,
            excerpt=excerpt,
            status="confirmed",
        )
        if self.ref is not None:
            row["sourceRef"] = self.ref.copy()
        return row

    def pending(self, key: str, reason: str, excerpt: str = "") -> Row:
        return self.row("pending", key, None, "", excerpt) | {"status": "pending", "reason": reason}


def _normalized(text: str) -> str:
    text = _plain(text)
    for word, unit in (("特斯拉", "T"), ("毫特", "mT"), ("库仑", "C"), ("弧度", "rad"), ("千米/时", "km/h")):
        text = text.replace(word, unit)
    text = re.sub(r"(?<![A-Za-z])((?:[ckm]?m)/s)2(?![a-zA-Z0-9])", r"\1^2", text)
    return re.sub(r"([负正])(?=\s*[.\d])", lambda m: "-" if m[0] == "负" else "+", text)


@dataclass(frozen=True)
class _Reading:
    start: int
    end: int
    value: float | None
    unit: str
    incomplete: bool

    def as_unit(self, canonical: str) -> float | None:
        src, dst = _unit(self.unit), _unit(canonical)
        if (
            self.incomplete
            or self.value is None
            or not src
            or not dst
            or src[0] != dst[0]
            or not (0 < src[1] < math.inf and 0 < dst[1] < math.inf)
        ):
            return None
        scale = src[1] / dst[1]
        result = self.value * scale
        if not math.isfinite(result) or (result == 0 and self.value != 0):
            return None
        return result if result else 0.0


def _readings(text: str) -> list[_Reading]:
    readings = []
    end = 0
    for m in _NUM_RE.finditer(text):
        if m.start() < end:
            continue
        u = _UNIT_RE.match(text, m.end())
        end = u.end() if u else m.end()
        rest = text[end:].lstrip()
        # A partial unit/value is worse than no number (m/s2, m/s kg, 1/2 kg, 30-60°, ...).
        next_unit = _UNIT_RE.match(text, end) if u else None
        incomplete = bool(
            rest
            and (
                rest[0] in "/^*×·⋅±~～-+"
                or (u and rest[0].isdigit())
                or (next_unit and _unit(next_unit["unit"]) is not None)
            )
        )
        token = m["value"]
        value = _numeric(token)
        if value == 0 and re.search("[1-9]", re.split("[eEx×]", token, maxsplit=1)[0]):
            value = None  # A nonzero mantissa underflowed; this is not an exact physical zero.
        readings.append(_Reading(m.start(), end, value, u["unit"] if u else "", incomplete))
    return readings


def _hints(knowns: Inputs) -> list[_Quantity]:
    result = []
    for k in knowns:
        key, label, symbol, unit = (k.get(f) for f in ("key", "label", "symbol", "unit"))
        if not (
            isinstance(key, str)
            and re.fullmatch(r"[a-z][a-z0-9_]{0,63}", key)
            and key not in _BY_KEY
            and isinstance(label, str)
            and 0 < len(label) <= 48
            and isinstance(symbol, str)
            and 0 < len(symbol) <= 12
            and isinstance(unit, str)
            and len(unit) <= 32
            and _unit(_plain(unit))
        ):
            continue
        value = _numeric(k.get("value"))
        if value is not None:
            result.append(
                _Quantity(
                    key, _plain(unit) or "1", re.escape(_plain(label)), re.escape(_plain(symbol)), value
                )
            )
    return result


def _closest(prefix: str, specs: Iterable[_Quantity], *, linked: bool) -> list[_Quantity]:
    matches: list[tuple[int, int, _Quantity]] = []
    for q in specs:
        for m in re.finditer(_alias(q), prefix):
            if linked and not re.fullmatch(_LINK, prefix[m.end() :]):
                continue
            matches.append((m.end(), m.end() - m.start(), q))
    if not matches:
        return []
    best = max(x[:2] for x in matches)
    return list(dict.fromkeys(q for end, length, q in matches if (end, length) == best))


def _descriptor(text: str, reading: _Reading, hints: list[_Quantity]) -> list[_Quantity]:
    prefix, suffix = text[: reading.start], text[reading.end :]
    hit = _closest(prefix, _QUANTITIES, linked=True)
    if hit:
        # A Greek symbol alone is a generic angle; a local explicit role wins.
        if hit[0].key == "angle":
            if re.search(r"斜面|倾角", prefix) and not (
                _DIR_ENTITY.search(prefix) or re.search(r"发射|抛", prefix)
            ):
                return [_BY_KEY["incline_angle"]]
            if re.search(r"抛角|抛射角|发射角", prefix):
                return [_BY_KEY["launch_angle"]]
        return hit
    # Common unambiguous constructions without "quantity =" (a 30° incline, after 4 s).
    if re.match(r"\s*(?:的)?斜面", suffix) or re.search(r"斜面(?:与水平面)?(?:成|呈)?\s*$", prefix):
        if reading.as_unit("deg") is not None:
            return [_BY_KEY["incline_angle"]]
    if re.match(r"\s*(?:后|内|时)", suffix) and reading.as_unit("s") is not None:
        return [_BY_KEY["time"]]
    if re.search(r"以\s*$", prefix) and re.match(r"\s*(?:的)?(?:初速度|速度|速率)", suffix):
        return [_BY_KEY["initial_velocity" if "初速度" in suffix[:8] else "velocity"]]
    if re.match(r"\s*(?:的)?(?:水平|竖直)?(?:拉力|推力|恒力|外力)", suffix):
        return [_BY_KEY["applied_force"]]
    return [
        q
        for q in _closest(prefix, hints, linked=True)
        if q.expected is not None
        and (value := reading.as_unit(q.unit)) is not None
        and _equal(value, q.expected)
    ]


def _equal(a: object, b: object) -> bool:
    if (
        isinstance(a, int | float)
        and isinstance(b, int | float)
        and not isinstance(a, bool)
        and not isinstance(b, bool)
    ):
        return math.isclose(a, b, rel_tol=1e-12, abs_tol=0)
    return type(a) is type(b) and a == b


def _quantity(q: _Quantity, reading: _Reading, ev: _Evidence, excerpt: str) -> Row:
    value = reading.as_unit(q.unit)
    if value is None:
        return ev.pending(q.key, "ambiguous_unit_or_value", excerpt)
    if (
        (q.key == "mass" and value <= 0)
        or (q.key == "friction_coefficient" and value < 0)
        or (value < 0 and ("大小" in excerpt or "速率" in excerpt))
    ):
        return ev.pending(q.key, "invalid_magnitude", excerpt)
    return ev.row("quantity", q.key, value, q.unit, excerpt)


def _targets(text: str, ev: _Evidence, excerpt: str) -> list[Row]:
    matches = sorted(
        (m.start(), -len(m[0]), key)
        for key, pattern in _TARGET_NAMES.items()
        for m in re.finditer(_names(pattern), text)
    )
    rows, end = [], -1
    for start, neg_len, key in matches:
        if start < end:
            continue
        end = start - neg_len
        rows.append(ev.row("target", key, key, "", excerpt))
    if not rows:
        for q in _QUANTITIES:
            if q.symbols and re.fullmatch(rf"\s*(?:{q.symbols})(?:的?(?:大小|数值))?\s*", text):
                rows.append(ev.row("target", q.key, q.key, "", excerpt))
    return rows or [ev.pending("target", "unparsed_target", excerpt)]


def _directions(text: str, ev: _Evidence, excerpt: str) -> list[Row]:
    entities = list(_DIR_ENTITY.finditer(text))
    if not _DIR_SIGNAL.search(text) and not (entities and _DIR_RELATION.search(text)):
        return []
    rows: list[Row] = []
    spans: list[tuple[int, int]] = []
    for entity in entities:
        key = str(entity.lastgroup)
        before, after = text[: entity.start()], text[entity.end() :]
        # e.g. 合力为 3 N 水平向右. Consume a complete, valid scalar, not an intervening entity.
        first = next(iter(_readings(after)), None)
        skip = (
            first.end
            if (
                first
                and first.unit
                and not first.incomplete
                and re.fullmatch(_LINK, after[: first.start])
                and _unit(first.unit)
            )
            else 0
        )
        for value, word in _AXES[key]:
            suffix = re.match(_DIR_LINK + word + _END_AXIS, after[skip:], re.I)
            prefix = re.search(rf"(?<![斜偏]){word}的(?:匀强|均匀)?\s*$", before, re.I)
            if suffix:
                spans.append((entity.start(), entity.end() + skip + suffix.end()))
            elif prefix:
                spans.append((prefix.start(), entity.end()))
            else:
                continue
            rows.append(ev.row("assumption", key, value, "", excerpt))
    # A relative direction already captured as such is not an unknown absolute axis.
    for key, _, relation in _ASSUMPTIONS:
        if key in ("velocity_perpendicular_B", "velocity_parallel_B"):
            spans.extend(m.span() for m in re.finditer(relation, text, re.I))
    remaining = list(text)
    for start, end in spans:
        remaining[start:end] = " " * (end - start)
    rest = "".join(remaining)
    if _DIR_SIGNAL.search(rest) or (entities and _DIR_RELATION.search(rest)):
        owners = {str(e.lastgroup) for e in entities}
        rows.append(
            ev.pending(
                next(iter(owners)) if len(owners) == 1 else "direction", "unresolved_direction", excerpt
            )
        )
    return rows


def _assertions(text: str, ev: _Evidence, excerpt: str, hints: list[_Quantity]) -> list[Row]:
    rows: list[Row] = []
    for key, value, pattern in _ASSUMPTIONS:
        for m in re.finditer(pattern, text, re.I):
            if key == "surface_geometry" and (
                _HORIZONTAL_REFERENCE.search(text[: m.start()])
                or re.match(r"(?:为参照|为参考|为基准|所成|的?夹角|成\s*[-+.\d])", text[m.end() :])
            ):
                continue  # Angle reference, not evidence of a contact surface.
            if re.search(
                r"(?:非|不|未|不是|并非|并不|不能|不可|不应|是否|不一定是|not|non[- ]?)\s*$",
                text[: m.start()],
                re.I,
            ):
                rows.append(ev.pending(key, "qualified_assumption", excerpt))
            else:
                rows.append(ev.row("assumption", key, value, "", excerpt))
    rows.extend(_directions(text, ev, excerpt))
    if _REST.search(text) or re.search(r"初速度(?:大小)?(?:为|等于|是)零", text):
        rows.append(ev.row("quantity", "initial_velocity", 0.0, "m/s", excerpt))
    elif re.search(r"(?:物体|物块|小球|滑块|小车)(?:处于|保持)?静止(?:状态)?", text):
        rows.append(ev.row("assumption", "at_rest", True, "", excerpt))
    for r in _readings(text):
        specs = _descriptor(text, r, hints)
        if len(specs) == 1:
            rows.append(_quantity(specs[0], r, ev, excerpt))
        elif specs or r.unit or re.search(r"[=为]\s*$", text[: r.start]):
            rows.append(ev.pending("quantity", "unbound_quantity", excerpt))
    return rows


def _extract(text: str, ev: _Evidence, hints: list[_Quantity]) -> list[Row]:
    rows = []
    if cutoff := _NON_STEM.search(text):
        text = text[
            : cutoff.start()
        ]  # Answer keys, worked solutions and multiple-choice alternatives aren't givens.
    for raw in _CLAUSES.split(text):
        excerpt = raw.strip()
        if not excerpt:
            continue
        if len(excerpt) > 1200:
            rows.append(ev.pending("source", "long_unparsed_clause", excerpt[:160]))
            continue
        plain = _normalized(excerpt)
        if _STRUCTURE.search(plain):
            rows.append(ev.pending("structure", "unresolved_structure", excerpt))
        for label in _BODY_LABEL.findall(plain):
            # A named body may have its numeric conditions on a different authorized page.
            rows.append(ev.row("_body_reference", "structure", label, "", excerpt))
        ask = _ASK.search(plain)
        ask_end = _ASK_END.search(plain)
        given = plain[: ask.start()] if ask else "" if ask_end else plain
        interval = re.search(r"\d\s*[-至到±]\s*[+-]?\d|(?:至|到|、|和)\s*[+-]?\d", given)
        if _UNCERTAIN.search(given) or interval or re.search(r"如果|假如|假若|假设|若将|若把", given):
            qs = _closest(given, _QUANTITIES, linked=False)
            rows.append(ev.pending(qs[0].key if len(qs) == 1 else "quantity", "ambiguous_statement", excerpt))
        else:
            assertions = _assertions(given, ev, excerpt, hints)
            if not assertions and re.search(
                r"[=≈]|(?:等于|设为|取值为|大小为|为)\s*[a-zA-Zα-ω]|摩擦|空气阻力|静止|磁场方向|电场方向|不滑动",
                given,
            ):
                assertions.append(ev.pending("condition", "unparsed_condition", excerpt))
            rows.extend(assertions)
        if ask or ask_end:
            tail = plain[ask.end() :] if ask else plain
            target_rows = _targets(tail, ev, excerpt)
            # "求 2 s 后的速度" has a time qualifier; "速度是 2 m/s 吗" does not give a speed.
            if ask and _readings(tail):
                if (
                    not ask_end
                    and not _UNCERTAIN.search(tail)
                    and re.search(r"(?:后|时|内|的物体|的物块)", tail)
                ):
                    givens = _assertions(tail, ev, excerpt, hints)
                    rows.extend(givens)
                    target_rows = [t for t in target_rows if not any(g["key"] == t["key"] for g in givens)]
                else:
                    rows.append(ev.pending("target", "question_value_not_given", excerpt))
            rows.extend(target_rows or [ev.pending("target", "unparsed_target", excerpt)])
    return rows


def _source_ref(data: Mapping[str, Any], *, require_page: bool = False) -> Row | None:
    aid, sha, page = (data.get(k) for k in ("attachmentId", "sha256", "page"))
    if not (
        isinstance(aid, str) and aid.strip() and isinstance(sha, str) and re.fullmatch("[0-9a-fA-F]{64}", sha)
    ):
        return None
    if (require_page or page is not None) and (type(page) is not int or page < 1):
        return None
    return {"attachmentId": aid, "sha256": sha.lower(), **({"page": page} if page is not None else {})}


def _str_field(row: Mapping[str, Any], name: str) -> str:
    value = row.get(name)
    return value if isinstance(value, str) else ""


def _needs_transcription(data: Mapping[str, Any], text: str) -> bool:
    return not text.strip() or data.get("requiresTranscription") is True or bool(_IMAGE_CUE.search(text))


def _transcribed(ref: Row, transcripts: Inputs, hints: list[_Quantity]) -> tuple[list[Row], str]:
    # This list is produced privately from the re-authorized original. It is not a public request DTO.
    candidates = [
        t
        for t in transcripts
        if _source_ref(t) == ref
        and _str_field(t, "text").strip()
        and t.get("source")
        in (None, "teacher", "main_assistant", "private_transcription", "teacher_transcription")
    ]
    confirmed = sorted({_str_field(t, "text") for t in candidates if t.get("confirmedBy") == "teacher"})
    ev = _Evidence("teacher_transcription", ref)
    if len(confirmed) == 1:
        text = confirmed[0]
        rows = _extract(text, ev, hints)
        if not any(r["kind"] != "_body_reference" for r in rows):
            rows.append(ev.pending("transcription", "unparsed_transcription", text[:160]))
        return rows, _digest(text)
    if len(confirmed) > 1:
        return [ev.pending("transcription", "conflicting_transcriptions", t[:160]) for t in confirmed], ""
    if candidates:
        return [
            _Evidence("private_transcription", ref).pending(
                "transcription", "transcription_unconfirmed", _str_field(t, "text")
            )
            for t in candidates
        ], ""
    return [_Evidence("image", ref).pending("transcription", "image_transcription_required")], ""


def _conflict(row: Row, reason: str) -> Row:
    return row | {"kind": "pending", "status": "pending", "reason": reason}


def _finish(rows: list[Row], source_digest: str) -> Row:
    facts, targets, pending = [], [], []
    groups: dict[tuple[str, str], list[Row]] = {}
    bodies: dict[str, Row] = {}
    for row in rows:
        if row["source"] != "private_transcription":
            for label in _BODY_LABEL.findall(row["excerpt"]):
                bodies.setdefault(label, row)
        if row["kind"] == "_body_reference":
            continue
        if row["status"] == "pending":
            if row["reason"] != "no_confirmed_conditions":
                pending.append(row)
        else:
            groups.setdefault((row["kind"], row["key"]), []).append(row)
    if len(bodies) > 1:
        for r in bodies.values():
            pending.append(
                _Evidence(r["source"], r.get("sourceRef")).pending(
                    "structure", "unresolved_structure", r["excerpt"]
                )
            )
    for (kind, key), candidates in sorted(groups.items()):
        first = min(
            candidates, key=lambda r: (r["source"] != "teacher_correction", r["source"] != "stem", _digest(r))
        )
        if any(r["unit"] != first["unit"] or not _equal(r["value"], first["value"]) for r in candidates):
            pending.extend(_conflict(r, "conflicting_values") for r in candidates)
        elif len({label for r in candidates for label in _BODY_LABEL.findall(r["excerpt"])}) > 1:
            pending.extend(_conflict(r, "ambiguous_subject") for r in candidates)
        elif kind == "target":
            targets.append(first)
        elif not any(p["key"] == key for p in pending):
            facts.append(first)
    by_key = {r["key"]: r for r in facts}
    frictionless = by_key.get("frictionless_surface", {}).get("value")
    mu = by_key.get("friction_coefficient", {}).get("value")
    sign = by_key.get("charge_sign", {}).get("value")
    charge = by_key.get("charge", {}).get("value")
    geometry = by_key.get("surface_geometry", {}).get("value")
    incline = by_key.get("incline_angle", {}).get("value")
    for key1, key2, conflict in (
        ("frictionless_surface", "friction_coefficient", frictionless is True and mu is not None and mu > 0),
        (
            "surface_geometry",
            "incline_angle",
            geometry == "horizontal" and incline is not None and incline != 0,
        ),
        (
            "charge_sign",
            "charge",
            sign is not None and charge is not None and (1 if sign == "positive" else -1) * charge <= 0,
        ),
    ):
        if conflict:
            pending.extend(_conflict(by_key[k], "inconsistent_conditions") for k in (key1, key2))
            facts = [r for r in facts if r["key"] not in {key1, key2}]
    if not facts and not pending:
        pending.append(_Evidence("stem").pending("conditions", "no_confirmed_conditions"))
    pending = list({_digest(p): p for p in pending}.values())
    payload = dict(schemaVersion=_VERSION, sourceDigest=source_digest, facts=facts, targets=targets)
    return dict(
        **payload,
        pending=pending,
        status="pending" if pending else "locked",
        factLock=None if pending else _digest(payload),
    )


def build_problem_facts(
    stem: str,
    *,
    pdf_pages: Inputs = (),
    text_sources: Inputs = (),
    image_refs: Inputs = (),
    transcriptions: Inputs = (),
    corrections: Inputs = (),
    solve_knowns: Inputs = (),
) -> Row:
    """Build from a verbatim authorized stem, not a chat transcript or scene description.

    ``pdf_pages``: {attachmentId, sha256, page (1-based), text, requiresTranscription?}.
    ``text_sources``: authorized plain-text attachments {attachmentId, sha256, text}.
    ``image_refs``: {attachmentId, sha256, page?}. No path, URL or implicit full-PDF fallback.
    ``transcriptions``: same exact ref + text; only a server-attested confirmedBy='teacher'
    promotes a private reading. Extra/out-of-scope readings are ignored, never echoed.
    ``corrections``: append-ordered, authenticated {revision, text} from the problem ledger.
    ``solve_knowns``: optional solve.knowns / IR.knowns from the authorized question, NOT answers.
    """
    hints = _hints(solve_knowns)
    rows = _extract(stem, _Evidence("stem"), hints)
    sources = [_digest(["stem", stem])]
    images: dict[str, Row] = {}
    mentions_image = bool(_IMAGE_CUE.search(stem))
    for attachment in text_sources:
        ref = _source_ref(attachment)
        ev = _Evidence("attachment_text", ref)
        text = _str_field(attachment, "text")
        if not ref or "page" in ref:
            rows.append(ev.pending("source", "invalid_source_ref"))
        elif not text.strip():
            rows.append(ev.pending("source", "text_unavailable"))
        else:
            sources.append(_digest([ev.source, ref, text]))
            rows.extend(_extract(text, ev, hints))
            mentions_image |= bool(_IMAGE_CUE.search(text))
    for image in image_refs:
        ref = _source_ref(image)
        if ref is None:
            rows.append(_Evidence("image").pending("transcription", "invalid_source_ref"))
        else:
            images[_digest(ref)] = ref
    for page in pdf_pages:
        ref = _source_ref(page, require_page=True)
        if ref is None:
            rows.append(_Evidence("pdf_page").pending("page", "invalid_source_ref"))
            continue
        text = _str_field(page, "text")
        sources.append(_digest(["pdf_page", ref, text]))
        rows.extend(_extract(text, _Evidence("pdf_page", ref), hints))
        if _needs_transcription(page, text):
            images[_digest(ref)] = ref
    if mentions_image and not images:
        rows.append(_Evidence("image").pending("transcription", "image_transcription_required"))
    transcripts = list(transcriptions)
    for ident, ref in sorted(images.items()):
        additions, attestation = _transcribed(ref, transcripts, hints)
        sources.append(_digest(["image", ident, attestation]))
        rows.extend(additions)
    bundle = _finish(rows, _digest(sorted(set(sources))))
    for change in corrections:
        if change.get("source") in (None, "teacher", "teacher_correction"):
            bundle = apply_problem_correction(
                bundle, _str_field(change, "text"), revision=change.get("revision")
            )
    return bundle


def _replacement(text: str, marker: re.Match[str], ev: _Evidence, bundle: Row) -> list[Row]:
    """In an old -> new clause only the RHS can supply facts. Old values can disambiguate the key."""
    lhs, rhs = text[: marker.start()], text[marker.end() :]
    if _STRUCTURE.search(text):
        return [ev.pending("structure", "unresolved_structure", text)]
    if re.search(r"所求|求解目标|目标|题目问|问题|改求", lhs) and not _readings(rhs):
        return _targets(rhs, ev, text)
    if _DIR_ENTITY.search(lhs) and (
        re.search(r"方向|方位", lhs) or (_DIR_SIGNAL.search(rhs) and not _readings(rhs))
    ):
        owners = list(_DIR_ENTITY.finditer(lhs))
        if len(owners) == 1:
            owner = owners[0]
            old_axis = re.sub(r"原来|原先|本来|此前|原为|原是", "", lhs).rstrip("，, ")
            prior_axes = _directions(old_axis, ev, text)
            current = next((r for r in bundle["facts"] if r["key"] == owner.lastgroup), None)
            if current and any(
                p["status"] == "confirmed" and p["value"] != current["value"] for p in prior_axes
            ):
                return [ev.pending(str(owner.lastgroup), "stale_or_ambiguous_correction", text)]
            return _directions(owner[0] + "方向" + rhs, ev, text)
        return [ev.pending("direction", "unresolved_direction", text)]
    old, new = _readings(lhs), _readings(rhs)
    qlhs = _closest(lhs[: old[0].start] if old else lhs, _QUANTITIES, linked=False)
    # Validate one replacement at a time; never zip two old/new lists or borrow an old unit.
    if len(new) != 1 or len(old) > 1 or _UNCERTAIN.search(rhs):
        if not new and not old:
            revised = _assertions(rhs, ev, text, [])
            if revised:
                return revised
            if re.search(_SURFACE, lhs) and re.fullmatch(r"\s*(?:是)?(光滑|粗糙)(?:的)?\s*", rhs):
                return [ev.row("assumption", "frictionless_surface", "光滑" in rhs, "", text)]
        return [ev.pending("correction", "ambiguous_correction", text)]
    r = new[0]
    qrhs = _descriptor(rhs, r, [])
    candidates = qrhs or qlhs
    if (not candidates or candidates[0].key == "angle") and old:
        # A bare "原来30°，现在60°" identifies exactly one existing quantity by its signed,
        # dimensioned OLD value. Two angles of 30°, or no such value, is not a match.
        matched = [
            _BY_KEY[row["key"]]
            for row in bundle["facts"]
            if row["kind"] == "quantity"
            and row["key"] in _BY_KEY
            and (not candidates or row["unit"] == candidates[0].unit)
            and (v := old[0].as_unit(row["unit"])) is not None
            and _equal(v, row["value"])
        ]
        if matched or not candidates:
            candidates = matched
    if len(candidates) != 1 or (qrhs and qlhs and qrhs[0].key != qlhs[0].key):
        return [ev.pending("correction", "ambiguous_correction", text)]
    q = candidates[0]
    if old:
        previous = next((row for row in bundle["facts"] if row["key"] == q.key), None)
        old_value = old[0].as_unit(q.unit)
        if old_value is None or (previous is not None and not _equal(old_value, previous["value"])):
            return [ev.pending(q.key, "stale_or_ambiguous_correction", text)]
    return [_quantity(q, r, ev, text)]


def apply_problem_correction(bundle: Row, text: str, *, revision: int | None = None) -> Row:
    """Return a new bundle; callers supply only explicitly committed TEACHER changes.

    A what-if/suggestion is a no-op even here. Old and new values are NEVER co-extracted.
    A shorthand with no unique subject/unit remains pending instead of changing a guess.
    """
    if bundle.get("schemaVersion") != _VERSION:
        raise ValueError("unsupported problem facts schema")
    if not text.strip() or _EXPLORE.search(text):
        return deepcopy(bundle)
    ev = _Evidence("teacher_correction", {"revision": revision} if revision is not None else None)
    changes: list[Row] = []
    for sentence in re.split(r"[。；;\n]", text):
        raw = sentence.strip()
        if not raw:
            continue
        plain = _normalized(raw)
        if m := _MARK.search(plain):
            revised = _replacement(plain, m, ev, bundle)
            changes.extend(row | {"excerpt": raw} for row in revised)
        else:
            changes.extend(_extract(raw, ev, []))
    if not changes:
        changes.append(ev.pending("correction", "unparsed_correction", text))
    # An ambiguous revision is atomic: keep the previous evidence available and block a lock.
    delta = _finish(changes, "")
    unresolved = [r for r in delta["pending"] if r["reason"] != "no_confirmed_conditions"]
    if not unresolved and not (delta["facts"] or delta["targets"]):
        unresolved = [ev.pending("correction", "unparsed_correction", text)]
    if unresolved:
        additions = unresolved
        keep = bundle["facts"] + bundle["targets"] + bundle["pending"]
    else:
        additions = delta["facts"] + delta["targets"]
        keys = {row["key"] for row in delta["facts"]}
        keep = [row for row in bundle["facts"] + bundle["pending"] if row["key"] not in keys]
        if not delta["targets"]:
            keep.extend(bundle["targets"])
    return _finish(deepcopy(keep) + additions, _digest([bundle["sourceDigest"], text, revision]))
