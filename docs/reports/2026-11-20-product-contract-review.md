# T02 — Product contracts 静态审查

日期：2026-11-20  
审查对象：`packages/product-contracts/src/index.ts` 及当前独立 Web、Product Agent、现存业务域和 Android 消费者。  
范围：只审接口能否保留现有真实产品能力；本次仅新增 package README、契约测试和本报告，未改 owner 正在编辑的 `src/index.ts`。

## 结论与证据边界

结论是**不能单独作为完整产品协议或证明端到端保留**。它已经有可用的 Agent 会话 DTO 和内部服务起点：列出、创建/完成轮次分叉、打开、历史读取、消息提交、取消、订阅、归档/改属性、删除都有声明；requestId、事件 seq、游标、增量 revision 也有基本形状。`packages/product-agent/src/agent.ts#L198-L235`、`#L277-L317` 展示 runtime 对应实现；`#L242-L264` 展示重复 requestId 的回执与内容冲突处理。此结论是源码级接口覆盖判断，不等于行为已验收。

当前新 Web 调用端有多条 `/physicsos/agent` 与 `/physicsos/projects` 请求，但 `apps/api` 目前只找到 package manifest，没有找到对应 Product Agent HTTP handler；独立能力盘点也将 API handler 标记为未定位、`product-agent` API adapter 未接线。见 `apps/api/package.json#L7-L12`、`scripts/dev/product-capabilities.mjs#L670-L686`。所以 DTO/interface 的存在不能记作运行路由、身份认证或完整功能已交付。这里的“未定位”是对当前审查树的发现，不推断其他 host/生产环境没有旧接口。

以下是静态审阅而非归因于已完成的运行行为。`packages/product-contracts/tests/product-contracts.test.ts` 的用例与 `it.todo` 项未运行；未安装依赖、未构建、未运行测试。因此不报告通过/失败、运行时回归或测试已证实的事实。

## 当前契约覆盖矩阵

