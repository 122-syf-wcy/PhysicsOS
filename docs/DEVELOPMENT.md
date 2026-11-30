# PhysicsOS 开发手册

Web 与服务端在 Mac 编辑源码，正式集成、构建和验收在新服务器的隔离 Docker 环境中完成。Windows 原生构建、模拟器和真机调试见 [Android 开发说明](../apps/android/README.md)及[跨平台开发规范](CROSS-PLATFORM-DEVELOPMENT.md)。本页启动命令仅用于源码开发或隔离环境，不是生产部署步骤。

## 启动 Web

使用 Node.js `>=24.7.0` 和仓库锁定的 pnpm `11.9.0`。查看 LFS 跟踪的大图需要 Git LFS；原生 Web/API 不需要旧版 submodule 或 overlay。

```sh
git clone https://github.com/122-syf-wcy/PhysicsOS.git
cd PhysicsOS
pnpm install --frozen-lockfile
pnpm dev --host 127.0.0.1
```

Vite 默认入口是 `http://127.0.0.1:5173/`。它把应用 API 请求代理到 `http://127.0.0.1:8000`，静态资源仍由 Vite 提供。登录、会话和持久化需要已迁移的原生 API，单开前端不能验收这些行为。

## 启动原生 API

使用 Python `3.12`、`uv` 和**独立的非生产 PostgreSQL 17**。数据库管理员先在目标开发库启用 pgvector（`CREATE EXTENSION IF NOT EXISTS vector;`），应用连接使用专用非超级用户，并有权限在该库执行迁移。把 `postgresql+asyncpg://…` DSN 保存在仓库外的私有文件（`0600` 或更严格）；不要同时设置 `PHYSICSOS_BACKEND_DATABASE_URL`，也不要使用生产凭据、数据或账号。

```sh
cd services/api
uv sync --locked --python 3.12
export PHYSICSOS_BACKEND_DATABASE_URL_FILE="$HOME/.config/physicsos/dev-database-url"
export PHYSICSOS_BACKEND_BLOB_STORAGE_DIR="$HOME/.local/share/physicsos-dev/blobs"
uv run --locked alembic upgrade head
uv run --locked uvicorn physicsos_api.app:app --host 127.0.0.1 --port 8000 --reload
```

用 `curl --fail --show-error http://127.0.0.1:8000/readyz` 检查就绪。需要验收后台队列时，在另一个终端用同一开发配置，从 `services/api` 执行 `uv run --locked python -m physicsos_api.agent.worker`。登录与权限测试使用专用夹具或隔离账号；模型、Compute 和 Pi 的真路径需另配隔离依赖，见[服务说明](../services/README.md)。

## 按改动范围验证

在仓库根执行：

```sh
pnpm build:plan
pnpm typecheck:web
pnpm --filter @physicsos/web test
pnpm -C packages/engine-wave test
pnpm build:web
```

在 `services/api` 内可执行 `uv run --locked pytest -q tests/test_api.py`。需要真实数据库的回归用[验证 Compose](../services/api/compose.verify.yml)，它在独立网络中创建一次性 PostgreSQL/pgvector、执行 Alembic 并运行测试；不接生产或外部模型：

```sh
docker compose -f services/api/compose.verify.yml up --build --abort-on-container-exit --exit-code-from verify
```

真实 Compute 集成另有 [Compose 叠加配置](../services/api/compose.verify-physics.yml)。具体发布范围和候选门槛见[增量构建](FAST-DEPLOY.md)及[服务器发布流程](deployment-release.md)。开发协作规则见[贡献指南](../CONTRIBUTING.md)及[工程规范](02-ENGINEERING-STANDARDS.md)。旧版会话布局迁移、overlay 和桌面壳命令仅供[历史查阅](https://github.com/122-syf-wcy/PhysicsOS/blob/c56da984869d8a37cf7fdfcb2df392d4b0772fba/docs/DEVELOPMENT.md)，不适用于原生服务。
