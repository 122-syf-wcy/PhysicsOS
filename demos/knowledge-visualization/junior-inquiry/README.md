# 看得见的证据 · PhysicsOS 互动课件

面向八至九年级，四课各 9 页、建议每课 35 分钟。课堂顺序是先预测、操控模型、读取证据、纠错，再用迁移题和出口卡检验理解。

[下载离线课件包](physicsos-3d-lessons.zip)，解压后打开 `release/index.html`。也可先看 [四个 3D 实验截图](screens/3d-lab-overview.png)。
[选课目录](release/index.html) · [教师讲稿](release/teacher-guide.html) · [产物与素材清单](release/lesson-manifest.json) · [本地浏览器验收记录](verification.json)

| 课件 | 3D 实验 |
| --- | --- |
| [晶体熔化](release/crystal-melting.html) | 播放、暂停或取样。在 0 °C 平台期观察冰量、水量、吸热量和温度计。 |
| [凸透镜成像](release/convex-lens.html) | 改变物距、拖动光屏，区分会聚、平行出射与虚像；同一光路模型同时驱动立体与二维视图。 |
| [浮力](release/buoyancy.html) | 拖动铝块或按深度取样，对比浸没后不变的排水体积、浮力和测力计示数。 |
| [串并联电路](release/series-parallel.html) | 切换两种接法、点选三个测点，观察常规电流在并联节点处分流与汇合。 |

每份课件可以在现代浏览器中独立打开，无需服务、登录或联网。PPT 舞台为 1280 × 720，窄屏切换为单列。方向键翻页，`Home` / `End` 跳首末页，`O` 打开目录，`N` 打开讲者提示，`F` 全屏，`M` 开关动画；调节滑块时方向键保留给滑块。实验页可切换透视、正视和俯视，凸透镜和浮力页可开启「拖动装置」或使用等效的按键、滑块。关闭动画或启用系统减少动态设置时，仍可逐点验证模型。

没有 WebGL2 或遇到上下文丢失时，自动使用二维示意，读数和实验控件继续工作；禁用 JavaScript 时，九页、参考读数表和每页讲者提示可顺序阅读。实验数字是理想模型计算，不是课堂实测。熔化时间按 80 倍速演示，电路亮点只示意常规电流方向。

**托管版。** 四份课件已导入 [PhysicsOS 正式课件库](https://physics.dongsiwei.com/#/courseware)，卡片展示相应的首屏封面。仅导入账号可见，未发布到学校。托管版按比例缩放固定舞台，在系统播放器中翻页和互动；[审批清单](hosted/approved-courseware.json)记录对应 HTML、1280 × 720 PNG、分页 ID 和脚本摘要。

打开课件后点击右上角的「全屏演示」。演示按 16:9 缩放，不裁切画面，可继续操作实验。用底部箭头翻页，点右下角「×」退出并保留当前页；浏览器不允许原生全屏时，演示仍会铺满窗口。

## 素材与来源

- Logo 使用 [PhysicsOS 官方 PNG](../../../apps/web/public/physicsos/brand/physicsos-mark-128.png) 原字节。四个角色姿势来自 [小物理老师产品资源](../../../apps/web/public/physicsos/mascot/guizhou/v1)。角色服饰是贵州苗绣与苗族银饰锻制技艺的当代设计表达，角色不是实测证据、特定传承人或联名授权。[文化来源与权利边界](../../../design-refs/guizhou-ip-2026-11-14/CULTURE-AND-USAGE.md)见教师讲稿。
- 数据参考 PhysicsOS 热学、光学、流体和电路引擎回归用例，各课出口卡附可在系统实验库查找的实验名。并联电路用与串联相同的 6 V、10 Ω、20 Ω 条件，不使用并联实验的默认第二电阻参数。
- Three.js 0.180.0（MIT）、Noto Sans SC / Noto Serif SC 字体子集（OFL）的许可随 HTML 内嵌；原图、子集和发布文件的 SHA‑256 分别见清单。

## 构建与验收

从仓库根目录运行（使用已有的 Web Three.js、根目录 esbuild 和 Playwright；不安装运行时依赖）：

```sh
node demos/knowledge-visualization/junior-inquiry/build.mjs
node --test demos/knowledge-visualization/junior-inquiry/model.test.mjs
node demos/knowledge-visualization/junior-inquiry/verify-course.mjs
```

托管构建使用本地 Playwright Chromium 重新截取首屏，仅写入 `hosted/`，不改 `release/` 或离线 ZIP：

```sh
node demos/knowledge-visualization/junior-inquiry/build.mjs --hosted
node demos/knowledge-visualization/junior-inquiry/verify-hosted.mjs
```

调整中文内容后，用 `prepare-fonts.py` 从现有预览的固定版本 Noto 字体缓存重新生成 WOFF2；已生成的子集和许可证随源码保留。不要手改发布 HTML。浏览器验收的截图保存在 [screens](screens)，与逐个 HTML 的摘要一起记录。
