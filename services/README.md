# PhysicsOS 原生服务

| 目录                                                       | 职责                                                                                                                                                                                                                          |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`api`](api)                                               | FastAPI、SQLAlchemy/Alembic 与 PostgreSQL/pgvector。原生身份、权限、会话/SSE、教学功能和作品发布在 `api/src/physicsos_api`；迁移在 `api/migrations`。API 与 `python -m physicsos_api.agent.worker` 共用一个镜像和 `uv.lock`。 |
| [`pi-agent`](pi-agent)                                     | 内网 Node 教学编排服务，依赖由自己的 `package-lock.json` 固定。Python 决定入队路由、处理模型请求与计量、核验工具回执并发布，不把数据库或供应商凭据交给 Pi。                                                                   |
| [`../tools/physics-compute`](../tools/physics-compute)     | 独立 TypeScript 仿真服务，提供物理帧、读数和核验数据，不依赖模型作答。                                                                                                                                                        |
| [`../tools/validation-worker`](../tools/validation-worker) | 隔离 Chromium 验证器，以及可选的 Three.js 作品构建和播放工具链。                                                                                                                                                              |

开发用 Python `3.12`、`uv sync --locked` 和预装 pgvector 的私有非生产 PostgreSQL；按[开发手册](../docs/DEVELOPMENT.md#启动原生-api)执行 Alembic、启动 API 和 Worker。[独立数据库回归](api/compose.verify.yml)不需要线上数据或模型密钥；[Compute 回归 overlay](api/compose.verify-physics.yml)需要已验证的 Compute 镜像和独立测试令牌。

正式服务以[原生 Compose](../deploy/production/compose.python.yml)为基础，按已验收的路由叠加 [Pi 配置](../deploy/production/compose.pi.yml)。独立作者及 Studio 不随基础发布自动启用，见[发布流程](../docs/deployment-release.md)。[`deploy/candidate`](../deploy/candidate)包含迁移期候选和备份对照配置；它不是通用本地启动脚本，不把生产卷或凭据挂入日常开发环境。旧数据边界见[原生迁移记录](../docs/superpowers/plans/2026-11-24-python-platform-rewrite.md)；已退役的 ETL 入口不是常规开发或发布步骤。
