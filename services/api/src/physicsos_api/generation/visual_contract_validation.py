"""The author supplies a dimensioned experiment, never executable code or solver output."""

from __future__ import annotations

import hashlib
import itertools
import json
import math
import re
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, ValidationError, model_validator


class VisualLessonError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.repairable = code in {
            "VISUAL_INVALID_CONTRACT",
            "VISUAL_UNIT_MISMATCH",
            "VISUAL_PARAMETER_UNBOUND",
            "VISUAL_WIRE_LIMIT",
            "VISUAL_NUMERIC_RANGE",
            "VISUAL_PAINT_UNRESOLVED",
        }


def canonical(value: Any) -> bytes:
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode()


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value)).hexdigest()


def unsupported(message: str) -> VisualLessonError:
    return VisualLessonError("VISUAL_UNSUPPORTED_PHYSICS", message)


def _plain(value: str) -> str:
    if not value.strip() or re.search(
        r"[\x00-\x1f\x7f<>]|://|(?:javascript|data|file|blob):|www\.|\]\(|```", value, re.I
    ):
        raise ValueError("plain text without markup, links or control characters required")
    return value.strip()


def _id(value: str) -> str:
    if value in {"constructor", "prototype", "__proto__"}:
        raise ValueError("reserved identifier")
    return value


Id = Annotated[str, Field(pattern=r"^[a-zA-Z][a-zA-Z0-9_-]{0,39}$"), AfterValidator(_id)]
Label = Annotated[str, Field(min_length=1, max_length=96), AfterValidator(_plain)]
Text = Annotated[str, Field(min_length=1, max_length=520), AfterValidator(_plain)]
Color = Annotated[str, Field(pattern=r"^#[0-9A-Fa-f]{6}$")]
Number = Annotated[float, Field(allow_inf_nan=False, ge=-1e12, le=1e12)]
Units = Literal["kg", "C", "m", "s", "m/s", "m/s^2", "N", "N/C", "T", "deg", "1"]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class ParamRef(StrictModel):
    param: Id


Atom = Number | ParamRef
Vector = Annotated[list[Atom], Field(min_length=3, max_length=3)]
Point = Annotated[list[Number], Field(min_length=3, max_length=3)]
Size = Annotated[list[Annotated[float, Field(gt=0, le=1e8)]], Field(min_length=3, max_length=3)]


class Parameter(StrictModel):
    id: Id
    label: Label
    unit: Units
    default: Number
    values: Annotated[list[Number], Field(min_length=2, max_length=5)]

    @model_validator(mode="after")
    def distinct_choices(self) -> Parameter:
        if self.values != sorted(set(self.values)) or self.default not in self.values:
            raise ValueError("values must be distinct, ascending and include default")
        return self


class Step(StrictModel):
    title: Label
    text: Text
    at: Annotated[float, Field(ge=0, le=120)]


class Body(StrictModel):
    id: Id
    label: Label
    shape: Literal["box", "sphere", "cylinder"]
    size: Size
    color: Color = "#287c9d"
    mass: Atom
    charge: Atom = 0.0
    position: Vector
    velocity: Vector


class Interaction(StrictModel):
    id: Id
    body: Id


class Gravity(Interaction):
    kind: Literal["gravity"]
    g: Atom


class Applied(Interaction):
    kind: Literal["force"]
    vector: Vector


class Electric(Interaction):
    kind: Literal["electric"]
    field: Vector


class Magnetic(Interaction):
    kind: Literal["magnetic"]
    field: Vector


class Incline(Interaction):
    kind: Literal["incline"]
    angle: Atom
    friction: Atom
    speed: Atom = 0.0


Law = Annotated[Gravity | Applied | Electric | Magnetic | Incline, Field(discriminator="kind")]


class Apparatus(StrictModel):
    id: Id
    label: Label
    kind: Literal["box", "sphere", "cylinder", "plane"]
    position: Point
    size: Size
    rotation: Point = Field(default_factory=lambda: [0.0, 0.0, 0.0])
    color: Color = "#8a979b"


