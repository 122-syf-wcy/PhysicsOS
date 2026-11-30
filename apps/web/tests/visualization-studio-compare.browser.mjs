// Capture the production Web build with the same frozen lesson, with and without the compiled Three.js module.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect as baseExpect } from '@playwright/test'
import { createPlaybackResponder } from '../../../tools/validation-worker/visual-studio/runner.mjs'

const [fixturePath, bundlePath, output] = process.argv.slice(2)
assert(fixturePath && bundlePath && output, 'fixture JSON, validated bundle JS and output directory are required')
const root = process.env.VISUAL_STUDIO_WEB_DIST ? resolve(process.env.VISUAL_STUDIO_WEB_DIST)
  : resolve(dirname(fileURLToPath(import.meta.url)), '../dist')
const { lesson } = JSON.parse(await readFile(fixturePath, 'utf8'))
const bytes = await readFile(bundlePath)
const bundle = { bundleBase64: bytes.toString('base64'), bundleSha256: createHash('sha256').update(bytes).digest('hex') }
const user = { id: 'synthetic_teacher', schoolId: 'fixture', schoolName: '测试课堂', username: 'teacher', displayName: '教师', role: 'TEACHER' }
const app = 'https://classroom.fixture.test'
const hostSuffix = 'scene.studio.invalid'
const scope = `${'2'.repeat(32)}.${hostSuffix}`
const origin = `https://${scope}`
const ticket = 'synthetic-compare-lease-'.repeat(3)
const launchUrl = `${origin}/v1/${ticket}/`
const runtime = createPlaybackResponder({ hostSuffix, parentOrigin: app }, async value => {
  assert.equal(value.ticket, ticket)
  assert.equal(value.host, scope)
  return bundle
})
const work = isCode => ({ versionId: isCode ? 'vwork_code' : 'vwork_legacy', jobId: 'fixture', title: lesson.title,
  lesson, isOriginal: true, superseded: false, canShare: false, problemRef: { problemId: 'fixture', revision: 1, digest: 'a'.repeat(64) },
  originalFacts: [
    { kind: 'quantity', key: 'mass', unit: 'kg', value: 3.2 },
    { kind: 'quantity', key: 'incline_angle', unit: 'deg', value: 60 },
    { kind: 'quantity', key: 'gravity', unit: 'm/s^2', value: 9.8 },
  ], ...(isCode ? { code: { workId: 'synthetic_work', canReadSource: true } } : {}) })