| 能力 | 当前覆盖 | 只读判断与最小建议 |
|---|---|---|
| 鉴权账号 / 租户 | `ProductAgentService` 的每个会话方法接受 `owner: string`，注释说由 API 提供 owner；HTTP DTO 本身没有 owner 字段。`ProductAgent` 在访问时再校验授权与存储归属。`packages/product-contracts/src/index.ts#L101-L112`；`packages/product-agent/src/agent.ts#L150-L161`。现存登录身份同时区分 `id`、`schoolId`、`username`，其中学校是租户维度。`overlays/harness/files/packages/client/ui-physicsos/src/client/auth-api.ts#L61-L73` | **内部调用边界有 owner，缺的是接线与稳定身份映射。** API 必须从认证 grant/session 得到租户与 account，生成稳定且不歧义的 owner key，再传给 runtime；不可采信 JSON/header 中的任意 owner，也不要以可变 username 代替 account id。身份认证/角色策略属于 API/auth，不应变成浏览器可构造的 Agent 请求 DTO。 |
| Session list / create / open / fork / archive / delete | 有 list、create、get、update、delete；create 接受 `parentSessionId/forkAtSeq`，summary 只有 `workspaceId/model/mode/status/archived`，无明确 fork 祖先字段。`index.ts#L31-L55`、`#L72-L79`、`#L102-L112`；runtime 对 fork 限制在完成轮次。`product-agent/src/agent.ts#L204-L223`；归档与删除见 `#L301-L318` | **基本操作可表达，来源可读性不完整。** 保持当前窄 create/fork 入口，不另造通用 session domain；在摘要或明确 lineage 查询中持久暴露 `parentSessionId/forkAtSeq`，并确保 fork 可带入目标 model/mode 后读回。fork boundary 是完成的 `run/finished`，不能悄悄放宽为任意事件序号。 |
| Workspace / projects | Agent session 仅有可选 `workspaceId`；projects DTO 与 CRUD 在 Web 文件局部定义，未进入 package。`index.ts#L31-L40`；`apps/web/src/api/agent.ts#L4-L5`、`#L85-L95`。旧产品项目还包含生命周期、会话指派和画布归属。`overlays/harness/files/packages/client/ui-physicsos/src/client/learning-api.ts#L31-L71`、`StudyProjects.tsx#L11-L31` | **`workspaceId` 只是一条关联，不能代表真实 Project。** 将现有 Project state/membership 接口保留在其业务域，由 API 继续接入；如由新 API 迁移，则补有限的项目摘要、生命周期读写和会话/画布指派读写（沿用 `expectedVersion/operationId`），不要把课程、画布和聊天都塞进 Agent service。 |
| Models / presets / modes | `ProductSessionSummary` 存 model/mode 字符串，创建能传两者；服务 `updateSession` 有 mode，但 Web `AgentApi.update` 和 `ProductAgentModel.update` 的输入均不含 mode。`index.ts#L31-L40`、`#L72-L79`、`#L110`；`apps/web/src/api/agent.ts#L4-L18`；`apps/web/src/agent/model.ts#L200-L208`。`product-runtime.ts#L212-L220` 的 profile 选择实际以 `{mode}` 更新会话 | **这里有直连的接口不一致。** 当前 profile→mode 写入调用对 Web model/API 公共输入不可表达，静态看属于类型/接线阻塞；本次没有运行 typecheck，不能称为已观测编译失败。最小补齐是让 mode 在 Web `update` 输入和 HTTP patch 中贯通，并让 API 按角色/服务端目录验证；若选择不支持会话改 mode，则需显式调整调用流程。另将 Web 局部 `ProductModel.capabilities?: unknown` 提到共享、窄的模型目录返回类型，包含可用能力/默认项；presets/modes 只暴露实际支持的目录与选择，不做开放注册表。 |
| Attachments / upload / asset ownership | Agent DTO 只有 `{id,name,mimeType,size,url?}`；Web 另有上传 endpoint，上传在会话消息前发生。`index.ts#L5-L11`、`#L87-L92`；`apps/web/src/api/agent.ts#L17-L18`、`#L70-L72`。Runtime 在 prompt 阶段调用可选 `bindPrompt`，服务端解析器按 owner/session 解析附件，且不信任浏览器 URL。`product-agent/src/agent.ts#L235-L275`；`product-agent/src/types.ts#L43-L47` | **消息元数据能装附件，但共享 DTO 不声明上传回执/授权生命周期。** 保留服务端的绑定与 resolver；只补一个最小上传回执/附件引用契约（不携带可信 owner/url 权限），说明可否绑定到 owner/session/request、过期/重复提交及读取/删除归属。资产服务的引用/访问控制继续在业务 API，不扩成通用 blob contract。 |
| Event / history / scene replay | 有带 `sessionId/seq/type/at/data` 的事件、`before/limit/hasMore/nextBefore` 历史页和 `after` 订阅参数；session events 可选。`index.ts#L50-L70`、`#L81-L85`、`#L106-L109`。Runtime 以事件序列分页，并在订阅时发快照与游标后的历史事件。`product-agent/src/agent.ts#L189-L196`、`#L225-L233`、`#L282-L299`。Web 的场景卡消费 `physics/scene` 并校验 `PhysicsScene`。`apps/web/src/agent/scenes.ts#L9-L34` | **分页和基本回放起点已具备，不能笼统判为没有 history。** 但公共事件的 `type`/`data` 是开放字符串/record，未定义 scene schema 或快照/游标一致性契约；session snapshot 有意只带最近事件及每个场景最新快照，不等于完整历史。建议仅为稳定公开的消息、物理场景/修订和生成投影提供窄事件联合/数据 DTO，写明 `seq` 去重、快照 high-water mark、断线后 `after` 重放、分页无洞及场景版本验证。私有模型请求、provider payload 与内部事件仍由 runtime 脱敏。 |
| Agent queue / cancel / resume | prompt 有 `requestId`、receipt 有 `runId/queued`；cancel 存在；summary status 只有 `idle/running/failed`。`index.ts#L31-L40`、`#L87-L99`、`#L102-L112`。Runtime 对重复 id 返回原 receipt 或内容不同拒绝，cancel 暂停并保留待处理队列；启动可恢复队列。`product-agent/src/agent.ts#L130-L143`、`#L235-L264`、`#L277-L280` | **服务端有重要语义，wire DTO 读回不足。** prompt 重发同一 ID 能拿原回执，但没有按 requestId 查询已接受/排队/执行/终态的读取入口；客户端仅能本地显示 pending。显式取消、队列保留/恢复和重启 resume 也未由公开协议描述。最小补 `getPromptReceipt`（或同等幂等查询）与窄 run 状态/队列投影，明确 cancel 不等同断开订阅、queued prompts 如何继续。不要另建泛化 job engine。 |
| Fork / continuation model | 创建输入可带父会话、fork 序号、model/mode；写入时 model/mode 进入 header，父 id 记在创建事件；summary 没有 fork 来源，且没有独立恢复/延续请求模型。`index.ts#L72-L79`、`#L31-L40`；`product-agent/src/agent.ts#L210-L223` | **写入可做，读模型谱系不够直观。** 为旧记录迁移和客户端继续会话保留父会话/边界序号及 fork 自身选择的 model/mode，并允许读回；只覆盖已完成轮次 fork 和会话续接，不增加通用 graph/provenance 抽象。requestId 的稳定回执同样要能在响应丢失后读回。 |
| Teaching courseware / capabilities | 本包无此域。既存 Courseware 有带版本的 capabilities、权限旗标、版本/课件生命周期、lesson、批注 revision 与 `operationId`。`overlays/harness/files/packages/client/ui-physicsos/src/client/courseware/types.ts#L2-L13`；`courseware/api.ts#L4-L17`；客户端按能力握手后控制读写。`courseware/controller.ts#L127-L149`、`#L280-L289` | **Agent contract 不该吸收整套课件 schema，但完整产品迁移必须保留并接入它。** 在 API 层复用/适配现有独立 Courseware 服务与 capability/revision 语义；不要只靠 chat mode、workspace id 或一个 `capabilities?: unknown` 取代教师、权限、离线草稿/冲突及课件操作。当前新 `apps/api` 尚未发现相关装配。 |
| Task: pending preview vs accepted ready | 通用 `ProductSessionEvent.data` 没有任务类型。`index.ts#L58-L64`。底层 job 已表达 `queued/running/candidate/validating/ready/failed/cancelled/superseded`。`packages/agent-jobs/src/types.ts#L4-L5`；产品生成服务只将通过验收且可发布视为 accepted。`packages/product-generation/src/service.ts#L19-L25`、`#L95-L124`。Agent scene visualization 目前区分 generating/ready/failed。`packages/agent-tools/src/code-visualization.ts#L1-L21` | **协议若只看 `ready`/scene blob，可能丢失候选预览与验收事实。** 在会话投影/事件中增加有限的任务引用及状态投影，绑定 task、session、scene revision/digest；候选和 validating 是未接受的预览，只有验收通过并发布后才是 ready。以 `product-generation` 为状态权威，不复制完整 `TaskRecord`，也不能由前端提升 ready。 |
| Account invalidation / erase / storage | `ProductAgentService` 未暴露 owner invalidation 或 erase；具体 runtime 的 `invalidateOwner` 会停跑并关监听，`eraseOwner` 在其后删除 Agent session 数据，底层 store 擦除的是 Agent 自己的 session/event 行。`product-agent/src/agent.ts#L315-L335`；`product-agent/src/store.ts#L141-L147`。Android 登录仓储将成功/等待处理的账户删除识别为生命周期变化并清除本地 owner 数据；LocalStore 另有全 owner 清理/导出。`apps/android/app/src/main/java/com/physicsos/student/core/DefaultAuthRepository.kt#L308-L353`、`#L357-L394`；`core/Repositories.kt#L41-L83`；`core/RoomLocalStore.kt#L84-L97` | **两种 server controls 不属于前端 Product DTO；现有具体实现也不是整账号擦除。** API/auth lifecycle 在禁用/撤销时要调用 owner invalidation；账号删除必须由服务端账户级流程做幂等/可恢复的全域级联擦除，并可表达 `deleted`/`deletion_pending` 结果。区别 ordinary logout、单会话删除、停用和删除账号。Android Room、私有文件、草稿/会话缓存的清除与 account epoch 属于移动端本地生命周期；新 Web/Android 接线都须验证本地和服务端擦除。不要把 `invalidateOwner`/`eraseOwner` 暴露成浏览器调用，也不要把 Agent store 擦除误称全账号擦除。 |