class AuthorLesson(StrictModel):
    schemaVersion: Literal[1]
    title: Label
    mode: Literal["auto", "3d", "animation", "experiment"]
    durationSeconds: Annotated[float, Field(gt=0, le=120)]
    steps: Annotated[list[Step], Field(min_length=2, max_length=12)]
    parameters: Annotated[list[Parameter], Field(min_length=1, max_length=3)]
    bodies: Annotated[list[Body], Field(min_length=1, max_length=5)]
    interactions: Annotated[list[Law], Field(max_length=16)]
    apparatus: Annotated[list[Apparatus], Field(max_length=10)] = Field(default_factory=list)

    @model_validator(mode="after")
    def relationships(self) -> AuthorLesson:
        times = [s.at for s in self.steps]
        if times[0] != 0 or times != sorted(set(times)) or times[-1] >= self.durationSeconds:
            raise ValueError("steps must start at zero and increase strictly before the end")
        ids = [x.id for x in (*self.bodies, *self.interactions, *self.apparatus, *self.parameters)]
        if len(ids) != len(set(ids)):
            raise ValueError("body, parameter, interaction and apparatus ids must be unique")
        if any(law.body not in {b.id for b in self.bodies} for law in self.interactions):
            raise ValueError("interaction references an unknown body")
        count = math.prod(len(p.values) for p in self.parameters)
        if count > 12 or count * len(self.bodies) > 24:
            raise ValueError("at most 12 complete parameter combinations and 24 body/combinations")
        return self


def parse_author(raw: dict[str, Any]) -> AuthorLesson:
    try:
        if not isinstance(raw, dict) or len(canonical(raw)) > 32_768:
            raise ValueError("invalid lesson size")
        if raw.get("status") in ("unsupported", "needs_material") and set(raw) == {"status", "reason"}:
            reason = raw["reason"]
            if not isinstance(reason, str) or not 1 <= len(reason) <= 520:
                raise ValueError("invalid reason")
            reason = _plain(reason)
            if raw["status"] == "needs_material":
                raise VisualLessonError("VISUAL_NEEDS_MATERIAL", reason)
            raise unsupported(reason)
        if type(raw.get("schemaVersion")) is not int:
            raise ValueError("schemaVersion must be the integer 1")
        return AuthorLesson.model_validate(raw)
    except VisualLessonError:
        raise
    except ValidationError as error:
        issues = error.errors(include_url=False, include_input=False, include_context=False)
        location = ".".join(str(x) for x in issues[0]["loc"] if isinstance(x, (int, str)))[:100]
        # A location may contain an author's unknown key. Only expose safe field names.
        safe_location = location if re.fullmatch(r"[A-Za-z0-9_.-]{1,100}", location) else "lesson"
        code = (
            "VISUAL_UNSUPPORTED_PHYSICS"
            if issues[0]["type"] == "union_tag_invalid"
            else "VISUAL_INVALID_CONTRACT"
        )
        raise VisualLessonError(code, f"课程物理契约未通过：{safe_location}。") from None
    except (RecursionError, OverflowError, ValueError, TypeError, UnicodeError):
        raise VisualLessonError(
            "VISUAL_INVALID_CONTRACT", "课程必须是有界、有限数值的版本化 JSON。"
        ) from None


def parameter_grid(lesson: AuthorLesson) -> list[tuple[str, dict[str, float]]]:
    default = {p.id: p.default for p in lesson.parameters}
    result = [("default", default)]
    for xs in itertools.product(*(p.values for p in lesson.parameters)):
        values = dict(zip(default, xs, strict=True))
        if values != default:
            result.append((f"v{len(result)}", values))
    return result


