/**
 * v5 审片静帧：打包一次、开一个浏览器、渲染多帧（WebGL 走 ANGLE），可选拼联络表。
 *
 *   node scripts/v5-stills.mjs <输出目录> <秒>... [--sheet[=列数]] [--scale=0.5] [--comp=OneBeam] [--gl=angle]
 *   秒可以写成区间：a:b:step
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundle } from '@remotion/bundler'
import { openBrowser, renderStill, selectComposition } from '@remotion/renderer'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const flag = (k, d) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d
const sheetArg = args.find((a) => a === '--sheet' || a.startsWith('--sheet='))
const compId = flag('comp', 'OneBeam')
const scale = Number(flag('scale', 0.5))
const gl = flag('gl', 'angle')
const [dir, ...specs] = args.filter((a) => !a.startsWith('--'))
const secs = specs.flatMap((s) => {
  if (!s.includes(':')) return [Number(s)]
  const [a, b, step] = s.split(':').map(Number)
  const list = []
  for (let v = a; v <= b + 1e-9; v += step) list.push(Math.round(v * 1000) / 1000)
  return list
})
const out = path.resolve(dir)
mkdirSync(out, { recursive: true })
const browserExecutable = process.env.REMOTION_BROWSER ?? `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-arm64/chrome-headless-shell`
const chromiumOptions = { gl }
const serveUrl = await bundle({ entryPoint: path.join(root, 'src/index.ts'), publicDir: path.join(root, 'public') })
const browser = await openBrowser('chrome', { browserExecutable, chromiumOptions })
const composition = await selectComposition({ serveUrl, id: compId, browserExecutable, puppeteerInstance: browser, chromiumOptions })
const files = []
for (const s of secs) {
  const frame = Math.min(composition.durationInFrames - 1, Math.round(s * composition.fps))
  const output = path.join(out, `s${s.toFixed(2).padStart(6, '0')}.jpg`)
  const started = Date.now()
  await renderStill({ serveUrl, composition, frame, output, overwrite: true, imageFormat: 'jpeg', jpegQuality: 88, scale, browserExecutable, puppeteerInstance: browser, chromiumOptions, timeoutInMilliseconds: 240_000 })
  files.push(output)
  console.log(`${output}  (${Date.now() - started} ms)`)
}
await browser.close({ silent: true })
if (sheetArg && files.length) {
  const cols = Number(sheetArg.split('=')[1] ?? 2)
  const cell = Math.round((1920 * scale) / (scale > 0.4 ? 1 : 1))
  const inputs = files.flatMap((f) => ['-i', f])
  const layout = files.map((_, i) => `${(i % cols) ? Array.from({ length: i % cols }, () => 'w0').join('+') : 0}_${Math.floor(i / cols) ? Array.from({ length: Math.floor(i / cols) }, () => 'h0').join('+') : 0}`).join('|')
  void cell
  if (files.length === 1) execFileSync('cp', [files[0], path.join(out, 'sheet.jpg')])
  else execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...inputs, '-filter_complex', `xstack=inputs=${files.length}:layout=${layout}:fill=white`, '-q:v', '3', path.join(out, 'sheet.jpg')])
  console.log(path.join(out, 'sheet.jpg'))
}
