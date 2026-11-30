# PhysicsOS 方案 B：整体重构为 Python 主后端路线图

日期：2026-11-24。本文冻结 PhysicsOS 从「Harness + Node 宿主」整体迁移至「独立 Web + Python FastAPI 主后端 + 无状态 TS 物理内核」的架构边界、数据迁移规则与分阶段出关条件。

> 前置历史方案 [轻量产品架构实施清单](./2026-11-20-lightweight-product-runtime.md) 已被本路线图取代，Node `product/1`（`apps/api` + `packages/product-agent`）路线停止。

---

## 一、已拍板的架构决定

1. **后端整体采用 Python**（FastAPI + SQLAlchemy/Alembic + LangChain + LangGraph + PostgreSQL 17/pgvector），按业务域「绞杀式」迁移，每域一次性移交写权，不做双写。
2. **TypeScript 只保留**：全部物理与题目确定性逻辑（`packages/physics-*`、`packages/engine-*`、`packages/question-core`、`packages/exam-standard`），以无状态服务 `tools/physics-compute` 与 `tools/validation-worker` 暴露；前端保留 `apps/web` 与唯一一份 `packages/product-ui`。**Python 永不算物理，也不重写题目解析器。**
3. **砍掉、不迁移的域**：Android `/physicsos/mobile/v1` 接口（`apps/android` 目录本身不动，属 Windows 侧）、`class-host`（生产未挂载）、Tauri 桌面 `apps/desktop`（P7 随 Harness 一起删除）、`plugin-center`、`update-host`。这些域在数据库里的旧数据原样保留，不删除。
4. **旧对话历史**：在 P2 导入为**只读归档**，前端提供「基于此继续」按钮新开会话（携带归档摘要作为上下文）。
5. **回滚策略**：每域切写前做 `pg_dump` + 应用卷快照，切写时该功能只读 ≤10 分钟（深夜执行、平台公告提前通知），观察期内向前修复；不写反向导出器。
6. **身份认证最后迁移（P7）**：迁移期 Python 继续使用已有身份桥 [legacy.py](../../../services/api/src/physicsos_api/auth/legacy.py) 与 Harness 现有认证域校验身份、角色与账户停用态。
7. **聊天热路径与后台队列分离**：聊天走 API 进程内流式（LangGraph `astream`，节点边界落库，token 增量走暂态 SSE），实验生成、浏览器验收、文档入库、导出等长任务才进 Worker 租约队列；事件通知改用 PostgreSQL `LISTEN/NOTIFY`，去掉 2 秒轮询。
8. **实施阶段**：P0 清场与台账 → P1 底座（Web 去 vendor、Python `core/`、旧数据 ETL 框架、`physics-compute` 补全、Compose/Nginx/候选环境）→ P2 新 Web + 流式助教 + 知识库首次上线 → P3 实验与生成 → P4 教学工具 → P5 出卷题库 → P6 模型池/公告/官网管理/后台 → P7 身份切换并删除 Harness。

### 关键延后清理项（按阶段落位）

- **P1 清理**：重写候选与发布流程时，删除 `scripts/deploy/release-candidate.py` 及其测试文件中的 `product/1` 分支（`PRODUCT_RUNTIME`、`PRODUCT_RUNTIME_COMMAND`、`verify_product_teaching_tools_image` 等），以及 `scripts/dev/product-capabilities.mjs`、`scripts/dev/product-source-snapshot.py` 中对 `apps/api` 的历史引用。

  > （2026-11-24 决定）`release-candidate.py` 的 `product/1` 分支与 `validationWorker` 候选 sidecar 耦合，且整套 Harness 发布脚本将于 P7 删除，故推迟到 P7 随 Harness 发布路径一并移除；Python 时代候选流程改用 `deploy/candidate/`。`product-capabilities.mjs`/`product-source-snapshot.py` 的 `apps/api` 引用在目录缺失时为空操作，同样随 P7 清理。
- **P2 替换 `apps/web` 会话层**：新建基于 `/physicsos/v1` 的会话模型，实现与现有 `ProductAgentModel` 相同的 `getSnapshot` / `subscribe` 状态形状（`sessions`、`views`、`models` 等），替换 `apps/web/src/product-runtime.ts` 中的 `new ProductAgentModel(createAgentApi())`；`ChatPage` 改接新模型并吸收 `PythonAssistant` 的能力后，删除 `PythonAssistant.tsx`、`api/agent.ts`、`agent/model.ts`、`agent/scenes.ts` 及 `tests/agent-api.spec.ts`、`tests/agent-model.spec.ts`；`/physicsos/projects` 由 Python 学习域提供；Python 端补齐模型列表、会话归档/重命名/项目归组、附件上传与本题实验重生成接口。

---

## 二、目标架构与模块分层