## 必须纠正的协议分层

当前 `ProductAgentService` 混合了公开会话行为和服务内组合入口：owner 参数及 `subscribe` listener 可以作为内部 runtime/API 端口，但不是浏览器 wire schema；`close()` 更是进程生命周期。见 `packages/product-contracts/src/index.ts#L101-L112`。运行所需的 model resolver、provider gateway、附件解析、generation executor、usage sink 都是服务端依赖，见 `packages/product-agent/src/agent.ts#L38-L55`、`packages/product-agent/src/types.ts#L33-L47`、`#L73-L87`。

保持边界即可，不需要新建通用总线：

1. 浏览器协议只传已认证 API 可接受的业务 DTO、公开的模型/模式目录、附件引用和经脱敏的 `ProductAgentFrame`；凭据/owner 由 API 解析。
2. API 作为接线处执行认证/租户/角色/资源校验，调用内部 Agent service，并把 `subscribe` callback 转成 SSE；provider 调用、模型/user stream、用量写入、上传绑定和生成任务在服务器内部闭环。浏览器的 Abort/断流不能被当作 server cancel（runtime 明确分离订阅与执行，见 `packages/product-agent/README.md#L19-L29`）。
3. `invalidateOwner`、`eraseOwner` 是认证生命周期与持久化编排端口；不要放入前端产品协议。API 需区分账号 revoke 与全域 erasure；移动端本地持久化由 Android account fence/owner store 实现。

