import { Config } from '@remotion/cli/config'

Config.setVideoImageFormat('jpeg')
Config.setJpegQuality(92)
Config.setCodec('h264')
Config.setCrf(18)
Config.setOverwriteOutput(true)
// v5 的画板用 WebGL 做深度视差：macOS 上让 headless Chromium 走 ANGLE（否则没有 WebGL2）
Config.setChromiumOpenGlRenderer('angle')
// remotion.media 的 Chrome 下载在本机网络不可达，复用 Playwright 已装的 headless shell
Config.setBrowserExecutable(process.env.REMOTION_BROWSER ?? '/Users/dongsiwei/Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-arm64/chrome-headless-shell')
