# PhysicsOS Pi 与 Python 私有接口

下文前半部分记录 v1 碰撞候选，正式站未开启该路由。v2 普通文字助教已上线，v4 是本轮新增候选。固定 `@earendil-works/pi-agent-core` 1.6.1，使用公开的 `Agent` 和 `streamFn`，不引入 `pi-coding-agent`、`pi-durable` 或第二套会话存储。

## 谁负责什么

- **Pi（Node）**：单回合工具编排，决定何时调用模型和工具，返回草稿。一个实例只服务一个运行，不读生产库、不持供应商密钥、不直接调用 TS 引擎，不提供 Shell、文件或通用 MCP 工具。
- **Python（现有 API 与 worker）**：入队、身份与租约、题目版本、上下文、模型路由与真实计量、独立物理核验、最终消息与对外 SSE。沿用现有 `sessionId`、`requestId`、`runId`，前端 API 无需换协议。
- **TS Compute**：接收 Python 构造的结构化场景，使用现有碰撞求解器。首批需要补一个只读碰撞证据接口，不走接受自然语言的 `/questions/solve`，也不把引擎回执里的 `knowns` 当成原题条件。

## 私有调用

内部 Docker 网络，固定服务地址，不经公网 Nginx。Python 到 Pi 使用挂载的服务凭据；同时签发一张仅本次回调可用的 `runTicket`。Pi 用 `Authorization: Bearer <runTicket>` 回调 Python。票据约束 `runId`、`leaseEpoch` 和期限；Python 查库复核当前租约、账号、学校、会话及题源。请求不允许自报身份，票据不进入模型上下文、追踪或日志。

1. **Python → Pi** `POST /internal/pi/v1/runs/{runId}/turn`。JSON 字段为 `runTicket`、`deadlineAt`（UTC RFC 3339）、`prompt`（已授权的当前轮文本）、`problemRef`、`model`（`id`、`contextWindow`、`maxOutputTokens`）、`limits`（`maxModelRounds: 2`、`maxToolCalls: 1`）。`problemRef` 固定为 `{problemId, revision, digest}`，只能由 Python 提供。工具名固定为 `physics_verify_collision`。返回 NDJSON：零个或多个 `progress`，最后一个 `draft` 或 `error`。`progress` 只含状态值 `model` 或 `tool`；`draft` 含 `text` 和 `claims`，首批 `claims` 至多一个 `{quantity: "common_velocity", value: "0", unit: "m/s", receiptId}`。`value` 是带符号的十进制字符串，`receiptId` 只能引用本轮工具回执，可以为 `null`。草稿不含可生效的 `verified` 标记。
2. **Pi → Python** `POST /internal/agent/v1/runs/{runId}/model-rounds/{round}`。JSON 只有 `afterToolCallId`。首轮 `round=1`、引用为 `null`；第二轮 `round=2`、引用为已完成的本轮工具调用 ID。Python 用授权消息历史以及自己的模型与工具检查点组装请求，不接受 Pi 传来的系统提示、历史、模型名或路由。返回 NDJSON：零个或多个 `text_delta`（`text`），最后一个 `message`（`text`、`toolCalls`、`stopReason`）或 `error`。`toolCalls[]` 为 `{id, name, arguments}`；`stopReason` 为 `stop`、`tool_use`、`length` 或 `refusal`。只在 `tool_use` 时可执行完整工具调用。Pi 的 `streamFn` 在此把事件转成 Pi 消息；供应商的回执、费率和密钥留在 Python。
3. **Pi → Python** `POST /internal/agent/v1/runs/{runId}/tools/{toolCallId}`。JSON 为 `{"name":"physics_verify_collision","arguments":{}}`。`toolCallId` 必须来自本轮模型终帧中的同名工具；额外参数一律拒绝。Python 只读入队时绑定的题目，不接收 Pi 提供的质量、速度、场景或题目版本。同步 JSON 返回 `{status, code, receiptId, quantities}`；`quantities[]` 为 `{quantity, value, unit}`，只有 `verified` 时才返回可用数值及非空 `receiptId`。

NDJSON 每行一个 UTF-8 JSON 对象，结构为 `{seq, type, ...字段}`；`seq` 从 1 单调递增，属单条内部响应，不是会话 SSE 序号。`error` 终帧含稳定 `code`，不传堆栈或原始上游响应。流中断或超时但未见终帧，不视为成功。入流前鉴权失败用 401/403，编号冲突或租约失效用 409，载荷不合法用 422；业务核验状态不混用 HTTP 错误。

## 物理核验与发布

Python 从绑定版本的明文原题、确认转写和教师修订中锁定条件。首批只接受光滑水平面、A 在 B 左侧且能接近、碰后粘在一起。归一为向右为正的 SI 数值，质量为正，速度保留符号，条件摘要记为 `factsDigest`。没识别出 `-3` 不等于 `0`，也不能拿另一物体的 `6` 补齐。结构化条件示例：

```json
{"kind":"collision_1d_inelastic","axis":"right_positive","massAKg":"2","massBKg":"4","velocityAMps":"6","velocityBMps":"-3"}
```