## 最小补充清单（供 owner / API 联合收敛）

1. **先接通真实 API 边界**：为现有 Web DTO 加上 authenticated owner/tenant 解析、权限、Agent service 调用和错误映射；同时将 `/physicsos/agent`、`/physicsos/projects` 客户端路径与 `apps/api` route handler 逐一配对。未定位 route 前不把 package contract 记为交付。
2. **完成同一写路径的模型/模式最小修复**：贯通 mode patch；模型目录共享为有限字段类型，并让新 session/fork 的 model/mode 写后读回；由服务端校验 allowed catalog/角色。
3. **明确定义回执、分叉和回放**：requestId 的重试/查询/冲突、队列状态/恢复、fork lineage、事件分页/重连 high-water mark；对 physics scene 与任务/验收投影加窄 schema。
4. **不混合邻接域**：项目状态/成员、Courseware capabilities、attachment/asset owner binding、generation acceptance 使用各自现有契约。API 提供明确组合入口，确保旧服务与新客户端逐项匹配，而非让 Agent contract 取代它们。
5. **账号生命周期外置编排**：server auth revoke 调 `invalidateOwner`；account erase 调账户级幂等级联流程，Agent store 只是其中一份；Android/Web 本地清理分别有 owner fence 与设备数据验收。
6. **版本常量在线生效**：`PRODUCT_PROTOCOL_VERSION` 已声明但客户端没有发送或检查版本。见 `index.ts#L3`、`apps/web/src/api/agent.ts#L57-L78`。HTTP JSON 和 SSE 应通过一个小型、明确的版本协商/拒绝机制防止滚动部署双方静默误读，不须再造兼容框架。

## 契约测试与验证

新增 `packages/product-contracts/tests/product-contracts.test.ts` 固定现有公开 DTO 的基本表达能力（prompt owner-free、requestId 回执、创建 fork model/mode、历史页及 SSE frame）；待补集成能力以 `it.todo` 显式记录，并非声称已验证。由于项目约定本轮不运行安装/构建/测试，以上测试以及 typecheck 均未执行。后续由 T02 协作者在 API、客户端与实现接线后运行既定验证；每个 todo 应改为能覆盖真实边界的断言，而非只测类型形状。
