# Pi 主助教分批迁移记录

## 范围和基线

[原 P0/P1/P2 证据](agent-quality-deliveries.md)与[冻结的 24 题](../../tests/agent/blind-v1/protocol.md)仍保留。旧路径包括普通对话、图题回读、可撤销引用、后台作品、取消和租约接管。P1 仍有此前记录的服务器错误码差异，不能把本轮 Pi 对照当成 P1 全量验收。模型供应商联调、真实配对盲评和正式上线另行批准，本轮不使用供应商密钥。

## M1：碰撞证据与公开输出

- 旧文字入口按明确物体和带符号量建场景；重复同值去重、冲突或不完整条件不猜。用正交证据区分“原题是否读对”和“引擎内部是否守恒”。
- Python 从本轮绑定的原题事实独立求共同速度。结构化场景由 TS 仿真，读取真实碰撞双方、初末速度和版本。共享同一份原题，不共享求解代码或答案。
- 数值与受保护草稿在核验前不向用户流出；只发固定状态。正文、核验卡和 Trace 不采用被拒的草稿值。普通概念问答的流式路径、旧动画发布与原有模型网关继续保留。

## M2：碰撞候选

[Pi/Python V1 私有协议](../pi-python-agent-interface.md)已实现。真实 Pi Core 运行模型与工具循环；Python 握有数据库租约、签名票据、用量、权属与发布。入队时固定后端；进程退出后只能复用有回执的轮次，不能绕过未知上游结果。用户没有新增第二套会话。只在 [候选 Compose](../../deploy/candidate/compose.pi.yml)通过独立开关启用，不开公网端口。

默认仍用现有主循环；命中文本候选不等于已核验。碰撞候选只发布回执覆盖的共同速度。图题、外网检索和综合教学不在本批 Pi 路由范围。

## M3：普通长会话底座

- [共享历史投影](../../services/api/src/physicsos_api/agent/context_history.py)只读取本轮提交前的完整问答。题图、受保护引用、工具依赖和异步作品回传不进入通用摘要。按模型历史预算触发规则摘要，只按本轮实际采用的摘要成员去重；缓存使用条件写入，旧结果不能覆盖更新的版本。
- [0013 迁移](../../services/api/migrations/versions/0013_context_compaction.py)添加独立摘要缓存，不改会话原文或原题版本。开启 `PHYSICSOS_CANDIDATE_CONTEXT_HISTORY_ENABLED=true` 后，只给无绑定题目、无显式挂载材料且未启用搜索的普通 tutor 运行使用新流程；两类执行路径共用组装。候选保守预留，最终提示、工具声明和输出预算不合时，发送前明确拒绝。
- [接线测试](../../services/api/tests/test_context_workflow.py)对照热路径与后台 worker 实际接收的提示，验证不会把旧归档摘要混进来；[缓存测试](../../services/api/tests/test_context_history.py)覆盖两次压缩、重放、来源变化及慢旧写。[Pi v2](../../services/api/src/physicsos_api/agent/pi_dialogue.py)已能选取已授权历史并调用两项只读工具。独立候选开关默认关闭；手动压缩入口和模型生成摘要不在本批。

## M4：文字演示派单候选

[Pi v3](../../services/api/src/physicsos_api/agent/pi_author.py)只接教师明确提出的新建文字演示。它提出 `viz_submit`，Python 按原请求和父运行租约提交，重放同一业务键仍返回原任务。未获得完整提案、运行已取消或租约失效时不派单。已有作者、验收、查件、修改和取消保持不变。作品仍通过原来的 `visualization.present` 回传一次。

## M5：对照评测准备

[离线预检](../../tests/agent/quality-eval/README.md)给 Python 与 Pi 单独预登记模型、有效推理档、工具、核验版本与预算，再把试次与已导出的计量回执关联。缺失回执标未知，不计作零费用；收到终稿也不等于答对。真实模型配对、教师盲评和生产灰度尚未执行。

## 复验记录

