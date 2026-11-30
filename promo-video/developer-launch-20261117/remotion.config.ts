import { Config } from '@remotion/cli/config'

Config.setVideoImageFormat('png')
Config.setCodec('h264')
Config.setCrf(18)
Config.setOverwriteOutput(false)
Config.setConcurrency(1)
Config.setBrowserExecutable(process.env.REMOTION_BROWSER ?? '/Users/dongsiwei/Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-arm64/chrome-headless-shell')