const type = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' }
const expect = baseExpect.configure({ timeout: 35_000 })
await mkdir(output, { recursive: true })
const report = {}, external = [], startup = []
const browser = await chromium.launch({ chromiumSandbox: process.env.VISUAL_PLAYER_SANDBOX === '1',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
try {
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' })
  await context.addInitScript(({ app, origin }) => {
    if (location.origin !== app && location.origin !== origin) return
    const send = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function (message, ...rest) {
      if (message && ['render', 'ready', 'painted', 'unavailable'].includes(message.type)) {
        console.info('studio-test ' + JSON.stringify({
          realm: location.origin === app ? 'parent' : 'shell', message: message.type, seq: message.seq,
          time: Math.round(performance.now()), sample: message.frame?.time, view: message.frame?.view,
          panels: message.frame?.panels.length, width: message.frame?.width, height: message.frame?.height,
        }))
      }
      return Reflect.apply(send, this, [message, ...rest])
    }
    if (location.origin === origin) {
      const Spawn = Worker
      window.Worker = class extends Spawn {
        constructor(...args) {
          super(...args)
          this.addEventListener('error', event => console.info('studio-test worker failed ' + event.message?.slice(0, 120)))
        }
      }
    }
  }, { app, origin })
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url())
    if (url.origin === origin) {
      const destination = req.headers()['sec-fetch-dest']
      const result = await runtime({ method: req.method(), host: url.host, path: url.pathname, destination })
      startup.push({ asset: url.pathname.split('/').at(-1) || 'frame', destination, status: result.status })
      return route.fulfill(result)
    }
    if (url.origin !== app) { external.push(url.origin); return route.abort() }
    const path = url.pathname
    const json = (value, status = 200) => route.fulfill({ json: value, status })
    if (path === '/physicsos/auth/me') return json({ user })
    if (path === '/physicsos/learning/capabilities') return json({ schemaVersion: 1, lifecycleBridge: true, teachingToolsMode: 'readonly' })
    if (path === '/physicsos/v1/visualizations/works/vwork_code/playback') return json({ launchUrl, expiresAt: new Date(Date.now() + 240_000).toISOString() })
    if (path === '/physicsos/v1/visualizations/works/vwork_code') return json({ work: work(true) })
    if (path === '/physicsos/v1/visualizations/works/vwork_legacy') return json({ work: work(false) })
    if (path === '/physicsos/v1/sessions') return json([])
    if (path === '/physicsos/v1/visualizations/code/capability') return json({ enabled: true })
    if (path === '/physicsos/projects') return json({ projects: [] })
    const file = resolve(root, '.' + (path === '/' ? '/index.html' : path))
    if (!file.startsWith(root + '/')) return route.abort()
    try { return await route.fulfill({ body: await readFile(file), contentType: type[extname(file)] ?? 'application/octet-stream' }) }
    catch { return json({}, 404) }
  })
  for (const [label, viewport] of Object.entries({ desktop: { width: 1280, height: 820 }, phone: { width: 390, height: 800 }, compact: { width: 320, height: 640 } })) {
    report[label] = { viewport }
    for (const kind of ['legacy', 'code']) {
      const page = await context.newPage({})
      const errors = []
      page.on('pageerror', error => errors.push(error.name))
      const browserFailures = [], observed = []
      page.on('console', message => {
        const text = message.text()
        if (text.startsWith('studio-test ')) {
          startup.push({ trace: text.slice(12, 220) })
          if (text.startsWith('studio-test {')) observed.push(JSON.parse(text.slice(12)))
        } else if (message.type() === 'error') browserFailures.push(text.slice(0, 240))
      })
      page.on('requestfailed', request => { if (new URL(request.url()).origin === origin) startup.push({ failure: request.failure()?.errorText, asset: new URL(request.url()).pathname.split('/').at(-1) || 'frame' }) })
      await page.bringToFront()
      await page.setViewportSize(viewport)
      await page.goto(`${app}/#/visualizations/vwork_${kind}`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
      const player = page.getByRole('region', { name: '物理作品播放器' })
      const scrub = player.getByRole('slider', { name: '演示时间' })
      await expect(scrub).toBeVisible()
      const canvas = kind === 'code' ? player.locator('iframe') : player.locator('canvas')
      if (kind === 'code') {
        try { await expect(player.locator('[data-code-canvas]')).toHaveAttribute('data-code-canvas', 'painted', { timeout: 16_000 }) }
        catch (error) {
          console.error(JSON.stringify({ viewport: label, startup, browserFailures: browserFailures.slice(-6), errors }))
          throw error
        }
      }
      await expect(canvas).toBeVisible()
      await scrub.fill('1')
      if (kind === 'code') {
        await player.getByRole('button', { name: '同屏对照' }).click()
        const alternative = lesson.engine.variants.find(v => Object.values(v.values).includes(30))
        assert(alternative)
        await player.getByRole('combobox', { name: '对照参数 B' }).selectOption(alternative.id)
        await player.getByRole('button', { name: '受力', exact: true }).click()
        const table = player.getByRole('region', { name: '同刻对照读数' })
        await expect(table).toContainText('8.487')
        await expect(table).toContainText('4.9')
        const sample = lesson.engine.variants[0].frames.findLast(frame => frame.t <= 1).t
        await expect.poll(() => {
          const latest = observed.findLast(event => event.realm === 'parent' && event.message === 'render')
          return latest?.sample === sample && latest.view === 'forces' && latest.panels === 2
            && observed.some(event => event.realm === 'shell' && event.message === 'painted' && event.seq === latest.seq)
        }).toBe(true)
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      } else {
        const incline = player.getByRole('slider', { name: /斜面倾角|倾角/ })
        await incline.fill('0')
        await expect(player.locator('.vl-reading')).toHaveText('4.9 m/s²')
      }
      await expect(scrub).toHaveValue('1')
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      await expect(page.locator('#startup')).toHaveCount(0)
      await player.evaluate(element => { element.scrollTop = 0 })
      await page.evaluate(() => document.fonts.ready.then(() => true))
      const cdp = await context.newCDPSession(page)
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
      await cdp.detach()
      await writeFile(resolve(output, `${kind}-${label}.png`), Buffer.from(shot.data, 'base64'), { flag: 'wx' })
      report[label][kind] = { time: 1, box: await canvas.boundingBox(), readouts: kind === 'code' ? [8.487, 4.9] : [4.9] }
      assert.deepEqual(errors, [])
      await page.close()
    }
  }
  assert.deepEqual(external, [])
} finally { await browser.close() }
await writeFile(resolve(output, 'comparison.json'), JSON.stringify({ report, bundleSha256: bundle.bundleSha256, external }, null, 2), { flag: 'wx' })
console.log(JSON.stringify({ passed: true, sizes: Object.keys(report), bundleSha256: bundle.bundleSha256 }))