- 最终服务器[候选合跑](../../dist/pi-agent-v1.wQr4a0/pi-all-candidate.xml) `5 passed`，覆盖碰撞三种实路、v2 普通问答和 v3 作者回传；报告 SHA-256 `a7cac90ab85ed0c33d9cb8f337f2cfc77d25170d74595366546057cf0393f284`。同一 Pi 镜像的三版协议测试 `37 passed`。开发机后端定向回归 `150 passed, 9 skipped`，跳过项为需 PostgreSQL 的对照；离线预检和既有盲评工具分别 `11 passed`、`9 passed`。
- 服务器 Docker 的 [真实 Pi / TS / PostgreSQL / SSE](../../dist/pi-agent-v1.wQr4a0/pi-real-final.xml)及回调测试共 `13 passed`；报告 SHA-256 `bc1c82fba7db551431ff460a245a61cff3efb5a1992f846784bb76d06d281e50`。模型为确定性替身，三项跨进程用例分别覆盖 Pi 主动调工具、冷 worker 漏调时 Python 补验、真实仿真回执被篡改。唯一错值不出现在公开 SSE、回放或 Trace。Pi 镜像单测 `17 passed`。
- 服务器[合跑](../../dist/pi-agent-v1.wQr4a0/pi-context-combined.xml)为 `125 passed, 5 failed`，包含 PostgreSQL 历史用例与 PDF 页续问。五个失败均为流式测试的 5 秒等待超时；保留所有内容断言，调整观察窗口后，同组[流式测试](../../dist/pi-agent-v1.wQr4a0/draft-visibility-rerun.xml)单独 `14 passed`，最慢调用约 16 秒。这是分批验证，不是一次全绿的新全量报告。
- 服务器 [v2](../../dist/pi-agent-v1.wQr4a0/pi-v2-rerun.xml) 用真实 Pi 与 PostgreSQL 检索核对历史选取、两项工具和引用。服务器 [v3](../../dist/pi-agent-v1.wQr4a0/pi-v3-work.xml) 核对后台作者暂停时可继续提问，以及作品完成后只发一张卡。v3 使用真实 TS 仿真及浏览器回执夹具，模型及作者请求均为替身，不是付费联调或真实浏览器发布验收。
- 开发机网页 `86 passed` 和类型检查通过。冻结的 24 道题及评分规则未修改、未付费运行。正式站未部署。

## 正式发布预检（未切换）

- 远端 `main` 与生产检出均为 `c56da984`，在用 Python 镜像由另一份源码构建。以发布前冻结样本做三方预检，10 个文件需要人工合并，另有 7 个文件应保留线上版。不要直接部署全部本地工作树；应先整合线上修复并验证 Web 与 API 的同版候选。
- 生产数据库仍在 `0008_p7_identity`。升级到 `0013_context_compaction` 前须完成备份和隔离迁移演练。当前默认主模型未声明上下文容量；迁移新增的模型档案默认不授予工具或视觉能力。启用 Pi 之前须按实际渠道验证并录入配置，再跑真实模型冒烟。
- 正式库没有启用的作者渠道。已有的离线作品验收不能替代真实作者渠道和独立浏览器验证；配置经轮换的可用作者密钥并验证后，再启用演示派单。
- [生产 Pi Compose 配置](../../deploy/production/compose.pi.yml)已通过合并配置校验：Pi 只连内部网络、不暴露端口，签名密钥只挂载到 Python，功能开关默认关闭。碰撞路由保留显式外网搜索，相关 Python 回归 `45 passed`。未修改生产配置、数据库或流量。

## 2026-11-27：运行镜像热修合并与迁移演练

### 合并内容

- 以运行中的 API 和 worker 镜像 `sha256:45610849a62196faacf963b084ae75b0d6520c9bdd7fe8c074d7ba7056a60358` 为线上基线。远端 `main` 和生产检出均为 `c56da984`；三方比较快照不当作 Git 合并点。补丁限于 Python API 和回归用例，`pnpm build:plan` 只命中 `python-api`，没有新增依赖或迁移。
- [入队账本](../../services/api/src/physicsos_api/db/repository.py)按运行镜像的序列化结果兼容旧指纹。只有 `contextWindowTokens` 与 `problemRef` 都没有实值、其余字段完全一致，才接受旧摘要；授权后只返回原回执，不重新发模型、取消其他运行或新增事件/outbox。未绑定账本的旧题源不获隐式授权。
- [模型路由](../../services/api/src/physicsos_api/agent/models.py)恢复兼容线路的健康排序和后台重置后的刷新，仍由实际尝试的线路声明能力。对未收到首字但可能已发出的请求不重发。Pi 关闭时，无必需工具的普通无附件文字问答可在发出前选择空档案的文字线路；搜索、核验、图题与 PDF 不靠自动降级通过。
- [画布](../../services/api/src/physicsos_api/teaching/canvas.py)和[白板](../../services/api/src/physicsos_api/teaching/whiteboard.py)兼容旧空清单、共享源 ID 的副本、标题和删除状态，保留原存储和回执的摘要。新写入仍校验归属、对象摘要、版本和去重。[生成渠道](../../services/api/src/physicsos_api/generation/channels.py)保留旧密钥状态与后台行为，同时保留新版作者、租约和作品权限边界。