```mermaid
flowchart LR
  Web["apps/web<br/>React + TS + Vite + Three.js<br/>零 Harness 依赖"] -->|"同源 HTTP / SSE"| Nginx["Nginx 路径路由"]
  Nginx --> API["Python API<br/>FastAPI 模块化单体"]
  API --> PG[("PostgreSQL 17 + pgvector<br/>唯一业务事实源")]
  API --> Redis[("Redis<br/>限流 / 缓存")]
  API --> Phys["physics-compute<br/>无状态 Node/TS"]
  Worker["Python Worker<br/>生成 / 入库 / 导出 / 定时任务"] --> PG
  Worker --> Phys
  Worker --> VW["validation-worker<br/>Playwright + WebGL2"]
  Worker --> Export["export-worker<br/>Pandoc / LibreOffice"]
  API --> SearX["SearXNG"]
  API --> Blob[("应用卷<br/>附件 / 课件 / 实验包 / 素材")]
```

### Python 模块化单体目录规范

```text
services/api/src/physicsos_api/
  core/          配置、DB、Alembic、权限依赖、错误码、分页、幂等键、LISTEN/NOTIFY、限流、OTel
  identity/      账号、学校审核、邀请、2FA、API Token、头像、注销与擦除编排（P7 接管）
  conversations/ 会话、事件流、附件、SSE、旧会话只读导入
  agent/         LangGraph 图、工具、模型网关、上下文压缩、SearXNG 联网检索
  knowledge/     RAG：入库、公式友好切分、混合检索、Cross-Encoder 重排、评测
  experiments/   实验目录、保存场景、社区实验包、贡献与审核、资源
  generation/    可组合声明式实验定义、生成任务、WebGL2 验收回执、发布、素材库、可视化通道
  learning/      活动/用量、作答与错题、项目、画布+画布助手、白板、课件
  papers/        题库、原卷、蓝图、出卷任务、导出
  modelpool/     上游密钥密封、账号轮换、配额、用量账本
  notices/       公告、反馈、平台须知、官网内容、官网反馈与截图
  admin/         审计、对话审核、排行、官网管理
  legacy/        Harness KV 与 JSONL 读取器、ETL、对账（迁移期专用，P7 后删除）
  workers/       generation_worker、ingestion、export、scheduler
```

**模块边界铁律**：每个模块固定为 `router → service → repository → models/schemas`；**模块之间只调 `service`，禁止跨模块直接读表**。

---

## 三、数据存储事实与每域迁移七步

### 现有存储事实

1. **Harness 业务数据不是普通关系表**：采用 `storage-postgres` 通用 KV 单元模型（`dsh_storage_units` + 按单元与表名 SHA-256 命名的 `u_<sha256>` 表，值为 JSON；见 [schema.ts](../../../overlays/harness/files/packages/storage/storage-postgres/src/schema.ts)）。Python 不能直连旧表继续写入，必须做 **KV → 规范化 SQL 表的 ETL 与全量对账**。
2. **会话历史不在 PostgreSQL**：位于应用卷上的 `session.jsonl.zstd` / `session.v4.jsonl.zstd` 多代压缩日志，P2 经只读扫描导入归档表。
3. **素材库例外**：`visual-material-schema.ts` 已是规范 PostgreSQL 六表，后续直接由 Alembic 基线接管结构。
4. **二进制文件原地保留**：附件、课件 HTML、社区实验包、素材文件不复制大文件，新表仅登记规范路径与 SHA-256 摘要。

### 每域迁移固定七步

1. **规格冻结**：冻结接口/DTO/权限/错误码，把对应 TS spec 与能力台账条目转为 Python 契约测试。
2. **Python 实现**：编写 Alembic 迁移建新表与模块化实现。
3. **ETL 演练**：编写以 `旧 key + 内容摘要` 为幂等键的迁移脚本，可重复执行。
4. **对账校验**：核对迁移前后的记录总数、ID、账号/学校归属及内容摘要。
5. **候选环境验收**：在 `38.76.190.166` 隔离候选运行契约测试、Playwright E2E 与切写前快照演练。
6. **切写窗口**：通过公告预告，将目标域置为只读 ≤10 分钟，补跑增量 ETL → Nginx 切换对应路径至 Python API → 关闭 TS 侧该域写入。
7. **观察期**：旧表与卷文件保持只读保留，若出现问题向前修复；确认稳定后进入下一域。

### 冻结规则

P0 完成后，`overlays/harness/files/packages/client/ui-physicsos` **冻结开发**：只允许修复线上紧急 Bug，且每一笔修复必须同步登记到 [迁移台账](../../reports/2026-11-24-python-migration-ledger.md) 对应业务域，确保不发生语义遗漏。

---

## 四、P0–P7 分阶段交付与出关条件

