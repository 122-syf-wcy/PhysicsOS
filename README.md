# PhysicsOS

[使用 PhysicsOS](https://physics.dongsiwei.com) · [项目官网](https://physicsos.dongsiwei.com) · [贡献指南](CONTRIBUTING.md)

PhysicsOS 是面向初高中物理教学的开源实验与学习平台。学生可以改参数、看轨迹和受力、保存实验与学习记录；教师可以结合题库、组卷、画布和课件组织讲解。它以个人学习和课堂演示为主，不替代学校的教务系统。

AI 助教负责理解题目、组织讲解和选择工具。数值仿真和可核验的物理结论由独立引擎计算，模型输出本身不是核验结果。普通演示继续使用声明式播放器。Three.js 作品支持独立源码、离线编译和私有交付，默认关闭；只有独立执行域名、浏览器隔离、访问权限和手机真机验收通过后才启用。

## 项目结构

| 目录 | 职责 |
| --- | --- |
| [`apps/web`](apps/web) | React、TypeScript 与 Vite 网页，包括助教、实验室、教学工具和管理后台 |
| [`services/api`](services/api) | FastAPI、后台 Worker、PostgreSQL/pgvector 与 Alembic；管理账号、会话、原题、作品、权限和发布 |
| [`services/pi-agent`](services/pi-agent) | 独立 Pi 教学编排服务，由 Python 按配置使用 |
| [`tools/physics-compute`](tools/physics-compute) | 独立 TypeScript 仿真服务，给出可信物理帧、读数和核验结果 |
| [`tools/validation-worker`](tools/validation-worker) | 独立的沙箱 Chromium 验证器与 Three.js 作品工具链 |
| [`packages`](packages) | 共享引擎、实验、产品契约、组件和教学代码 |
| [`apps/android`](apps/android) | Android 学生端；构建和真机调试在 Windows 完成 |

正式 Web/API 不依赖 DeepSeek Harness 或旧桌面壳。[跨平台开发约定](docs/CROSS-PLATFORM-DEVELOPMENT.md)说明 Mac、Windows 与服务器的职责及源码同步边界。

## 启动与验证

Web 源码开发使用 Node.js 24 与仓库锁定的 pnpm 11.9.0。首次安装依赖、启动 Vite：

```sh
pnpm install --frozen-lockfile
pnpm dev --host 127.0.0.1
```

默认 Web 入口是 `http://127.0.0.1:5173/`。Vite 将应用 API 请求代理到 `http://127.0.0.1:8000`；这条命令只启动前端，登录、聊天和持久化还要连接已迁移的原生 API。Docker 候选环境可见[后端说明](services/README.md)和[候选配置](deploy/candidate/compose.candidate.yml)，仅使用独立数据和必要的私有配置。不要把生产数据库、模型密钥或账号挂进开发容器。

常用的定向检查：

```sh
pnpm build:plan
pnpm typecheck:web
pnpm --filter @physicsos/web test
pnpm build:web
```

后端和数据库回归可用独立的 [Docker 验证配置](services/api/compose.verify.yml)：

```sh
docker compose -f services/api/compose.verify.yml up --build --abort-on-container-exit --exit-code-from verify
```

Compute、沙箱与手机端的验证分别执行，不把通过的单元测试当作发布凭据。实验包开发见[开发者套件](developer-kit)，Android 见[学生端开发说明](apps/android/README.md)。

## 部署配置

现网由 Nginx 提供 Vite 静态产物并将应用 API 转到 Docker 中的原生服务。API 和后台 Worker 使用同一冻结镜像；Compute、Pi、PostgreSQL、Redis 与验证器分别部署。按[生产发布手册](docs/deployment-release.md)核对 GitHub `main`、服务器检出和现有镜像，再做候选验证、备份恢复、串行切换和线上复验。日常构建范围与依赖复用见[增量构建](docs/FAST-DEPLOY.md)。

- [原生 Compose](deploy/production/compose.python.yml)声明 API、Worker、Compute、外部网络和文件挂载；[Pi 配置](deploy/production/compose.pi.yml)独立叠加。
- 数据库 URL、模型令牌、邮件配置和各服务令牌通过私有文件或容器挂载提供。密钥、Cookie、生产数据和构建缓存不进入 Git 仓库。
- [Three.js 隔离配置](deploy/production/compose.visual-studio.yml)适用于另行验收的代码作品服务；基础版本发布不会自动启用它。

架构细节见[助教架构](docs/04-AGENT-ARCHITECTURE.md)和[课堂可视化](docs/classroom-visualization.md)。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。项目按 [Apache License 2.0](LICENSE) 授权。
