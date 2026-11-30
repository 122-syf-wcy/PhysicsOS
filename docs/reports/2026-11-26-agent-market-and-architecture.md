# PhysicsOS Agent 架构成熟度与市场对照

调研日期：2026-11-26。对象是 `codex/python-platform-rewrite` 当前工作区（HEAD `a7bb8c2e27ff`，含未提交实现），不是对线上镜像的审计。本轮查阅公开的一手资料、项目历史和当前源码，另做禁网故障注入与反例检查。没有调用真实模型、上传教师材料或修改业务代码。市场产品部分评价公开机制，不代表我们实测了这些产品的解题准确率。

## 结论与决策

PhysicsOS 已经是会选择工具并执行任务的领域 Agent。它最成熟的是**把一个受支持的物理场景交付为可验证作品**；最弱的是**主助教能否带着原题条件持续推理，以及它凭什么说自己的答案已核验**。相比编程 Agent，不共享通用 shell 不是问题，不能区分“没查到”“算错了”和“验证通过”才是问题。建议保留自研内核，收紧对教师的质量承诺，先用同题盲评决定是否追平旧版。

采用本报告自己的尺度，不是行业标准或公开榜单：L1 能回应；L2 能选择工具做多步任务；L3 在明确边界内能恢复任务、凭独立证据验收或拒绝交付；L4 在更广任务集上也有真实模型重复盲评、失败率与成本证据。**普通教学对话 L2；受支持场景的作品交付链 L3；不限题型的教学正确性未定级。** 等级评价行为与证据，不评价底层模型智力，也不据文档给竞品授予 L4。

## 市场样本：比较什么，不能比较什么

| 产品和边界 | 一手资料可确认的机制 | 对 PhysicsOS 的实际意义 |
| --- | --- | --- |
| Claude Code，面向有工作目录和工具的任务 | 收集上下文、行动、验证并迭代；测试输出进入下一步。子 Agent 有自己的上下文及可配置工具，父 Agent 接收结果摘要。会话可恢复；官方也提示压缩会损失早期细节。 | 重点不是“有子 Agent”，而是老师指出错误后，系统能找回原始证据、执行检查、带着检查结果再回答。不能假设对方能无损记住长对话。 |
| OpenAI Codex，区分本地 CLI 和云端任务 | 工具执行结果回到模型循环；App Server 区分可恢复的 thread、一次 turn 和命令或改动等 item。沙箱限制可做什么，审批决定何时询问用户。云端产品展示命令和测试证据，仍要求人审查。 | `run` 完成只说明执行结束，不应让前端据此显示“答案正确”。呈现结果时，附上受权限保护的物理命题、验算数值、单位和适用条件，而不是给教师开放通用终端。 |
| DeepSeek Harness（`dsh`），区分上游宿主与旧 PhysicsOS 预设 | 上游按追加的 `SessionEvent` 派生模型消息，已结算失败也能进记录。模型提供商和工具权限分别装配。PhysicsOS 旧版固定 `dsh-v0.1.7-rc.2`（`477b4f4`），不是所有上游工具都给学生；历史候选确有一次真实模型作业，8 次写入调用，并检查关键帧、改参与重启。 | 旧基线是实际产品而非上游功能全集。值得保留的是可重放的工具证据、受限授权和真实作业档案，不是每个插件。单题成功不能推出旧版所有题都更好。 |
| Gemini Deep Research，非编程任务的参照 | Google 帮助文档明确描述用户可以编辑研究计划、选择资料源，再启动研究、打开报告。 | 多题 PDF 或建模假设含糊时，把“选哪道题、读哪几页、按哪个假设”交给教师确认。无需让每个简单提问都审批。 |

另一种有用的参照是 OpenHands：其公开 SDK 提供独立容器工作区。隔离有利于重放外部副作用，却不证明答案正确。在我们这里，数据库隔离、浏览器沙箱与教学正确性也应分别验收。SWE-bench 等仓库修复任务的分数不属于物理教学指标，本报告不据此排名。

## 当前架构：哪些是真本事

