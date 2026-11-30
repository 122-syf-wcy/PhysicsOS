# PhysicsOS · 回答之后，看依据

按 Linux.do 教程的方法制作的社区首发片方向小样：开发者工作台进入真实回答，再看同一问题的后续物理验证。用户已选择横屏、中文口播＋轻音乐、苏打声线，并确认三张关键帧方向。

## 查看

- 汇总页：`preview.html`，含 MP4 播放器、两条原始声线试听与风格帧。
- 首段小样：`out/v2/sample.mp4`，17.85 秒，1920×1080，60 fps，带苏打口播和轻音乐。
- 无配乐版：`out/v2/sample-nobgm.mp4`，保留相同旁白，画面码流与主版一致。
- 字幕：`out/v2/captions.srt`。
- 独立音轨：`out/v2/voice-stem.wav`、`music-stem.wav`。
- 封面与审片图：`out/v2/poster.jpg`、`contact.jpg`、`frames/`。
- 检查：`out/v2/verify.json`，完整解码、1080p60、1071 帧、音画时长、响度、真峰值、黑帧、解码品牌底色、两版画面码流一致性。

## 继续制作

本目录独立于旧片，不改变原 Remotion 合成注册或业务源码。本机 `node_modules` 链接到既有 Remotion 4.0.535 工程，未重新安装依赖。媒体文件和依赖不入 Git。跨机器重建还需恢复本机媒体与渲染浏览器，不能仅凭源码假定素材齐全。

在本目录运行：

```sh
npm run studio
npm run typecheck
node render.mjs out/v3
/Users/dongsiwei/lemo-opuscar/.venv/bin/python finalize.py out/v3
/Users/dongsiwei/lemo-opuscar/.venv/bin/python verify.py out/v3
```

渲染命令拒绝覆盖已有版本，使用新的输出目录。`timeline.json` 保存选定音轨与时间配置，`src/Sample.tsx` 由帧驱动画面，不使用 CSS 动画、时钟或随机状态。

素材预处理 `prepare-assets.py` 需要本机既有 Pillow、NumPy；`prepare-film.mjs` 将干声与真实截图复制到本片独立 public，并剪出授权配乐。准备工作不会重新调用生图或语音服务。

`audition.mjs` 为可选付费语音生成步骤，读取被 Git 忽略的现有本地密钥配置；运行默认新建输出，不覆盖试听。现有音频可直接复用，不需要再次生成。

来源、表述边界和制作约定见 `CREDITS.md`、`BRAND.md`、`TREATMENT.md`。本片的开发者工作台是 AI 生成的照片风格静帧；软件内容来自历史真实截图。校验计数是一次历史案例结果，没有声称新生成动画成功或全产品正确率。
