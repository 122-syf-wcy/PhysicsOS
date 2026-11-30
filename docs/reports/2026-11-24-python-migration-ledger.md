# PhysicsOS Python 迁移台账（2026-11-24）

复采命令：`node scripts/dev/migration-ledger.mjs > docs/reports/2026-11-24-python-migration-ledger.md`

来源基线：`docs/reports/2026-11-20-product-capability-baseline.json`（快照 `52807cf17afaf720e048f96f3596e58c58050e12`）

## 总览

| 归类 / 阶段 | 条目数 |
| --- | ---: |
| P1 底座 | 2 |
| P2 会话与助教 | 59 |
| P3 实验与生成 | 68 |
| P4 教学工具 | 135 |
| P5 出卷题库 | 59 |
| P6 平台运营 | 95 |
| P7 身份 | 78 |
| 保留在 TypeScript（不迁） | 2 |
| 前端保留（不迁） | 1 |
| 裁撤（Harness 通用 Agent 平台能力，新架构不提供） | 101 |
| 砍掉（数据保留不迁） | 113 |
| 随 Node 试点删除（不迁） | 67 |
| 待核实 | 0 |
| **合计** | **780** |

## P1 底座（2）

| id | kind | 入口 | 数据表(前3个) | 状态 |
| --- | --- | --- | --- | --- |
| background:shared-state | background_task | 跨实例限流和一次性响应台账 | redis:rate-limit-and-once | wired_in_source (retain) |
| redis:rate-limit-and-once | data_store | 限流桶/一次性响应记录 | redis:rate-limit-and-once | wired_in_source (retain) |

小计：**2**（background_task: 1，data_store: 1）

## P2 会话与助教（59）

| id | kind | 入口 | 数据表(前3个) | 状态 |
| --- | --- | --- | --- | --- |
| page:home | page | slot_panel_or_hash: conversation.composer.above/below; main Conversation | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:profile-seat | page | slot_panel_or_hash: conversation.input.profile; server session preset policy | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:workspace-picker | page | slot_panel_or_hash: conversation.hero.workspace | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:profile | page | slot_panel_or_hash: conversation.hero.agentPreset | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:profile-input | page | slot_panel_or_hash: conversation.input.profile; server session preset policy | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:recent | page | slot_panel_or_hash: sidebar.workspaces | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| page:wip-web.root | page | / | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| page:wip-web.home | page | /home | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| rest:wip-web.list-sessions | rest | GET /physicsos/agent/sessions | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.create-session | rest | POST /physicsos/agent/sessions | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.update-session | rest | PATCH /physicsos/agent/sessions/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.delete-session | rest | DELETE /physicsos/agent/sessions/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.send-message | rest | POST /physicsos/agent/sessions/:id/messages | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.cancel-run | rest | POST /physicsos/agent/sessions/:id/cancel | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.session-history | rest | GET /physicsos/agent/sessions/:id/history | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.list-models | rest | GET /physicsos/agent/models | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.select-model | rest | PATCH /physicsos/agent/sessions/:id/model | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.upload-attachment | rest | POST /physicsos/agent/attachments | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.follow-events | rest | GET /physicsos/agent/sessions/:id/events | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.projects-list | rest | GET /physicsos/projects | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.projects-create | rest | POST /physicsos/projects | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.projects-update | rest | PATCH /physicsos/projects/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rest:wip-web.projects-delete | rest | DELETE /physicsos/projects/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| rpc:session.list | session_rpc | POST /api/session/list | session:event-log/projections | wired_in_source (retain) |
| rpc:session.search | session_rpc | POST /api/session/search | session:event-log/projections | wired_in_source (retain) |
| rpc:session.create | session_rpc | POST /api/session/create | session:event-log/projections | wired_in_source (retain) |
| rpc:session.selectModel | session_rpc | POST /api/session/selectModel | session:event-log/projections | wired_in_source (retain) |
| rpc:session.initializeDefaultModel | session_rpc | POST /api/session/initializeDefaultModel | session:event-log/projections | wired_in_source (retain) |
| rpc:session.modelCatalog | session_rpc | POST /api/session/modelCatalog | session:event-log/projections | wired_in_source (retain) |
| rpc:session.canOpenWorkspacePath | session_rpc | POST /api/session/canOpenWorkspacePath | session:event-log/projections | wired_in_source (retain) |
| rpc:session.openWorkspacePath | session_rpc | POST /api/session/openWorkspacePath | session:event-log/projections | wired_in_source (retain) |
| rpc:session.workspacePathApplications | session_rpc | POST /api/session/workspacePathApplications | session:event-log/projections | wired_in_source (retain) |
| rpc:session.rename | session_rpc | POST /api/session/rename | session:event-log/projections | wired_in_source (retain) |
| rpc:session.fork | session_rpc | POST /api/session/fork | session:event-log/projections | wired_in_source (retain) |
| rpc:session.prompt | session_rpc | POST /api/session/prompt | session:event-log/projections | wired_in_source (retain) |
| rpc:session.attachment | session_rpc | POST /api/session/attachment | session:event-log/projections | wired_in_source (retain) |
| rpc:session.updateQueue | session_rpc | POST /api/session/updateQueue | session:event-log/projections | wired_in_source (retain) |
| rpc:session.cancel | session_rpc | POST /api/session/cancel | session:event-log/projections | wired_in_source (retain) |
| rpc:session.page | session_rpc | POST /api/session/page | session:event-log/projections | wired_in_source (retain) |
| rpc:session.follow | session_rpc | STREAM /api/session/follow | session:event-log/projections | wired_in_source (retain) |
| rpc:session.projections | session_rpc | POST /api/session/projections | session:event-log/projections | wired_in_source (retain) |
| rpc:session.control | session_rpc | STREAM /api/session/control | session:event-log/projections | wired_in_source (retain) |
| rpc:agentPresets.list | session_rpc | POST /api/agentPresets/list | session:event-log/projections | wired_in_source (retain) |
| rpc:agentPresets.read | session_rpc | POST /api/agentPresets/read | session:event-log/projections | wired_in_source (retain) |
| rpc:agentPresets.select | session_rpc | POST /api/agentPresets/select | session:event-log/projections | wired_in_source (retain) |
| rpc:llm.listProviders | session_rpc | POST /api/llm/listProviders | session:event-log/projections | wired_in_source (retain) |
| rpc:llm.listConfigurableProviders | session_rpc | POST /api/llm/listConfigurableProviders | session:event-log/projections | wired_in_source (retain) |
| rpc:llm.discoverModels | session_rpc | POST /api/llm/discoverModels | session:event-log/projections | wired_in_source (retain) |
| rpc:fileUploads.upload | session_rpc | POST /api/fileUploads/upload | session:event-log/projections | wired_in_source (retain) |
| rpc:messageFeedback.list | session_rpc | POST /api/messageFeedback/list | session:event-log/projections | needs_verification (retain) |
| rpc:messageFeedback.put | session_rpc | POST /api/messageFeedback/put | session:event-log/projections | needs_verification (retain) |
| rpc:messageFeedback.delete | session_rpc | POST /api/messageFeedback/delete | session:event-log/projections | needs_verification (retain) |
| rpc:officeToPdf.render | session_rpc | POST /api/officeToPdf/render | session:event-log/projections | needs_verification (retain) |
| rpc:officeToPdf.generation | session_rpc | POST /api/officeToPdf/generation | session:event-log/projections | needs_verification (retain) |
| rpc:sessionReferenceResolver.candidates | session_rpc | POST /api/sessionReferenceResolver/candidates | session:event-log/projections | needs_verification (retain) |
| background:search-research | background_task | 搜索/安全正文读取/引用整理 | session:tool-events/research-sources | wired_in_source (retain) |
| session:event-log/projections | data_store | 历史 Session 日志与投影重放 | session:event-log/projections | wired_in_source (retain) |
| local:attachments | data_store | 附件文件/归属引用/擦除屏障 | local:attachments | wired_in_source (retain) |
| legacy:workspaces | data_store | 账号工作区/对话归档/排序/名称 | legacy:workspaces | wired_in_source (retain) |

小计：**59**（page: 8，rest: 15，session_rpc: 32，background_task: 1，data_store: 3）

## P3 实验与生成（68）

