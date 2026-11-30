# 贡献指南

感谢你愿意参与 PhysicsOS。这是一个面向初高中物理教学的公益项目，欢迎外部开发者、教师与研究者一起维护。

参与本项目即表示你同意遵守 [行为准则](CODE_OF_CONDUCT.md)，并按 [Apache License 2.0](LICENSE) 的条款提交贡献。

## 实验贡献

三维实验开发者请先阅读[实验开发者文档](docs/EXPERIMENT-DEVELOPERS.md)。实验贡献使用[开发者套件](developer-kit)提供的独立模板，制作、预览并打包后通过实验页投稿，由维护者审核发布，不需要修改主仓库或提交 PR。以下 PR 流程适用于平台源码维护。

## 开始之前

- 先查已有 issue 和 PR，避免重复工作；较大的改动请先开 issue 对齐范围。
- 默认使用 Node.js `>=24.7.0`、仓库锁定的 pnpm `11.9.0`；Python 服务使用 `3.12` 和 `uv.lock`。查看大图可安装 Git LFS。首次安装、私有开发库与启动命令见[开发手册](docs/DEVELOPMENT.md)。
- 安卓在 Windows 使用 Android Studio、JDK 17 与 Gradle Wrapper 做本机开发；Mac 负责 Web/服务端源码，正式集成和验收在服务器 Docker 完成。见 [Android 开发说明](apps/android/README.md)与[跨平台开发规范](docs/CROSS-PLATFORM-DEVELOPMENT.md)。开发中交接需注明未完成及未验证部分。
- 不提交真实凭据、Cookie、私钥、生产数据或个人配置。安全问题按 [SECURITY.md](SECURITY.md) 私下报告。

## 源码位置

| 路径                                               | 角色                                   |
| -------------------------------------------------- | -------------------------------------- |
| `apps/web`                                         | 原生 React/Vite 入口。                 |
| `packages`                                         | 共享引擎、实验渲染、契约和产品组件。   |
| `services/api`、`services/pi-agent`                | Python API/Worker 与独立 Pi 教学编排。 |
| `tools/physics-compute`、`tools/validation-worker` | 可信计算与隔离浏览器验证。             |
| `apps/android`、`apps/mobile-lab`                  | Android 学生端和两端共用的实验包。     |

直接修改对应源码，不改 `lib/`、`dist/` 或 `node_modules/`。原生平台不依赖旧宿主或 overlay。涉及 HTTP/OpenAPI、教学数据或共享实验时，保持生产者、消费者和回归测试一致。

## 分支与提交规范

- 分支名使用 `codex/` 前缀，例如 `codex/wave-doppler-model`。
- 提交信息使用 [Conventional Commits](https://www.conventionalcommits.org/)：

```text
feat(engine-wave): add doppler frequency model
fix(api): reject cross-account workspace writes
docs: clarify deployment secret rotation
```

- 一个 PR 聚焦一件事。不要提交 `lib/`、`dist/`、`*.tsbuildinfo`、依赖缓存或本地临时文件。

## 验证与评审

Web/服务端改动先跑 `pnpm build:plan` 检查范围。依据范围执行[开发手册](docs/DEVELOPMENT.md)的 Web、领域包、API 或 PostgreSQL 回归，并按[增量构建](docs/FAST-DEPLOY.md)在服务器隔离环境核实相关产物。改用户流程需要实际浏览器或手机验收；物理计算、题目解析与核验器改动应给出具体数值断言，不能只断言“能跑”。未执行或失败的检查要注明命令和原因。未完成的能力如实标注，不用占位成功状态冒充实现。

1. Fork 仓库并从 `main` 切出 `codex/<short-topic>` 分支。
2. 检查工作范围并运行 `git diff --check`。
3. 按 [PR 模板](.github/PULL_REQUEST_TEMPLATE.md)填变更、测试证据和需要的截图。
4. 由维护者检查行为、权限、边界条件和测试，CI 通过后合并。代码合并不等于已部署。

## 许可证

本仓库自有代码与文档按 [Apache License 2.0](LICENSE) 授权；提交表示你有权贡献，并同意按同一许可证发布。第三方数据与组件保留各自许可证，新增内容时请在 PR 说明来源和许可证，详见 [NOTICE.md](NOTICE.md)。许可证变化需要维护者同意。
