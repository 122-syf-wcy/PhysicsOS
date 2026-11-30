# Product contracts

本包当前定义独立 Web/API 产品 Agent 的共享 DTO、HTTP 前缀和进程内 `ProductAgentService` 接口。它支持基础会话目录与读写、完成轮次分叉输入、消息收件回执、按事件序号读历史、订阅帧、取消、附件元数据及模型/模式的会话字段；这些类型本身不证明对应 HTTP 路由已经接入。

## 边界

- 浏览器以现有同源 Cookie 请求产品 API；不要把 owner、租户、凭据、模型网关、provider 操作或上传字节引用变成浏览器可指定的授权事实。API 必须由认证主体解析并验证 account/tenant，再调用进程内服务。
- `ProductAgentService` 的 owner 参数、`subscribe` 回调和 `close()` 是受信服务组合接口，不是 JSON/SSE 消息。HTTP handler 负责转换为公开 DTO/SSE；模型执行、附件解析/归属绑定、生成任务、用量和账号失效/擦除留在服务端组合与各自业务服务。
- 项目/工作区、课件/教学能力、账号删除/移动端本地存储及生成任务有自己的数据与一致性语义。本包现有的 `workspaceId`、通用事件 `data` 和附件元数据不能代替这些领域协议；沿用各领域已有契约，不复制成一个通用 service/domain 层。
- `PRODUCT_PROTOCOL_VERSION` 当前只是常量。部署的请求、普通响应与 SSE 帧尚未协商或校验此版本；发生不兼容变更前，需由 HTTP 边界确定并验证明确的版本机制。

## 当前审查状态

本接口可作为 Agent 会话底层的窄 DTO/服务边界起点，**不足以单独承载完整产品能力或作为已完成端到端协议**。最重要的缺项是 owner 的认证/租户解析仍待 API 适配、模型/模式目录与写入类型不一致、项目/资产/场景任务类型外置、队列/任务状态读回与 fork 来源读回、协议版本没有在线校验。已发现的缺口与最小补充建议、逐项源码行号见 [`docs/reports/2026-11-20-product-contract-review.md`](../../docs/reports/2026-11-20-product-contract-review.md)。

课程内容、项目、生成验收以及 Android 的账号隔离和本地抹除应由各自服务与真实客户端单独接线并对照验收；类型声明不能证明这些流程已端到端保留。`tests/product-contracts.test.ts` 固定现有 DTO 的基本形状，并把未覆盖的集成能力列为待完成测试。此次仅做静态源码审查，没有安装依赖、构建或运行测试；不得据此宣称验证通过或失败。
