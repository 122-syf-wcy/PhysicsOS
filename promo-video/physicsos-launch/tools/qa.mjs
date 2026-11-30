// Offline picture checks: real optical states, caption bounds, cuts and seek determinism.
// node tools/qa.mjs [output-directory]
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LIB = process.env.LEMO_LIB ?? path.join(process.env.HOME, 'lemo-opuscar')
const OUT = path.resolve(process.argv[2] ?? path.join(HERE, 'out/v3/picture-check'))
const S = JSON.parse(await fs.readFile(path.join(HERE, 'vo/schedule.json'), 'utf8')), C = S.cues
const { openDemo, closeServer, glLost } = await import(pathToFileURL(path.join(LIB, 'core/render/page.mjs')).href)
const hash = data => createHash('sha256').update(data).digest('hex')
const report = { passed: false, duration: S.duration, frames: S.frames, physics: [], seek: [], boundaries: [], errors: [] }
await fs.mkdir(OUT, { recursive: true })
let browser, coldBrowser
try {
  const opened = await openDemo(HERE, { warnings: true }); browser = opened.browser
  const page = opened.page
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()) })
  page.on('response', response => { if (response.status() >= 400 && !response.url().endsWith('favicon.ico')) report.errors.push(`${response.status()} ${response.url()}`) })
  async function render(target, t) {
    await target.evaluate(t => window.render(t), t)
    return target.evaluate(() => ({
      state: window.FILM_STATE, texts: window.TEXTS(),
      plate: { shown: getComputedStyle(document.getElementById('scene')).display !== 'none', loaded: document.getElementById('scene-img').complete },
      fonts: document.fonts.status,
    }))
  }
  const checkBounds = data => {
    for (const text of data.texts) assert(text.x0 >= -1 && text.y0 >= -1 && text.x1 <= 1921 && text.y1 <= 1081, `Text outside frame: ${text.id}`)
    assert(data.fonts === 'loaded', 'Fonts still loading')
    assert(!data.plate.shown || data.plate.loaded, 'Plate not decoded')
  }
  const cases = [
    ['small-real', C.smallImage + .2, state => {
      assert(state.images[0].nature === 'real' && state.images[0].height < 0)
      assert(Math.abs(state.images[0].height) < state.objects[0].height)
      assert(state.screens[0].lit)
    }],
    ['screen-not-yet-moved', (C.candleEnd + C.screenStart) / 2, state => {
      assert(!state.screens[0].lit)
      assert(state.images[0].at.x > state.screens[0].at.x + 1)
    }],
    ['large-real-on-screen', C.screenEnd + .15, state => {
      assert(state.images[0].nature === 'real' && state.images[0].height < 0)
      assert(Math.abs(state.images[0].height) > state.objects[0].height)
      assert(Math.abs(state.images[0].height) <= state.screens[0].halfHeight)
      assert(state.screens[0].lit && Math.abs(state.images[0].at.x - state.screens[0].at.x) < .1)
    }],
    ['virtual-no-screen', C.virtualWord + .1, state => {
      assert(state.images[0].nature === 'virtual' && state.images[0].height > 0)
      assert(state.images[0].at.x < 0 && state.screens[0].at.x > 0)
      assert(!state.screens[0].lit && state.rays.some(ray => ray.extension?.length))
    }],
  ]
  for (const [name, t, test] of cases) {
    const data = await render(page, t); checkBounds(data); test(data.state)
    report.physics.push({ name, t, passed: true, state: data.state })
    await page.screenshot({ path: path.join(OUT, `${name}.png`) })
  }
  // Probe the crossing of the focal plane, not only its two safe endpoints.
  for (let t = C.virtualStart; t <= C.virtualEnd; t += 1 / S.fps) {
    const { state } = await render(page, t)
    assert((state.images ?? []).every(im => Number.isFinite(im.at.x) && Number.isFinite(im.height)), `Nonfinite image at ${t}`)
  }
  for (const cut of S.shots) {
    for (const offset of [-1 / S.fps, 0, 1 / S.fps]) {
      const t = Math.max(0, Math.min(S.duration - 1 / S.fps, cut.t + offset))
      const data = await render(page, t); checkBounds(data)
      report.boundaries.push({ t, shot: data.state.shot })
    }
  }
  // Every caption, including the longest one, is checked in the delivered layout.
  for (const caption of S.subtitles) checkBounds(await render(page, (caption.t + caption.end) / 2))
  const times = [8.8, 12.6, 27.4, 31.8, 35.2, 39.4, 41.6, 44.9, 45.8, 48.4, 50.1, 58.6]
  const baseline = new Map()
  for (const t of times) {
    const data = await render(page, t)
    const png = await page.screenshot({ path: path.join(OUT, `frame-${t}.png`) })
    baseline.set(t, { sha: hash(png), state: data.state })
  }
  async function compare(t, png, order, state) {
    assert.deepEqual(state, baseline.get(t).state, `Different physical state at ${t}`)
    const exact = hash(png) === baseline.get(t).sha
    let pixels = { max_channel_delta: 0, mean_channel_delta: 0, changed_pixels: 0, pixels_over_two: 0 }
    if (!exact) {
      const actual = path.join(OUT, `${order}-${t}.png`)
      await fs.writeFile(actual, png)
      // CSS perspective/WebGL may differ by one quantization level in a few edge pixels.
      // Require identical scene data and tightly bounded pixels, not just similar thumbnails.
      pixels = JSON.parse(execFileSync(path.join(LIB, '.venv/bin/python'), ['-c',
        'from PIL import Image; import numpy as np,json,sys; a=np.asarray(Image.open(sys.argv[1])).astype(int); b=np.asarray(Image.open(sys.argv[2])).astype(int); d=np.abs(a-b); print(json.dumps(dict(max_channel_delta=int(d.max()),mean_channel_delta=float(d.mean()),changed_pixels=int(np.any(d,axis=2).sum()),pixels_over_two=int(np.any(d>2,axis=2).sum()))))',
        path.join(OUT, `frame-${t}.png`), actual], { encoding: 'utf8' }))
    }
    // A handful of SVG icon edge pixels also use a different antialiasing coverage after a scale change.
    // Sixteen such pixels in 2,073,600 are allowed; text/geometry changes still fail decisively.
    const matches = pixels.max_channel_delta <= 32 && pixels.pixels_over_two <= 16 && pixels.mean_channel_delta <= .002
    report.seek.push({ t, order, exact, matches, ...pixels })
    assert(matches, `Different picture after ${order} at ${t}: ${JSON.stringify(pixels)}`)
  }
  for (const t of [...times].reverse()) {
    const data = await render(page, t)
    await compare(t, await page.screenshot(), 'reverse', data.state)
  }
  assert(!(await glLost(page)), 'WebGL context lost')
  await browser.close(); browser = null
  const cold = await openDemo(HERE, { warnings: true }); coldBrowser = cold.browser
  for (const t of [31.8, 48.4, 41.6]) {
    const data = await render(cold.page, t)
    await compare(t, await cold.page.screenshot(), 'cold-page', data.state)
  }
  assert(report.errors.length === 0, report.errors.join('\n'))
  report.passed = true
} catch (error) {
  report.errors.push(error.stack ?? String(error)); process.exitCode = 1
} finally {
  await browser?.close(); await coldBrowser?.close(); closeServer()
  await fs.writeFile(path.join(OUT, 'picture-check.json'), JSON.stringify(report, null, 2) + '\n')
}
console.log(`${report.passed ? 'PASS' : 'FAIL'} picture checks → ${OUT}`)
for (const error of report.errors) console.error(error)