| 阶段 | 范围与核心交付 | 出关条件 |
|---|---|---|
| **P0 清场与台账** | 冻结路线图与台账；备份并清理 Node 试点路线（`apps/api`、`product-agent`、试点部署脚本）；生成按域分组的迁移台账 | 清理目标无残留引用；`apps/web` 与保留测试通过；台账总数与基线 JSON 完全对齐 |
| **P1 平台底座** | **P1-A**（已完成）：新建 `packages/ui-kit` 剥离全部 `vendor` 别名与 `@theme` 引用；**P1-B**（已完成）：Python `core/` 基础设施、`legacy/` KV/JSONL 读取与 ETL 对账框架、`physics-compute` 补全场景命令校验/应用、OpenAPI→TS 契约生成、`deploy/candidate/` 候选环境与增量快照流程（`release-candidate.py` 休眠 `product/1` 分支清理已延后至 P7） | Mac 干净检出仅装前端依赖即可秒级 `vite` 开发与独立 `vite build`（`source-closure.json` 零 `vendor/`）；候选环境可一键起停并验证 ETL 对账框架 |
| **P2 首次上线：新 Web + Python 流式助教 + RAG** | 全站切换独立 Web 壳与 Python 会话层（替换 `ProductAgentModel`）；流式 LangGraph 助教、题图/PDF 多模态、SearXNG 联网检索、长对话压缩、场景卡；旧会话只读归档导入（含「基于此继续」）；完整知识库与混合检索上线 | 真实模型下首字延迟、工具调用、断线续传、取消、重启恢复、越权与撤稿隔离全部通过；旧会话只读打开并可派生新对话；≥100 题 RAG 评测达标 |
| **P3 实验与生成** | 实验目录、保存场景、社区实验包与审核；可组合声明式 3D 实验、生成任务、WebGL2 验收、发布；素材库；可视化/生图独立通道 | 力学、光学、磁场三域跑通「生成 → 浏览器 WebGL2 验收 → 发布 → 重开改参」；静止/陈旧/未绑定画面必败；产出「裸模型 vs 引擎+Verifier」对照评测 |
| **P4 教学工具** | 活动/用量、作答与错题、项目、画布+画布助手、白板、课件（保持 `teaching-tools-bridge-v1` 协议与墓碑/恢复语义） | 归档/删除/恢复、离线草稿防回写、课件 iframe 隔离全过回归 |
| **P5 出卷与题库** | 题库、原卷、蓝图、出卷任务与导出（Pandoc/LibreOffice 放入独立 `export-worker`） | PDF/DOCX/Markdown 导出产物与旧版对比一致；题库权限与校内审核语义无回归 |
| **P6 平台运营** | 模型池（密钥密封、轮换、配额、用量账本）、公告/反馈/平台须知、官网内容与后台「官网管理」、后台审计/内容审核/排行、运维监控指标 | 官网管理覆盖反馈及截图查看、展示反馈配置、贡献者头像/项目、排序与上下架及持久化；模型用量与旧账本对账一致 |
| **P7 身份切换并删除 Harness** | 账号、学校审核、邀请、2FA、API Token、头像、注销擦除 ETL；Cookie/会话平滑兼容；彻底删除 `vendor/deepseek-harness`、`overlays/harness`、`apps/desktop` 及发布脚本 Harness 分支 | 不含 Harness 子模块的干净检出可构建并运行全部产物；切换观察期稳定、快照恢复演练通过 |

---

## 五、AI 链路与实验架构修正清单

1. **聊天热路径流式输出**：LangGraph `astream` 在 API 进程内直接流式推送 token 增量（独立暂态序号，不落库）与工具进度；节点边界事务写 PostgreSQL。
2. **事件驱动替代轮询**：全面用 PostgreSQL `LISTEN/NOTIFY`（或 Redis pub/sub）取代 Worker 1 秒与 SSE 2 秒轮询。
3. **消除无意义的二次模型调用**：纯问答不调工具时只调一次模型；引用合法性直接通过工具返回的已验证 `chunk_id` 白名单核对，不再二次调用结构化模型包装。
4. **明确 Outbox 语义**：保留 `AgentOutbox` 必须配 `outbox_relay` 真实消费者处理异步通知与外部副作用，不留死表。
5. **补齐助教核心能力**：接入图片/PDF 多模态识题、受限 SearXNG 联网检索（严禁私有上下文外泄与自动入库，引用类型独立区分）、长对话摘要压缩与师生学习 Profile。
6. **RAG 适配物理教学语料**：按 Markdown 标题层级切分，保护 `$...$`/`$$...$$` LaTeX 公式与物理单位（`v_0`、`m/s^2` 等）不被切碎；接入 PDF 讲义、已审核题库与已发布课件；小语料阶段不做无意义的 HNSW+`MATERIALIZED` 全表扫描冲突，待语料规模达标再启用；Cross-Encoder 重排做成可评测开关；冻结 ≥100 条中文物理样题对比 **FTS / 向量 / RRF / RRF+重排** 的 Recall@20、nDCG@10、引用支持率、拒答率与延迟。
7. **可组合声明式 3D 实验积木**：设计可组合的物理视觉图元（场区、粒子/刚体、弹簧/滑轮、透镜/光路、轨迹、矢量箭头、实时读数、控件滑块），浏览器预览与 `validation-worker` **共用同一份 Three.js 渲染器**，按引擎域选择验收 Profile。
8. **物理可信度对照评测**：用真实题目评测「裸大模型直接解物理题 vs 接入 TS 引擎 + Verifier 校验」的准确率、单位正确率与幻觉率差异，作为核心工程证据。
