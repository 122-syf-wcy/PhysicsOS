# 《别背了，做一遍》· PhysicsOS 第三版宣传片

接续 Cursor 会话 `839a2708-8313-4d46-a5ba-adde8739e835` 的既定创意，保留书桌／课堂／回家画板和「苏打」旁白，只完成新版编排、声音与合成。

**当前已验收交付：** [final-20261113-r4](out/v3/final-20261113-r4)。此前 r2／r3 是保留的校准批次，无旁白响度检查未通过，不作为最终交付。

- **58.8 秒，1920×1080，30 fps，1764 帧，100 BPM。**
- 使用本地 Lemo-Opuscar 的 HTML/JS 逐帧管线，不是 Remotion 工程。
- 12 句旁白、22 段字幕；主版与无旁白版使用同一份画面。无旁白版保留配乐、音效和画内字幕，不是静音版。
- 场景是已有的 AI 生成照片风格画板；屏幕内是产品自己的组件、物理引擎和三维渲染器。不是线上用户会话录屏。
- 成片按批次保存在 [out/v3](out/v3)，旧版 labs、chalk 和其他会话的 Remotion 影片均不覆盖。

## 离线重建

需要既有的 `~/lemo-opuscar`、其 Python/Node/Playwright 依赖、FFmpeg 7+、字体及乐器采样。不会自动下载、重新生图、TTS、ASR 或重新编译网页应用。

```sh
sh promo-video/physicsos-launch/build.sh all
```

默认建立新的时间戳批次。分阶段操作时，三个阶段必须使用同一个绝对 `FILM_OUT`：

```sh
export FILM_OUT="/absolute/path/to/a/new/batch"
sh promo-video/physicsos-launch/build.sh prepare
sh promo-video/physicsos-launch/build.sh render
sh promo-video/physicsos-launch/build.sh finalize
```

- `prepare`：共享时间表 → 画面事件 → 混音 → SRT → 输入快照。
- `render`：默认两个 worker，生成一份无声高清画面。
- `finalize`：合成两种音轨版本、提取封面，完整解码并测量最终 AAC 响度、真峰值、帧数和时长。若通用 mux 的峰值保护让无旁白版略低于响度下限，[master.py](tools/master.py) 仅在实测峰值余量允许时校准音频，复测合格才替换当前批次文件；画面码流不变。
- 已有最终 MP4 时拒绝覆盖。检查失败返回非零状态，不将失败批次当作交付版。

## 时间与画面

[tools/schedule.py](tools/schedule.py) 读取 [lines.json](lines.json)、实际 WAV 长度、逐词时间及原句间停顿，生成 [vo/schedule.json](vo/schedule.json)。所有画面、声音与字幕以它为唯一时间依据；不是旧版 51.5 秒／120 BPM 的编排。

`gaps.json` 是上一句末词至下一句首词的间隔，不应再叠加 WAV 自带的首尾静音。段落间只加入明确的阅读停留，旁白不变速。

[film.js](js/film.js) 复用 [plate.js](js/plate.js) 的透视映射和前景遮挡。凸透镜示例设焦距 10 cm、物高 3 cm；物距从 30 cm 移至 15 cm，再进入 6 cm，光屏先保持 15 cm、随后移到 30 cm，虚像阶段仍留在正侧。物高使放大的实像能完整落在现有光屏内。

[renderer.js](lab/src/renderer.js) 中的 `[film]` 固定取景窗口，仅用于这份宣传片副本：避免像趋向无穷远时自动缩小整个光具座，并保持装置外观尺寸一致。物理结果、像的位置和光线坐标不改；没有修改线上或共享实验源码。

## 检查

```sh
node promo-video/physicsos-launch/tools/qa.mjs /absolute/path/to/picture-check
FILM_OUT=/absolute/path/to/finished/batch \
  ~/lemo-opuscar/.venv/bin/python promo-video/physicsos-launch/tools/verify.py
```

- 画面检查：缩小实像、先移烛后追屏、放大实像、光屏无法承接虚像、焦点穿越、22 段字幕边界、各切点、正序／逆序／新页面 seek。
- 任意 seek 必须具有相同物理状态。像素比较仅容忍极少数 SVG／GPU 抗锯齿量化差异，并在报告中保留具体差值；不接受文字、布局或几何差异。
- 媒体检查：两版 1080p30、1764 帧、H.264 yuv420p＋AAC 48 kHz，完整解码无错误、无非预期黑帧、音画时长差不超过一帧、约 −14 LUFS（±1 LU）、真峰值不高于 −1 dBTP。
- 封面在最后一句标题完整出现且字幕退场后取帧，不沿用旧版 7.40 秒海报。

声音署名与素材说明见 [CREDITS](CREDITS)。发布时保留其中钢琴采样的 CC BY 3.0 署名。