### PostgreSQL 证据

在新机的独立 Docker 内网运行，使用 PostgreSQL 17、vector `0.8.7`、专用非超级用户和合成数据。依赖按锁文件构建，PDFium 为 `5.15.2`。没有克隆生产行、附件、登录凭据，也未连接外部模型供应商。

| 验证 | 实际结果 |
| --- | --- |
| 带数据 `0008_p7_identity → 0013_context_compaction` | [升级验收 5 项通过](../../dist/physicsos-rehearsal-ab4mfjjw/upgrade.xml)，[最终镜像补验 5 项通过](../../dist/physicsos-rehearsal-ab4mfjjw/upgrade-v3.xml)。逐主键核对 14 张表的 22 条既有记录和 3 个文件，没有意外差异。旧登录态、同请求只读重放、历史/SSE `seq` 续读、旧场景和旧作品均可读；另测新默认值、撤权、作业租约和缓存约束。 |
| 迁移前合成恢复点 | 从 `pg_dump` 和文件快照实际恢复到独立 PostgreSQL，版本为 `0008_p7_identity`；22 条记录、请求指纹和 3 个文件摘要均匹配。[备份摘要](../../dist/physicsos-rehearsal-ab4mfjjw/backup.sha256)不是生产恢复验证。 |
| 空库直升与 PostgreSQL 并发 | 空库直升后的结构与带数据演练一致。[最终镜像 6 项通过](../../dist/physicsos-rehearsal-ab4mfjjw/postgres-v3.xml)，覆盖并发抢占、过期租约、授权检索及真实 Compute。 |
| 线上式版本表与故障注入 | 生产实测为 `physicsos.alembic_version_physicsos`，标准隔离环境在 `public`。单独复现 `physicsos, public` 搜索路径后只更新原表到 `0013`；另在独立库制造 `0012` 的同名列冲突，失败后仍为 `0008`，结构快照无变化。 |

只读对照中，生产除了版本表布局，还多 6 张 Agent OS 表（94 列）；标准 `0008` 已有的列定义都匹配，现有约束按定义匹配但部分命名不同。演练复现了版本表布局，没有宣称覆盖这 6 张表的生产数据或生产恢复流程。

### 回归与发布门槛

