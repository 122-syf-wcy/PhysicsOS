# 原生生产发布

正式系统 `https://physics.dongsiwei.com` 与官网 `https://physicsos.dongsiwei.com` 同在 `38.76.190.166`。`/opt/physicsos` 是运维及依赖服务检出；原生 Compose 项目 `physicsos-python` 的部署基线位于 `/opt/physicsos-candidate/src/deploy/production/compose.python.yml`。运维检出不代表正在运行的源码。旧机 `107.151.246.59` 仅作迁移恢复点，不能切回 DNS 代替数据回迁。

## 路由与开关

- 宿主 Nginx 提供 Vite 静态产物（见[站点配置](../deploy/production/nginx-p7-final.conf)），把 `/physicsos/v1/`、身份和教学等原生 API 路由代理到 `127.0.0.1:8000`。SSE 不缓冲；`/app` 和 `/app/` 跳转首页，旧 `/api/*` 返回 `410`。Compute、Pi 和 `/internal/*` 回调不对公网代理。
- [原生 Compose](../deploy/production/compose.python.yml)定义 `physics-compute`、`python-api` 与 `python-api-worker`；API 和 Worker 同版。[Pi overlay](../deploy/production/compose.pi.yml)独立叠加，`PHYSICSOS_PI_DIALOGUE_ENABLED`（v2）、`PHYSICSOS_PI_TUTOR_ENABLED`（v4）、`PHYSICSOS_PI_GOALS_ENABLED`（v5）等仓库默认均为 `false`，未命中 Pi 的请求走 Python 路径。生产已按入队条件启用 v2/v4、长期记忆和会话回溯，以及限定光滑斜面与水平一维粘连碰撞的 v5；不据此打开新版检索、全部原题核验或 Pi 派单。用当前私有配置和[发布记录](reports/pi-agent-rollout.md)复核，不用仓库默认值覆盖在用配置。
- [课堂演示作者](../deploy/production/compose.visualization.yml)需验证真实作者渠道与浏览器回执。Three.js Studio [独立 overlay](../deploy/production/compose.visual-studio.yml)再叠加于它；`PHYSICSOS_VISUAL_CODE_ENABLED` 保持 `false`，不启用 `visual-code-runtime` profile。正式启用前须有不同注册域的 `PHYSICSOS_VISUAL_CODE_HOST_SUFFIX`、通配 DNS/TLS，并验收实际 CSP、隔离沙箱、版本 ACL 与撤权、iOS Safari 和 Android Chrome 真机及降级。私网候选或模拟视口不能代替这些检查；见 [Studio 验收记录](reports/2026-12-01-visual-studio-acceptance.md)。

## 发布顺序

GitHub [Release Verification](../.github/workflows/release.yml) 只手动触发，核对已有版本标签的确切提交，并在 runner 本地构建 API 和 Compute 镜像。不发布镜像或 GitHub Release，也不部署；实际发布仍在服务器执行。

1. **核对基线并冻结。** 比较远端 `main`、服务器检出和实际运行的完整镜像 ID、Compose 叠加、Alembic 版本、Nginx 生效配置及 Web `source-closure.json`。先合并或保留已上线的功能和热修；不直接部署本地工作树。记录候选源码、镜像、静态资源摘要和回退配对，按[增量构建](FAST-DEPLOY.md)在服务器 Docker 构建。用实际 Compose 文件、启用的 overlay 和私有配置运行 `docker compose config --quiet`，不打印完整环境。
2. **验收同版候选。** 使用私有网络、独立 PostgreSQL/pgvector 和合成账号，测试待切换的确切 Web/API/Worker 组合。除类型检查和回归外，验证真实登录、跨账号拒绝、受影响功能读写与刷新、SSE 和后台队列；涉及模型、Compute 或 Pi 时对应验真实通道、用量与核验回执。静态候选还须验证原有资源和旧标签页，未改动的运行镜像保持不变。
3. **先演练恢复及迁移。** 将真实 PostgreSQL 备份和应用文件恢复到隔离环境，核对摘要、表数据与文件，验证 Alembic 从实际版本升级和迁移后**旧镜像也能就绪**。有迁移时核对生产 `search_path` 和既有版本表，不在空库结果上外推。记录私有恢复点、当前/候选镜像及 Nginx 配置，确认维护窗口与在途运行处置后才切换。
4. **持锁、停写、串行切换。** 使用与备份相同的操作锁，暂停入口，停止 API、聊天 Worker 及在用作者等写入端，制作新的成对数据库/应用文件备份并验证。需要时用候选镜像执行 `alembic upgrade head`，核对 `alembic current`。依赖先就绪，再串行启动 Compute、API、Worker；更新 Pi 时先确认其健康及协议兼容。只启用已验证镜像（`--no-build --pull never`），不要并发 `compose up` 或重复触发中断的操作。API 需通过容器健康和 `/readyz`；已验证切换曾用 `240s` 就绪预算，按候选冷启动实测预留时间。
5. **恢复入口并复验。** 验证 `nginx -t`，原子交换 Web 静态目录并保留旧哈希资源，核对实际镜像、两域和受保护路由（例如访客访问 `/physicsos/auth/me` 为 `401`）。用获准的专用账号跑必要的登录和功能冒烟，保留脱敏回执。仅 Web 变更可不重启后台，但仍须验证与在用 API 兼容并保留原静态包。

失败时保持停写，按[运维与恢复](13-DEPLOYMENT-OPERATIONS.md#备份与恢复)恢复兼容的 Web、配置和镜像，再验证 API 就绪与请求回放后开流量。关 Pi 开关只停止新入队；旧协议和签名配置须保留到在途完成或安全终止。**应用回退不回灌数据库**，也不自动重发上游结果未知的请求。

最近一次整合的镜像、迁移和线上复验见 [12 月 1 日原生平台整合发布](reports/pi-agent-rollout.md#2026-12-01原生平台整合发布)。`release.mjs publish`、旧 `validation-worker` 联动切换及 Harness 聚合类型检查仅保留在 [c56da984 历史发布手册](https://github.com/122-syf-wcy/PhysicsOS/blob/c56da984869d8a37cf7fdfcb2df392d4b0772fba/docs/deployment-release.md)，不是原生生产发布入口。