现有 `/scenes/simulate` 响应不包含两球的原始速度或碰撞双方 ID。新增私有 `POST /physics/v1/scenes/collision-evidence`，沿用 `{scene, expectedRevision, operationId}` 入参和仿真预算。复用原始仿真结果，只返回 `operationId`、`sceneId`、`revision`、`engineId`、`engineVersion`、`verificationStatus`、`impact`（`null` 或 `{bodyA, bodyB, timeSeconds}`）及两条 `bodies[]`（`{id, massKg, initialVxMps, finalVxMps}`）。不返回全帧，也不改变现有 `/scenes/simulate`。

Python 独立按 `(mA*uA + mB*uB) / (mA + mB)` 算出期望值；用**同一份已确认条件**构造 TS 场景，检查确实有指定两球的碰撞事件，并分别比较两球碰后速度。比较使用未格式化的 SI 数值，误差上限 `max(1e-8 m/s, 1e-6 × |期望速度|)`。这只证明本规则、本版本的共同速度，与其他题型或动画帧的验收无关。

- `verified / OK`：原题、场景和数值一致。例如 `{"status":"verified","code":"OK","receiptId":"verify_01","quantities":[{"quantity":"common_velocity","value":"0","unit":"m/s"}]}`。
- `needs_input / CONDITIONS_UNCONFIRMED`：缺条件、有歧义或未确认，不调用引擎，发布追问。
- `conflict / ENGINE_RESULT_MISMATCH`：回执场景或数值与原题/验算冲突；不发布已核验数值。
- `unverified / UNSUPPORTED_PROBLEM`、`ENGINE_UNAVAILABLE` 或 `ENGINE_EVIDENCE_INCOMPLETE`：不在首批范围、超时或缺可用证据，不标通过。

核验回执由 Python 保存，绑定 `{runId, problemRef, factsDigest, sceneId, sceneRevision, sceneDigest, engineVersion, verifierVersion, quantity, expected, observed, unit, status}`；不信任 Pi 的 `receiptId` 归属声明。发布前在现有提交事务内复核租约、权限、题源与题目版本。版本过期或撤权则拒绝作为当前答案发布，切换题目焦点本身不作废。

首批可发布的数值以核验回执为准：Python 用固定模板渲染可信数值，不从 Pi 的自由文本捞数。Pi 没调用工具时，Python 仍须独立核验或给出未核验状态。若模型声称 `6 m/s`、已核验回执为 `0 m/s`，丢弃模型数值与矛盾解释，明确指出草稿冲突，只显示核验后的 `0 m/s`。未核验草稿不得作为用户可见的流式答案发送。

## 结算与恢复

- `runId + round` 标识一次逻辑模型轮次；计量子键取 `pi.model:{round}`，供应商切换才用下一个 `attemptIndex`。Python 先持久化发送意图及计量预约，再向上游发送。已提交轮次只返回旧终帧；同一标识、不同输入返回 409；执行中重复返回 `409 ROUND_IN_PROGRESS`，不另发。可能已送达但无终态时以 `MODEL_OUTCOME_UNKNOWN` 结束，不因 Pi 崩溃自动换路或转旧 Agent，不把未知用量当零。只有现有 Python 网关能按安全失败规则换路。
- 工具按 `runId + toolCallId` 和固定输入摘要去重，重复返回已提交的回执；Pi 不分配公共事件序号，不持有提交权。回合超出预算、内部断线或租约失效，由 Python 收尾。用户关闭对话 SSE 只是退订；用户明确取消后，Python 先持久化取消、使旧租约失效，再断开内部回合流，Pi 将中止信号传给当前动作。旧回调不能创建新模型请求或提交答案。

## 首批验收

1. 2 kg、4 kg，初速度 `+6` 和 `-3 m/s`：原题条件和场景保留符号，两球确实相撞，Python 与真实 TS Compute 都得 `0 m/s`。第二球改为静止，得到 `2 m/s`。
2. TS 错把 `-3` 读成 `6` 或伪造绿标：Python 拒绝回执。TS 正确但模型草稿写 `6 m/s`：只发布 Python 核对后的结果。速度缺失时追问且 TS 请求数为 0。
3. 题目修订、撤权、取消、内部断线和进程退出均回放；断线不等于用户取消，已发但未结算的上游请求不重复发，旧租约不能提交。只在服务器隔离候选验证，先不切默认主 Agent。

## 候选开关与观察