- [旧平台 13 项](../../dist/physicsos-rehearsal-ab4mfjjw/legacy-v3.xml)、[模型、教具和工作流 68 项](../../dist/physicsos-rehearsal-ab4mfjjw/focused-v3.xml)及[题目账本、摘要与派单 100 项](../../dist/physicsos-rehearsal-ab4mfjjw/ledger-v3.xml)通过，均无跳过。
- Pi 使用真实进程、Compute、PostgreSQL 和模型替身。[V2 五项通过](../../dist/physicsos-rehearsal-ab4mfjjw/pi.xml)；[V3 首次四项通过、一项失败](../../dist/physicsos-rehearsal-ab4mfjjw/pi-v3.xml)，冷 worker 碰撞题显示「未核验」、未透出草稿，首次原因未捕获。[同镜像独立复跑通过](../../dist/physicsos-rehearsal-ab4mfjjw/pi-cold-v3.xml)，Compute 在 4.85 秒返回，证据为 `verified/OK`。不是一次 V3 全绿报告。
- [额外 V2 全量部分报告](../../dist/physicsos-rehearsal-ab4mfjjw/api-partial-v2.xml)有 392 通过、2 失败；其余用例因主动中止未跑完。失败是 PNG/PDF 原题流程超过 15 秒观察窗。随后 [V3 复跑](../../dist/physicsos-rehearsal-ab4mfjjw/problem-journey-v3.xml)抵达终态，发现测试错误期待公开 `claimedValue`，[未合并基线](../../dist/physicsos-rehearsal-ab4mfjjw/problem-journey-baseline.xml)复现同一断言。
- [题图验收](../../services/api/tests/test_problem_conversation_journey.py)保留图像比对、单次模型调用、原题版本与撤权检查，改为断言公开回执不含草稿值，显式核验无证据时不发布数值。30 秒隔离实例预算曾触发 [RUN_DEADLINE_EXCEEDED](../../dist/physicsos-rehearsal-ab4mfjjw/problem-journey-budget.xml)。最终给验证实例设置 90 秒预算，不改生产设置，以同一测试文件分别验证[候选 3 项通过](../../dist/physicsos-rehearsal-ab4mfjjw/problem-journey-final-aligned.xml)和[未合并基线 PDF 通过](../../dist/physicsos-rehearsal-ab4mfjjw/problem-journey-baseline-aligned.xml)。这组验证不用于延迟结论。
- [镜像源码清单](../../dist/physicsos-rehearsal-ab4mfjjw/source-manifest.json) SHA-256 `0692f503d0974a5d29cf3b474af38bdb97e07811fecad1c044fed93afa97a8c2`；[最终验证镜像](../../dist/physicsos-rehearsal-ab4mfjjw/verify-image-v3.txt)仅用于演练。迁移和空库/Pi 报告各保留当时的源码清单和镜像，没有改迁移文件。最终镜像 OpenAPI 与仓库契约逐字节一致。新增测试 Ruff 通过；mypy 仍报 6 个文件中的 17 处基线错误，按文件与错误文本对照无新增。
- 最终定向门槛分组共 200 项通过，含冷 worker 单项补跑，未跳过；不包含中止的额外全量，也不另算对照基线。对照冻结索引和内容后，只回写 10 个 Python 源码文件和 6 个测试文件。带数据升级、Pi 与定向测试的运行产物源码一致；题图补跑仅替换镜像内同一测试文件。[工作树清单](../../dist/physicsos-rehearsal-ab4mfjjw/writeback-source-manifest.json) SHA-256 `879ff1a1323e7d90af3382f51c5d0e0172a100b0ccdabd1c204edb608c8f8819`。Git HEAD、暂存区与其他路径未改。
- **未达到生产切换条件。** 正式渠道的工具、图像和上下文容量没有证据，作者渠道与真实模型未联调。线上 Canvas 变更流、白板列表等实际响应与当前 Web 契约不同，须用实际部署的编辑器验证来回读写（含删除/恢复），或明确协商协议再切换。另需验证真实备份恢复并确认切换后的在途写入处置。未切生产、未写生产数据库或配置、未修改生产场景、未提交或推送 Git。
- 已回收本轮隔离容器、内网、临时镜像和合成数据，共享镜像与构建缓存保留。清理后复核：原 API/worker 镜像仍在运行，生产 Alembic 仍是 `0008_p7_identity`，API 就绪和公开首页均返回 HTTP 200。

## 2026-11-28：部署版画布与白板浏览器验收

用正式站正在提供的静态资源在独立 Docker 内网做对照。入口 `index.html`、入口脚本 `index-EM4PcoZ2.js` 和 `canvas-flow-B5UD9C4k.js` 的 SHA-256 与 Nginx 实际返回值一致；白板实际加载 `WhiteboardSurface-1H3b2k-d.js` 和 `WhiteboardWorkspace-6Tj3tKI1.js`。Chromium `151.0.7922.34` 启用沙箱，以合成教师账号走原生登录，只访问回环地址。旧 API 对照使用在用镜像 `sha256:45610849a621…` 与隔离 `0008` 库；候选 `sha256:837524a0a4de…` 使用前轮验过的源码和 `0013` 隔离库。未模拟业务响应，未读取生产会话、凭据或教具记录。

