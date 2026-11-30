# 构建范围与 Harness 裁剪实施记录

日期：2026-11-20。目标：减少日常需求改动需要安装、编译和打包的范围。用户同时明确允许按二开产品删除未使用的上游源码与功能。本轮没有提交、推送或切换生产。

## 已完成

### 1. 排除产品外的大目录

[Docker 上下文](../../.dockerignore) 和 [增量源码投影](../../scripts/deploy/release-build.mjs) 排除宣传片、设计参考、本地 demo 和安卓应用目录；源文件本身保留，安卓继续遵守 Windows 开发约定。

本机目录总量：宣传片约 5.1 GB、设计参考约 144 MB、demo 约 129 MB。目录总量包含原有通用忽略规则可能已排除的内容，因此不是本轮测得的 Docker 实际传输节省量。现在这些目录整体不再进入构建上下文，Git 冻结归档也在解包前排除它们。

旧源码清单仍可验证和计算受控删除，避免新过滤规则让已有发布基线不可读。

### 2. 实际删除上游 Electron

通过 [产品裁剪清单](../../overlays/harness/prune.json) 删除上游 Electron 应用、desktop-host、专用编译项目、四个专属测试和废弃签名补丁，共 460 个上游跟踪文件。自有 Tauri 壳继续保留。

同时清理上游构建脚本、Host/Client 项目引用、bundle 选择、Makefile 命令，以及仍存活测试对 Electron 目录的借用。清理结果已写回现有上游补丁，未运行全仓 capture，没有把其它 vendor 游离文件收进补丁。

[overlay 工具](../../scripts/overlay/harness-overlay.mjs) 和源码投影使用同一裁剪实现。反复 apply 可复现删除，verify 检查已删内容未恢复，capture 不把整份已删源码再次塞进补丁。存在本地修改、未跟踪源文件或非构建输出的忽略文件时拒绝裁剪，避免误删本地配置与签名文件。

服务器 Docker 中使用 pnpm 11.7.0 重算 vendor 锁文件，移除废弃 Electron 签名 patch 后完成 frozen/offline 校验：

| 锁文件内容 | 之前 | 之后 |
| --- | ---: | ---: |
| workspace importer | 345 | 343 |
| packages 包版本条目 | 1714 | 1536 |

减少 178 个包版本条目，没有新增 packages 版本条目。peer snapshot 由 pnpm 正常重算，不能把这些数字理解成生产实例已安装包数量；新的依赖底座尚未构建。

### 3. 重建依赖图

[构建索引](../../scripts/deploy/release-build.mjs) 区分生产源码构建依赖与 resolver manifest 中的动态加载依赖。构建边来自源码与打包配置的 workspace 字面量导入，包含类型导入、重新导出和动态字面量导入，因此不会遗漏放在 devDependencies 中的真实领域代码输入，也不会把整套测试依赖或插件装配依赖无差别扩散成重打包范围。

实际源码的单点计划如下。表中是直接重打包范围；TypeScript 仍处理必要的项目引用，并复用其增量状态，不表示只检查一个源文件。

| 改动 | 重打包包数 | TypeScript 启动次数 | Vite | 重装依赖 |
| --- | ---: | ---: | --- | --- |
| 物理 UI | 1 | 1 | 否 | 否 |
| paper-host | 1 | 1 | 否 | 否 |
| physics-whiteboard | 2：UI、learning-host | 1 | 否 | 否 |
| physics-workbench | 2：UI、learning-host | 1 | 否 | 否 |

受影响 composite 项目先在一次 tsc 调用中编译，再对各包打包，减少重复启动与项目图加载。

### 4. 消除重复打包并提供日常入口

完整 [Docker 构建](../../Dockerfile) 在 Harness build:lib 已生成产品工具、Host、UI 及 optional bundles 后，只再构建 Vite，不重复运行根 build:web。

[局部重建脚本](../../scripts/dev/rebuild-package.sh) 保留旧 --client 参数，但只执行一次包 bundle，直接调用本地工具，不用 npx 回退下载。

新增 `pnpm build:plan`：只读取工作树规范源码，默认纳入未提交改动，也可用 --changed 查看单点影响。它不会同步 overlay、安装、构建或发布。规划器处理补丁输入、上游 pin、子模块未跟踪源文件，以及 overlay manifest 删除后的 vendor 旧副本；已提交 overlay/patch 的物化副本不会被重复当成新需求。

新增 `pnpm build:release` 作为既有 release build 的入口别名。正式增量候选仍要求提交版本、已发布基线和完整开发 builder；不会自动切换生产。流程已更新到 [快速构建手册](../FAST-DEPLOY.md) 和项目约定。

## 验证结果

全部正式检查在服务器 Docker 的独立临时目录执行：

- 构建图、源码归档、裁剪、overlay、工作树计划、单次局部重建和发布基线回归：40 项通过，1 项特殊 3 MiB tmpfs 用例在主套件跳过。
- 另行启动该特殊用例时，原开发容器对应镜像已不在镜像缓存，未得到额外运行结果。
- 修改过的 JavaScript 与测试 ESLint 通过；shell 语法检查通过。
- pnpm lockfile-only 的 frozen、offline 校验通过；没有执行依赖生命周期脚本。
- overlay verify 通过，核对 1384 个 overlay 文件与上游补丁；裁剪路径均不存在，自有桌面壳存在。
- 实际源码的 UI、Host、whiteboard、workbench 计划分别核对通过。

首次锁文件解析曾耗尽默认堆；调整隔离进程堆预算后，解析又指出遗留的 Electron signing patch 未使用。清理对应配置与补丁后重算成功。没有以失败解析结果覆盖现有锁文件，也没有新增包版本来绕过问题。

## 尚未验证的部分

没有执行新的完整依赖底座、冷镜像构建或生产切换，也没有可报告的整次构建加速倍数。验证期间服务器根盘只剩约 200 MB，现有生产应用仍 healthy，镜像 ID 保持原值；未清理其它候选、回滚镜像或共享构建缓存。

首次采用新的裁剪和锁文件需要重新准备开发底座，再测量冷/热构建及真实候选启动。日常 UI/Host 变更此后使用匹配底座上的增量路径。完整底座构建前须先提供足够磁盘空间，并保留生产回滚点。