| id | kind | 入口 | 数据表(前3个) | 状态 |
| --- | --- | --- | --- | --- |
| data:physicsos_experiments.state | data_table | physicsos_experiments.state | data:physicsos_experiments.state | wired_in_source (retain) |
| data:physicsos_developer_prompts.state | data_table | physicsos_developer_prompts.state | data:physicsos_developer_prompts.state | wired_in_source (retain) |
| data:physicsos_question_code.artifacts | data_table | physicsos_question_code.artifacts | data:physicsos_question_code.artifacts | wired_in_source (retain) |
| data:physicsos_question_code.jobs | data_table | physicsos_question_code.jobs | data:physicsos_question_code.jobs | wired_in_source (retain) |
| data:physicsos_question_code.validation_history | data_table | physicsos_question_code.validation_history | data:physicsos_question_code.validation_history | wired_in_source (retain) |
| data:physicsos_question_code.generation_tasks | data_table | physicsos_question_code.generation_tasks | data:physicsos_question_code.generation_tasks | wired_in_source (retain) |
| data:physicsos_question_code.account_erasures | data_table | physicsos_question_code.account_erasures | data:physicsos_question_code.account_erasures | wired_in_source (retain) |
| http:GET:/physicsos/experiments/catalog | rest | GET /physicsos/experiments/catalog | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/experiments/:id/template | rest | GET /physicsos/experiments/:id/template | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/experiments/:id/developer-prompt | rest | GET /physicsos/experiments/:id/developer-prompt | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/experiments/review-queue | rest | GET /physicsos/experiments/review-queue | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/experiments/:id | rest | GET /physicsos/experiments/:id | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:POST:/physicsos/experiments/:id/packages | rest | POST /physicsos/experiments/:id/packages | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/experiments/packages/:packageId/archive | rest | GET /physicsos/experiments/packages/:packageId/archive | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/experiments/packages/:packageId/preview | rest | GET /physicsos/experiments/packages/:packageId/preview | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:POST:/physicsos/experiments/packages/:packageId/review | rest | POST /physicsos/experiments/packages/:packageId/review | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:POST:/physicsos/experiments/:id/rollback | rest | POST /physicsos/experiments/:id/rollback | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/developer-prompts/template | rest | GET /physicsos/developer-prompts/template | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/developer-prompts/current.md | rest | GET /physicsos/developer-prompts/current.md | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/developer-prompts/current | rest | GET /physicsos/developer-prompts/current | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/developer-prompts/versions/:id | rest | GET /physicsos/developer-prompts/versions/:id | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/developer-prompts/admin | rest | GET /physicsos/developer-prompts/admin | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:POST:/physicsos/developer-prompts/admin/draft | rest | POST /physicsos/developer-prompts/admin/draft | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:POST:/physicsos/developer-prompts/admin/import | rest | POST /physicsos/developer-prompts/admin/import | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:POST:/physicsos/developer-prompts/admin/publish | rest | POST /physicsos/developer-prompts/admin/publish | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:POST:/physicsos/developer-prompts/admin/activate | rest | POST /physicsos/developer-prompts/admin/activate | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/developers/downloads/AGENTS.md | rest | GET /physicsos/developers/downloads/AGENTS.md | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/question-code/artifacts/:id/preview | rest | GET /physicsos/question-code/artifacts/:id/preview | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/question-code/artifacts/:id/source | rest | GET /physicsos/question-code/artifacts/:id/source | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/question-code/jobs/:id | rest | GET /physicsos/question-code/jobs/:id | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/question-code/validation/:ticket/:digest/shell/host.html | rest | GET /physicsos/question-code/validation/:ticket/:digest/shell/host.html | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/question-code/validation/:ticket/:digest/shell/wrapper.html | rest | GET /physicsos/question-code/validation/:ticket/:digest/shell/wrapper.html | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/question-code/validation/:ticket/:digest/* | rest | GET /physicsos/question-code/validation/:ticket/:digest/* | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:POST:/physicsos/question-code/regenerate | rest | POST /physicsos/question-code/regenerate | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/visual-materials | rest | GET /physicsos/visual-materials | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/visual-materials/owned | rest | GET /physicsos/visual-materials/owned | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/visual-materials/quota | rest | GET /physicsos/visual-materials/quota | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/visual-materials/:id/content | rest | GET /physicsos/visual-materials/:id/content | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/visual-materials/:id/preview.png | rest | GET /physicsos/visual-materials/:id/preview.png | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:GET:/physicsos/visual-materials/:id | rest | GET /physicsos/visual-materials/:id | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:PATCH:/physicsos/visual-materials/:id | rest | PATCH /physicsos/visual-materials/:id | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:DELETE:/physicsos/visual-materials/:id | rest | DELETE /physicsos/visual-materials/:id | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:POST:/physicsos/visual-materials/:id/restore | rest | POST /physicsos/visual-materials/:id/restore | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| http:POST:/physicsos/question-code/jobs/:id/validate | rest | POST /physicsos/question-code/jobs/:id/validate | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| sql:physicsos_visual_material_migrations | data_table | normalized SQL physicsos_visual_material_migrations | sql:physicsos_visual_material_migrations | wired_in_source (retain) |
| sql:physicsos_visual_materials | data_table | normalized SQL physicsos_visual_materials | sql:physicsos_visual_materials | wired_in_source (retain) |
| sql:physicsos_visual_material_terms | data_table | normalized SQL physicsos_visual_material_terms | sql:physicsos_visual_material_terms | wired_in_source (retain) |
| sql:physicsos_visual_material_refs | data_table | normalized SQL physicsos_visual_material_refs | sql:physicsos_visual_material_refs | wired_in_source (retain) |
| sql:physicsos_visual_material_operations | data_table | normalized SQL physicsos_visual_material_operations | sql:physicsos_visual_material_operations | wired_in_source (retain) |
| sql:physicsos_visual_material_quotas | data_table | normalized SQL physicsos_visual_material_quotas | sql:physicsos_visual_material_quotas | wired_in_source (retain) |
| background:deployed.material-reuse | background_task | 素材优先搜索/按 digest 绑定任务/按需独立生图与持久化 | sql:physicsos_visual_materials, sql:physicsos_visual_material_operations, data:physicsos_generation_channels.settings | wired_in_source (retain) |
| page:lab | page | slot_panel_or_hash: panel:physicsos-lab; #/experiments | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| page:lab-open | page | slot_panel_or_hash: #/experiments/:templateId | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| page:chat-preview | page | slot_panel_or_hash: conversation.session.header.utilities + sidebar right pane tabs | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| page:contribute | page | slot_panel_or_hash: panel:physicsos-contribute; #/experiments/contribute | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| page:scene-card | page | slot_panel_or_hash: conversation.chat.node:physics-scene-card | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| page:turn-card | page | slot_panel_or_hash: conversation.chat.turnTail:physicsos-scene-turn | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| page:wip-web.lab | page | /lab | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| page:wip-web.experiments | page | /experiments | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| page:wip-web.contribute | page | /contribute | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| background:question-code-child | background_task | 受限实验代码子任务 | data:physicsos_question_code.artifacts, data:physicsos_question_code.jobs, session:physicsScenes | wired_in_source (retain) |
| background:question-code-jobs | background_task | host 持久生成任务/epoch/取消/过期 | data:physicsos_question_code.jobs | wired_in_source (retain) |
| background:root-task-store | background_task | 根 TaskStore 与任务事件 outbox | root:agent-jobs.tasks, root:agent-jobs.events | in_development (retain) |
| session:physicsScenes | data_store | physics/scene → physicsScenes 与场景卡 | session:physicsScenes | wired_in_source (retain) |
| session:physicsSolveTraces | data_store | physics/solve-trace → physicsSolveTraces | session:physicsSolveTraces | wired_in_source (retain) |
| local:code-packages | data_store | 生成源码/独立 renderer/素材包 | local:code-packages | wired_in_source (retain) |
| root:agent-jobs.tasks | data_store | 根任务表接口（不是已发现的生产表） | root:agent-jobs.tasks | in_development (retain) |
| root:agent-jobs.events | data_store | 根任务事件 outbox 接口（不是已发现的生产表） | root:agent-jobs.events | in_development (retain) |

小计：**68**（data_table: 13，rest: 37，background_task: 4，page: 9，data_store: 5）

## P4 教学工具（135）

| id | kind | 入口 | 数据表(前3个) | 状态 |
| --- | --- | --- | --- | --- |
| data:physicsos_activity_v1.buckets | data_table | physicsos_activity_v1.buckets | data:physicsos_activity_v1.buckets | wired_in_source (retain) |
| data:physicsos_activity_v1.receipts | data_table | physicsos_activity_v1.receipts | data:physicsos_activity_v1.receipts | wired_in_source (retain) |
| data:physicsos_activity_v1.state | data_table | physicsos_activity_v1.state | data:physicsos_activity_v1.state | wired_in_source (retain) |
| data:physicsos_canvas_assistant.accounts | data_table | physicsos_canvas_assistant.accounts | data:physicsos_canvas_assistant.accounts | wired_in_source (retain) |
| data:physicsos_canvas.heads | data_table | physicsos_canvas.heads | data:physicsos_canvas.heads | wired_in_source (retain) |
| data:physicsos_canvas.objects | data_table | physicsos_canvas.objects | data:physicsos_canvas.objects | wired_in_source (retain) |
| data:physicsos_canvas.reservations | data_table | physicsos_canvas.reservations | data:physicsos_canvas.reservations | wired_in_source (retain) |
| data:physicsos_canvas.receipts | data_table | physicsos_canvas.receipts | data:physicsos_canvas.receipts | wired_in_source (retain) |
| data:physicsos_canvas.verifications | data_table | physicsos_canvas.verifications | data:physicsos_canvas.verifications | wired_in_source (retain) |
| data:physicsos_courseware_v1.catalog | data_table | physicsos_courseware_v1.catalog | data:physicsos_courseware_v1.catalog | wired_in_source (retain) |
| data:physicsos_learning.attempts | data_table | physicsos_learning.attempts | data:physicsos_learning.attempts | wired_in_source (retain) |
| data:physicsos_learning.saved_scenes | data_table | physicsos_learning.saved_scenes | data:physicsos_learning.saved_scenes | wired_in_source (retain) |
| data:physicsos_experiment_run_v1.runs | data_table | physicsos_experiment_run_v1.runs | data:physicsos_experiment_run_v1.runs | wired_in_source (retain) |
| data:physicsos_personal_product_state_v1.recent_scenes | data_table | physicsos_personal_product_state_v1.recent_scenes | data:physicsos_personal_product_state_v1.recent_scenes | wired_in_source (retain) |
| data:physicsos_personal_product_state_v1.projects | data_table | physicsos_personal_product_state_v1.projects | data:physicsos_personal_product_state_v1.projects | wired_in_source (retain) |
| data:physicsos_personal_product_state_v1.session_projects | data_table | physicsos_personal_product_state_v1.session_projects | data:physicsos_personal_product_state_v1.session_projects | wired_in_source (retain) |
| data:physicsos_usage.events | data_table | physicsos_usage.events | data:physicsos_usage.events | wired_in_source (retain) |
| data:physicsos_usage.receipts | data_table | physicsos_usage.receipts | data:physicsos_usage.receipts | wired_in_source (retain) |
| data:physicsos_usage.sessions | data_table | physicsos_usage.sessions | data:physicsos_usage.sessions | wired_in_source (retain) |
| data:physicsos_usage.children | data_table | physicsos_usage.children | data:physicsos_usage.children | wired_in_source (retain) |
| data:physicsos_whiteboard.accounts | data_table | physicsos_whiteboard.accounts | data:physicsos_whiteboard.accounts | wired_in_source (retain) |
| data:physicsos_canvas.erased_accounts | data_table | physicsos_canvas.erased_accounts | data:physicsos_canvas.erased_accounts | wired_in_source (retain) |
| data:physicsos_usage.erased_accounts | data_table | physicsos_usage.erased_accounts | data:physicsos_usage.erased_accounts | wired_in_source (retain) |
| data:physicsos_whiteboard.erased_accounts | data_table | physicsos_whiteboard.erased_accounts | data:physicsos_whiteboard.erased_accounts | wired_in_source (retain) |
| data:physicsos_activity_v1.erased_accounts | data_table | physicsos_activity_v1.erased_accounts | data:physicsos_activity_v1.erased_accounts | wired_in_source (retain) |
| data:physicsos_canvas_assistant.erased_accounts | data_table | physicsos_canvas_assistant.erased_accounts | data:physicsos_canvas_assistant.erased_accounts | wired_in_source (retain) |
| data:physicsos_courseware_v1.erased_accounts | data_table | physicsos_courseware_v1.erased_accounts | data:physicsos_courseware_v1.erased_accounts | wired_in_source (retain) |
| data:physicsos_experiment_run_v1.erased_accounts | data_table | physicsos_experiment_run_v1.erased_accounts | data:physicsos_experiment_run_v1.erased_accounts | wired_in_source (retain) |
| data:physicsos_personal_product_state_v1.erased_accounts | data_table | physicsos_personal_product_state_v1.erased_accounts | data:physicsos_personal_product_state_v1.erased_accounts | wired_in_source (retain) |
| data:physicsos_learning.erased_accounts | data_table | physicsos_learning.erased_accounts (branch-specific; deployment not evidenced) | data:physicsos_learning.erased_accounts | needs_verification (retain) |
| http:GET:/physicsos/learning/attempts | rest | GET /physicsos/learning/attempts | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:PUT:/physicsos/learning/attempts/:id | rest | PUT /physicsos/learning/attempts/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/scenes | rest | GET /physicsos/learning/scenes | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:PUT:/physicsos/learning/scenes/:id | rest | PUT /physicsos/learning/scenes/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:DELETE:/physicsos/learning/scenes/:id | rest | DELETE /physicsos/learning/scenes/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/canvases | rest | GET /physicsos/learning/canvases | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/canvases | rest | POST /physicsos/learning/canvases | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/canvases/changes | rest | GET /physicsos/learning/canvases/changes | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/canvases/policy | rest | GET /physicsos/learning/canvases/policy | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/canvases/gc | rest | POST /physicsos/learning/canvases/gc | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/canvases/:id | rest | GET /physicsos/learning/canvases/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:DELETE:/physicsos/learning/canvases/:id | rest | DELETE /physicsos/learning/canvases/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/canvases/:id/verifications | rest | GET /physicsos/learning/canvases/:id/verifications | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/canvases/:id/commit | rest | POST /physicsos/learning/canvases/:id/commit | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/canvases/:id/rename | rest | POST /physicsos/learning/canvases/:id/rename | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/canvases/:id/restore | rest | POST /physicsos/learning/canvases/:id/restore | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/canvases/:id/copy | rest | POST /physicsos/learning/canvases/:id/copy | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/canvases/:id/verify | rest | POST /physicsos/learning/canvases/:id/verify | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/canvases/:id/gc | rest | POST /physicsos/learning/canvases/:id/gc | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:PUT:/physicsos/learning/canvases/:id/objects/:digest | rest | PUT /physicsos/learning/canvases/:id/objects/:digest | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/canvases/:id/objects/:digest | rest | GET /physicsos/learning/canvases/:id/objects/:digest | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/canvases/:id/verifications/:verificationId | rest | GET /physicsos/learning/canvases/:id/verifications/:verificationId | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/canvases/:id/snapshots/:digest.csv | rest | GET /physicsos/learning/canvases/:id/snapshots/:digest.csv | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/whiteboards | rest | GET /physicsos/whiteboards | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/whiteboards | rest | POST /physicsos/whiteboards | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/whiteboards/:id | rest | GET /physicsos/whiteboards/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:PUT:/physicsos/whiteboards/:id | rest | PUT /physicsos/whiteboards/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/whiteboards/:id/images | rest | POST /physicsos/whiteboards/:id/images | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/whiteboards/:id/images/:digest | rest | GET /physicsos/whiteboards/:id/images/:digest | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/whiteboards/:id/generations | rest | POST /physicsos/whiteboards/:id/generations | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/whiteboards/:id/generations/:generationId | rest | GET /physicsos/whiteboards/:id/generations/:generationId | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/whiteboards/:id/generations/:generationId/cancel | rest | POST /physicsos/whiteboards/:id/generations/:generationId/cancel | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/usage | rest | GET /physicsos/usage | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/admin/usage | rest | GET /physicsos/admin/usage | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/usage/events | rest | POST /physicsos/usage/events | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/canvases/capabilities | rest | GET /physicsos/learning/canvases/capabilities | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/canvases/:id/assistant/jobs | rest | POST /physicsos/learning/canvases/:id/assistant/jobs | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/canvases/:id/assistant/jobs/:jobId | rest | GET /physicsos/learning/canvases/:id/assistant/jobs/:jobId | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/canvases/:id/assistant/jobs/:jobId/cancel | rest | POST /physicsos/learning/canvases/:id/assistant/jobs/:jobId/cancel | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/canvases/:id/archive | rest | POST /physicsos/learning/canvases/:id/archive | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/canvases/:id/unarchive | rest | POST /physicsos/learning/canvases/:id/unarchive | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/whiteboards/capabilities | rest | GET /physicsos/whiteboards/capabilities | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/whiteboards/:id/retained | rest | GET /physicsos/whiteboards/:id/retained | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:DELETE:/physicsos/whiteboards/:id | rest | DELETE /physicsos/whiteboards/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/whiteboards/:id/archive | rest | POST /physicsos/whiteboards/:id/archive | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/whiteboards/:id/unarchive | rest | POST /physicsos/whiteboards/:id/unarchive | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/whiteboards/:id/restore | rest | POST /physicsos/whiteboards/:id/restore | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/whiteboards/:id/copy | rest | POST /physicsos/whiteboards/:id/copy | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/capabilities | rest | GET /physicsos/learning/capabilities | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/activity/v1/capabilities | rest | GET /physicsos/activity/v1/capabilities | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/activity/v1/events | rest | POST /physicsos/activity/v1/events | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/admin/activity/v1/users | rest | GET /physicsos/admin/activity/v1/users | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/admin/activity/v1/schools | rest | GET /physicsos/admin/activity/v1/schools | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/experiment-runs/v1/capabilities | rest | GET /physicsos/experiment-runs/v1/capabilities | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/experiment-runs/v1/prepare | rest | POST /physicsos/experiment-runs/v1/prepare | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/experiment-runs/v1/record | rest | POST /physicsos/experiment-runs/v1/record | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/product-state/recent-scenes | rest | GET /physicsos/learning/product-state/recent-scenes | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/product-state/projects | rest | GET /physicsos/learning/product-state/projects | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/product-state/session-projects | rest | GET /physicsos/learning/product-state/session-projects | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/product-state/session-projects/:id | rest | GET /physicsos/learning/product-state/session-projects/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/product-state/session-projects/:id | rest | POST /physicsos/learning/product-state/session-projects/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/product-state/recent-scenes/:id | rest | GET /physicsos/learning/product-state/recent-scenes/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/product-state/recent-scenes/:id | rest | POST /physicsos/learning/product-state/recent-scenes/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/learning/product-state/projects/:id | rest | GET /physicsos/learning/product-state/projects/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/learning/product-state/projects/:id | rest | POST /physicsos/learning/product-state/projects/:id | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/courseware/embed/:ticket | rest | GET /physicsos/courseware/embed/:ticket | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/courseware/content/:ticket | rest | GET /physicsos/courseware/content/:ticket | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/courseware/capabilities | rest | GET /physicsos/courseware/capabilities | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/courseware | rest | GET /physicsos/courseware | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/courseware | rest | POST /physicsos/courseware | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/courseware/:deckId | rest | GET /physicsos/courseware/:deckId | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/courseware/:deckId/versions | rest | POST /physicsos/courseware/:deckId/versions | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/courseware/:deckId/activate | rest | POST /physicsos/courseware/:deckId/activate | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/courseware/:deckId/manage | rest | POST /physicsos/courseware/:deckId/manage | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/courseware/:deckId/tickets | rest | POST /physicsos/courseware/:deckId/tickets | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/courseware/:deckId/source/:versionId | rest | GET /physicsos/courseware/:deckId/source/:versionId | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/courseware/:deckId/lessons | rest | GET /physicsos/courseware/:deckId/lessons | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/courseware/:deckId/lessons | rest | POST /physicsos/courseware/:deckId/lessons | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/courseware/:deckId/lessons/:lessonId | rest | GET /physicsos/courseware/:deckId/lessons/:lessonId | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:POST:/physicsos/courseware/:deckId/lessons/:lessonId/blank-pages | rest | POST /physicsos/courseware/:deckId/lessons/:lessonId/blank-pages | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:GET:/physicsos/courseware/:deckId/lessons/:lessonId/pages/:slideId | rest | GET /physicsos/courseware/:deckId/lessons/:lessonId/pages/:slideId | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| http:PUT:/physicsos/courseware/:deckId/lessons/:lessonId/pages/:slideId | rest | PUT /physicsos/courseware/:deckId/lessons/:lessonId/pages/:slideId | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| page:deployed.courseware | page | deployed_snapshot_product_entry: courseware | data:physicsos_courseware_v1.catalog | wired_in_source (retain) |
| page:deployed.canvas-assistant | page | deployed_snapshot_product_entry: canvas-assistant | data:physicsos_canvas_assistant.accounts, data:physicsos_canvas.heads | wired_in_source (retain) |
| background:deployed.canvas-assistant | background_task | 画布助手任务/有限命令/预算与取消 | data:physicsos_canvas_assistant.accounts | wired_in_source (retain) |
| background:deployed.courseware | background_task | 课件导入转换/版本与课堂恢复 | data:physicsos_courseware_v1.catalog | wired_in_source (retain) |
| background:deployed.activity | background_task | 有效活跃采集/窗口聚合与排行榜 | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| background:deployed.experiment-runs | background_task | 实验预备凭证/实际运行活动记录 | data:physicsos_experiment_run_v1.runs | wired_in_source (retain) |
| background:deployed.personal-state | background_task | 账号最近实验/项目生命周期桥 | data:physicsos_personal_product_state_v1.recent_scenes, data:physicsos_personal_product_state_v1.projects, data:physicsos_personal_product_state_v1.session_projects | wired_in_source (retain) |
| page:canvas | page | slot_panel_or_hash: panel:physicsos-canvas; #/canvases[/:id] | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| page:whiteboard | page | slot_panel_or_hash: panel:physicsos-whiteboard; #/whiteboards[/:id] | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| page:courseware | page | slot_panel_or_hash: panel:physicsos-courseware; sidebar.nav 教学入口 | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| page:projects | page | slot_panel_or_hash: panel:physicsos-projects | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| page:record | page | slot_panel_or_hash: panel:physicsos-record | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| page:attempt-store | page | slot_panel_or_hash: 分支特有 learningRecord controller; UI read-side differs from record panel | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | needs_verification (retain) |
| page:canvas-assistant | page | slot_panel_or_hash: canvas assistant UI/API task entrance | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| page:wip-web.canvases | page | /canvases | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| page:wip-web.whiteboards | page | /whiteboards | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| page:wip-web.courseware | page | /courseware | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| page:wip-web.projects | page | /projects | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| page:wip-web.record | page | /record | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| background:whiteboard-generation | background_task | 画板模型生成/取消/保存 | data:physicsos_whiteboard.accounts | wired_in_source (retain) |
| background:usage-projector | background_task | 会话/子代理用量投影与补偿 | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts, data:physicsos_activity_v1.state | wired_in_source (retain) |
| local:learning-checkpoints | data_store | 大场景 checkpoint 文件 | local:learning-checkpoints | wired_in_source (retain) |
| local:canvas-blobs | data_store | 画布内容寻址对象与引用 | local:canvas-blobs | wired_in_source (retain) |

小计：**135**（data_table: 30，rest: 82，page: 14，background_task: 7，data_store: 2）

## P5 出卷题库（59）

| id | kind | 入口 | 数据表(前3个) | 状态 |
| --- | --- | --- | --- | --- |
| data:physicsos_paper.usage_receipts | data_table | physicsos_paper.usage_receipts | data:physicsos_paper.usage_receipts | wired_in_source (retain) |
| data:physicsos_paper.source_papers | data_table | physicsos_paper.source_papers | data:physicsos_paper.source_papers | wired_in_source (retain) |
| data:physicsos_paper.annotations | data_table | physicsos_paper.annotations | data:physicsos_paper.annotations | wired_in_source (retain) |
| data:physicsos_paper.blueprints | data_table | physicsos_paper.blueprints | data:physicsos_paper.blueprints | wired_in_source (retain) |
| data:physicsos_paper.jobs | data_table | physicsos_paper.jobs | data:physicsos_paper.jobs | wired_in_source (retain) |
| data:physicsos_paper.exports | data_table | physicsos_paper.exports | data:physicsos_paper.exports | wired_in_source (retain) |
| data:physicsos_paper.bank_items | data_table | physicsos_paper.bank_items | data:physicsos_paper.bank_items | wired_in_source (retain) |
| data:physicsos_paper.bank_usage | data_table | physicsos_paper.bank_usage | data:physicsos_paper.bank_usage | wired_in_source (retain) |
| data:physicsos_paper.erased_accounts | data_table | physicsos_paper.erased_accounts | data:physicsos_paper.erased_accounts | wired_in_source (retain) |
| data:physicsos_paper.pipeline_stages | data_table | physicsos_paper.pipeline_stages | data:physicsos_paper.pipeline_stages | wired_in_source (retain) |
| data:physicsos_paper.check_outcomes | data_table | physicsos_paper.check_outcomes | data:physicsos_paper.check_outcomes | wired_in_source (retain) |
| http:GET:/physicsos/paper/sources | rest | GET /physicsos/paper/sources | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/sources | rest | POST /physicsos/paper/sources | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:GET:/physicsos/paper/annotations | rest | GET /physicsos/paper/annotations | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/sources/:id/annotations | rest | POST /physicsos/paper/sources/:id/annotations | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/sources/:id/verify | rest | POST /physicsos/paper/sources/:id/verify | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/annotations/:id/review | rest | POST /physicsos/paper/annotations/:id/review | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:GET:/physicsos/paper/stats | rest | GET /physicsos/paper/stats | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/import/csv | rest | POST /physicsos/paper/import/csv | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:GET:/physicsos/paper/bank/items | rest | GET /physicsos/paper/bank/items | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/bank/items | rest | POST /physicsos/paper/bank/items | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/bank/ingest | rest | POST /physicsos/paper/bank/ingest | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/bank/ingest-image | rest | POST /physicsos/paper/bank/ingest-image | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:PUT:/physicsos/paper/bank/items/:id | rest | PUT /physicsos/paper/bank/items/:id | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/bank/items/review-batch | rest | POST /physicsos/paper/bank/items/review-batch | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/bank/items/triage | rest | POST /physicsos/paper/bank/items/triage | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/bank/items/:id/review | rest | POST /physicsos/paper/bank/items/:id/review | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:GET:/physicsos/paper/bank/items/:id/usage | rest | GET /physicsos/paper/bank/items/:id/usage | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:GET:/physicsos/paper/blueprints | rest | GET /physicsos/paper/blueprints | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/blueprints | rest | POST /physicsos/paper/blueprints | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/blueprints/:id/verify | rest | POST /physicsos/paper/blueprints/:id/verify | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:GET:/physicsos/paper/jobs | rest | GET /physicsos/paper/jobs | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/jobs | rest | POST /physicsos/paper/jobs | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/jobs/plan | rest | POST /physicsos/paper/jobs/plan | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:GET:/physicsos/paper/jobs/:id | rest | GET /physicsos/paper/jobs/:id | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:PUT:/physicsos/paper/jobs/:id/spec | rest | PUT /physicsos/paper/jobs/:id/spec | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:GET:/physicsos/paper/jobs/:id/bank-plan | rest | GET /physicsos/paper/jobs/:id/bank-plan | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/jobs/:id/draft | rest | POST /physicsos/paper/jobs/:id/draft | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/jobs/:id/check | rest | POST /physicsos/paper/jobs/:id/check | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/jobs/:id/retry | rest | POST /physicsos/paper/jobs/:id/retry | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/jobs/:id/restore | rest | POST /physicsos/paper/jobs/:id/restore | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/jobs/:id/questions/:questionNo/repair | rest | POST /physicsos/paper/jobs/:id/questions/:questionNo/repair | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/jobs/:id/questions/:questionNo/replace | rest | POST /physicsos/paper/jobs/:id/questions/:questionNo/replace | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/jobs/:id/questions/:questionNo/review | rest | POST /physicsos/paper/jobs/:id/questions/:questionNo/review | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:PUT:/physicsos/paper/jobs/:id/document | rest | PUT /physicsos/paper/jobs/:id/document | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/jobs/:id/approve | rest | POST /physicsos/paper/jobs/:id/approve | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:POST:/physicsos/paper/jobs/:id/export | rest | POST /physicsos/paper/jobs/:id/export | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:GET:/physicsos/paper/jobs/:id/files/:name | rest | GET /physicsos/paper/jobs/:id/files/:name | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| http:GET:/physicsos/paper/exports | rest | GET /physicsos/paper/exports | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| page:paper | page | slot_panel_or_hash: panel:physicsos-paper | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| page:library | page | slot_panel_or_hash: 旧 panel:physicsos-library；新快照不在 surface-store，后端题库入口保留 | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | needs_verification (retain) |
| page:wip-web.paper | page | /paper | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| page:wip-web.library | page | /library | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| page:paper.new | page | paper_tab: new | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| page:paper.jobs | page | paper_tab: jobs | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| page:paper.final | page | paper_tab: final | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| page:paper.bank | page | paper_tab: bank | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| page:paper.sources | page | paper_tab: sources | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| background:paper-pipeline | background_task | 出卷起草/检查/题图/修复/替题/重启恢复 | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |

小计：**59**（data_table: 11，rest: 38，page: 9，background_task: 1）

## P6 平台运营（95）

| id | kind | 入口 | 数据表(前3个) | 状态 |
| --- | --- | --- | --- | --- |
| data:physicsos_model_pool.channels | data_table | physicsos_model_pool.channels | data:physicsos_model_pool.channels | wired_in_source (retain) |
| data:physicsos_model_pool.keys | data_table | physicsos_model_pool.keys | data:physicsos_model_pool.keys | wired_in_source (retain) |
| data:physicsos_model_pool.audit | data_table | physicsos_model_pool.audit | data:physicsos_model_pool.audit | wired_in_source (retain) |
| data:physicsos_model_pool.settings | data_table | physicsos_model_pool.settings | data:physicsos_model_pool.settings | wired_in_source (retain) |
| data:physicsos_generation_channels.channels | data_table | physicsos_generation_channels.channels | data:physicsos_generation_channels.channels | wired_in_source (retain) |
| data:physicsos_generation_channels.keys | data_table | physicsos_generation_channels.keys | data:physicsos_generation_channels.keys | wired_in_source (retain) |
| data:physicsos_generation_channels.settings | data_table | physicsos_generation_channels.settings | data:physicsos_generation_channels.settings | wired_in_source (retain) |
| data:physicsos_generation_channels.audit | data_table | physicsos_generation_channels.audit | data:physicsos_generation_channels.audit | wired_in_source (retain) |
| data:physicsos_notice.feedback | data_table | physicsos_notice.feedback | data:physicsos_notice.feedback | wired_in_source (retain) |
| data:physicsos_notice.announcements | data_table | physicsos_notice.announcements | data:physicsos_notice.announcements | wired_in_source (retain) |
| data:physicsos_notice.platform_notice | data_table | physicsos_notice.platform_notice | data:physicsos_notice.platform_notice | wired_in_source (retain) |
| data:physicsos_notice.platform_notice_acks | data_table | physicsos_notice.platform_notice_acks | data:physicsos_notice.platform_notice_acks | wired_in_source (retain) |
| data:physicsos_notice.website_content | data_table | physicsos_notice.website_content | data:physicsos_notice.website_content | wired_in_source (retain) |
| data:physicsos_notice.website_feedback | data_table | physicsos_notice.website_feedback | data:physicsos_notice.website_feedback | wired_in_source (retain) |
| http:GET:/physicsos/model-pool/state | rest | GET /physicsos/model-pool/state | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:POST:/physicsos/model-pool/channels | rest | POST /physicsos/model-pool/channels | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:PATCH:/physicsos/model-pool/channels/:id | rest | PATCH /physicsos/model-pool/channels/:id | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:DELETE:/physicsos/model-pool/channels/:id | rest | DELETE /physicsos/model-pool/channels/:id | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:POST:/physicsos/model-pool/channels/:id/models | rest | POST /physicsos/model-pool/channels/:id/models | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:POST:/physicsos/model-pool/channels/:id/keys | rest | POST /physicsos/model-pool/channels/:id/keys | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:PATCH:/physicsos/model-pool/keys/:id | rest | PATCH /physicsos/model-pool/keys/:id | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:DELETE:/physicsos/model-pool/keys/:id | rest | DELETE /physicsos/model-pool/keys/:id | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:POST:/physicsos/model-pool/keys/:id/reset | rest | POST /physicsos/model-pool/keys/:id/reset | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:POST:/physicsos/model-pool/keys/:id/test | rest | POST /physicsos/model-pool/keys/:id/test | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:PATCH:/physicsos/model-pool/settings | rest | PATCH /physicsos/model-pool/settings | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:GET:/physicsos/notice/platform-notice | rest | GET /physicsos/notice/platform-notice | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:PUT:/physicsos/notice/platform-notice | rest | PUT /physicsos/notice/platform-notice | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:POST:/physicsos/notice/platform-notice/ack | rest | POST /physicsos/notice/platform-notice/ack | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:GET:/physicsos/notice/feedback | rest | GET /physicsos/notice/feedback | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:POST:/physicsos/notice/feedback | rest | POST /physicsos/notice/feedback | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:POST:/physicsos/notice/feedback/:id/reply | rest | POST /physicsos/notice/feedback/:id/reply | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:GET:/physicsos/notice/feedback/stats | rest | GET /physicsos/notice/feedback/stats | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:GET:/physicsos/notice/announcements | rest | GET /physicsos/notice/announcements | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:POST:/physicsos/notice/announcements | rest | POST /physicsos/notice/announcements | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:POST:/physicsos/notice/announcements/:id/retire | rest | POST /physicsos/notice/announcements/:id/retire | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:GET:/physicsos/notice/public/website | rest | GET /physicsos/notice/public/website | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:POST:/physicsos/notice/public/website-feedback | rest | POST /physicsos/notice/public/website-feedback | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:GET:/physicsos/notice/website | rest | GET /physicsos/notice/website | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:PUT:/physicsos/notice/website | rest | PUT /physicsos/notice/website | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:GET:/physicsos/notice/website-feedback | rest | GET /physicsos/notice/website-feedback | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:POST:/physicsos/notice/website-feedback/:id/reply | rest | POST /physicsos/notice/website-feedback/:id/reply | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:GET:/physicsos/notice/website-feedback/:id/images/:imageId | rest | GET /physicsos/notice/website-feedback/:id/images/:imageId | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| http:GET:/physicsos/ops/metrics | rest | GET /physicsos/ops/metrics |  | wired_in_source (retain) |
| http:GET:/healthz | rest | GET /healthz |  | wired_in_source (retain) |
| http:GET:/readyz | rest | GET /readyz |  | wired_in_source (retain) |
| http:GET:/physicsos/model-pool/generation/state | rest | GET /physicsos/model-pool/generation/state | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:POST:/physicsos/model-pool/generation/channels | rest | POST /physicsos/model-pool/generation/channels | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:PATCH:/physicsos/model-pool/generation/channels/:id | rest | PATCH /physicsos/model-pool/generation/channels/:id | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:DELETE:/physicsos/model-pool/generation/channels/:id | rest | DELETE /physicsos/model-pool/generation/channels/:id | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:POST:/physicsos/model-pool/generation/channels/:id/keys | rest | POST /physicsos/model-pool/generation/channels/:id/keys | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:POST:/physicsos/model-pool/generation/channels/:id/models | rest | POST /physicsos/model-pool/generation/channels/:id/models | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:PATCH:/physicsos/model-pool/generation/keys/:id | rest | PATCH /physicsos/model-pool/generation/keys/:id | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:DELETE:/physicsos/model-pool/generation/keys/:id | rest | DELETE /physicsos/model-pool/generation/keys/:id | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:POST:/physicsos/model-pool/generation/keys/:id/reset | rest | POST /physicsos/model-pool/generation/keys/:id/reset | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| http:PATCH:/physicsos/model-pool/generation/settings/:purpose | rest | PATCH /physicsos/model-pool/generation/settings/:purpose | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| page:deployed.school-ranking | page | deployed_snapshot_product_entry: school-ranking | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts | wired_in_source (retain) |
| page:deployed.user-activity | page | deployed_snapshot_product_entry: user-activity | data:physicsos_activity_v1.buckets | wired_in_source (retain) |
| page:deployed.visual-materials | page | deployed_snapshot_product_entry: visual-materials | sql:physicsos_visual_materials, sql:physicsos_visual_material_refs | wired_in_source (retain) |
| page:deployed.generation-channels | page | deployed_snapshot_product_entry: generation-channels | data:physicsos_generation_channels.channels, data:physicsos_generation_channels.keys, data:physicsos_generation_channels.settings | wired_in_source (retain) |
| page:platform-notice | page | slot_panel_or_hash: shell.overlay:physicsos-platform-notice | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| page:notice | page | slot_panel_or_hash: panel:physicsos-notice | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| page:admin | page | slot_panel_or_hash: panel:physicsos-admin | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:wip-web.notice | page | /notice | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| page:wip-web.admin | page | /admin | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product-api.projects | in_development (retain) |
| page:admin.overview | page | admin_tab: overview | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:admin.requests | page | admin_tab: requests | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:admin.schools | page | admin_tab: schools | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:admin.users | page | admin_tab: users | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:admin.moderation | page | admin_tab: moderation | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:admin.experimentReview | page | admin_tab: experimentReview | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:admin.feedback | page | admin_tab: feedback | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| page:admin.website | page | admin_tab: website | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| page:admin.modelPool | page | admin_tab: modelPool | data:physicsos_model_pool.channels, data:physicsos_model_pool.keys, data:physicsos_model_pool.audit | wired_in_source (retain) |
| page:admin.school-ranking | page | 学校有效活跃排行榜 | data:physicsos_activity_v1.buckets, data:physicsos_experiment_run_v1.runs | wired_in_source (retain) |
| page:admin.visual-materials | page | 账号/学校可复用素材目录及配额 | sql:physicsos_visual_materials, sql:physicsos_visual_material_refs | wired_in_source (retain) |
| page:admin.generation-channels | page | 独立可视化与图片生成通道设置 | data:physicsos_generation_channels.channels, data:physicsos_generation_channels.keys, data:physicsos_generation_channels.settings | wired_in_source (retain) |
| page:admin.users.activity | page | account_detail_subpanel: users/:schoolId/:username/activity | data:physicsos_activity_v1.buckets, data:physicsos_activity_v1.receipts | wired_in_source (retain) |
| page:admin.overview.summary | page | nested_admin_tab: summary | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:admin.overview.operations | page | nested_admin_tab: operations | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:admin.overview.audit | page | nested_admin_tab: audit | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:admin.users.accounts | page | nested_admin_tab: accounts | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:admin.users.resets | page | nested_admin_tab: resets | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:admin.users.devices | page | nested_admin_tab: devices | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:admin.review.experiments | page | admin_subworkflow: review.experiments | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | wired_in_source (retain) |
| page:admin.review.content | page | admin_subworkflow: review.content | data:physicsos_paper.usage_receipts, data:physicsos_paper.source_papers, data:physicsos_paper.annotations | wired_in_source (retain) |
| page:admin.feedback.inbox | page | admin_subworkflow: feedback.inbox | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| page:admin.feedback.notice | page | admin_subworkflow: feedback.notice | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| page:admin.website.feedback | page | admin_subworkflow: website.feedback | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| page:admin.website.testimonials | page | admin_subworkflow: website.testimonials | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| page:admin.website.contributors | page | admin_subworkflow: website.contributors | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| page:admin.additional.plugin | page | component: AdminPluginTab.tsx | data:physicsos_plugin_center.enablement | needs_verification (retain) |
| page:admin.additional.prompt | page | component: AdminPromptTab.tsx | data:physicsos_experiments.state, data:physicsos_developer_prompts.state, data:physicsos_question_code.artifacts | needs_verification (retain) |
| page:admin.additional.ops | page | component: AdminOpsTab.tsx | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:official-site | page | static_html: /physicsos/website/index.html; domain/root routing supplied separately | data:physicsos_notice.feedback, data:physicsos_notice.announcements, data:physicsos_notice.platform_notice | wired_in_source (retain) |
| background:model-usage-outbox | background_task | 试卷/审核模型 receipt 重试投递 | data:physicsos_paper.usage_receipts, data:physicsos_auth.usage_receipts, data:physicsos_usage.receipts | wired_in_source (retain) |

小计：**95**（data_table: 14，rest: 41，page: 39，background_task: 1）

## P7 身份（78）

| id | kind | 入口 | 数据表(前3个) | 状态 |
| --- | --- | --- | --- | --- |
| data:physicsos_auth.schools | data_table | physicsos_auth.schools | data:physicsos_auth.schools | wired_in_source (retain) |
| data:physicsos_auth.users | data_table | physicsos_auth.users | data:physicsos_auth.users | wired_in_source (retain) |
| data:physicsos_auth.invites | data_table | physicsos_auth.invites | data:physicsos_auth.invites | wired_in_source (retain) |
| data:physicsos_auth.api_tokens | data_table | physicsos_auth.api_tokens | data:physicsos_auth.api_tokens | wired_in_source (retain) |
| data:physicsos_auth.login_challenges | data_table | physicsos_auth.login_challenges | data:physicsos_auth.login_challenges | wired_in_source (retain) |
| data:physicsos_auth.totp_recovery_codes | data_table | physicsos_auth.totp_recovery_codes | data:physicsos_auth.totp_recovery_codes | wired_in_source (retain) |
| data:physicsos_auth.sessions | data_table | physicsos_auth.sessions | data:physicsos_auth.sessions | wired_in_source (retain) |
| data:physicsos_auth.reset_requests | data_table | physicsos_auth.reset_requests | data:physicsos_auth.reset_requests | wired_in_source (retain) |
| data:physicsos_auth.password_reset_tokens | data_table | physicsos_auth.password_reset_tokens | data:physicsos_auth.password_reset_tokens | wired_in_source (retain) |
| data:physicsos_auth.school_requests | data_table | physicsos_auth.school_requests | data:physicsos_auth.school_requests | wired_in_source (retain) |
| data:physicsos_auth.pending_registrations | data_table | physicsos_auth.pending_registrations | data:physicsos_auth.pending_registrations | wired_in_source (retain) |
| data:physicsos_auth.admin_audit | data_table | physicsos_auth.admin_audit | data:physicsos_auth.admin_audit | wired_in_source (retain) |
| data:physicsos_auth.school_merges | data_table | physicsos_auth.school_merges | data:physicsos_auth.school_merges | wired_in_source (retain) |
| data:physicsos_auth.learning_counts | data_table | physicsos_auth.learning_counts | data:physicsos_auth.learning_counts | wired_in_source (retain) |
| data:physicsos_auth.devices | data_table | physicsos_auth.devices | data:physicsos_auth.devices | wired_in_source (retain) |
| data:physicsos_auth.device_revocations | data_table | physicsos_auth.device_revocations | data:physicsos_auth.device_revocations | wired_in_source (retain) |
| data:physicsos_auth.api_resources | data_table | physicsos_auth.api_resources | data:physicsos_auth.api_resources | wired_in_source (retain) |
| data:physicsos_auth.moderation_cursors | data_table | physicsos_auth.moderation_cursors | data:physicsos_auth.moderation_cursors | wired_in_source (retain) |
| data:physicsos_auth.moderation_cases | data_table | physicsos_auth.moderation_cases | data:physicsos_auth.moderation_cases | wired_in_source (retain) |
| data:physicsos_auth.usage_receipts | data_table | physicsos_auth.usage_receipts | data:physicsos_auth.usage_receipts | wired_in_source (retain) |
| data:physicsos_auth.moderation_settings | data_table | physicsos_auth.moderation_settings | data:physicsos_auth.moderation_settings | wired_in_source (retain) |
| data:physicsos_auth.mobile_grants | data_table | physicsos_auth.mobile_grants | data:physicsos_auth.mobile_grants | wired_in_source (retain) |
| data:physicsos_auth.mobile_token_index | data_table | physicsos_auth.mobile_token_index | data:physicsos_auth.mobile_token_index | wired_in_source (retain) |
| data:physicsos_auth.account_deletions | data_table | physicsos_auth.account_deletions | data:physicsos_auth.account_deletions | wired_in_source (retain) |
| data:physicsos_auth.usage_erased_accounts | data_table | physicsos_auth.usage_erased_accounts | data:physicsos_auth.usage_erased_accounts | wired_in_source (retain) |
| http:POST:/physicsos/auth/register | rest | POST /physicsos/auth/register | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/login | rest | POST /physicsos/auth/login | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/login/2fa | rest | POST /physicsos/auth/login/2fa | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/logout | rest | POST /physicsos/auth/logout | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/auth/schools | rest | GET /physicsos/auth/schools | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/auth/me | rest | GET /physicsos/auth/me | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/me/avatar | rest | POST /physicsos/auth/me/avatar | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/2fa/setup | rest | POST /physicsos/auth/2fa/setup | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/2fa/enable | rest | POST /physicsos/auth/2fa/enable | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/2fa/verify | rest | POST /physicsos/auth/2fa/verify | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/2fa/disable | rest | POST /physicsos/auth/2fa/disable | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/auth/api-tokens | rest | GET /physicsos/auth/api-tokens | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/api-tokens | rest | POST /physicsos/auth/api-tokens | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/api-tokens/:id/revoke | rest | POST /physicsos/auth/api-tokens/:id/revoke | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/usage/learning | rest | POST /physicsos/auth/usage/learning | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/devices | rest | POST /physicsos/auth/devices | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/password/forgot | rest | POST /physicsos/auth/password/forgot | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/password/reset | rest | POST /physicsos/auth/password/reset | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/auth/school-requests | rest | POST /physicsos/auth/school-requests | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/admin/school-requests | rest | GET /physicsos/admin/school-requests | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/school-requests/:id/approve | rest | POST /physicsos/admin/school-requests/:id/approve | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/school-requests/:id/reject | rest | POST /physicsos/admin/school-requests/:id/reject | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/admin/schools | rest | GET /physicsos/admin/schools | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/schools | rest | POST /physicsos/admin/schools | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/schools/:id/status | rest | POST /physicsos/admin/schools/:id/status | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/admin/invites | rest | GET /physicsos/admin/invites | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/invites | rest | POST /physicsos/admin/invites | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/invites/:id/disable | rest | POST /physicsos/admin/invites/:id/disable | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/admin/users | rest | GET /physicsos/admin/users | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/users | rest | POST /physicsos/admin/users | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/users/:schoolIdUsername/status | rest | POST /physicsos/admin/users/:schoolIdUsername/status | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/users/:schoolIdUsername/reset-password | rest | POST /physicsos/admin/users/:schoolIdUsername/reset-password | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/users/:schoolIdUsername/revoke-sessions | rest | POST /physicsos/admin/users/:schoolIdUsername/revoke-sessions | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/admin/devices | rest | GET /physicsos/admin/devices | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/devices/:id/revoked | rest | POST /physicsos/admin/devices/:id/revoked | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/admin/password-resets | rest | GET /physicsos/admin/password-resets | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/password-resets/:id/issue | rest | POST /physicsos/admin/password-resets/:id/issue | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/password-resets/:id/cancel | rest | POST /physicsos/admin/password-resets/:id/cancel | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/admin/dashboard | rest | GET /physicsos/admin/dashboard | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/admin/audit | rest | GET /physicsos/admin/audit | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/audit/export | rest | POST /physicsos/admin/audit/export | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/admin/moderation/cases | rest | GET /physicsos/admin/moderation/cases | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/admin/moderation/cases/:id | rest | GET /physicsos/admin/moderation/cases/:id | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:GET:/physicsos/admin/moderation/settings | rest | GET /physicsos/admin/moderation/settings | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/moderation/settings | rest | POST /physicsos/admin/moderation/settings | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/moderation/scan | rest | POST /physicsos/admin/moderation/scan | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/moderation/cases/:id/decision | rest | POST /physicsos/admin/moderation/cases/:id/decision | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| http:POST:/physicsos/admin/moderation/cases/:id/retry | rest | POST /physicsos/admin/moderation/cases/:id/retry | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:deployed.avatar | page | deployed_snapshot_product_entry: avatar | data:physicsos_auth.users | wired_in_source (retain) |
| page:auth | page | slot_panel_or_hash: shell.overlay:physicsos-auth-gate | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| page:account-avatar | page | slot_panel_or_hash: account menu and profile avatar | data:physicsos_auth.schools, data:physicsos_auth.users, data:physicsos_auth.invites | wired_in_source (retain) |
| background:moderation-review | background_task | 会话扫描/模型内容审核/人工队列 | data:physicsos_auth.moderation_cases, data:physicsos_auth.moderation_cursors, data:physicsos_auth.moderation_settings | wired_in_source (retain) |
| background:account-erasure | background_task | 分支特有跨域账号删除/撤销/附件引用清理 | data:physicsos_auth.mobile_grants, data:physicsos_auth.mobile_token_index, data:physicsos_auth.account_deletions | needs_verification (retain) |

小计：**78**（data_table: 25，rest: 48，page: 3，background_task: 2）

## 保留在 TypeScript（不迁）（2）

| id | kind | 入口 | 数据表(前3个) | 状态 |
| --- | --- | --- | --- | --- |
| background:deployed.magnetic-validation | background_task | 磁场数值/运动一致性专用验收 profile | data:physicsos_question_code.jobs, data:physicsos_question_code.validation_history | wired_in_source (retain) |
| background:validation-worker | background_task | 隔离浏览器验收/帧规划/截图/裁决 | data:physicsos_question_code.jobs | wired_in_source (retain) |

小计：**2**（background_task: 2）

## 前端保留（不迁）（1）

| id | kind | 入口 | 数据表(前3个) | 状态 |
| --- | --- | --- | --- | --- |
| background:learning-sync | background_task | 学习/最近场景前端补同步 | data:physicsos_learning.attempts, data:physicsos_learning.saved_scenes | wired_in_source (retain) |

小计：**1**（background_task: 1）

## 裁撤（Harness 通用 Agent 平台能力，新架构不提供）（101）

| id | kind | 入口 | 数据表(前3个) | 状态 |
| --- | --- | --- | --- | --- |
| rpc:fileReferences.list | session_rpc | POST /api/fileReferences/list | session:event-log/projections | needs_verification (retain) |
| rpc:skills.list | session_rpc | POST /api/skills/list | session:event-log/projections | needs_verification (retain) |
| rpc:workspace.create | session_rpc | POST /api/workspace/create | session:event-log/projections, legacy:workspaces | wired_in_source (retain) |
| rpc:workspace.initializeDefault | session_rpc | POST /api/workspace/initializeDefault | session:event-log/projections, legacy:workspaces | wired_in_source (retain) |
| rpc:workspace.rename | session_rpc | POST /api/workspace/rename | session:event-log/projections, legacy:workspaces | wired_in_source (retain) |
| rpc:workspace.delete | session_rpc | POST /api/workspace/delete | session:event-log/projections, legacy:workspaces | wired_in_source (retain) |
| rpc:workspace.insertBefore | session_rpc | POST /api/workspace/insertBefore | session:event-log/projections, legacy:workspaces | wired_in_source (retain) |
| rpc:workspace.insertSessionBefore | session_rpc | POST /api/workspace/insertSessionBefore | session:event-log/projections, legacy:workspaces | wired_in_source (retain) |
| rpc:workspace.archiveSession | session_rpc | POST /api/workspace/archiveSession | session:event-log/projections, legacy:workspaces | wired_in_source (retain) |
| rpc:workspace.unarchiveSession | session_rpc | POST /api/workspace/unarchiveSession | session:event-log/projections, legacy:workspaces | wired_in_source (retain) |
| rpc:workspace.pinSession | session_rpc | POST /api/workspace/pinSession | session:event-log/projections, legacy:workspaces | wired_in_source (retain) |
| rpc:workspace.unpinSession | session_rpc | POST /api/workspace/unpinSession | session:event-log/projections, legacy:workspaces | wired_in_source (retain) |
| rpc:workspace.follow | session_rpc | STREAM /api/workspace/follow | session:event-log/projections, legacy:workspaces | wired_in_source (retain) |
| rpc:directoryPicker.pick | session_rpc | POST /api/directoryPicker/pick | session:event-log/projections | needs_verification (retain) |
| rpc:directoryPicker.list | session_rpc | POST /api/directoryPicker/list | session:event-log/projections | needs_verification (retain) |
| rpc:directoryPicker.createDirectory | session_rpc | POST /api/directoryPicker/createDirectory | session:event-log/projections | needs_verification (retain) |
| rpc:workspaceFiles.read | session_rpc | POST /api/workspaceFiles/read | session:event-log/projections | needs_verification (retain) |
| rpc:workspaceFiles.readBytes | session_rpc | POST /api/workspaceFiles/readBytes | session:event-log/projections | needs_verification (retain) |
| rpc:workspaceFiles.stat | session_rpc | POST /api/workspaceFiles/stat | session:event-log/projections | needs_verification (retain) |
| rpc:workspaceFiles.list | session_rpc | POST /api/workspaceFiles/list | session:event-log/projections | needs_verification (retain) |
| rpc:workspaceFiles.changes | session_rpc | STREAM /api/workspaceFiles/changes | session:event-log/projections | needs_verification (retain) |
| rpc:account.getState | session_rpc | POST /api/account/getState | session:event-log/projections | wired_in_source (retain) |
| rpc:account.getProfile | session_rpc | POST /api/account/getProfile | session:event-log/projections | wired_in_source (retain) |
| rpc:account.getBalance | session_rpc | POST /api/account/getBalance | session:event-log/projections | wired_in_source (retain) |
| rpc:account.getUnnotifiedBonuses | session_rpc | POST /api/account/getUnnotifiedBonuses | session:event-log/projections | wired_in_source (retain) |
| rpc:account.ackBonusNotified | session_rpc | POST /api/account/ackBonusNotified | session:event-log/projections | wired_in_source (retain) |
| rpc:account.startSignIn | session_rpc | POST /api/account/startSignIn | session:event-log/projections | wired_in_source (retain) |
| rpc:account.cancelSignIn | session_rpc | POST /api/account/cancelSignIn | session:event-log/projections | wired_in_source (retain) |
| rpc:account.hasRunningAccountTasks | session_rpc | POST /api/account/hasRunningAccountTasks | session:event-log/projections | wired_in_source (retain) |
| rpc:account.signOut | session_rpc | POST /api/account/signOut | session:event-log/projections | wired_in_source (retain) |
| rpc:account.watch | session_rpc | STREAM /api/account/watch | session:event-log/projections | wired_in_source (retain) |
| rpc:settings.describe | session_rpc | POST /api/settings/describe | session:event-log/projections | wired_in_source (retain) |
| rpc:settings.update | session_rpc | POST /api/settings/update | session:event-log/projections | wired_in_source (retain) |
| rpc:settings.replace | session_rpc | POST /api/settings/replace | session:event-log/projections | wired_in_source (retain) |
| rpc:settings.mutate | session_rpc | POST /api/settings/mutate | session:event-log/projections | wired_in_source (retain) |
| rpc:settings.openSettingsDocument | session_rpc | POST /api/settings/openSettingsDocument | session:event-log/projections | wired_in_source (retain) |
| rpc:credentials.describe | session_rpc | POST /api/credentials/describe | session:event-log/projections | wired_in_source (retain) |
| rpc:credentials.set | session_rpc | POST /api/credentials/set | session:event-log/projections | wired_in_source (retain) |
| rpc:credentials.unset | session_rpc | POST /api/credentials/unset | session:event-log/projections | wired_in_source (retain) |
| rpc:job.list | session_rpc | STREAM /api/job/list | session:event-log/projections | needs_verification (retain) |
| rpc:job.follow | session_rpc | STREAM /api/job/follow | session:event-log/projections | needs_verification (retain) |
| rpc:job.kill | session_rpc | POST /api/job/kill | session:event-log/projections | needs_verification (retain) |
| rpc:terminal.environment | session_rpc | POST /api/terminal/environment | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:terminal.shells | session_rpc | POST /api/terminal/shells | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:terminal.list | session_rpc | POST /api/terminal/list | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:terminal.create | session_rpc | POST /api/terminal/create | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:terminal.retain | session_rpc | STREAM /api/terminal/retain | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:terminal.follow | session_rpc | STREAM /api/terminal/follow | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:terminal.write | session_rpc | POST /api/terminal/write | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:terminal.resize | session_rpc | POST /api/terminal/resize | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:terminal.rename | session_rpc | POST /api/terminal/rename | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:terminal.close | session_rpc | POST /api/terminal/close | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:subagents.prompt | session_rpc | POST /api/subagents/prompt | session:event-log/projections | wired_in_source (retain) |
| rpc:subagents.interruptByParent | session_rpc | POST /api/subagents/interruptByParent | session:event-log/projections | wired_in_source (retain) |
| rpc:goals.get | session_rpc | POST /api/goals/get | session:event-log/projections | needs_verification (retain) |
| rpc:goals.edit | session_rpc | POST /api/goals/edit | session:event-log/projections | needs_verification (retain) |
| rpc:goals.pause | session_rpc | POST /api/goals/pause | session:event-log/projections | needs_verification (retain) |
| rpc:goals.resume | session_rpc | POST /api/goals/resume | session:event-log/projections | needs_verification (retain) |
| rpc:goals.complete | session_rpc | POST /api/goals/complete | session:event-log/projections | needs_verification (retain) |
| rpc:goals.clear | session_rpc | POST /api/goals/clear | session:event-log/projections | needs_verification (retain) |
| rpc:goals.create | session_rpc | POST /api/goals/create | session:event-log/projections | needs_verification (retain) |
| rpc:schedule.list | session_rpc | POST /api/schedule/list | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:schedule.catalog | session_rpc | POST /api/schedule/catalog | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:schedule.history | session_rpc | POST /api/schedule/history | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:schedule.delete | session_rpc | POST /api/schedule/delete | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:schedule.update | session_rpc | POST /api/schedule/update | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginManager.listVersionExemptions | session_rpc | POST /api/pluginManager/listVersionExemptions | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginManager.setVersionExemption | session_rpc | POST /api/pluginManager/setVersionExemption | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginManager.listPlugins | session_rpc | POST /api/pluginManager/listPlugins | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginManager.listBundles | session_rpc | POST /api/pluginManager/listBundles | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginManager.registries | session_rpc | POST /api/pluginManager/registries | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginManager.inspect | session_rpc | POST /api/pluginManager/inspect | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginManager.setPluginEnabled | session_rpc | POST /api/pluginManager/setPluginEnabled | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginManager.setBundleEnabled | session_rpc | POST /api/pluginManager/setBundleEnabled | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginManager.installBundle | session_rpc | POST /api/pluginManager/installBundle | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginManager.waitForInstall | session_rpc | POST /api/pluginManager/waitForInstall | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginManager.cancelInstall | session_rpc | POST /api/pluginManager/cancelInstall | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginManager.removeBundle | session_rpc | POST /api/pluginManager/removeBundle | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:pluginInventory.list | session_rpc | POST /api/pluginInventory/list | session:event-log/projections | needs_verification (retain) |
| rpc:pluginRegistryProbe.fastest | session_rpc | POST /api/pluginRegistryProbe/fastest | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:commands.list | session_rpc | POST /api/commands/list | session:event-log/projections | needs_verification (retain) |
| rpc:commands.execute | session_rpc | POST /api/commands/execute | session:event-log/projections | needs_verification (retain) |
| rpc:sessionFeedback.record | session_rpc | POST /api/sessionFeedback/record | session:event-log/projections | needs_verification (retain) |
| rpc:permissionPresets.catalog | session_rpc | POST /api/permissionPresets/catalog | session:event-log/projections | upstream_only (review_before_removal) |
| rpc:dynamicCordisRunner.undefineFromPanel | session_rpc | POST /api/dynamicCordisRunner/undefineFromPanel | session:event-log/projections | needs_verification (retain) |
| rpc:dynamicCordisRunner.runHostHalf | session_rpc | POST /api/dynamicCordisRunner/runHostHalf | session:event-log/projections | needs_verification (retain) |
| rpc:dynamicCordisRunner.getClientCode | session_rpc | POST /api/dynamicCordisRunner/getClientCode | session:event-log/projections | needs_verification (retain) |
| rpc:dynamicCordisRunner.resolveRequestRun | session_rpc | POST /api/dynamicCordisRunner/resolveRequestRun | session:event-log/projections | needs_verification (retain) |
| rpc:dynamicCordisRunner.settleUserRun | session_rpc | POST /api/dynamicCordisRunner/settleUserRun | session:event-log/projections | needs_verification (retain) |
| rpc:dynamicCordisRunner.stopFromPanel | session_rpc | POST /api/dynamicCordisRunner/stopFromPanel | session:event-log/projections | needs_verification (retain) |
| rpc:dynamicCordisRunner.syncInspectManifest | session_rpc | POST /api/dynamicCordisRunner/syncInspectManifest | session:event-log/projections | needs_verification (retain) |
| rpc:dynamicCordisRunner.resolveInspectQuery | session_rpc | POST /api/dynamicCordisRunner/resolveInspectQuery | session:event-log/projections | needs_verification (retain) |
| rpc:dynamicCordisRunner.inventory | session_rpc | POST /api/dynamicCordisRunner/inventory | session:event-log/projections | needs_verification (retain) |
| rpc:dynamicCordisRunner.reportRenderFailure | session_rpc | POST /api/dynamicCordisRunner/reportRenderFailure | session:event-log/projections | needs_verification (retain) |
| rpc:dynamicCordisRunner.reportClientGuardFailure | session_rpc | POST /api/dynamicCordisRunner/reportClientGuardFailure | session:event-log/projections | needs_verification (retain) |
| rpc:dynamicCordisRunner.invoke | session_rpc | POST /api/dynamicCordisRunner/invoke | session:event-log/projections | needs_verification (retain) |
| rpc:speech.catalog | session_rpc | POST /api/speech/catalog | session:event-log/projections | needs_verification (retain) |
| rpc:speech.configure | session_rpc | POST /api/speech/configure | session:event-log/projections | needs_verification (retain) |
| rpc:speech.prepare | session_rpc | POST /api/speech/prepare | session:event-log/projections | needs_verification (retain) |
| rpc:speech.cancelPreparation | session_rpc | POST /api/speech/cancelPreparation | session:event-log/projections | needs_verification (retain) |
| rpc:speech.transcribe | session_rpc | POST /api/speech/transcribe | session:event-log/projections | needs_verification (retain) |

小计：**101**（session_rpc: 101）

## 砍掉（数据保留不迁）（113）

| id | kind | 入口 | 数据表(前3个) | 状态 |
| --- | --- | --- | --- | --- |
| data:physicsos_class.classes | data_table | physicsos_class.classes | data:physicsos_class.classes | wired_in_source (retain) |
| data:physicsos_class.memberships | data_table | physicsos_class.memberships | data:physicsos_class.memberships | wired_in_source (retain) |
| data:physicsos_class.assignments | data_table | physicsos_class.assignments | data:physicsos_class.assignments | wired_in_source (retain) |
| data:physicsos_class.submissions | data_table | physicsos_class.submissions | data:physicsos_class.submissions | wired_in_source (retain) |
| data:physicsos_plugin_center.enablement | data_table | physicsos_plugin_center.enablement | data:physicsos_plugin_center.enablement | wired_in_source (retain) |
| data:physicsos_update.releases | data_table | physicsos_update.releases | data:physicsos_update.releases | wired_in_source (retain) |
| data:physicsos_update.channels | data_table | physicsos_update.channels | data:physicsos_update.channels | wired_in_source (retain) |
| data:physicsos_class.erased_accounts | data_table | physicsos_class.erased_accounts (branch-specific; deployment not evidenced) | data:physicsos_class.erased_accounts | needs_verification (retain) |
| http:GET:/physicsos/class/classes | rest | GET /physicsos/class/classes | data:physicsos_class.classes, data:physicsos_class.memberships, data:physicsos_class.assignments | needs_verification (retain) |
| http:POST:/physicsos/class/classes | rest | POST /physicsos/class/classes | data:physicsos_class.classes, data:physicsos_class.memberships, data:physicsos_class.assignments | needs_verification (retain) |
| http:POST:/physicsos/class/classes/:classId/members | rest | POST /physicsos/class/classes/:classId/members | data:physicsos_class.classes, data:physicsos_class.memberships, data:physicsos_class.assignments | needs_verification (retain) |
| http:GET:/physicsos/class/classes/:classId/members | rest | GET /physicsos/class/classes/:classId/members | data:physicsos_class.classes, data:physicsos_class.memberships, data:physicsos_class.assignments | needs_verification (retain) |
| http:DELETE:/physicsos/class/classes/:classId/members/:userId | rest | DELETE /physicsos/class/classes/:classId/members/:userId | data:physicsos_class.classes, data:physicsos_class.memberships, data:physicsos_class.assignments | needs_verification (retain) |
| http:POST:/physicsos/class/classes/:classId/assignments | rest | POST /physicsos/class/classes/:classId/assignments | data:physicsos_class.classes, data:physicsos_class.memberships, data:physicsos_class.assignments | needs_verification (retain) |
| http:GET:/physicsos/class/classes/:classId/assignments | rest | GET /physicsos/class/classes/:classId/assignments | data:physicsos_class.classes, data:physicsos_class.memberships, data:physicsos_class.assignments | needs_verification (retain) |
| http:PUT:/physicsos/class/classes/:classId/assignments/:assignmentId/submission | rest | PUT /physicsos/class/classes/:classId/assignments/:assignmentId/submission | data:physicsos_class.classes, data:physicsos_class.memberships, data:physicsos_class.assignments | needs_verification (retain) |
| http:GET:/physicsos/class/classes/:classId/assignments/:assignmentId/submission | rest | GET /physicsos/class/classes/:classId/assignments/:assignmentId/submission | data:physicsos_class.classes, data:physicsos_class.memberships, data:physicsos_class.assignments | needs_verification (retain) |
| http:GET:/physicsos/class/classes/:classId/assignments/:assignmentId/submissions | rest | GET /physicsos/class/classes/:classId/assignments/:assignmentId/submissions | data:physicsos_class.classes, data:physicsos_class.memberships, data:physicsos_class.assignments | needs_verification (retain) |
| http:POST:/physicsos/class/classes/:classId/assignments/:assignmentId/submissions/:submissionId/review | rest | POST /physicsos/class/classes/:classId/assignments/:assignmentId/submissions/:submissionId/review | data:physicsos_class.classes, data:physicsos_class.memberships, data:physicsos_class.assignments | needs_verification (retain) |
| http:GET:/physicsos/class/classes/:classId/dashboard | rest | GET /physicsos/class/classes/:classId/dashboard | data:physicsos_class.classes, data:physicsos_class.memberships, data:physicsos_class.assignments | needs_verification (retain) |
| http:PATCH:/physicsos/class/classes/:classId/assignments/:assignmentId/publication | rest | PATCH /physicsos/class/classes/:classId/assignments/:assignmentId/publication | data:physicsos_class.assignments | needs_verification (retain) |
| http:GET:/physicsos/plugins/state | rest | GET /physicsos/plugins/state | data:physicsos_plugin_center.enablement | wired_in_source (retain) |
| http:PATCH:/physicsos/plugins/entries/:id | rest | PATCH /physicsos/plugins/entries/:id | data:physicsos_plugin_center.enablement | wired_in_source (retain) |
| http:GET:/physicsos/update/latest.json | rest | GET /physicsos/update/latest.json | data:physicsos_update.releases, data:physicsos_update.channels | wired_in_source (retain) |
| http:GET:/physicsos/update/ | rest | GET /physicsos/update/ | data:physicsos_update.releases, data:physicsos_update.channels | wired_in_source (retain) |
| http:GET:/physicsos/update/channels | rest | GET /physicsos/update/channels | data:physicsos_update.releases, data:physicsos_update.channels | wired_in_source (retain) |
| http:GET:/physicsos/update/releases/:channel | rest | GET /physicsos/update/releases/:channel | data:physicsos_update.releases, data:physicsos_update.channels | wired_in_source (retain) |
| http:POST:/physicsos/update/releases/:channel | rest | POST /physicsos/update/releases/:channel | data:physicsos_update.releases, data:physicsos_update.channels | wired_in_source (retain) |
| http:POST:/physicsos/update/releases/:channel/:version/rollback | rest | POST /physicsos/update/releases/:channel/:version/rollback | data:physicsos_update.releases, data:physicsos_update.channels | wired_in_source (retain) |
| http:POST:/physicsos/update/releases/:channel/:version/yank | rest | POST /physicsos/update/releases/:channel/:version/yank | data:physicsos_update.releases, data:physicsos_update.channels | wired_in_source (retain) |
| android-api:auth/login | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/login | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:auth/register | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/register | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:auth/login/2fa | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/login/2fa | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:auth/refresh | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/refresh | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:auth/password | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/password | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:auth/account | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/account | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:auth/profile | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/profile | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:auth/devices/ | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/devices/ | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:auth/me | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/me | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:account/export | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/account/export | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:account/export?${url.encodedQuery.orEmpty()} | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/account/export?${url.encodedQuery.orEmpty()} | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:auth/logout | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/logout | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:auth/schools?q=${encoded(query)}&limit=20 | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/schools?q=${encoded(query)}&limit=20 | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:auth/password-reset/request | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/password-reset/request | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:auth/password-reset/submit | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/auth/password-reset/submit | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:classes/${encoded(classId)}/assignments/${encoded(assignmentId)}/submission | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/classes/${encoded(classId)}/assignments/${encoded(assignmentId)}/submission | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:classes/${encoded(classId)}/assignments | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/classes/${encoded(classId)}/assignments | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:learning/scenes$query | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/learning/scenes$query | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:learning/scenes/$id | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/learning/scenes/$id | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:learning/scenes/${checkedId(sceneId)} | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/learning/scenes/${checkedId(sceneId)} | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:learning/scenes/${checkedId(index.sceneId)} | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/learning/scenes/${checkedId(index.sceneId)} | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:learning/attempts | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/learning/attempts | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:notices/announcements | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/notices/announcements | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:notices/platform | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/notices/platform | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:notices/platform/ack | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/notices/platform/ack | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:library/questions | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/library/questions | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:library/sources | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/library/sources | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:library/annotations?source=${encoded(source.id)} | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/library/annotations?source=${encoded(source.id)} | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:learning/scenes/${encoded(scene.id)} | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/learning/scenes/${encoded(scene.id)} | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:learning/scenes | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/learning/scenes | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-api:learning/scenes/ | android_api | see_client_evidence; not inferred from path /physicsos/mobile/v1/learning/scenes/ | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:POST:auth/login | android_api | POST /physicsos/mobile/v1/auth/login | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:POST:auth/register | android_api | POST /physicsos/mobile/v1/auth/register | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:POST:auth/login/2fa | android_api | POST /physicsos/mobile/v1/auth/login/2fa | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:POST:auth/refresh | android_api | POST /physicsos/mobile/v1/auth/refresh | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:POST:auth/logout | android_api | POST /physicsos/mobile/v1/auth/logout | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:GET:auth/me | android_api | GET /physicsos/mobile/v1/auth/me | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:DELETE:auth/account | android_api | DELETE /physicsos/mobile/v1/auth/account | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:GET:account/export | android_api | GET /physicsos/mobile/v1/account/export | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:GET:auth/schools?q=:query&limit=20 | android_api | GET /physicsos/mobile/v1/auth/schools?q=:query&limit=20 | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:POST:auth/password-reset/request | android_api | POST /physicsos/mobile/v1/auth/password-reset/request | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:POST:auth/password-reset/submit | android_api | POST /physicsos/mobile/v1/auth/password-reset/submit | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:GET:classes | android_api | GET /physicsos/mobile/v1/classes | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:PUT:classes/:classId/assignments/:assignmentId/submission | android_api | PUT /physicsos/mobile/v1/classes/:classId/assignments/:assignmentId/submission | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:GET:learning/scenes | android_api | GET /physicsos/mobile/v1/learning/scenes | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:GET:learning/scenes/:sceneId | android_api | GET /physicsos/mobile/v1/learning/scenes/:sceneId | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:DELETE:learning/scenes/:sceneId | android_api | DELETE /physicsos/mobile/v1/learning/scenes/:sceneId | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| android-wire:POST:notices/platform/ack | android_api | POST /physicsos/mobile/v1/notices/platform/ack | android:Room, data:physicsos_auth.mobile_grants | needs_verification (retain) |
| page:android.home | android_page | route: home | android:Room | needs_verification (retain) |
| page:android.experiments | android_page | route: experiments | android:Room | needs_verification (retain) |
| page:android.experiment | android_page | route: experiment?templateId={templateId}&sceneId={sceneId} | android:Room | needs_verification (retain) |
| page:android.chat | android_page | route: chat?sessionId={sessionId}&draftId={draftId} | android:Room | needs_verification (retain) |
| page:android.records | android_page | route: records | android:Room | needs_verification (retain) |
| page:android.account | android_page | route: account | android:Room | needs_verification (retain) |
| page:android.auth | android_page | route: auth | android:Room | needs_verification (retain) |
| page:android.library | android_page | route: library | android:Room | needs_verification (retain) |
| page:android.classes | android_page | route: classes?classId={classId}&assignmentId={assignmentId} | android:Room | needs_verification (retain) |
| page:android.document | android_page | route: document/{documentId} | android:Room | needs_verification (retain) |
| page:android.policy | android_page | route: policy/{policy} | android:Room | needs_verification (retain) |
| desktop-command:sidecar_request | desktop_api | Tauri invoke sidecar_request | local:desktop-storage, local:sidecar-session | needs_verification (retain) |
| desktop-command:platform_data_dir | desktop_api | Tauri invoke platform_data_dir | local:desktop-storage, local:sidecar-session | needs_verification (retain) |
| desktop-command:storage_read | desktop_api | Tauri invoke storage_read | local:desktop-storage, local:sidecar-session | needs_verification (retain) |
| desktop-command:storage_write | desktop_api | Tauri invoke storage_write | local:desktop-storage, local:sidecar-session | needs_verification (retain) |
| desktop-command:device_identity | desktop_api | Tauri invoke device_identity | local:desktop-storage, local:sidecar-session | needs_verification (retain) |
| desktop-command:sidecar_start | desktop_api | Tauri invoke sidecar_start | local:desktop-storage, local:sidecar-session | needs_verification (retain) |
| desktop-command:sidecar_stop | desktop_api | Tauri invoke sidecar_stop | local:desktop-storage, local:sidecar-session | needs_verification (retain) |
| desktop-command:sidecar_status | desktop_api | Tauri invoke sidecar_status | local:desktop-storage, local:sidecar-session | needs_verification (retain) |
| desktop-command:update_check | desktop_api | Tauri invoke update_check | local:desktop-storage, local:sidecar-session | needs_verification (retain) |
| desktop-command:update_install | desktop_api | Tauri invoke update_install | local:desktop-storage, local:sidecar-session | needs_verification (retain) |
| desktop-command:web_host_status | desktop_api | Tauri invoke web_host_status | local:desktop-storage, local:sidecar-session | needs_verification (retain) |
| desktop-command:web_host_retry | desktop_api | Tauri invoke web_host_retry | local:desktop-storage, local:sidecar-session | needs_verification (retain) |
| desktop-sidecar:session/create | desktop_api | session/create | session:event-log/projections | needs_verification (retain) |
| desktop-sidecar:session/send | desktop_api | session/send | session:event-log/projections | needs_verification (retain) |
| desktop-sidecar:run/cancel | desktop_api | run/cancel | session:event-log/projections | needs_verification (retain) |
| desktop-sidecar:run/resume | desktop_api | run/resume | session:event-log/projections | needs_verification (retain) |
| background:android-outbox | background_task | 安卓 WorkManager 账号隔离离线队列 | android:Room.outbox | needs_verification (retain) |
| local:desktop-storage | data_store | 桌面数据目录/缓存 | local:desktop-storage | wired_in_source (retain) |
| local:sidecar-session | data_store | 桌面子进程会话与恢复 | local:sidecar-session | wired_in_source (retain) |
| android:Room | data_store | 安卓本地数据与账号命名空间 | android:Room | wired_in_source (retain) |
| android:Room.stored_items | data_table | Android Room stored_items | android:Room.stored_items | needs_verification (retain) |
| android:Room.page_cache | data_table | Android Room page_cache | android:Room.page_cache | needs_verification (retain) |
| android:Room.outbox | data_table | Android Room outbox | android:Room.outbox | needs_verification (retain) |
| android:Room.downloads | data_table | Android Room downloads | android:Room.downloads | needs_verification (retain) |

小计：**113**（data_table: 12，rest: 22，android_api: 48，android_page: 11，desktop_api: 16，background_task: 1，data_store: 3）

## 随 Node 试点删除（不迁）（67）

| id | kind | 入口 | 数据表(前3个) | 状态 |
| --- | --- | --- | --- | --- |
| data_store:product_agent.sqlite | data_store | 本地 WIP 独立产品 Agent SQLite 数据库 | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:product_agent.sqlite.agent_writer | in_development (retain) |
| data:product_agent.sqlite.agent_sessions | data_table | product_agent.sqlite · agent_sessions | data:product_agent.sqlite.agent_sessions | in_development (retain) |
| data:product_agent.sqlite.agent_events | data_table | product_agent.sqlite · agent_events | data:product_agent.sqlite.agent_events | in_development (retain) |
| data:product_agent.sqlite.agent_writer | data_table | product_agent.sqlite · agent_writer | data:product_agent.sqlite.agent_writer | in_development (retain) |
| http:wip-api:GET:/physicsos/agent/models | rest | GET /physicsos/agent/models | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/agent/attachments | rest | POST /physicsos/agent/attachments | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/agent/attachments/:id | rest | GET /physicsos/agent/attachments/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/agent/sessions | rest | GET /physicsos/agent/sessions | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/agent/sessions | rest | POST /physicsos/agent/sessions | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/agent/sessions/:id/messages | rest | POST /physicsos/agent/sessions/:id/messages | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/agent/sessions/:id/cancel | rest | POST /physicsos/agent/sessions/:id/cancel | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/agent/sessions/:id/history | rest | GET /physicsos/agent/sessions/:id/history | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/agent/sessions/:id/events | rest | GET /physicsos/agent/sessions/:id/events | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/agent/sessions/:id | rest | GET /physicsos/agent/sessions/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:PATCH:/physicsos/agent/sessions/:id/model | rest | PATCH /physicsos/agent/sessions/:id/model | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:PATCH:/physicsos/agent/sessions/:id | rest | PATCH /physicsos/agent/sessions/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:DELETE:/physicsos/agent/sessions/:id | rest | DELETE /physicsos/agent/sessions/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/projects | rest | GET /physicsos/projects | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/projects | rest | POST /physicsos/projects | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:PATCH:/physicsos/projects/:id | rest | PATCH /physicsos/projects/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:DELETE:/physicsos/projects/:id | rest | DELETE /physicsos/projects/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/mobile/v1/auth/login | rest | POST /physicsos/mobile/v1/auth/login | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/mobile/v1/auth/register | rest | POST /physicsos/mobile/v1/auth/register | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/mobile/v1/auth/login/2fa | rest | POST /physicsos/mobile/v1/auth/login/2fa | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/mobile/v1/auth/refresh | rest | POST /physicsos/mobile/v1/auth/refresh | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/mobile/v1/auth/logout | rest | POST /physicsos/mobile/v1/auth/logout | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/mobile/v1/auth/me | rest | GET /physicsos/mobile/v1/auth/me | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/mobile/v1/auth/devices | rest | GET /physicsos/mobile/v1/auth/devices | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:DELETE:/physicsos/mobile/v1/auth/devices/:id | rest | DELETE /physicsos/mobile/v1/auth/devices/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:PATCH:/physicsos/mobile/v1/auth/profile | rest | PATCH /physicsos/mobile/v1/auth/profile | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/mobile/v1/auth/password | rest | POST /physicsos/mobile/v1/auth/password | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:DELETE:/physicsos/mobile/v1/auth/account | rest | DELETE /physicsos/mobile/v1/auth/account | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/mobile/v1/password-reset/* | rest | POST /physicsos/mobile/v1/password-reset/* | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/mobile/v1/account/export | rest | GET /physicsos/mobile/v1/account/export | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/mobile/v1/learning/attempts | rest | GET /physicsos/mobile/v1/learning/attempts | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/mobile/v1/learning/scenes | rest | GET /physicsos/mobile/v1/learning/scenes | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/mobile/v1/learning/scenes/:id | rest | GET /physicsos/mobile/v1/learning/scenes/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:PUT:/physicsos/mobile/v1/learning/scenes/:id | rest | PUT /physicsos/mobile/v1/learning/scenes/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:DELETE:/physicsos/mobile/v1/learning/scenes/:id | rest | DELETE /physicsos/mobile/v1/learning/scenes/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:PATCH:/physicsos/mobile/v1/learning/scenes/:id | rest | PATCH /physicsos/mobile/v1/learning/scenes/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/mobile/v1/learning/canvases/metadata | rest | GET /physicsos/mobile/v1/learning/canvases/metadata | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/mobile/v1/learning/canvases/objects | rest | GET /physicsos/mobile/v1/learning/canvases/objects | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/mobile/v1/learning/canvases/objects/:id | rest | GET /physicsos/mobile/v1/learning/canvases/objects/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/mobile/v1/classes | rest | GET /physicsos/mobile/v1/classes | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/mobile/v1/classes/:classId/assignments | rest | GET /physicsos/mobile/v1/classes/:classId/assignments | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/mobile/v1/classes/:classId/assignments/:assignmentId/submission | rest | GET /physicsos/mobile/v1/classes/:classId/assignments/:assignmentId/submission | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/mobile/v1/classes/:classId/assignments/:assignmentId/submission | rest | POST /physicsos/mobile/v1/classes/:classId/assignments/:assignmentId/submission | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/learning/attempts | rest | GET /physicsos/learning/attempts | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/learning/attempts | rest | POST /physicsos/learning/attempts | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/learning/scenes | rest | GET /physicsos/learning/scenes | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/learning/scenes/:id | rest | GET /physicsos/learning/scenes/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:PUT:/physicsos/learning/scenes/:id | rest | PUT /physicsos/learning/scenes/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:DELETE:/physicsos/learning/scenes/:id | rest | DELETE /physicsos/learning/scenes/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/learning/product-state/recent-scenes | rest | GET /physicsos/learning/product-state/recent-scenes | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/learning/product-state/projects | rest | GET /physicsos/learning/product-state/projects | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/learning/product-state/projects/:id | rest | GET /physicsos/learning/product-state/projects/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:POST:/physicsos/learning/product-state/projects/:id/:action | rest | POST /physicsos/learning/product-state/projects/:id/:action | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/learning/product-state/sessions | rest | GET /physicsos/learning/product-state/sessions | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:GET:/physicsos/learning/product-state/sessions/:id | rest | GET /physicsos/learning/product-state/sessions/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| http:wip-api:PUT:/physicsos/learning/product-state/sessions/:id | rest | PUT /physicsos/learning/product-state/sessions/:id | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events, data:physicsos_auth.api_resources | in_development (retain) |
| data:product_resources.sqlite.resource_writer | data_table | product-resources.sqlite.resource_writer | data:product_resources.sqlite.resource_writer | in_development (retain) |
| data:product_resources.sqlite.product_attachments | data_table | product-resources.sqlite.product_attachments | data:product_resources.sqlite.product_attachments | in_development (retain) |
| data:product_resources.sqlite.product_attachment_sessions | data_table | product-resources.sqlite.product_attachment_sessions | data:product_resources.sqlite.product_attachment_sessions | in_development (retain) |
| background:wip-product-agent | background_task | 独立 Agent 执行循环/队列/上下文/取消/历史恢复 | data:product_agent.sqlite.agent_sessions, data:product_agent.sqlite.agent_events | in_development (retain) |
| background:wip-generation-executor | background_task | 自有 Agent 到现有任务/产物/验收权威桥 | data:physicsos_question_code.jobs, data:physicsos_question_code.artifacts, data:physicsos_question_code.generation_tasks | in_development (retain) |
| background:wip-session-projections | background_task | 自有会话到审核/用量只读投影及持久发布端口 | data:product_agent.sqlite.agent_events, data:physicsos_usage.sessions, data:physicsos_auth.moderation_cursors | in_development (retain) |
| background:wip-modules | background_task | 本站受控模块开关到独立 API 路由装配 | data:physicsos_plugin_center.enablement | in_development (retain) |

小计：**67**（data_store: 1，data_table: 6，rest: 56，background_task: 4）

## 待核实（0）

_无条目。_

## 各 Kind 总数核对表

| kind | JSON 总数 | 台账归类之和 | 一致 |
| --- | ---: | ---: | --- |
| rest | 339 | 339 | 是 |
| session_rpc | 133 | 133 | 是 |
| page | 82 | 82 | 是 |
| background_task | 25 | 25 | 是 |
| data_table | 111 | 111 | 是 |
| data_store | 15 | 15 | 是 |
| android_api | 48 | 48 | 是 |
| android_page | 11 | 11 | 是 |
| desktop_api | 16 | 16 | 是 |

