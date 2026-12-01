# 管理后台可观测性 v1

## 范围

v1 在 `/#/admin` 的「系统 → 运行观测」提供 Agent 逐次运行时间线、关联模型用量、知识检索阶段和只读索引健康信息。读取权限仅限服务端验证通过的 `SUPER_ADMIN` 浏览器 Cookie；接口使用 `private, no-store`。这是运维诊断信息，不是用户对话历史，也不改变 Pi 的教学编排或 Python 的授权职责。

细节记录默认保留 14 天，匿名每日聚合默认保留 90 天，可通过 `PHYSICSOS_BACKEND_OBSERVATION_DETAIL_RETENTION_DAYS` 和 `PHYSICSOS_BACKEND_OBSERVATION_AGGREGATE_RETENTION_DAYS` 配置。两项只能缩短，且聚合期限不得短于细节期限。访问审计仅超管可读，只记录管理员、读取动作和查询目标，不复制遥测负载。

## 字段与边界

逐次观测只允许 run ID、租约代次、阶段、耗时、状态、有限重试号、固定错误码和显式白名单元数据。不会采集 prompt、用户/检索查询、模型思维或回答、工具参数/结果、文档标题/摘录、chunk ID、向量或密钥。检索排名显示匿名候选序号、lexical/vector/fusion rank 和明确标注的 RRF/reranker 分数；这些分数不是 cosine similarity、置信度或正确率。

索引摘要从当前文档 generation 与 chunk 元数据计算：总文档、已发布文档、有效分块、向量覆盖、索引开关和 HNSW 索引是否存在。HNSW 存在不证明查询使用了索引；当前配置/索引的 embedding 模型是否匹配也不作推断。没有运行或测量值的日期留空，不补零。普通历史对话不会重跑检索来重造遥测。

## 当前局限

- v1 阶段覆盖 Agent 执行、Pi v5、Pi 旧版入口、LangGraph 工具、Compute 核验、发布和 KnowledgeRetriever。AgentRun 的总耗时和模型 attempt 用量来自既有事实；没有逐次阶段记录时明确标记部分/未采集。
- 跨进程 Pi/Compute 不单独暴露原始 sidecar 或容器日志；失败用固定码显示。模型提供者用量可与阶段时间线按 run 关联，但不会显示 prompt/completion。
- 检索趋势按天聚合阶段次数、状态和耗时桶；v1 不提供内容相关性评分、在线 query replay、重建索引或向量降维投影。
- API 和 Worker 各有一个有界写队列，教学执行不等待遥测入库；积压时丢弃诊断事件并限频记录不含正文的告警。模型 ID 仅展示当前服务端目录已知项。检索趋势使用 UTC 日期边界。
