# Agent 与 DeepSeek Harness 解耦调研

后续实施见 [构建范围与 Harness 裁剪记录](./2026-11-20-build-graph-refactor.md)。本文保留开始实施前的调研快照；构建、依赖图和 Electron 裁剪的当前结果以实施记录为准。

日期：2026-11-20。范围：当前本地工作树的产品入口、Agent 请求链、前后端依赖、领域能力、overlay、构建和发布流程。本文是调研结论与重构建议，不表示替换方案已经实施。

调研基线：分支 `codex/android-student-app`，主仓 HEAD `50e1d8f1`，Harness submodule HEAD `477b4f4205`，同时纳入现有未提交修改与三个新包。未连接生产服务器，未读取密钥或环境文件，未运行安装、构建、测试或部署。源码组合声明不等于生产实例实际配置；现有验收脚本也不等于本轮运行通过。

## 1. 结论

值得重构。当前主要负担是 **PhysicsOS 产品与 Harness 的装配、构建和发行方式耦合过深**。目标应是独立演进的 PhysicsOS 产品，以及可以替换的 Agent 宿主。

建议先复用并补齐现有增量构建，收拢生成任务与验收发布状态，再逐步抽离产品入口和宿主适配。暂时保留已经承担会话、取消、恢复和流式语义的 Harness Loop；在这些义务得到验证后，再决定是否替换循环。

有三点必须分清：

- 仓库含有完整 Harness，不代表学生会话启用了全部 Coding Agent 工具。当前 Web 声明已经禁用不少通用工具，并默认使用物理学习预设。
- 删除源码目录、减少编译项目、缩小生产镜像和减少浏览器首屏下载，是不同目标，需要分别测量。
- 自有领域资产已经很多。替换宿主应复用物理引擎、Scene、Verifier、工具语义、搜索和验收规则，而不是重新实现这些能力。

## 2. 当前真实结构