按 Anthropic 对 [workflow 与 agent 的区分](https://www.anthropic.com/engineering/building-effective-agents)，我们是混合架构：普通主对话由模型选择下一项工具；课堂作者可以设计原先没有的场景，但谁能收题、何时重试、何时发布，由程序的状态机控制。它不必变成另一个可无限调用工具的终端 Agent 才有价值。

| 维度 | 对当前工作区的判断 | 证据及边界 |
| --- | --- | --- |
| 主循环与工具 | 已有模型选工具、读取结果再决策的真实循环，不是一次模型调用套 UI。复杂题的预算到顶时会撤掉工具并要求合成答案。 | [工具预算](../../services/api/src/physicsos_api/agent/workflows.py#L1239)、[证据裁剪](../../services/api/src/physicsos_api/agent/workflows.py#L478)。上限本身不是缺陷；不足的是没有证明“证据够了”才给确定答案。 |
| 会话与上下文 | 消息可持久化和回放，但“界面能回看”和“模型下轮看得到”不是同一件事。重建历史时会跳过带附件的提问与含内部引用的回答所在的整轮。 | [历史过滤](../../services/api/src/physicsos_api/db/repository.py#L449)。不能为解决遗忘直接重放私有文档；需保存可重授权的附件引用、题意和条件并按需重新读取。 |
| 模型控制、成本和追踪 | 主聊天的高推理选项会调整本地工作流，但当前适配器没有把该档作为上游推理参数发送。主聊天记录的耗时实测、token 按字符估；视觉作者可读取供应商实际回报的 token。 | [主模型请求](../../services/api/src/physicsos_api/agent/models.py#L321)、[普通聊天计数](../../services/api/src/physicsos_api/agent/workflows.py#L1420)、[专用作者用量](../../services/api/src/physicsos_api/generation/visual_author.py#L285)。不能用当前普通 trace 比较单位成功成本，也不能据此断言上游模型没有推理。 |
| 工具与资料治理 | 内建工具会核对声明；外部 MCP 入口按当前账号和已启用服务筛选，此处不等于逐工具逐次审批。校内资料引用有版本、哈希、权限和锚点复核，确有价值。 | [工具入口](../../services/api/src/physicsos_api/agent_os/service.py#L448)、[引用复核](../../services/api/src/physicsos_api/knowledge/retrieval.py#L165)。引用出处真实，不保证支持当前物理结论；有搜索工具也不等于已实测每种问题的召回质量。 |
| 子任务与审校 | 普通专业角色可以是一次模型子调用；专用可视化作者则有独立渠道、持久作业、租约、有限修复和完成交付。两者不能用同一个 `done` 的字样来衡量。 | [普通角色兜底](../../services/api/src/physicsos_api/agent_os/subagents.py#L94)、[作者修复与交付](../../services/api/src/physicsos_api/agent/visual_worker.py#L77)、[唯一交付回合](../../services/api/src/physicsos_api/generation/visual_jobs.py#L1039)。 |
| 物理作品 | 强项。可发布的作品绑定物理帧、版本、租约和教师端渲染源码，验证器检查有画面、会运动、调参会改变画面；缺少验证器不能发布。 | [验收项与渲染摘要](../../services/api/src/physicsos_api/generation/visual_lesson.py#L24)、[发布前核对](../../services/api/src/physicsos_api/generation/visual_jobs.py#L927)。可组合作者当前支持力、斜面和匀强场等，独立物体不相互碰撞；不能把**生成器**的边界误读成整个平台没有碰撞引擎。 |

## 能力证据的反例

以下是受控的组件或工作流实验，不是随机抽样的错误率。所有输入为自拟非敏感材料，没有供应商费用。

| 检查 | 结果 | 能推出什么 |
| --- | --- | --- |
| 本轮：给普通 `physics_solver`、`physics_critic` 的唯一模型调用各注入一次超时 | 两者均返回 `done`；后者摘要仍声称物理模型边界、守恒关系与 SI 单位制已通过核验。 | 这是可复现的**失败报成功**，不是在猜供应商会不会超时。与视觉发布门不是同一路径。 |
| 本轮：走普通 tutor 的收尾节点；回答讨论牛顿第二定律，没有引用标签，唯一可访问的测试片段讨论凸透镜 | 返回 `supported` 并挂上 `lens-1`。使用内存资料校验替身模拟“这一片段存在、可访问”，没有模拟其相关性。 | [回填片段](../../services/api/src/physicsos_api/agent/workflows.py#L463) 和 [结论标签](../../services/api/src/physicsos_api/agent/workflows.py#L1572) 证明可追溯，不证明逐条结论有据。不是说实际检索一定会返回这个无关片段。 |
| 本轮：独立给定原题“光滑斜面，30°、g=9.8”，分别向场景编译器输入 μ=0 和 μ=0.2 | 两份场景均能解析、编译，初始加速度分别为 4.9000 和 3.2026 m/s²。只运行到物理编译，不是对两件作品完成发布。 | [验证入口](../../services/api/src/physicsos_api/generation/visual_lesson.py#L290) 的对象是作者产出的场景，不直接接收原题。**场景内部自洽不等于按原题建模。** |
| 上轮：给 `/verify` 分别植入“2 kg 受 6 N 合力”的正确与错误草稿 | 3 和 12 m/s² 都原样交付且审校通过；黄金评测的 8 个用例可在没有选择模型的情况下全过。 | 不能用 [普通 Critic](../../services/api/src/physicsos_api/agent_os/subagents.py#L136) 或 [当前黄金评测](../../services/api/src/physicsos_api/agent_os/evals.py#L58) 当作普适正确率。问题不是声称模型亲自算出了 12。 |

两代之间有一次实质取舍：旧版的[一条自动生成路径](2026-11-04-chat-code-experiment.md#L9)先求解验证，再给受限作者制作展示，数值不由展示作者决定。新版还能根据一句自由描述提出新的场景，但若让同一个作者既读题又声明相互作用，则后置引擎无法仅靠重算发现所有抄题错误。应保留旧版的“已知条件和答案不由展示作者随意改变”，而不是把旧框架整套搬回来。

前次候选验收有 123 项后端测试、59 项网页测试；三份固定样例另通过真实物理计算与 Chromium 像素验证。完整教师流程中的 GPT 是替身，服务器成功分支使用浏览器回执契约，不能把分层结果拼成“一次真实 GPT 在生产完整生成”。[教师流程的替身边界](../../services/api/tests/test_visual_journey.py#L329)。相对照，旧版有[真模型候选个案](2026-11-04-agent-image-generation.md#L65)，但没有在相同题集、真实模型版本、权限和预算下得出的新旧差值。

## 建议顺序及判定门槛

1. **先统一“成功”的含义。** 模型超时、未执行、信息不足和核验不通过要分开。普通答案只有在能绑定到具体命题、原题条件和独立证据时才显示核验通过；关键结论证据冲突时回到求解或澄清。故障注入集上“超时仍通过”“无关出处标支持”“错答案盖章”应为零，不能承诺总体风险为零。
2. **再补“同一道题”的状态。** 会话维护题图/页码、已知量与单位、教师修订、物理假设及其来源、尚待确定的条件。新一轮先重验访问权，必要时才重读原件。主答复和场景作者读取同一份已确认条件；物理计算和场景必须能追溯到这一版本。对支持深度控制的渠道，用脱敏请求断言验证选择确实下传；不支持的渠道如实告知。
3. **把作品验收的方式推广到回答，不再先加角色。** 先选择几类常见题，验证答案数值、符号和量纲，能分辨物理模型适用范围；查资料分开显示“已检索到”“出处真实”和“支持哪一个主张”。沙箱和受控物理基元保留，不给学生放开系统执行权限。模型调用按实际上游 usage 记账，缺失标未知。
4. **冻结一轮可复查的对照，再决定是否替换框架。** 建议 24 个脱敏任务：数值与单位、图题识别和跨轮追问、条件不足/纠错、真实来源与引用、实验生成及原题一致性、故障/恢复，各 4 个。对旧产品与新产品尽量锁同一可用模型快照、工具/输入、实际推理档、权限、时间和费用上限；不可固定的变量单列。每题每侧独立跑 3 次，共 144 次任务运行，绝不是 144 次模型调用。旧快照不可用时，历史回放仅用于回归，不当同模型实验。另设“各产品默认配置”的用户体验组，与同模型实验分开。若加入 Claude Code/Codex，底层模型不同只能比较端到端产品体验，不能归因给某个框架。

评分看首次答对、同题三次全过、错误被盖章、缺条件是否会问、原题与画面一致、证据是否支持结论、成本/成功任务与 P50/P95 时延。两位教师隐去产品名按同一标准评价解释质量，正确但不同的解法均可通过。支持范围外的正确澄清和拒绝单列，不拿拒绝凑物理正确率。24 题适合定位故障，不能用来发布市场排名；小差距需扩大样本并报告不确定性。实际付费试验需另行批准预算。

## 一手资料

- DeepSeek Harness：[项目当年锁定版本](https://github.com/deepseek-ai/deepseek-harness/tree/477b4f420553e8a52c2fbccc464d7561b239c443)、[上游会话架构](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/docs/architecture.md)、[把 HTTP 200 误当页面正常的上游复盘](https://github.com/deepseek-ai/deepseek-harness/blob/477b4f420553e8a52c2fbccc464d7561b239c443/docs/postmortem/0003-web-agent-gui-feedback-loop.md)。上游版本和产品使用的模型不是一回事。
- [Claude Code：工作循环、上下文、恢复与权限](https://code.claude.com/docs/en/how-claude-code-works)；[子 Agent 边界](https://code.claude.com/docs/en/sub-agents)。
- [Anthropic：工作流与 Agent](https://www.anthropic.com/engineering/building-effective-agents)；[长任务交接与验收的工程案例](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)，后者是工程实验，不是产品效果保证。
- OpenAI：[Codex Agent loop](https://openai.com/index/unrolling-the-codex-agent-loop/)、[Codex App Server 协议](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)、[沙箱与审批](https://openai.com/index/running-codex-safely/)、[云端任务与可复查的执行记录](https://openai.com/index/introducing-codex/)。
- [Google：如何使用 Deep Research](https://support.google.com/gemini/answer/15719111?hl=en)；[OpenHands：独立 Docker 工作区](https://docs.openhands.dev/sdk/guides/agent-server/docker-sandbox)。
- [Anthropic：如何评 Agent 的实际结果和稳定性](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)；[OpenAI：SWE-bench Verified 的适用范围与问题](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/)。
