# 项目工作约定

- 开发分工（用户于 2026-11-10 确认）：Windows 负责安卓 App，允许本机 Android Studio/JDK/SDK/Gradle Wrapper 构建、模拟器和真机调试；Mac 负责网页与服务端源码工作。共享实验/物理代码保持一份，通过 Git 交换，不同步 node_modules、SDK、缓存或密钥。具体约定见 [跨平台开发规范](docs/CROSS-PLATFORM-DEVELOPMENT.md) 和 [安卓开发说明](apps/android/README.md)。
- 网页/服务端的正式集成、构建、测试和部署使用新服务器 `38.76.190.166` 的 `/opt/physicsos` 与 Docker。`107.151.246.59` 通常只读，保留旧数据和镜像作为迁移恢复点，不再接收生产写入；`38.76.190.3` 已停用。Windows 本机安卓开发是明确例外；不要为后端部署另装 Mac 环境。
- 网页/服务端日常源码改动先用 `pnpm build:plan` 核对范围，复用服务器增量 builder；依赖、全局编译配置或裁剪规则变化才重建完整底座。Harness 按二开产品裁剪，`overlays/harness/prune.json` 是删除来源，不恢复已裁掉的上游应用；流程见 [快速构建与部署](docs/FAST-DEPLOY.md)。
- 发布前先核对远端 `main`、服务器检出版本及实际运行镜像，保留服务器已经上线的后续功能和修复。
- 正式系统为 `https://physics.dongsiwei.com`，官网为 `https://physicsos.dongsiwei.com`，均由 `38.76.190.166` 承载。`107.151.246.59` 是旧恢复点，不发布或接收生产写入。备份、候选镜像验证、切换和回滚在新机完成。
- 密钥通过既有文件或容器挂载使用，不把明文密钥、Cookie 或完整环境变量写入聊天、日志或版本库。
- 官网要求（2026-11-07）：正式实现必须在现有管理员后台加入「官网管理」页面，覆盖官网反馈及截图查看、展示反馈配置、贡献者头像和项目配置、排序与上下架，并接入后台权限和持久化数据。`demos/official-site/admin.html` 仅为本地设计预览；具体交付项见 `demos/official-site/README.md` 的「管理员后台交付要求」。