- 新回合由 Python 入队时决定后端。候选并入 [Pi Compose overlay](../deploy/candidate/compose.pi.yml)；`PHYSICSOS_CANDIDATE_PI=1` 启动时才加该文件和两个私有凭据。关闭 `PHYSICSOS_BACKEND_PI_COLLISION_ENABLED` 只停止后续入队；运行中的 Pi 回合继续用原协议和签名配置，不能改走旧主循环。不要把私有回调加入 Nginx。
- `PHYSICSOS_CANDIDATE_PI_COLLISION_ENABLED=false` 可在保留 Pi 服务时停止接收新的 Pi 回合。`PHYSICSOS_CANDIDATE_CONTEXT_HISTORY_ENABLED=true` 独立试用普通文字问答的规则压缩；它不把通用问答路由到 Pi。启用前需迁移隔离数据库至 0013。
- Pi 单独锁定 npm 依赖，提高服务构建的独立性；`pnpm build:plan` 将它识别为 `pi-agent`，不影响现有工作区的依赖锁。
- `tests/test_pi_candidate.py` 要求名称固定的隔离 PostgreSQL、真正的 Pi sidecar 和 Compute。只用合成题面与模型替身，观察持久消息、SSE、Trace 与用量明细；不向模型供应商发起请求。

## 后续候选协议

- **v2 · 普通文字问答**：`PHYSICSOS_CANDIDATE_PI_DIALOGUE_ENABLED=true` 开启。Python 提供只含候选 ID、顺序和预算的上下文清单；Pi 每轮选择 `contextIds`，Python 核对原清单后再装配原文。仅开放校内资料词法检索和实验目录，限三轮模型、四次只读工具。资料撤回会阻止发送或发布；回答未取得物理回执时不冒称已核验。图题、显式挂载和外网搜索仍走原路径。
- **v3 · 新建课堂演示**：`PHYSICSOS_CANDIDATE_PI_AUTHOR_ENABLED=true` 开启。只接教师明确要求的独立文字演示。Pi 在一轮内提出 `viz_submit {}` 或结束，不直接写队列。Python 要求提案来自完整模型终帧，并以原始教师文本、父运行租约和已有业务键提交任务。接单不等于作品就绪；作者、验证、查件、修订与取消继续沿用原实现。
- v2 需迁移至 0013。两种候选默认关闭，关闭开关只阻止新的同类运行入队；必须保留已有运行完成或安全终止所需的旧协议和服务。

相关现状：[Pi 迁移验收](reports/pi-agent-rollout.md)、[原分批交付记录](reports/agent-quality-deliveries.md)、[课堂可视化](classroom-visualization.md)、[Python Compute 客户端](../services/api/src/physicsos_api/physics/client.py)。

## v4 · 教学主 Agent 候选

`POST /internal/pi/v4/runs/{runId}/turn` 保留 v2 的单轮往返形状：模型轮次及工具分别回调 `/internal/agent/v4/runs/{runId}/model-rounds/{round}` 和 `/internal/agent/v4/runs/{runId}/tools/{callId}`。三次模型轮次、四次工具调用为上限。请求版本由 Python 在入队时固定；不把模型别名、权限或原题原文交给 Pi 决定。

| 环节 | v4 约束 |
| --- | --- |
| 清单 | `prompt` 固定为协议标记 `physicsos-teaching-v4`。可选 `problemRef` 只含标识、修订与摘要。清单最多 48 条，只有 `id`、`kind`、`estimatedTokens`；必需材料优先，随后才是获准记忆、最近的完整问答及摘要。实际附件和提示大小由 Python 再核算。 |
| 记忆 | 复用 `agent_memories`，迁移到 `0014_agent_memory_store`。预选只读；模型前与发布前核对条目版本和账号/项目。明确保存时不调用模型，在同一事务提交记忆和答复。未发请求不带已遗忘的条目，已发请求无法召回；过期版本的回答不能发布成当前结果。 |
| 检索 | `knowledge_retrieve` 与实验目录沿用授权只读工具。`research_search_public {}` 从明确请求的当前文本构造查询，不接受模型指定网址；最多读一条公开来源的有界正文，读不到时保留搜索摘要。公网参考不充当已核验的校内引文。 |
| 核验 | `physics_verify_problem {}` 用绑定版本的原题取得回执。支持的碰撞题不依赖模型是否提议工具；修订后的光滑斜面在可验证的条件锁内重建，不把新旧角度一起送入引擎。核验范围仅是有回执的数量与单位。 |
| 作品 | `viz_submit {}` 只记录提议。收到完整终帧后 Python 按真实教师请求、原题版本和父运行租约去重派单。接单不是可播放，验证后由后台回传一张作品卡。 |

候选使用 `PHYSICSOS_CANDIDATE_PI_TUTOR_ENABLED`，再逐项开启同前缀的 `MEMORY_ENABLED`、`RESEARCH_ENABLED`、`PROBLEM_ENABLED`、`WORK_ENABLED`。生产等价变量去掉 `CANDIDATE_`。不得向公网暴露内部接口，不把受保护的模型或工具内容写入诊断日志。关闭开关只阻止新回合，保留现有协议及版本直到在途结束。

## v5 · 按目标核验

限定题型在 `PHYSICSOS_BACKEND_PI_GOALS_ENABLED=true` 时进入独立 v5 路径。Pi 固定在两次工具调用预算内：先检查条件，再自行决定是否请求有足够条件的数值目标。Python 不自动补算；发布只认本轮存储的真实仿真回执，公式没有仿真标记。题版变化后，历史和 SSE 隐藏旧结论。[条件与逐条回执契约](physics-verification-contract.md)。
