# 原生产品增量构建

日常源码改动先检查范围。正式构建与候选验证在 `38.76.190.166` 的服务器 Docker 中执行，复用已有构建器和依赖缓存；不为部署另装 Mac 后端环境。切换门槛见[服务器发布流程](deployment-release.md)。

```sh
pnpm build:plan
pnpm build:plan --changed apps/web/src/main.tsx
pnpm build:plan --base origin/main
```

默认以 `HEAD` 为基准并包含未提交改动。`--changed` 单独检查仓库相对路径；`--base` 改变 Git 比较基准。计划只读，不安装、不构建、不发布。看 `affectedUnits` 和 `dependencyRefreshUnits`，再确认服务配置及测试范围；计划输出不是发布许可，也不能替代对实际线上版本的比较。

| 命中的产物                    | 构建与验证边界                                                                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web`                         | 在冻结源码的根工作区用 pnpm `11.9.0` 和锁定依赖运行 `pnpm typecheck:web`、`pnpm --filter @physicsos/web test`、`pnpm build:web`。静态产物在 `apps/web/dist`。                         |
| `python-api`                  | 用 [`services/api/Dockerfile`](../services/api/Dockerfile) 的 `runtime` 阶段构建一个镜像，API 与 Worker 同版。检查 Alembic 和 PostgreSQL 回归。                                       |
| `physics-compute`、`pi-agent` | 用各自的 [Compute Dockerfile](../tools/physics-compute/Dockerfile) 与 [Pi Dockerfile](../services/pi-agent/Dockerfile)。验证 Python-to-Compute 或 Pi 私有回调，不替换无关的在用镜像。 |
| `validation-worker`           | 用[验证器 Dockerfile](../scripts/deploy/validation-worker.Dockerfile)构建并验证沙箱。它也消费共享渲染源码；普通 Web 构建不等于验收作品执行。                                          |

依赖、锁文件或全局编译配置变更时刷新对应构建底座；不要复用其他 checkout 的 `node_modules`。只改业务源码时保留 BuildKit 层、pnpm store 和 uv 下载缓存。同一份冻结源码用于构建、测试和验收。Web 正式构建设置 `PHYSICSOS_BUILD_REVISION` 及 `PHYSICSOS_BUILD_SOURCE_DIGEST`，并留存产物的 `source-closure.json` 和文件摘要。镜像记完整 ID，不用候选 tag 覆盖现网版本来验证。

只改 Web 且验证与**实际在用** API 兼容，可以仅交换静态目录，保留旧哈希资源及可回退的一整份旧入口，不重启后台或迁移数据库。服务变更走完整的候选、备份与串行切换。判断构建成败要看原命令退出码，不以日志管道的成功代替。不要清理在用、上一成功版或恢复点依赖的镜像和缓存。

旧服务器 `107.151.246.59` 只保留为迁移恢复点。2026-10-31 的 Harness 构建耗时、旧模型配置与回滚点见[历史版本](https://github.com/122-syf-wcy/PhysicsOS/blob/c56da984869d8a37cf7fdfcb2df392d4b0772fba/docs/FAST-DEPLOY.md)，其中命令不适用于现网。