- [在用 API 对照](../../dist/editor-compat-20261127-n5p2ocfn/survey-live.json)中，画布详情返回 `200` 但只有 `head`、`history`，部署版客户端打开普通和旧空画布均报解析错误；变更流也仍用 `items` 和字符串游标。白板列表和详情同样为 `200`，客户端拒绝了对象包裹的列表和带额外顶层字段的记录。这里复现的是当时的前后端组合，不是在生产库操作。
- [候选读回](../../dist/editor-compat-20261127-n5p2ocfn/survey-candidate.json)中，旧 `{}` 画布与旧空 `strokes` 白板可以打开。[画布全流程](../../dist/editor-compat-20261127-n5p2ocfn/lifecycle-candidate-continuation.json)通过新建、笔记保存和复制；副本版本/代际由 `2/1` 变为删除后的 `3/2`，恢复后为 `4/3`。新会话读回笔记，另一教师读取同一 ID 为 `404`。画布归档和取消归档也都收到界面确认。
- 同一白板副本的[创建、保存及复制](../../dist/editor-compat-20261127-n5p2ocfn/lifecycle-candidate-continuation.json)与[删除、恢复及新会话读回](../../dist/editor-compat-20261127-n5p2ocfn/lifecycle-candidate-whiteboard-followup.json)分两次完成：副本 `1/1 → 2/2 → 3/3`，恢复后新会话可见原文字，另一教师读取返回 `404`。首轮新会话导航超时；续跑中一次整页返回目录停在加载中，列表响应已包含副本但未发出删除请求。通过编辑器自身「画板列表」返回后完成补验，未把这两次超时算作通过。
- **白板归档、取消归档不通过。** [归档](../../dist/editor-compat-20261127-n5p2ocfn/archive-candidate.json)和[取消归档](../../dist/editor-compat-20261127-n5p2ocfn/unarchive-candidate-whiteboard.json)均由真实界面触发，服务器返回 `200` 并改变 `archivedAt`，`revision` 依次 `1 → 2 → 3`，`generation` 始终为 `1`。部署版界面报「生命周期回执未通过身份或代际校验」，取消归档后仍显示只读待确认。[错误截图](../../dist/editor-compat-20261127-n5p2ocfn/candidate-whiteboard-unarchive-workspace.png)。[后端归档写入](../../services/api/src/physicsos_api/teaching/whiteboard.py#L413)不推进代际，[客户端确认](../../packages/product-ui/src/client/whiteboard/controller.ts#L297)要求递增。

本次未改产品代码或部署。验收容器、内网、合成数据和临时镜像均已清理；生产镜像未换，数据库仍为 `0008_p7_identity`，API 就绪和公开首页返回 `200`。下一轮先统一白板归档、取消归档的状态与回执规则，并用相同部署版重跑含重试、删除恢复的验证；画布在此部署版已通过，不能外推到从当前工作树重建的前端。生产切换、真实模型、作者渠道与真实备份恢复仍未通过发布门槛。

### 同日补验：当前工作树重建的 Web

复用新机的前端构建镜像和私有依赖缓存，按工作树锁文件补齐缺失包后，在断网容器中运行 `pnpm build:web`，没有改源码或锁文件。[构建输入](../../dist/editor-rebuilt-archive-20261128-9ef5qil1/web-inputs.json)和[产物源码范围](../../dist/editor-rebuilt-archive-20261128-9ef5qil1/source-closure.json)的 `sourceDigest` 均为 `53f41204502111d369467692e5bdd6da4e317c85d3a6727db19e08bd0b2b75d9`；画布 `sync.ts` 与白板 `controller.ts` 的实际编译字节匹配工作树。沿用前轮已验的候选 API 源码，在新 `0013` 合成库和沙箱 Chromium 中通过真实菜单执行操作。

**0/4 界面通过。** [浏览器报告](../../dist/editor-rebuilt-archive-20261128-9ef5qil1/rebuilt-archive-results.json)记录画布、白板各一次归档和取消归档。四次均返回 `200`，服务端读回显示归档状态正确切换，`version`/`revision` 依次 `1 → 2 → 3`，内容不变，但 `generation` 始终为 `1`；两种客户端均拒绝确认。取消归档后页面仍显示只读：[画布截图](../../dist/editor-rebuilt-archive-20261128-9ef5qil1/rebuilt-canvas-unarchive.png)、[白板截图](../../dist/editor-rebuilt-archive-20261128-9ef5qil1/rebuilt-whiteboard-unarchive.png)。

同一 API 实现下，部署版画布能确认这两种操作，重建版画布则与白板一样拒绝。发布前应统一**两个**编辑器的归档代际规则，再对部署版和重建版分别验证确认、重试去重和取消归档后可编辑；不把 `200` 或服务端落库单独作为通过。此轮只验收，没有上线或写生产数据。隔离资源已清理，正式站首页及 API 就绪复查均为 `200`。后续可用 `/run-skill-generator` 固化本次隔离构建和浏览器验收步骤。

## 2026-11-28：原生生产发布

- 发布号 `20261128-yl7tzj`，于 `2026-11-28T13:59:13Z` 接管正式站。上线内容包括动态水纹工作区、画布与白板兼容修复、原生 Web、Python API/Worker 和 Physics Compute。远端 `main` 与服务器检出仍为 `c56da984`，构建来自有独立摘要的冻结源码；未提交或推送 Git。
- [画布](../../services/api/src/physicsos_api/teaching/canvas.py#L682)和[白板](../../services/api/src/physicsos_api/teaching/whiteboard.py#L413)的归档与取消归档现在推进代际。同一操作 ID 重放原回执，旧代际写入被拒绝。生产 Web 构建和类型检查通过；Web 86 项、后端定向 31 项、Compute 10 项通过。正式发布包的[Chromium 归档、取消归档与重试](../../dist/native-release-20261128.atx7qB/exact-web-editor-archive-results.json) 4/4 通过，PDF Worker 和字体资源返回 `200`。默认模型用合成文本在候选上完成真实推理及用量回执；此前线路有连接超时和上游拒绝，未改生产渠道。
- 生产 PostgreSQL 和应用文件备份在新机隔离恢复。恢复副本从 `0008_p7_identity` 升级到 `0013_context_compaction`，173 张既有表行数不变，应用文件与归档一致。生产写入暂停后完成五个迁移；首轮候选超过 90 秒冷启动门槛，旧 Web 和镜像恢复，数据库保留在 `0013`。续切在同架构冷启动实测后改用 240 秒就绪预算，未重跑迁移。迁移前和最终切换前的两份数据库备份均通过摘要校验，留在新服务器私有发布目录；未回灌数据。
- [上线冒烟](../../dist/native-release-20261128.atx7qB/production-smoke-resume.log)核对了生产镜像、Web 源码摘要 `46e34bd613f342598e05e2e336fd4c5693723fd29eb7e0b0778f1fbc2b4bc56d`、两个域名和 API 就绪 `200`、五个受保护入口的访客 `401`。旧生产 `validation-worker` 保持健康；新作者验证器已构建并通过独立鉴权健康检查，Pi 候选 37 项离线协议测试通过。Pi、上下文历史与正式演示作者派单仍关闭，独立实验 ZIP 未重新发布。

## 2026-11-29：Pi 普通对话与公告

- `20261128-pi-karhai` 于 `2026-11-28T16:04:16Z` 发布 Pi v2 普通文字和 640px 玻璃输入框。真实模型候选用联网开启、Turbo、Extra High 提交 `hi`，得到一条公开回答及 `pi.final` 回执；上线后只读核对也有已完成的 `physicsos.tutor.pi.v2` 回合。显式检索和带原题或附件的能力门槛不变；Pi 碰撞、作者派单和独立上下文开关仍关闭。
- 教学演示用替身作者、真实 Compute 与独立沙箱 Chromium 成功发布，取得[隔离验收报告](../../dist/pi-visual-acceptance-20261128.4wi17P/demonstration-diagnostics.xml)。同一作品在桌面和手机播放器内完成改参与原题重置。正式作者渠道尚未配置，未开启正式演示派单。
- `native-platform-notice-20261129-uf37uv` 于 `2026-11-29T06:13:16Z` 发布。未读公告在启动页退场后出现；关闭和 Esc 仅作用于本次打开，底部「已阅读」按账号、版本写入。正式第 5 版及原有回执保留。类型检查、90 项 Web 测试和[真实浏览器 7 项公告验收](../../dist/platform-notice-20261129.S5OFnE/notice-browser-results.json)通过。[上线冒烟](../../dist/platform-notice-20261129.S5OFnE/production-smoke.log)核对公网版本与权限。仅原子交换静态目录，原包保留在新机私有发布目录，Pi、API 与数据库未重启或迁移。

## 2026-11-29：工作台水纹与会话归档

- `native-workspace-glass-archive-20261129-tqyzrd` 于 `2026-11-29T09:37:58Z` 上线。侧栏和登录后页面共享水纹；实验、白板和课件正文保留原纸面。通过侧栏可查看已读公告而不写回执；归档对话保留原项目、链接和内容，恢复后可继续发送。生产公告仍为第 5 版，Pi、API 和数据库未重启或修改。
- 最终 Web 包通过 99 项测试。[工作台浏览器报告](../../dist/workspace-glass-archive.jVRxPV/final/workspace-browser-results.json)覆盖 13 个路由、公告、归档/恢复及全屏；[补充报告](../../dist/workspace-glass-archive.jVRxPV/final/workspace-fallback-results.json)覆盖减少动态/透明度、打印、无 WebGL 和手机单摆。归档和公告的读写仅在隔离原生 API 上执行，恢复后的回答使用隔离模型。
- [发布检查](../../dist/workspace-glass-archive.jVRxPV/production-publish.log)记录产物指纹。原静态目录保留于新机私有发布目录的 `previous-web`，旧哈希资源继续可用；回退只交换静态目录，不回灌数据库。

## 2026-11-30：普通对话 LaTeX 排版修复

- `pi-formula-20261130-8spvtl` 于北京时间 `2026-11-30 01:15:33` 上线。API 与 Worker 更新为 `sha256:d3d96b246ba21d9ce775e4be0dc9c14c97fb87cfe08219067ee3250227aac119`，只修复 LaTeX 行距被误识别为量值。已有消息不改写，Web 和 Pi、Compute 保留原版本，数据库未迁移。恢复演练验证新旧 API 均能在真实备份副本启动，切换前保留新备份及旧镜像。见[发布日志](../../dist/pi-formula.GpPGYZ/production-publish.log)和[公式验收](../../dist/pi-formula.GpPGYZ/verification.md)。其他候选合并或切换前须基于新的运行镜像复核，不能覆盖本次修复。

## 2026-11-30：会话重命名、回滚与长期记忆

- `session-timeline-tq5f9k` 于北京时间 `2026-11-30 02:56:43` 上线。API 与 Worker 使用 `sha256:a0c2d32d1782e646189962e627c62061c72bec57817c16808ba17b598120b6df`，Pi 使用 `sha256:dc242d078c1c7532a5813aefe60ba753933918c9193eed398ed5b1962d2bdb86`，Web 为 `native-session-timeline-tq5f9k`。保留 Pi v2 和公式修复，开启普通 Pi v4 对话、长期记忆与会话回滚，未开启新版检索、原题核验或演示派单。Compute 与 PostgreSQL 实例未替换。
- 生产停写后备份 PostgreSQL 和应用文件，再从 `0013_context_compaction` 增量迁移到 `0015_session_rewind`。既有会话、运行、事件和记忆的行数及原字段内容指纹在迁移前后相同。正式迁移前，已在生产备份的无外网副本验证增量迁移和两版 API 的启动。备份保留在新机本次发布的私有目录。
- 最终 Web 构建、类型检查和 126 项测试通过；后端定向 59 项通过，17 项要求专用隔离 PostgreSQL 测试库的用例未运行。在与上线清单相同的产物上，Chromium 验证左栏改名、原链接回滚、双标签页同步、跨会话记忆、归档恢复和手机公式。使用真实 Pi 与合成模型输入检查，确认回滚后的消息及其来源记忆不会发给后续模型。独立 Worker 也完成了一条无浏览器事件流的持久队列回合。见[浏览器报告](../../dist/session-timeline.Tq5f9K/browser-bound-evidence/browser-results.json)。
- [发布日志](../../dist/session-timeline.Tq5f9K/production-publish.log)与[公网复查](../../dist/session-timeline.Tq5f9K/production-smoke-r2.log)确认镜像、静态资源、两个公网域名和访客权限。功能写入只在隔离账号上验收，不改动生产用户会话。
- 当前原生生产项目仍使用原 Compose 基线及同一份 Pi overlay，后者已绑定本次新镜像和开关。正式入口已经开放，之后暂停新功能时仍须使用能按回滚台账读取历史的 API/Worker 和兼容 Pi；不能恢复忽略回滚的旧镜像，也不能用旧快照覆盖生产数据。

## 2026-11-30：Pi v5 逐目标物理核验

`physics-goals-v5-8iakfb` 于北京时间 `2026-11-30 03:55:31` 完成上线验收。在会话回溯版本上新增独立 v5 入口，只向光滑斜面和水平一维粘连碰撞开放；Web、Compute 和 `0015_session_rewind` 维持原样。两题上线后经公网原生登录复验通过，临时测试数据已清理。见[发布及验收记录](physics-goals-v5-release.md)。

## 2026-11-30：学校排行与自动化定时任务

- `native-ranking-automation-wshn7y` 于北京时间 `2026-11-30 12:20:43` 上线。Web 以上一正式版源码为基线，API 和 Worker 使用 `sha256:7a1c727162473cbb332cbee0dd0a1f4bbdc267e54d44a146280dfa5a6e9f9e37`。Pi、Compute 与 PostgreSQL 实例未替换，数据库仍为 `0015_session_rewind`，保留逐目标核验、会话回滚及长期记忆。
- 学校排行显示名录中的校名；有站内校标时显示校标，否则显示校名首字。手机可在校名旁展开头像分布，支持按校名、头像采用人数以及展开后的头像人数排序。上线只读检查确认 117 所符合统计口径的学校；纳入统计的账号当前采用新版头像为 0，12 款头像缩略图全部可从公网加载。
- 自动化按账号的当前角色入队，卡片显示最终结果；练习与复盘可走不提供工具的文本路径。已有任务的计划时间没有调整，原失败会话保留；卡片改为如实显示失败并注明 UTC。
- Web 类型检查和打包、130 项 Web 测试及 57 项后端定向测试通过。[排行浏览器验收](../../dist/ranking-automation.w9IFP6/final-browser/ranking/browser-results.json)和[自动化浏览器验收](../../dist/ranking-automation.w9IFP6/final-browser/automation/automation-results.json)均绑定实际发布产物，写入只在隔离账号上执行。两版 API 均在备份的只读副本就绪，旧学校、任务、会话、运行、事件、记忆指纹不变；切换前已另做并校验成对备份。[发布日志](../../dist/ranking-automation.w9IFP6/production-publish.log) · [公网复查](../../dist/ranking-automation.w9IFP6/production-public-r3.log) · [线上数据复查](../../dist/ranking-automation.w9IFP6/production-projections-verified.log)

## 2026-12-01：原生平台整合发布

- `native-20261201` 于北京时间 `04:08:25` 完成验证。API 和 Worker 均使用 [ea6e8a16](https://github.com/122-syf-wcy/PhysicsOS/commit/ea6e8a16387d7d0288d4e9c1f6975e4583d12d01) 的 `sha256:0092c40ae6af59c2e28a4d3ad90d3c7f585536e7e6f029faac93c111418ffd3f`；Web 在其父提交冻结，源文件与整合发布一致。Pi、Compute 与 PostgreSQL 容器未替换，11 个课件源模块未回退。
- 在实际备份的隔离恢复库验证新旧 API 都能登录与就绪后，生产排空并制作新的 PostgreSQL 和应用文件配对备份，执行 `0015_session_rewind` 至 `0016_agent_observability` 的单次迁移。确认备份、旧镜像和上一版 Web 均保留；回退应用不回灌数据库。
- 公网复查主站新旧哈希资源、两站 HTTPS 与匿名请求的权限拒绝。1280 和 390 px 匿名 Chromium 实测登录/注册界面及官网公开内容，无表单提交。容器验证 `/readyz` 的身份与数据库检查、Worker 队列订阅及数据库实际迁移版本。
- 冻结 Web 的 186 项用例、Compute 的 11 项用例通过。精确发布版 API 的隔离全量回归 778 项通过、62 项跳过、82 条告警；生产 PostgreSQL 迁移及两版 API 兼容性在独立恢复库另外验证。
- 普通课堂演示保持原有入口；API 与 Worker 实际配置均未开启 Three.js Studio，未安装 Studio 执行入口。[Studio 验收记录](2026-12-01-visual-studio-acceptance.md)单独记录候选环境结果和正式启用的前提。