| 层次 | 当前职责与耦合 | 主要证据 |
| --- | --- | --- |
| 网页入口 | 正式网页由 Harness Web 启动，根目录没有独立 `apps/web`；产品向 main、sidebar、conversation、shell.overlay 等位置挂载页面 | [Web 入口](../../vendor/deepseek-harness/apps/web/src/main.ts#L20)、[产品装配](../../overlays/harness/files/packages/client/ui-physicsos/src/client/index.ts#L124) |
| 用户请求 | UI 的 Session prompt 进入 Harness Controller，处理 requestId 去重、附件、steer/followup；冷会话恢复预设后 resume | [请求入口](../../overlays/harness/files/packages/api/session-controller/src/commands.ts#L311)、[预设与恢复](../../overlays/harness/files/packages/api/session-controller/src/agent.ts#L381) |
| Agent 执行 | Loop 组织模型请求、持久事件、临时输出、工具执行及下一步 | [Loop 执行与结算](../../vendor/deepseek-harness/packages/core/agent-loop/src/agent.ts#L381) |
| 产品工具 | 当前入口注册七个物理工具，另有实验生成和公开检索；求解通过后还可自动进入代码生成 | [工具入口](../../overlays/harness/files/packages/physicsos/tool-physicsos/src/index.ts#L543) |
| 物理领域 | 根包提供题目解析、场景修订、仿真、观测与验证，工具运行时不负责模型循环 | [领域工具运行时](../../packages/agent-tools/src/physics-tool-runtime.ts#L665) |
| 业务数据 | 账号、模型池、实验、学习记录等由产品 host 与 storage-domain 承载；PostgreSQL 不是 Session JSONL 的替代品 | [账号资源策略](../../overlays/harness/files/packages/physicsos/auth-host/src/api-policy.ts#L757)、[Session 写入](../../overlays/harness/files/packages/session/session-persistence-jsonl/src/storage.ts#L534) |
| 实验渲染 | 已能在独立 mobile-lab Worker 中复用工作台，但 `@lab/*` 仍指向 overlay 内源码 | [独立 Worker 消费者](../../apps/mobile-lab/src/runtime/worker-session.ts#L1) |
| 管理与官网 | 已有后台业务页面和官网管理；官网本身是静态页面加公开 REST，不需要聊天启动 | [后台装配](../../overlays/harness/files/packages/client/ui-physicsos/src/client/AdminWorkspace.tsx#L120)、[官网接口](../../overlays/harness/files/apps/web/public/physicsos/website/content.js#L72) |

### 已有裁剪及其限制

实际 Web bundle 挂载自身 patch 和物理学习 preset。学生 preset 只声明 persona、会话级物理工具和 ask-user。通用 bash、文件、委派、workflow 等工具在 Web 宿主层被禁用；基础组合中未发现 browser-use、LSP、mcp-client 的挂载行。不能用包存在或 manifest 依赖证明它们已经启用。

但代码生成私下使用 subagents 和 agentPresets，注册专用写代码、素材工具以及工具白名单。即使学生看不到通用委派工具，也不能直接删除子代理宿主能力。证据：[实际 bundle](../../vendor/deepseek-harness/packages/bundle/web-app/package.json#L38)、[全局工具禁用](../../vendor/deepseek-harness/packages/bundle/web-app/cordis.patch.yml#L560)、[私有生成代理](../../overlays/harness/files/packages/physicsos/tool-physicsos/src/code-provider.ts#L171)。

## 3. 臃肿感来自哪里

### 3.1 完整镜像构建的失效范围大

完整 Docker 路径先复制整仓，再初始化 vendor Git、应用 overlay、安装两套 workspace 依赖、编译原生模块、构建 Harness 和产品网页。复制点之前的系统依赖层仍可复用，但未被忽略的源码变化可以使复制点之后的步骤重新执行。

pnpm store 缓存减少重复下载，tsc-state 缓存恢复声明、JS 和 buildinfo；它们没有消除安装命令、overlay 处理和重复 bundling。Docker 随后把构建树的 node_modules、根 packages 和 vendor 树复制进 runtime，尚不是最小运行闭包。

证据：[复制与 overlay](../../Dockerfile#L33)、[两套安装](../../Dockerfile#L80)、[构建链](../../Dockerfile#L121)、[runtime 复制范围](../../Dockerfile#L170)。Dockerfile 中的历史耗时注释不是本轮测量，本报告不据此承诺节省多少分钟。

### 3.2 产品局部变更仍容易进入广泛构建

完整镜像先执行 Harness `build:lib`，覆盖 Host 与 Client 的聚合编译和 workspace bundle，并带上桌面相关产物；随后根 `build:web` 又定向打包产品工具、12 个 host、产品 UI 和 Vite。部分产品包会经历 workspace pass 后再次 bundle。

根领域包通常导出 TypeScript 源码，消费者把 `@physicsos/*` 源码内联进自己的 bundle。因此领域变更必须追踪实际消费者，不能只运行根领域包的 build。当前 38 个根包中，37 个 build 是 `tsc --noEmit`，`experiment-validation` 是产物构建例外。

证据：[根构建脚本](../../package.json#L13)、[Harness 构建脚本](../../vendor/deepseek-harness/package.json#L24)、[领域包源码导出](../../packages/physics-scene/package.json#L7)、[工具内联领域源码](../../overlays/harness/files/packages/physicsos/tool-physicsos/tsdown.config.ts#L19)。

### 3.3 overlay 与 vendor 形成两份需要保持一致的树

overlay 是修改来源，vendor 是固定上游加补丁、文件叠加后的集成树。apply 不只是普通复制，还处理管理范围、补丁检查与重放；直接在两树分别开发会增加漂移和覆盖风险。

本轮文本比对中，997 个已有目标文件有 4 个不同，另有 4 个 overlay 文件在 vendor 中缺失，均属于 attachment 相关内容。这不是本轮修复范围，但说明研究和构建时不能默认两树完全一致。

当前补丁包含 88 个 diff、20,100 行，旧归属文档仍记录 25 文件、3,383 行。schema、锁文件和双语目录占很大比例，不能把补丁行数当作运行代码量。真正的维护成本是升级时必须重新核对的集成位置与生成规则。

证据：[overlay 应用](../../scripts/overlay/harness-overlay.mjs#L289)、[旧规模记录](../ARCHITECTURE-OWNERSHIP.md#L14)。

### 3.4 产品前端与会话框架的耦合超出聊天组件

产品 UI 使用 Harness 的布局、插槽、locale、store、Session 与 Workspace 状态。当前会话选择、学习模式和物理场景投影也依赖内部约定。独立前端需要接过导航、认证就绪、页面生命周期和结构化场景交接，不能只搬一个输入框。

现有工具卡保留 scene revision、求解摘要、可视化产物和所属 Turn。迁移时应保留这些结构化事实，避免退化成 Markdown 或截图。后台和官网的业务页面则可优先复用，迁移挂载入口即可。

证据：[产品装配](../../overlays/harness/files/packages/client/ui-physicsos/src/client/index.ts#L124)、[场景与 Turn](../../overlays/harness/files/packages/client/ui-physicsos/src/client/scene-chat-node.ts#L74)。

## 4. 已经存在的可复用基础

### 4.1 增量构建与发布已经有实现

现有 release 工具会从固定 revision、上游 pin、patch 和 overlay 生成源码投影；按文件摘要同步变化，选择受影响包，逐包编译和打包，条件执行 Vite，再相对基础镜像导出变化。依赖指纹、完整开发依赖、Linux ABI、基础镜像和构建证据不匹配时拒绝快路。

所以近期应完善这条路径，而不是再维护一套增量发布系统。普通动态 UI 插件改动通常不必触发 Vite；静态共享库和网页壳变化才需要。局部 Host 变化必须生成新 lib 并让宿主加载新产物。

证据：[快路前置条件](../../scripts/deploy/release.mjs#L45)、[源码投影](../../scripts/deploy/release-build.mjs#L218)、[包索引及构建计划](../../scripts/deploy/release-build.mjs#L241)。

已有客户端 watch 链可以用于服务器开发 builder，但不自动同步 overlay，也不覆盖 Host 源码重建。局部重建脚本的 client 分支还存在重复调用同包 bundle 的机会。证据：[局部重建](../../scripts/dev/rebuild-package.sh#L28)、[客户端 watch](../../vendor/deepseek-harness/scripts/dev-web.ts#L5)。

### 4.2 独立领域能力可以继续保留

根目录现有 38 份包清单，未声明 `@deepseek-ai/*` 的 dependencies、peerDependencies 或 optionalDependencies。这只证明清单依赖方向，不证明每个包都已是可独立发行产物。

- `agent-tools`、`question-core`、`physics-runtime`、`physics-scene`、`physics-verifier`：保留可信数值、场景修订、命令和观测链。
- `web-research`：已有搜索、网页读取、来源时间戳、正文哈希与编号引用；工具接线已存在，但所查工具和客户端消费路径未见 `resolveCitation` 的实际调用，仍需端到端引用约束。
- `image-generation`：可以保留 provider 接口；聊天素材路径还有独立请求实现，统一底层请求前须保留其限额、取消、资源校验和归属语义。
- `experiment-validation`：保留纯判定规则、浏览器执行和引擎绑定验收。它虽然没有 Harness 静态导入，默认加载器仍动态依赖编译后的 Lab 工作区，当前默认加载范围是力学；Playwright 也是实际运行需求，不能只按开发依赖处理。
- `agent-jobs`：已有 TaskStore，但未接入 overlay 生产消费者；宿主另有直接依赖 Harness Domain 的 QuestionCodeJobs。两套状态与通过条件应收敛，不能把新包存在当作任务系统已替换。

证据：[搜索编排](../../packages/web-research/src/research.ts#L25)、[图片素材请求](../../overlays/harness/files/packages/physicsos/experiment-host/src/question-code-assets.ts#L569)、[验收动态加载](../../packages/experiment-validation/src/server.ts#L268)、[根任务存储](../../packages/agent-jobs/src/store.ts#L148)。

## 5. 两个应在重构首阶段处理的具体问题

### 5.1 增量构建图漏掉部分真实的浏览器输入边

包索引仅把 dependencies 和 peerDependencies 纳入反向依赖图。但产品 UI 将 physics-workbench、physics-whiteboard 列在 devDependencies，源码存在真实值导入。

本轮按当前清单模拟同样的反向依赖闭包：单独以 physics-whiteboard 或 physics-workbench 为变化起点，都未选择产品 UI。此结果是静态清单模拟，没有实际执行发布 planner 或构建；它说明当前图不足以保证这两类改动触发 UI 重打包。

应先准确表达构建输入，再验证 UI-only、Host-only、领域变化、静态资源和依赖变化的选择结果。不能因为文件放在 devDependencies 就忽略其 bundling 依赖，也不能无差别纳入所有开发工具导致回到全量重建。

证据：[索引规则](../../scripts/deploy/release-build.mjs#L252)、[闭包选择](../../scripts/deploy/release-build.mjs#L257)、[UI 清单](../../overlays/harness/files/packages/client/ui-physicsos/package.json#L124)、[真实值导入](../../overlays/harness/files/packages/client/ui-physicsos/src/client/whiteboard/controller.ts#L1)。

### 5.2 当前未提交接线在浏览器验收前已有 ready 发布路径

代码生成完成、artifact 创建后，生成器即发布可视化引用并返回 ready。父工具的 publish 直接写入会话；随后才 recordCandidate 并发起隔离浏览器验收。

反向检查该路径：recordCandidate 只修改任务表，未撤回会话 ready；验收回调更新任务状态；source/preview 校验归属、摘要及文件完整性，未检查 accepted；画布只在 generating 时轮询任务，ready 路径直接加载引用。

因此，若目标是“浏览器验收通过后才向用户显示成功”，目前这批未提交接线尚未完成该约束。这是本地静态发现，不表示已经上线或用户已经遇到。

建议采用单一的对外任务状态：生成完成只产生冻结 candidate；通过对同一场景修订与 candidate digest 的验收后，才发布 ready 和可加载引用。任务持久化、发布动作和去重需要有明确的一致性保证；模型失败、基础设施失败和修复预算应分别处理。

证据：[先创建并发布](../../overlays/harness/files/packages/physicsos/tool-physicsos/src/code-generation.ts#L296)、[直接追加事件及后续验收](../../overlays/harness/files/packages/physicsos/tool-physicsos/src/index.ts#L487)、[任务候选状态](../../overlays/harness/files/packages/physicsos/experiment-host/src/question-code-jobs.ts#L140)、[source/preview](../../overlays/harness/files/packages/physicsos/experiment-host/src/question-code-service.ts#L1088)、[画布加载](../../overlays/harness/files/packages/client/ui-physicsos/src/client/experiments/QuestionCodeCanvas.tsx#L31)。

## 6. 推荐目标与实施顺序

模块边界可先在模块化单体中落实；已有隔离浏览器 worker 继续独立。不按模块数量增加微服务。

### 阶段一：收缩日常构建范围

1. 在服务器候选 builder 记录 UI、Host、领域三类单点改动的构建计划和分阶段耗时，建立基线。
2. 补齐现有 planner 的真实构建输入边，优先复用 release 工具。
3. 消除局部构建中的重复 bundle，让 UI-only 改动不进入依赖安装、全部 Host 和无关 worker 构建。
4. 全量构建仍用于依赖、全局 compiler/bundler、上游 pin 或底座变化，保留明确的失效条件。
5. 镜像优化另行识别动态插件、配置、原生模块和资源的运行闭包，再减少构建树与依赖复制。

若调整 Docker 依赖层，缓存身份必须覆盖两套 workspace 的清单、锁文件、overlay 对依赖和构建配置的影响，以及平台和原生要求。只提前复制根 package.json、lockfile 不足以解决。

交付标准：三类改动的输入、必要产物和受影响消费者可解释；纯 UI 改动不重建无关 Host；领域改动不会漏掉 UI；完整镜像可复现同一版本行为。

### 阶段二：先把生成链变成完整、独立的业务流程

1. 收敛根 TaskStore 与宿主 QuestionCodeJobs，保留更强的归属、租约、取消、过期候选和验收通过约束。
2. 将模型生成、素材、artifact、浏览器验收和对外发布分成明确职责，并由同一任务状态驱动。
3. Harness 仅提供实际需要的模型/子代理执行、会话事件和身份适配；领域流程不直接依赖 Cordis ctx、Domain 或 Harness Session 类型。
4. 首个真实消费者继续使用现有实验生成工具与页面重试入口，避免新增无调用方的接口包。
5. 搜索和引用走结构化来源数据；物理结论继续由引擎及 Verifier 决定；图片只承担约定的外观用途。

交付标准：未验收或过期 candidate 不显示成功；失败能定位阶段；取消、恢复与重复请求不会重复发布；真实模型用例能够通过生成、验收、展示闭环。

### 阶段三：建立独立产品入口和共享实验边界

1. 将 mobile-lab 已复用的运行时、渲染接口及其必要数据契约从 overlay 路径抽为正式共享模块，保留一份物理实现。
2. 建立独立导航和页面生命周期，优先复用现有认证、实验室、后台、官网管理及业务 REST，不同时重做视觉设计。
3. 把当前会话选择、学习模式、场景投影和对话操作集中到真实可用的适配接口。
4. 逐页迁移，旧入口继续承担尚未迁移的功能；桌面可以继续复用产品 Web，安卓共享域保持单一来源。

交付标准：修改独立产品页面不需要构建整个 Harness 前端；实验、后台与官网管理可在新入口完成原有任务；场景卡、历史和附件不丢失结构化信息。

### 阶段四：按证据决定是否替换 Agent Loop

若产品和构建解耦后，宿主仍显著妨碍功能、稳定性或维护，再实现面向产品的轻量循环或选择执行库。其责任至少包含模型能力与协议适配、有限轮工具执行、流式输出、会话持久化、取消/预算、身份隔离、任务调度和结果发布。

切换前保留旧会话读取路径和恢复能力；新旧宿主通过相同真实用例比较，不以代码行数决定胜负。模型、工具、Session 和错误的转换只放在适配处，不扩散到领域层。

现行 [ADR-0002](../adr/0002-agent-runtime-adapter-disposition.md#L48) 明确当时不自建 Agent runtime，并删除了无生产消费者的适配骨架；其后果也允许真实替换需求出现时重新设计。若实际采用新循环，应更新决策，而不是恢复旧空壳。本轮没有变更该决策。

## 7. 替换时不能丢失的义务

- **日志与副作用顺序**：模型请求、工具调用和结果、失败与取消 attempt，以及 checkpoint/flush。
- **恢复**：JSONL 单写者、历史格式、意外退出后的工具/step/turn 中断结算；业务 PostgreSQL 不能被误当成 Session 存储。
- **流**：当前是 RPC 与 WebSocket 多路复用，Session follow 有 snapshot、cursor、projection、连续 seq；实时 assistant chunk 还有 revision。断开观察不等于取消 Agent，不能直接用一条文本流替代全部语义。
- **队列与控制**：发送去重、steer/followup、ask-user、显式取消及保留的 inbox。
- **权限**：账号、租户、工作区、会话、artifact 和流式数据的归属检查；预设与提示词不是授权机制。
- **生成私有能力**：内部子代理、限定工具、素材绑定、场景 revision、候选摘要和隔离验收。
- **产品路径**：历史会话、附件、项目、学习记录、出卷、实验深链接、画布/白板、管理后台与官网配置。

证据：[follow 协议](../../vendor/deepseek-harness/packages/api/session-controller/src/history.ts#L120)、[取消入口](../../overlays/harness/files/packages/api/session-controller/src/commands.ts#L511)、[中断恢复](../../vendor/deepseek-harness/packages/core/agent-loop/src/index.ts#L839)、[授权策略](../../overlays/harness/files/packages/physicsos/auth-host/src/api-policy.ts#L757)。

## 8. 候选环境验收

| 维度 | 需要独立观察的结果 |
| --- | --- |
| 构建 | 冷/热构建各阶段耗时；三类单点改动触达的包；依赖安装、Host、Vite 和 worker 是否按需执行 |
| 发行 | 运行镜像大小、依赖闭包、原生模块与动态加载；版本/摘要/签名和完整重建一致性 |
| 浏览器 | 首屏实际请求和压缩传输体积、可选包加载时机；不使用源码行数代替网络测量 |
| 生成 | 固定题型与模型配置下的首轮及最终成功率、失败阶段、修复次数和耗时；未验收候选不可发布 |
| 搜索 | 真实请求可返回可读取来源；摘要与全文有区别；答案引用可解析到实际来源 |
| 物理 | 固定场景/修订的引擎结果、具名校验、图形与时间轴及改参一致性；覆盖已支持领域与明确拒绝的题型 |
| 会话 | 历史打开、分页、刷新、断线重连、发送去重、取消、队列、进程中断后恢复 |
| 隔离 | 跨账号/租户的会话、实时流、场景、附件与 artifact 均不可串读 |
| 产品 | 手机与桌面实验、学习记录、出卷、后台权限、官网反馈及截图查看可用 |

已有 [headless 工具验收](../../tests/agent/headless-physics-acceptance.mjs#L1) 可保留为真实进程加 mock 模型的链路检查，但其七工具断言与当前九工具入口需要按实际目标组合核对。它不证明真实模型生成、搜索或浏览器效果。

已有 [真实模型可视化验收脚本](../../tests/acceptance/question-visual-generation.mjs#L12) 涵盖若干实验、引擎帧、绘制、手机布局和适用时间轴；[artifact 与聊天验收](../../tests/acceptance/chat-code-experiment.mjs#L123) 可提供归属、摘要和渲染回归用例。本轮均未执行，不据此声明功能已通过。

## 9. 规模与核查口径

以下是本轮本地工作树快照，包含正在开发的源码；不是生产规模，也不是运行时启用数量。

| 区域 | 文件/清单 | 非测试源码行数 |
| --- | --- | --- |
| 根自有 packages | 38 份包清单，357 个所计源码文件 | 85,074 |
| 产品 host/tool overlay | 13 份包清单，206 个所计源码文件 | 44,091 |
| 产品 UI overlay | 290 个所计源码文件 | 97,862 |
| Harness 上游跟踪的 packages/apps | 328 份包清单，2,348 个所计 src 文件 | 409,484 |
| 上游补丁 | 88 个 diff，20,100 行补丁文本 | 不按源码计算 |

根包与 overlay 统计 `.ts/.tsx/.js/.mjs`，排除声明、测试目录/测试文件和 node_modules、lib、dist、build 等生成目录；上游只统计 submodule Git 跟踪路径中的 src 文件，再用当前工作树内容计行，避免把产品 overlay 物化副本算作上游。不同区域的范围仍不同，不据此计算“多少百分比可删除”。

本轮实际完成：文件/清单检索、主链路读码、源码与补丁计数、overlay/vendor 文本一致性比对，以及 dependencies/peerDependencies 反向闭包的静态模拟。仅新增本报告，未修改业务代码、现有补丁或部署配置。构建收益、运行镜像、真实模型效果和生产行为仍须在服务器候选环境测量。

## 10. 第二轮：PhysicsOS 产品专用架构建议

本节写于第一轮构建裁剪之后，回应继续重设计架构的要求。结论是：建议重组应用平台与 Agent 执行层，使 PhysicsOS 成为独立产品；保留已有物理领域、渲染和业务资产。继续裁剪上游源码可以作为迁移步骤，但“完整 Harness 加一层永久适配”不宜作为最终结构。本节是提案，未修改业务代码、框架组合或部署。

### 10.1 问题：产品仍依赖通用平台的组织方式

Electron 裁剪后，基础 bundle 仍声明 92 项 dependencies，Web bundle 声明 140 项，CLI 声明 82 项 dependencies。数量不去重，也不等于运行时启用数量；它们体现的是产品仍通过通用 bundle、CLI 和插件解析清单装配，而不是证明所有功能都运行或都是无用代码。

源码还包含独立的 SDK/ACP 入口、跨产品桥接、通用终端和操作系统执行平台、实验性电脑操控、工作流、扩展安装及多套发行工具。当前 workspace 同时纳入上游文档站、benchmarks 和 Python runtime 发行根。根开发依赖中还有 CUA 适配器和单可执行文件打包工具。这些发行与维护目标不应自动成为物理教学产品的义务。

证据：[基础清单](../../vendor/deepseek-harness/packages/bundle/base/package.json)、[Web 清单](../../vendor/deepseek-harness/packages/bundle/web-app/package.json)、[CLI 清单](../../vendor/deepseek-harness/apps/cli/package.json)、[产品外 workspace](../../vendor/deepseek-harness/pnpm-workspace.yaml#L8)、[上游工具依赖](../../vendor/deepseek-harness/package.json#L197)。

只继续删目录有上限：Session Controller 当前硬注入 fs 与 workspaceRegistry；私有生成则使用进程内 Agent、模型、专用工具和日志。这两者并不要求相同的完整执行环境。应拆开产品需求与框架入口附带的服务要求，再移除相应依赖。

证据：[Controller 注入](../../overlays/harness/files/packages/api/session-controller/src/index.ts#L100)、[进程内 Agent 驱动](../../vendor/deepseek-harness/packages/subagent/subagent-in-process-driver/src/index.ts#L104)、[私有工具限制](../../overlays/harness/files/packages/physicsos/tool-physicsos/src/code-provider.ts#L213)。

### 10.2 建议终态：模块化单体与产品专用执行模块

保留一个自有 Web 应用、一个以业务模块组织的后端，以及已有的隔离验收 worker。Agent 可先作为后端内的独立模块，不因职责拆分就新增多套部署服务。

- **自有 Web 入口**：自有路由、布局和认证就绪流程，复用现有实验室、聊天、后台、学习记录、出卷、画布与白板组件。业务页面通过明确 props 和产品接口取数，不继续读取 Harness 的 Slots、引用计数、投影键和 Conversation 内部模型。官网静态入口继续保留。
- **自有业务后端**：账号、资源权限、模型池、题目、学习记录、产物、签名模块开关等分别组织为业务模块；在启动处显式传入仓储、模型调用、事件和关闭函数，减少 ctx.get/provide/on/effect 对业务实现的渗透。
- **产品专用 Agent 模块**：只承担模型路由、附件输入、会话消息、受控物理工具循环、流式事件、预算、取消与恢复。工具调用继续经过身份和输入检查，物理操作继续通过 Scene Command、Engine 和 Verifier。
- **固定实验生成任务**：把“生成源码—素材—冻结候选—隔离验收—有限修复—发布”组织为明确任务流程。生成器可以是受限模型子任务，不要求向产品引入通用多代理平台、任意工作流或操作系统工作区。
- **共享物理领域**：现有根 packages 中的引擎、Scene、Question、Verifier 与观测继续作为唯一实现。把已被 mobile-lab 复用的实验 runtime 和 renderer 形成正式共享入口，逐步消除指向 overlay 的 @lab 别名。

这里的显式接口应直接服务真实入口，不预先创建大量空包。Agent 初期可以复用并修改已验证的上游实现；是否保留小范围 Cordis 实现取决于其实际依赖和维护收益，不把保留或替换框架本身作为目标。完整上游仓库不再是新产品日常构建和发行的前提。

### 10.3 能力取舍

以下是目标产品范围建议，不等于允许马上从现有装配中盲删：

- **保留并产品化**：账号与角色、会话和项目归属、模型池、附件、物理工具与场景卡、实验生成、搜索来源、浏览器验收、出卷导出、学习记录、后台与官网管理。
- **核实无产品消费者后可移除的附带机制**：任意服务器文件浏览与目录选择、通用终端、SSH/LSP、任意电脑或浏览器操控、面向编程的跨产品桥接、ACP/通用 SDK 宿主、通用 workflow/PTC 与多代理配置、任意 npm 插件安装/自修改，以及上游跨语言发行链。按用户“不丢失能力”的最新要求，若其中存在已使用或已明确交付的功能，须保留等价能力或先完成替代，不能仅因模块通用、体积大或前端隐藏就删除。
- **不能按名称一起删**：取消通用 browser/computer-use 工具，不意味着删除实验验收使用的浏览器和隔离；取消通用文件系统插件，不意味着删除上传、产物存储；取消通用 jobs，不意味着删除持久生成任务、租约和去重；取消任意插件安装，不意味着删除当前后台的签名模块开关。
- **需要单独证明收益的重型能力**：语音、Office 预览和文档导出分别检查实际产品调用。现有纸卷导出用 pandoc/soffice；Web 还注册上游 office-to-pdf。两条用途不能只因名字相近就合并或删除，也不把整个 experimental 组判为无用。

当前本站 plugin-center 确实通过上游 pluginManager 切换受管条目。新后端需把这项行为迁到有权限与持久状态的受控模块管理，才能让通用插件平台退出。

证据：[本站模块开关](../../overlays/harness/files/packages/physicsos/plugin-center/src/index.ts#L121)、[纸卷导出](../../overlays/harness/files/packages/physicsos/paper-host/src/export.ts#L1)、[Office 与通用侧栏挂载](../../vendor/deepseek-harness/packages/bundle/web-app/cordis.patch.yml#L390)。

### 10.4 迁移步骤与退出条件

1. **先建立产品能力白名单及依赖根**：区分公开入口、内部真实使用、仅声明或挂载、拟退出功能。核实语音、Office 预览、工作区文件等具体使用状态，保留已有产品能力；动态 ctx.inject、配置和生成产物一并检查。只有证明无消费者或完成等价替代后才删除实现。用白名单驱动新启动入口、workspace 和构建清单，不继续继承整套 base 后逐条 disabled。
2. **用实验生成作为首个完整迁移用例**：复用现有工具与页面重试入口，收敛两套任务存储，接好候选验收与对外 ready 的顺序。新任务模块必须拥有真实用户请求、持久状态、取消、失败与恢复；不只实现一条展示 Demo。
3. **迁入业务服务和产品页面**：优先保留现有服务、路由、页面与数据，替换装配和数据访问。新 Web 通过产品接口使用会话、场景与产物，旧 Harness 协议仅留在明确有退出条件的兼容路径，不扩散到新业务模块。
4. **接续历史与运行行为后退出旧宿主**：历史会话、附件、项目归属和业务数据库完成验证；账号停用、跨用户隔离、重连、取消与中断恢复通过；新入口承担完整关键路径后，生产不再启动通用 Harness Web/CLI，再删除其余无消费者源码、依赖、构建与测试入口。

现行 ADR-0002 记录的是过去没有真实消费者时退役空适配层的决定。若采用本方案，应以新的真实消费者和产品范围更新该架构决定，而不是恢复旧骨架或另建一套长期并行的同义平台。

### 10.5 主要迁移成本

- **仓储不是机械替换**：当前 Storage Domain 同步读内存，写入串行化，持久化完成后才更新内存和发布事件。新仓储必须保留读改写顺序、版本检查、字段校验和旧数据格式，明确异步访问及缓存一致性。
- **会话不是 messages 数组**：必须接续 requestId 去重、排队/打断、持久事件、瞬时流、分页基线、重连与中断结算。UI 断线与取消执行保持不同操作。
- **安全不是菜单显隐**：租户、账号、会话、项目、场景、附件和产物的服务端归属校验不能缺失；停用账号还要使连接和执行失效。
- **源码迁移影响签名和构建**：移动受签名入口需按既有流程更新清单；生产密钥和模型池封存格式不随代码迁移重新生成。前端、后端、验收 worker 的构建闭包需独立且可复现。

证据：[Storage Domain](../../vendor/deepseek-harness/packages/storage/storage-domain/src/domain.ts#L1)、[会话传输](../../vendor/deepseek-harness/packages/api/session-controller/src/client/transport.ts#L115)、[账号与资源授权](../../overlays/harness/files/packages/physicsos/auth-host/src/index.ts#L304)。

### 10.6 怎样判断重设计值得

- 新增一个页面或物理工具，不要求扫描和构建通用 Agent 平台、SDK 或全部上游 client/host。
- 生产依赖、构建输入和运行进程可以从产品白名单解释；明确退出的能力不会继续携带其安装与发行链。
- 可视化生成的首轮/最终成功率、真实搜索与引用、物理数值和画面一致性有独立验收；不能只比较目录或包数量。
- 所有保留能力在新旧实现对照用例中通过，尤其是历史恢复、取消、验收后发布和跨账号隔离。
- 统计真实冷/热构建、产物大小、首屏和运行耗时之后才报告收益，不预设“能删多少百分比”或承诺重写后必然更快。

## 11. 本轮重构范围：轻量交付与能力等价

本节按用户最新要求明确重构内容。“像 Vue 项目一样”定义为简单的开发、打包和发布体验，不作为切换前端框架的指令；首期复用当前前端组件。目标是独立、少量且边界清楚的构建产物，日常改动快速交付，同时保留产品能力。本节是范围及验收草案，不代表下述性能已经实现。

### 11.1 能力保留基线

实施前为每项能力记录：用户入口或内部调用方、接口/工具、数据、依赖、验收用例和当前状态。状态分为“已上线”“已接线待验收”“明确开发中”“仅上游附带”，不能把开发中的搜索、任务和验收包因未上线而删掉，也不能把目录存在当成功能完成。

首轮保留范围覆盖：

- 账号、租户、角色、登录会话、资源归属、账号停用后的连接和执行失效。
- 主对话、模型路由与号池、故障回退、附件/图片/PDF 输入、上下文组装与长对话压缩、工具执行、流式输出、排队与打断、取消、历史、分页、重连和中断恢复。
- 物理解题、场景创建与编辑、引擎计算、具名验证、观测、时间轴、实验数据及移动端交互，保留明确不支持题型的诚实拒绝。
- 代码可视化、图片素材、联网搜索与可核查引用、隔离运行、验收、有限修复、重试、产物持久化和历史重放。
- 题库、出卷及导出、学习记录与跨设备同步、项目、画布、白板，以及当前已使用的预览和输入方式。
- 管理后台、用量和配额、模型池、审计/内容安全、签名模块开关、官网配置、反馈和截图查看。
- 已有桌面入口及安卓开发约定所依赖的共享物理代码和接口，迁移期维持兼容。

上述为能力分组，不代替逐页面、逐端点和逐工具的完整映射。凡有真实产品入口、内部消费者或明确交付要求，默认保留能力；只移除确认无用的上游附带功能，或在等价替代通过后移除旧机制。修复“验收前即 ready”等问题属于恢复预期行为，不要求保留旧缺陷。

### 11.2 要重构的六项内容

1. **应用入口与目录归属**：前端、后端都由 PhysicsOS 自己启动；现有页面、服务和根物理包迁入明确业务模块，不再依赖完整 Harness Web/CLI 启动整站。不预先拆大量服务或创建无消费者的包。
2. **前端构建**：普通单页应用构建，输出独立静态产物。实验领域、后台、PDF 和 3D 等按真实页面需要加载，保持功能与交互。页面或样式变化不触发 API、模型执行层和验收 worker 重建；若接口契约变化，则纳入实际消费者。
3. **业务后端与 Agent**：账号、题库、学习记录、模型池、产物等仍作为一个模块化后端部署。Agent 是其中边界清楚的执行模块，以显式依赖连接模型、工具、事件和任务；保留预算、权限、持久化和恢复，不重建通用插件平台。
4. **生成与验收**：统一任务状态和持久化，生成候选、隔离验收、修复、发布由同一流程驱动。已有浏览器验收 worker 保持独立；普通前端变化不重建它，涉及引擎或验收输入时必须更新相关消费者，不能使用过期版本验收。
5. **依赖与编译链**：生产 workspace 只纳入实际需要的应用和共享包；已证明无用的上游源码、SDK/发行工具及其锁文件依赖一并退出。去掉整仓反射生成与全量 client/host 编译作为日常构建前提，建立产品接口和受影响范围检查。依赖层按必要输入缓存，普通源码变化不重新安装。
6. **产物与发布**：前端发布静态文件；后端发布已构建执行产物、生产依赖及显式资源。浏览器、文档转换等大基础组件独立计量并复用稳定镜像层。当前签名校验需要的最小验证材料、模板和 schema 继续作为必需资源；完成相应校验迁移前，不能为删源码而破坏签名模块。

保留现有服务器 Docker 作为正式构建与验证环境。本方案不以额外搭建本机后端环境或拆成多套微服务为前提。

### 11.3 “迅速”的初步验收目标

以下数值是拟定目标，尚未实测达成。参考环境、并发、Node/工具版本和样例改动须固定；至少区分依赖缓存、编译缓存以及冷/热启动。若参考环境资源不足，先如实记录条件和瓶颈，再决定是否调整目标，不把目标写成已经取得的结果。

- 普通前端单点改动：在依赖缓存命中时，受影响检查与生产打包目标 60 秒以内。
- 普通后端单点改动：在依赖缓存命中时，受影响检查与生产打包目标 30 秒以内。
- 不涉及模型行为、迁移和依赖变化的日常改动：从范围选择、必要定向检查、打包、产物导出到候选就绪检查，目标 2 分钟以内。是否正式切换由既有发布流程决定，不能把等待审批算作构建耗时。
- 依赖已下载但没有编译缓存的完整代码构建：初步目标 5 分钟以内；首次依赖下载、重型基础镜像准备另列冷启动数据。
- 没有相关改动时不重复构建；单改静态前端且接口兼容时，不重启后端、验收 worker 或数据库。
- 前端静态产物支持版本切换与回滚；后端保留就绪检查、执行排空或任务恢复和回滚产物，数据库仅在确有 schema 变化时执行受控迁移。

真实模型调用、长时物理/浏览器验收的耗时单列，但凡改动要求这些验证，它们仍是发布闸门，不能为了满足打包数字而跳过或从总交付记录中隐藏。镜像体积、首屏传输和峰值内存先测基线再设预算，不为达到一个体积数字删掉浏览器验收或文档导出。

### 11.4 完成条件与首期边界

完成重构必须同时满足：所有保留能力都有新实现或有效兼容路径；历史数据和资源引用可读取；服务端权限和隔离通过；生成结果经过对应验收再发布；新旧接口与必要客户端兼容；源码改动的构建范围和实测耗时符合约定。

类型检查、自动化测试与打包有独立执行入口，但必要检查仍是发布条件。日常只跑受影响范围；依赖、公共接口和全局编译规则变化要扩大验证，不能用不运行检查换取“轻量”。

首期不包含整站视觉重画、切换前端框架、重写物理引擎、重置数据库，或在没有消费者时另建一套通用 Agent/插件/工作流框架。允许替换实现和组织方式，不允许用聊天 Demo 代替现有完整产品。

实施任务见 [PhysicsOS 轻量产品架构实施清单](../superpowers/plans/2026-11-20-lightweight-product-runtime.md)，逐项绑定“旧入口与能力 → 新模块和产物 → 验收 → 旧机制删除条件”。以该清单跟踪实施，不把范围说明当成已完成的功能迁移。
