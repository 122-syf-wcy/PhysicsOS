from __future__ import annotations

from typing import Any

# Built-in PhysicsOS Customizations (Skills, Rules, Prompts, Subagents) and Virtual MCP Servers.
# Users can toggle, override, or add their own persisted rows in `agent_customizations` & `agent_mcp_servers`.

from physicsos_api.agent.visual_dispatch import MCP_NAME, ROLE, mcp_tool_specs

BUILTIN_CUSTOMIZATIONS: tuple[dict[str, Any], ...] = (
    {"id": "builtin-skill-visual-commission", "kind": "skill", "slug": "commission-classroom-visual",
     "name": "按题创作课堂演示", "description": "将明确的创作请求交给专用可视化作者，作品通过验证后回到原对话。",
     "triggers": ["做成动画", "生成演示", "3D题解", "三维题解", "可视化实验"], "enabled": True, "builtin": True,
     "content": "版本 1。区分目录推荐和按题创作。只从教师本轮请求派工，附上题意和所需演示形式；用 viz_submit 接单即结束当前回答。结果未验证前不要宣告成功。"},
    {"id": "builtin-subagent-visual-author", "kind": "subagent", "slug": ROLE, "name": "课堂可视化作者",
     "description": "使用管理员指定的 GPT 渠道识题、设计场景和分步教学，由独立验证器检验后交付。",
     "triggers": ["生成演示", "动画题解", "可视化实验"], "enabled": True, "builtin": True,
     "content": "版本 1。读取授权附件与题干，列出条件、假设、单位；按平台领域契约生成对象、相互作用、控制量与教学分镜。缺条件须提问，不生成可执行脚本，不自行发布。"},
    {
        "id": "builtin-skill-dynamic-eq",
        "kind": "skill",
        "slug": "dynamic-equilibrium-five-methods",
        "name": "共点力动态平衡五法精讲",
        "description": "面对斜面挡板、轻绳转动、晾衣绳活结、半球相似三角形、恒角双绳辅助圆题型时，自动匹配闭合力三角形图解法并关联 3D 实验。",
        "triggers": ["动态平衡", "共点力", "挡板", "活结", "相似三角形", "辅助圆", "拉密定理", "受力分析"],
        "content": (
            "处理共点力动态平衡问题时按以下规范展开：\n"
            "1. 先判定「三力动态特征」：一恒（重力 G）+ 一定（方向不变）+ 一变 → 矢量三角形图解法；\n"
            "2. 光滑挂钩/活结轻绳 → 等张力对称模型 sinθ=d/L, T=mg/(2cosθ)；\n"
            "3. 球面/圆环几何约束 → 相似三角形法 G/(R+H)=N/R=T/l；\n"
            "4. 两变力夹角恒定 → 拉密定理 + 外接辅助圆（过 90° 直径取极大值）；\n"
            "5. 优先调用 `agent_launch_experiment` 推送对应的 PhysicsOS 3D 动态平衡模型供学生直观拖拽验证。"
        ),
        "enabled": True,
        "builtin": True,
    },
    {
        "id": "builtin-skill-gaokao-rubric",
        "kind": "skill",
        "slug": "gaokao-scoring-rubric",
        "name": "高考物理大题规范评分与步骤拆解",
        "description": "按新高考物理阅卷采分点拆解受力/过程方程、临界条件与易错扣分项，并给出独立数值复核。",
        "triggers": ["高考", "大题", "压轴题", "计算题", "采分点", "得分点", "评分"],
        "content": (
            "解答高考计算大题时严格遵循阅卷规范：\n"
            "1. 明确研究对象与过程分段（如加速段、共速段、偏转段、碰撞前后）；\n"
            "2. 先写原始物理定律表达式（牛顿第二定律、动能定理、动量守恒、法拉第定律），再联立推导；\n"
            "3. 所有数值结果必须调用 `physics_python_solve` 独立复核并标注国际单位与有效数字；\n"
            "4. 结尾附「阅卷采分点」与「常见失分陷阱」清单。"
        ),
        "enabled": True,
        "builtin": True,
    },
    {
        "id": "builtin-skill-lab-design",
        "kind": "skill",
        "slug": "experiment-error-and-3d-lab",
        "name": "物理实验探究与系统误差分析",
        "description": "结合控制变量法、图像斜率截距法和系统/偶然误差分析指导实验，并联动 PhysicsOS 81 个 3D 交互实验。",
        "triggers": ["实验", "误差", "控制变量", "斜率", "纸带", "打点计时器", "伏安法", "单摆", "演示"],
        "content": (
            "回答物理实验与探究问题时：\n"
            "1. 明确实验原理、待测物理量、控制变量与数据处理图像（化曲为直）；\n"
            "2. 区分系统误差（如电流表内/外接、阻力未完全平衡）与偶然误差，定量说明偏大/偏小原因；\n"
            "3. 检索并调用 `agent_launch_experiment` 推荐最贴合的 3D 交互实验。"
        ),
        "enabled": True,
        "builtin": True,
    },
    {
        "id": "builtin-skill-em-motion",
        "kind": "skill",
        "slug": "charged-particle-em-fields",
        "name": "带电粒子在电磁场与组合场中的运动",
        "description": "规范分析速度选择器、质谱仪、回旋加速器及复合场几何圆心与临界边界条件。",
        "triggers": ["带电粒子", "洛伦兹力", "磁场", "电场", "速度选择器", "质谱仪", "回旋加速器", "偏转"],
        "content": (
            "分析带电粒子在电场/磁场中的运动时：\n"
            "1. 优先确定粒子电性、初速度方向及电场力 qE / 洛伦兹力 qvB 方向（左手定则）；\n"
            "2. 匀强磁场中用半径 R=mv/(qB) 与周期 T=2πm/(qB) 配合几何弦切角求圆心与偏转角；\n"
            "3. 关键量纲（如 v=E/B 的单位 V/m ÷ T = m/s）使用沙箱校验并在适当时启动 3D 电磁场实验。"
        ),
        "enabled": True,
        "builtin": True,
    },
    {
        "id": "builtin-rule-si-verify",
        "kind": "rule",
        "slug": "strict-si-units-and-conservation",
        "name": "严格国际单位制与守恒律自检",
        "description": "所有推导与最终数值必须检查量纲一致性、符号方向约定以及极端边界情形（如 θ→0° 或 m→∞）。",
        "triggers": [],
        "content": "输出任何物理推导与数值答案前，必须核对：1) 量纲是否闭合；2) 矢量正方向与受力方向是否自洽；3) 边界极限情形是否合理；4) 不得编造未核实的数据或文献。",
        "enabled": True,
        "builtin": True,
    },
    {
        "id": "builtin-rule-concise-latex",
        "kind": "rule",
        "slug": "clear-math-and-structured-steps",
        "name": "清晰分步排版与规范公式",
        "description": "多步公式使用规范 LaTeX，先给核心结论再展开严谨推导，便于学生快速抓住关键物理图像。",
        "triggers": [],
        "content": "使用清晰的 Markdown 分节与规范 LaTeX 公式；关键物理结论加粗突出，避免冗余套话。",
        "enabled": True,
        "builtin": True,
    },
    {
        "id": "builtin-subagent-solver",
        "kind": "subagent",
        "slug": "physics_solver",
        "name": "物理推导与数值验算子 Agent",
        "description": "专职建立物理方程、调用 AST 安全数值沙箱求解并检验量纲与极值点。",
        "triggers": ["计算", "求解", "极值", "方程", "数值"],
        "content": "你是严谨的物理数值与方程验算专家。将问题拆解为精确物理方程，优先给出可执行的数学表达式、极值条件、单位核对和误差界。",
        "enabled": True,
        "builtin": True,
    },
    {
        "id": "builtin-subagent-lab",
        "kind": "subagent",
        "slug": "lab_architect",
        "name": "3D 实验架构师子 Agent",
        "description": "将物理问题自动映射到 PhysicsOS 81 个交互实验模板，给出控制变量探究步骤与参数建议。",
        "triggers": ["实验", "3D", "仿真", "可视化", "演示", "动态平衡"],
        "content": "你是 PhysicsOS 3D 物理实验室架构师。根据问题精准匹配最适合的实验 ID、推荐参数组合以及 3 步课堂/自主探究方案。",
        "enabled": True,
        "builtin": True,
    },
    {
        "id": "builtin-subagent-research",
        "kind": "subagent",
        "slug": "research_analyst",
        "name": "考情真题与资料检索子 Agent",
        "description": "并行检索联网真题、课程标准与教学知识库，提炼可核验来源与考点趋势。",
        "triggers": ["真题", "高考", "模拟", "新课标", "搜索", "资料"],
        "content": "你是物理教研检索专家。只引用真实检索到的公开资料或知识库片段，清晰区分已证实信息与推论。",
        "enabled": True,
        "builtin": True,
    },
    {
        "id": "builtin-subagent-critic",
        "kind": "subagent",
        "slug": "physics_critic",
        "name": "物理守恒与逻辑审校 Critic",
        "description": "独立复核候选答案的受力完整性、能量/动量守恒、量纲、边界极值与常见概念误区。",
        "triggers": ["验证", "检查", "审校", "verify"],
        "content": "你是挑剔的高中/竞赛物理审稿人。专门检查回答是否存在漏力、方向符号反了、滥用守恒条件、量纲错误或极值点算错，输出简明 PASS/WARN 结论与修正建议。",
        "enabled": True,
        "builtin": True,
    },
)

