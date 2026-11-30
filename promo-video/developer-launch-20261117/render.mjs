import { bundle } from '@remotion/bundler'
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const output = path.resolve(root, process.argv[2] ?? 'out/v1')
const stillsOnly = process.argv.includes('--stills-only')
await mkdir(path.dirname(output), { recursive: true })
await mkdir(output)
await mkdir(path.join(output, 'frames'))
const browserExecutable = process.env.REMOTION_BROWSER ?? '/Users/dongsiwei/Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-arm64/chrome-headless-shell'
const serveUrl = await bundle({ entryPoint: path.join(root, 'src/index.ts'), rootDir: root, publicDir: path.join(root, 'public') })
const browser = await openBrowser('chrome', { browserExecutable })
try {
  const composition = await selectComposition({ serveUrl, id: 'DeveloperLaunchSample', browserExecutable, puppeteerInstance: browser })
  const seconds = [0, 1.5, 3.3, 4.2, 5.4, 6.9, 8.7, 9.8, 10.6, 13.4, 15.5, 17.7]
  for (const second of seconds) {
    const frame = Math.round(second * composition.fps)
    await renderStill({ serveUrl, composition, frame, output: path.join(output, 'frames', `s${second.toFixed(2)}.png`), imageFormat: 'png', browserExecutable, puppeteerInstance: browser, overwrite: false })
    console.log(`Frame ${frame} (${second}s)`)
  }
  const snapshot = { composition, stillSeconds: seconds, timeline: JSON.parse(await readFile(path.join(root, 'timeline.json'), 'utf8')) }
  await writeFile(path.join(output, 'render.json'), JSON.stringify(snapshot, null, 2) + '\n')
  if (!stillsOnly) {
    let last = -1
    await renderMedia({ serveUrl, composition, codec: 'h264', outputLocation: path.join(output, 'picture.mp4'), browserExecutable, puppeteerInstance: browser, imageFormat: 'png', crf: 17, pixelFormat: 'yuv420p', colorSpace: 'bt709', concurrency: 1, muted: true, overwrite: false, onProgress: ({ progress }) => {
      const percentage = Math.floor(progress * 10) * 10
      if (percentage !== last) { last = percentage; console.log(`Render ${percentage}%`) }
    } })
    console.log(`Picture render complete: ${output}`)
  }
} finally {
  await browser.close({ silent: true })
}