def author_contract() -> str:
    return """仅输出一个严格 JSON 对象。按实际题意自由组合下述物理基元，不查找或虚构实验 ID。
不要输出代码、公式表达式、URL、外部文件、关键帧、验证状态或额外键。
必需 schemaVersion:1,title(纯文本),mode:auto|3d|animation|experiment,durationSeconds:(0,120]（物理秒）。
另需 steps:[{at,title,text}]（2–12 段，从 0 严格递增，最后一段早于结束）,parameters,bodies,interactions。
课程与步骤的标题优先用简短短语。
每步 text 只写一句：一个可执行的动作和一个当场可见的结果（位置、轨迹、箭头或读数）。
点步骤会在 at 对应的物理时刻暂停。需对比时保持暂停，在同一物理时刻只切换一个已有参数的档位，不重置、不重播。
只用现有播放器：不得新增控件，不自定义镜头或样式，不使用外部素材。
原题的已知条件不得新增或改写，不把所求量当成已知量。不编造数值读数或计算结果。
可选 apparatus。id 为 ASCII 字母开头、字母数字_-，各类间唯一。右手系 +Y 向上。
parameters 为 1–3 个 {id,label,unit,default,values}；values 为 2–5 个递增有限离散值且包含 default。
所有组合≤12、组合数×物体数≤24。只用题意允许变化的量，每一档实际改变物理量且效果可辨。
不要给装饰开关或无关控制。
Atom=有限数值或 {"param":"参数id"}（单位必须与字段相同）。Vec=[Atom,Atom,Atom]；不写表达式或字符串数字。
units: kg,C,m,s,m/s,m/s^2,N,N/C,T,deg,1。微观实验也按物理秒给 durationSeconds（回旋最长三圈）。
bodies: 1–5 个。必需 id,label,shape:"box"|"sphere"|"cylinder",size:[正数,正数,正数](m，全长)，
mass:Atom(kg>0),position:Vec(m，初始质心),velocity:Vec(m/s)；可选 charge:Atom(C),color:"#rrggbb"。
各物体独立，可作对比，不会相互碰撞。只在未锁定的自由度内选择尺寸、物理时间窗和观察时刻：
让物体与位移尺度相称，时间窗覆盖现象，差异在默认画面中可辨。
interactions: 0–16 个，均有 id,body(目标物体 id),kind。每种只允许对应的附加字段：
gravity:{g:Atom(m/s^2,正数，向下)}；force:{vector:Vec(N)}，支持多个恒力叠加；
electric:{field:Vec(N/C)}（匀强电场，F=qE）；magnetic:{field:Vec(T)}（非零匀强磁场，F=q v×B）。
垂直和平行速度同时存在时为三维螺旋。自由物体可叠加重力、恒力、电场与一个磁场，电磁力需非零电荷。
incline:{angle:Atom(deg,0≤θ<90),friction:Atom(1,0≤μ≤10),speed?:Atom(m/s,沿坡向下为正)}。
斜面初速仅用 speed 声明，此时 body.velocity 必须为零。需一项重力，仅支持重力、法向约束与库仑摩擦。
动静摩擦系数相同。平台根据物理基元生成轨迹、分力、合力、速度及斜面/场区；自由匀速可无作用力。
apparatus: 可选，最多 10 个静态道具 {id,label,kind:"box"|"sphere"|"cylinder"|"plane",
position:[x,y,z](m),size:[x,y,z](m),rotation?:[x,y,z](弧度),color?:"#rrggbb"}。
道具不产生碰撞或力学效果，不得拿装饰代替动力学。
若缺条件，输出 {"status":"needs_material","reason":"具体缺什么"}；未支持的数值模型输出
{"status":"unsupported","reason":"具体不能验证什么"}，不给出基元无法验证的解答，不得替换题意。
短例（仅当题意允许改变摩擦系数时，勿套用示例数值，不是模板）：
{"schemaVersion":1,"title":"斜面摩擦","mode":"experiment","durationSeconds":2,
"steps":[{"at":0,"title":"看重力","text":"看重力箭头：它竖直向下。"},
{"at":1,"title":"比位移","text":"保持暂停，将摩擦系数从 0.4 切到 0.1：滑块在同一时刻沿坡离起点更远。"}],
"parameters":[{"id":"mu","label":"摩擦系数","unit":"1","default":0.4,"values":[0.1,0.4]}],
"bodies":[{"id":"cart","label":"滑块","shape":"box","size":[0.6,0.35,0.4],
"mass":2,"position":[0,0,0],"velocity":[0,0,0]}],
"interactions":[{"id":"weight","kind":"gravity","body":"cart","g":10},
{"id":"ramp","kind":"incline","body":"cart","angle":30,"friction":{"param":"mu"},"speed":0}]}"""