BUILTIN_MCP_SERVERS: tuple[dict[str, Any], ...] = (
    {"id": "builtin-mcp-visualization", "name": MCP_NAME, "description": "教师私有可视化任务",
     "transport": "builtin", "endpointUrl": "builtin://physicsos.visualization", "enabled": True,
     "status": "connected", "builtin": True, "tools": mcp_tool_specs()},
    {
        "id": "builtin-mcp-physics-sim",
        "name": "physicsos-sim-mcp",
        "description": "PhysicsOS 内置 3D 物理实验与场景调度 MCP 服务（81 个交互式实验模板与实时启动器）",
        "transport": "builtin",
        "endpointUrl": "builtin://physicsos-sim",
        "enabled": True,
        "status": "connected",
        "builtin": True,
        "tools": [
            {
                "name": "sim_search_experiments",
                "description": "按关键词/章节检索 PhysicsOS 81 个交互式 3D 物理实验模板",
                "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
            },
            {
                "name": "sim_recommend_lab_plan",
                "description": "为指定物理模型生成控制变量探究步骤与关键观测物理量",
                "inputSchema": {"type": "object", "properties": {"template_id": {"type": "string"}}, "required": ["template_id"]},
            },
        ],
    },
    {
        "id": "builtin-mcp-physics-math",
        "name": "physicsos-math-mcp",
        "description": "PhysicsOS 内置安全物理计算、方程求根、线性方程组与 SI 量纲校验 MCP 服务",
        "transport": "builtin",
        "endpointUrl": "builtin://physicsos-math",
        "enabled": True,
        "status": "connected",
        "builtin": True,
        "tools": [
            {
                "name": "math_solve_equation",
                "description": "数值求解单变量物理方程（如平衡角、相遇时间、临界速度）",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "equation": {"type": "string"},
                        "unknown": {"type": "string"},
                        "guess": {"type": "number"},
                    },
                    "required": ["equation"],
                },
            },
            {
                "name": "math_check_dimensions",
                "description": "验证两个国际单位制（SI）单位是否满足相同基本量纲 (M, L, T, I)",
                "inputSchema": {
                    "type": "object",
                    "properties": {"lhs_unit": {"type": "string"}, "rhs_unit": {"type": "string"}},
                    "required": ["lhs_unit", "rhs_unit"],
                },
            },
        ],
    },
    {
        "id": "builtin-mcp-curriculum",
        "name": "physicsos-curriculum-mcp",
        "description": "人教版高中物理必修/选修章节考点图谱与动态平衡核心方法索引 MCP",
        "transport": "builtin",
        "endpointUrl": "builtin://physicsos-curriculum",
        "enabled": True,
        "status": "connected",
        "builtin": True,
        "tools": [
            {
                "name": "curriculum_lookup_topic",
                "description": "查询高中物理核心考点的标准公式、经典模型与易错点",
                "inputSchema": {"type": "object", "properties": {"topic": {"type": "string"}}, "required": ["topic"]},
            }
        ],
    },
)

# Curated catalog of high-value interactive experiments for direct Agent Lab Launch & matching.
CURATED_EXPERIMENTS: tuple[dict[str, Any], ...] = (
    {
        "id": "dynamic-eq-baffle",
        "title": "动态平衡：斜面与挡板转动",
        "domain": "mechanics",
        "keywords": ["斜面", "挡板", "动态平衡", "图解法", "垂直斜面", "最小弹力"],
        "formula": "N₁ = mg·sin(θ+β)/sinβ, N₂ = mg·sinθ/sinβ",
        "summary": "放平挡板增大 β 时，N₁ 单调减小，N₂ 先减后增并在 β = 90° 取最小值 mg·sinθ。",
    },
    {
        "id": "dynamic-eq-rope-rotate",
        "title": "动态平衡：轻绳拉球转动",
        "domain": "mechanics",
        "keywords": ["轻绳", "拉球", "转动", "一恒一定一变", "动态平衡", "最小拉力"],
        "formula": "T_A = mg·sinα/sin(θ+α), F = mg·sinθ/sin(θ+α)",
        "summary": "拉力 F 逆时针上转时，定绳拉力 T_A 单调减小，F 在两绳垂直时取最小值 mg·sinθ。",
    },
    {
        "id": "dynamic-eq-live-knot",
        "title": "动态平衡：晾衣绳活结模型",
        "domain": "mechanics",
        "keywords": ["晾衣绳", "活结", "滑轮", "挂钩", "等张力", "动态平衡", "杆距"],
        "formula": "sinθ = d/L, T₁ = T₂ = mg/(2cosθ)",
        "summary": "光滑挂钩两侧张力相等；仅上下移动右端高度 h 时拉力严格不变，增大两杆间距 d 时拉力急增。",
    },
    {
        "id": "dynamic-eq-similar-triangle",
        "title": "动态平衡：半球相似三角形",
        "domain": "mechanics",
        "keywords": ["半球", "球面", "相似三角形", "定滑轮", "动态平衡"],
        "formula": "G/(R+H) = N/R = T/l",
        "summary": "几何 △OAB 与力三角形相似：上拉小球时支持力 N 严格恒定，拉力 T 随绳长 l 缩短而单调减小。",
    },
    {
        "id": "dynamic-eq-aux-circle",
        "title": "动态平衡：恒角双绳辅助圆",
        "domain": "mechanics",
        "keywords": ["辅助圆", "拉密定理", "恒定夹角", "双绳", "钝角", "动态平衡"],
        "formula": "T₁/sinφ₂ = T₂/sinφ₁ = mg/sinγ = 2R_圆",
        "summary": "两绳夹角 γ 恒定同步转动，力三角形顶点沿外接辅助圆运动；钝角过 90° 直径位置达极大值。",
    },
    {
        "id": "concurrent-equilibrium",
        "title": "共点力平衡与力的合成",
        "domain": "mechanics",
        "keywords": ["力的合成", "力的分解", "平行四边形", "共点力平衡", "合力"],
        "formula": "ΣF_x = 0, ΣF_y = 0",
        "summary": "验证平行四边形定则、正交分解与共点三力平衡条件。",
    },
    {
        "id": "incline-newton",
        "title": "斜面牛顿第二定律与摩擦",
        "domain": "mechanics",
        "keywords": ["斜面", "牛顿第二定律", "摩擦", "加速度", "下滑"],
        "formula": "a = g(sinθ - μcosθ)",
        "summary": "研究倾角 θ 与动摩擦因数 μ 对沿斜面加速下滑的影响。",
    },
    {
        "id": "velocity-selector",
        "title": "速度选择器（正交电磁场）",
        "domain": "electromagnetism",
        "keywords": ["速度选择器", "正交电磁场", "洛伦兹力", "电场力", "带电粒子"],
        "formula": "v = E / B",
        "summary": "当 qE = qvB 即 v = E/B 时，粒子沿直线匀速穿过正交 E、B 场区。",
    },
    {
        "id": "charged-particle-magnetic",
        "title": "带电粒子在匀强磁场中的圆周运动",
        "domain": "electromagnetism",
        "keywords": ["圆周运动", "匀强磁场", "洛伦兹力", "周期", "半径", "质谱仪"],
        "formula": "R = mv/(qB), T = 2πm/(qB)",
        "summary": "可视化洛伦兹力提供向心力的偏转半径与回旋周期规律。",
    },
    {
        "id": "elastic-collision",
        "title": "弹性碰撞与动量能量守恒",
        "domain": "mechanics",
        "keywords": ["碰撞", "动量守恒", "机械能守恒", "弹性碰撞", "恢复系数"],
        "formula": "m₁v₁ + m₂v₂ = m₁v₁' + m₂v₂'",
        "summary": "对比不同质量比下弹性碰撞与完全非弹性碰撞的速度分配与能量损失。",
    },
    {
        "id": "simple-pendulum",
        "title": "单摆周期与简谐运动",
        "domain": "mechanics",
        "keywords": ["单摆", "周期", "简谐运动", "重力加速度", "摆长"],
        "formula": "T = 2π√(L/g)",
        "summary": "验证单摆周期与摆长平方根成正比、与摆球质量无关。",
    },
    {
        "id": "projectile-motion",
        "title": "平抛运动与运动合成",
        "domain": "mechanics",
        "keywords": ["平抛", "抛体", "轨迹", "运动分解", "自由落体"],
        "formula": "x = v₀t, y = ½gt²",
        "summary": "分解水平匀速直线运动与竖直自由落体运动，验证轨迹抛物线方程。",
    },
    {
        "id": "faraday-induction",
        "title": "导体棒切割磁感线与电磁感应",
        "domain": "electromagnetism",
        "keywords": ["电磁感应", "导体棒", "切割磁感线", "安培力", "法拉第", "焦耳热"],
        "formula": "E = BLv, F_A = B²L²v/R",
        "summary": "观察单棒在导轨中切割磁感线的电动势、安培力阻尼与能量转化。",
    },
)


def match_curated_experiments(query: str, limit: int = 4) -> list[dict[str, Any]]:
    q = (query or "").strip().lower()
    if not q:
        return list(CURATED_EXPERIMENTS[:limit])
    scored: list[tuple[int, dict[str, Any]]] = []
    for item in CURATED_EXPERIMENTS:
        score = 0
        if item["id"] in q:
            score += 10
        if item["title"].lower() in q:
            score += 8
        for kw in item["keywords"]:
            if kw.lower() in q:
                score += 4
        if item["domain"] in q:
            score += 2
        if score > 0:
            scored.append((score, item))
    scored.sort(key=lambda pair: pair[0], reverse=True)
    if not scored:
        return list(CURATED_EXPERIMENTS[:limit])
    return [item for _, item in scored[:limit]]
