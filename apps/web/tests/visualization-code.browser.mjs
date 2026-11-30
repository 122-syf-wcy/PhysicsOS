// node apps/web/tests/visualization-code.browser.mjs [--shots=/absolute/path]
// Synthetic HTTPS hosts are intercepted. Uses the production shell and a synthetic Three.js Worker; no service or accounts.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { build } from 'esbuild'

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..'), root = resolve(web, '../..')
const app = 'https://app.test', version = 'vwork_current', parentVersion = 'vwork_parent', currentWork = `${app}/#/visualizations/${version}`
const workPath = id => `/physicsos/v1/visualizations/works/${id}`
const assetPath = `/v1/${'test'.repeat(16)}/`
const frames = new Map(), apiCalls = [], requests = [], pageErrors = []
const shell = await readFile(resolve(root, 'tools/validation-worker/visual-studio/shell.js'), 'utf8')
const shots = process.argv.find(arg => arg.startsWith('--shots='))?.slice('--shots='.length)
if (shots) await mkdir(shots, { recursive: true })

const { outputFiles } = await build({
  absWorkingDir: web, bundle: true, format: 'esm', splitting: true, write: false, outdir: 'out', target: 'es2022', jsx: 'automatic', platform: 'browser',
  alias: { '@product': resolve(root, 'packages/product-ui/src/client') }, nodePaths: [resolve(web, 'node_modules')],
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' }, define: { 'process.env.NODE_ENV': '"production"' },
  stdin: { sourcefile: 'studio-test.tsx', loader: 'tsx', resolveDir: web, contents: `
    import {createRoot} from 'react-dom/client';
    import {VisualizationWorkView} from './src/views/VisualizationWorkView.tsx';
    import {createPythonLearningApi} from './src/api/python-learning.ts';
    const root = createRoot(document.getElementById('mount')), api = createPythonLearningApi();
    function render() {
      const direct = /^#\\/visualizations\\/([^?]+)/.exec(location.hash);
      const initial = new URLSearchParams(location.search).get('work');
      document.querySelector('nav').hidden = Boolean(direct);
      root.render(<VisualizationWorkView api={api} versionId={direct?.[1] ?? initial ?? '${version}'} projection={Boolean(direct)} onClose={() => root.render('已关闭')}/>);
    }
    addEventListener('hashchange', render); render();
  ` },
})
const appFiles = new Map(outputFiles.map(file => [`/${basename(file.path)}`, file.contents]))
appFiles.set('/physicsos/brand/physicsos-mark-32.png', await readFile(resolve(web, 'public/physicsos/brand/physicsos-mark-32.png')))
const appHtml = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/stdin.css">
<style>*{box-sizing:border-box}body{margin:0;font:14px system-ui}#desk{display:flex;height:100dvh}nav#chat{padding:20px;width:30%;flex:none}#mount{height:100%;min-width:0;flex:1;transform:translateZ(0)}@media(max-width:640px){#chat{display:none}}</style>
<div id="desk"><nav id="chat"><button type="button">原对话</button></nav><div id="mount"></div></div><script type="module" src="/stdin.js"></script></html>`

const workerFixture = await build({ absWorkingDir: web, write: false, bundle: true, format: 'iife', platform: 'browser', minify: true,
  stdin: { resolveDir: web, sourcefile: 'code-fixture.js', contents: `
    import {BoxGeometry, Color, Mesh, MeshBasicMaterial, OrthographicCamera, Scene, WebGLRenderer} from 'three';
    const scene=new Scene(), camera=new OrthographicCamera(-2,2,1.5,-1.5,0.1,20);
    scene.background=new Color('#edf2f2'); camera.position.set(1,2,6); camera.lookAt(0,0,0);
    const block=new Mesh(new BoxGeometry(.6,.6,.6),new MeshBasicMaterial({color:'#257351'})); scene.add(block);
    let renderer;
    self.onmessage=({data})=>{
      if(data.type==='init') {
        renderer=new WebGLRenderer({canvas:data.canvas,antialias:false,alpha:false});
        self.postMessage({type:'ready'}); return;
      }
      const {width,height,panels}=data.frame;
      renderer.setSize(width,height,false); renderer.setScissorTest(true);
      panels.forEach((panel,i)=>{
        const stack=width<520, w=stack?width:Math.floor(width/panels.length),h=stack?Math.floor(height/panels.length):height;
        const x=stack?0:i*w,y=stack?(panels.length-1-i)*h:0;
        renderer.setViewport(x,y,w,h);renderer.setScissor(x,y,w,h);
        const body=panel.objects.find(o=>o.role==='body'); block.position.fromArray(body.position);
        renderer.render(scene,camera);
      });
      renderer.getContext().finish(); self.postMessage({type:'painted',seq:data.seq});
    };` },
})
const worker = workerFixture.outputFiles[0].text
const shellHtml = `<!doctype html><html><meta charset="utf-8"><meta name="visual-code-parent-origin" content="${app}">
<style>html,body,canvas{width:100%;height:100%;margin:0;display:block}</style><script src="./probe.js"></script><script defer src="./shell.js"></script></html>`
const probe = `window.observed=[];window.connects=0;
window.addEventListener('message',event=>{
  if(event.origin===${JSON.stringify(app)} && event.source===parent && event.data?.type==='visual-code-connect'){
    window.connects++;event.ports[0].addEventListener('message',render=>window.observed.push(render.data));
  }
});`

const variant = (id, angle, force) => ({ id, values: { angle }, bodyFacts: { block: { mass: 2 } },
  frames: [0, 1.25, 2.5].map(t => ({ t, bodies: { block: { position: [-1 + t * angle / 40, 0, 0], velocity: [t, 0, 0], netForce: [force, 0, 0], forces: {} } } })),
})
const lesson = { schemaVersion: 1, durationSeconds: 2.5, title: '斜面受力',
  objects: [{ id: 'block', role: 'body', kind: 'box', label: '滑块', position: [0, 0, 0], rotation: [0, 0, 0], size: [0.6, 0.6, 0.6], color: '#257351' }],
  parameters: [{ id: 'angle', label: '倾角', unit: 'deg', default: 30, values: [30, 40] }],
  steps: [{ title: '原始参数', text: '滑块从静止释放。', at: 0 }, { title: '运动与受力', text: '观察倾角改变后的滑块。', at: 1.25 }],
  frameBindings: [{ objectId: 'block', bodyId: 'block', quantity: 'position' }],
  engine: { buildId: 'physicsos-visual-composition:1', variants: [variant('default', 30, 4), variant('v1', 40, 6)] },
}
const escapedSource = '<script>globalThis.sourceExecuted=true</script>\nexport const scene = 42;'
const variants = new Map([[version, { parentVersionId: parentVersion }], [parentVersion, {}], ['vwork_viewer', { canReadSource: false }], ['vwork_bad_origin', {}], ['vwork_short_lease', {}], ['vwork_no_paint', {}], ['vwork_legacy', null]])

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
})
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] })
  await ctx.addInitScript(() => {
    if (self !== top) return
    // Deterministic window/background state even in headless Chromium.
    window.testActive = true; window.testVisible = true
    Object.defineProperty(document, 'hasFocus', { value: () => window.testActive, configurable: true })
    Object.defineProperty(document, 'hidden', { get: () => !window.testVisible, configurable: true })
    Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined, configurable: true })
  })
  ctx.on('page', p => p.on('pageerror', error => pageErrors.push(error.message)))
  await ctx.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), { origin, pathname } = url
    requests.push([req.method(), origin, pathname])
    const json = (value, status = 200) => route.fulfill({ status, json: value, headers: { 'Cache-Control': 'private, no-store' } })
    if (origin === app) {
      const match = /^\/physicsos\/v1\/visualizations\/works\/([a-z_]+)(?:\/(playback|source))?$/.exec(pathname)
      if (match) {
        const [, id, action] = match; apiCalls.push([req.method(), id, action])
        if (!variants.has(id)) return json({}, 404)
        const options = variants.get(id)
        const code = options && { workId: 'root_work', canReadSource: true, ...options }
        if (action === 'source') return code?.canReadSource ? json({ workId: code.workId, sourceSha256: 'a'.repeat(64), files: {
          'src/scene.ts': id === parentVersion ? 'export const old = 1;' : escapedSource, 'src/theme.ts': 'export const ink = 2;',
        }, ...(code.parentVersionId ? { parentVersionId: code.parentVersionId } : {}) }) : json({}, 404)
        if (action === 'playback') {
          assert.equal(req.method(), 'POST'); assert.equal(req.postData(), null)
          const launchOrigin = `https://${(frames.size + 1).toString(16).padStart(32, '0')}.studio.invalid`
          if (id === 'vwork_bad_origin') return json({ launchUrl: `${app}${assetPath}`, expiresAt: new Date(Date.now() + 60_000).toISOString() })
          frames.set(launchOrigin, id)
          const expiresAt = new Date(Date.now() + (id === 'vwork_short_lease' ? 5_000 : 60_000)).toISOString()
          return json({ launchUrl: `${launchOrigin}${assetPath}`, expiresAt })
        }
        return json({ work: { title: lesson.title, lesson, versionId: id, jobId: 'job', ...(code ? { code } : {}),
          problemRef: { problemId: 'p1', revision: 1, digest: 'b'.repeat(64) },
          originalFacts: [{ kind: 'quantity', key: 'incline_angle', unit: 'deg', value: 30 }], isOriginal: true, superseded: false,
        } })
      }
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: appHtml })
      const data = appFiles.get(pathname)
      if (data) return route.fulfill({ contentType: pathname.endsWith('.js') ? 'text/javascript' : pathname.endsWith('.css') ? 'text/css' : pathname.endsWith('.png') ? 'image/png' : 'font/woff2', body: Buffer.from(data) })
      return route.fulfill({ status: 404, body: '' })
    }
    const id = frames.get(origin)
    if (!id) return route.abort()
    if (pathname === assetPath) {
      const headers = await req.allHeaders(); assert.equal(headers.referer, undefined); assert.equal(headers.cookie, undefined)
      return route.fulfill({ contentType: 'text/html', body: shellHtml })
    }
    if (pathname === `${assetPath}shell.js`) return route.fulfill({ contentType: 'text/javascript', body: shell })
    if (pathname === `${assetPath}probe.js`) return route.fulfill({ contentType: 'text/javascript', body: probe })
    if (pathname === `${assetPath}work.js`) return route.fulfill({ contentType: 'text/javascript', body: id === 'vwork_no_paint'
      ? `self.onmessage=({data})=>{if(data.type==='init')self.postMessage({type:'ready'});else self.postMessage({type:'painted',seq:data.seq+1})}` : worker })
    return route.fulfill({ contentType: 'text/html', body: '<p>Different document</p>' })
  })

  const iframe = page => page.locator('iframe[title="Three.js 作品画布"]')
  const launchCount = id => apiCalls.filter(([method, work, action]) => method === 'POST' && work === id && action === 'playback').length
  const ready = page => expect(page.locator('[data-code-canvas]')).toHaveAttribute('data-code-canvas', 'painted')
  async function observed(page) {
    const frame = await (await iframe(page).elementHandle()).contentFrame()
    return frame.evaluate(() => ({ connects: window.connects, message: window.observed.at(-1) }))
  }
  async function greenPixels(page) {
    const image = await iframe(page).screenshot()
    return page.evaluate(async bytes => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${bytes}`)).blob())
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height
      const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0)
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      let count = 0, weightedX = 0
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 1] - pixels[i] > 40 && pixels[i + 1] - pixels[i + 2] > 20) {
        count++; weightedX += i / 4 % canvas.width
      }
      return { count, meanX: weightedX / count }
    }, image.toString('base64'))
  }

  const page = await ctx.newPage()
  await page.goto(app); await ready(page)
  const player = page.getByRole('region', { name: '物理作品播放器' }), scrub = player.getByRole('slider', { name: '演示时间' })
  await expect(iframe(page)).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin')
  await expect(iframe(page)).toHaveAttribute('referrerpolicy', 'no-referrer')
  assert.equal(await iframe(page).evaluate(el => getComputedStyle(el).pointerEvents), 'none')
  const before = await greenPixels(page); assert.ok(before.count > 100, JSON.stringify(before))
  await scrub.fill('1.4'); await expect.poll(async () => (await observed(page)).message.frame.time).toBe(1.25)
  const after = await greenPixels(page); assert.ok(after.count > 100 && after.meanX > before.meanX + 12, JSON.stringify({ before, after }))
  await player.getByRole('button', { name: '同屏对照' }).click()
  await player.getByRole('button', { name: '受力', exact: true }).click()
  await expect.poll(async () => (await observed(page)).message.frame.view).toBe('forces')
  const sample = (await observed(page)).message
  assert.deepEqual(Object.keys(sample.frame).sort(), ['duration', 'height', 'orbit', 'panels', 'time', 'view', 'width'])
  assert.equal(sample.frame.panels.length, 2)
  assert.notDeepEqual(sample.frame.panels[0].objects[0].position, sample.frame.panels[1].objects[0].position)
  const comparison = player.getByRole('region', { name: '同刻对照读数' })
  await expect(comparison.getByRole('row', { name: /滑块 · 加速度/ })).toHaveText(/2 m\/s²\s*3 m\/s²/)
  await player.getByRole('slider', { name: '倾角' }).press('End')
  await player.getByRole('button', { name: '恢复原题' }).click()
  await expect(scrub).toHaveValue('1.4')
  await expect(player.getByRole('slider', { name: '倾角' })).toHaveAttribute('aria-valuetext', '30°')
  if (shots) await page.screenshot({ path: resolve(shots, 'code-desktop.png') })

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: width === 390 ? 740 : 568 })
    const dims = await iframe(page).boundingBox(); assert.ok(dims.width >= width - 12 && dims.height >= 196, JSON.stringify(dims))
    assert(await player.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    const pixels = await greenPixels(page); assert.ok(pixels.count > 100, JSON.stringify({ width, pixels }))
    const full = player.getByRole('button', { name: '全屏演示', exact: true })
    const initialUrl = await iframe(page).getAttribute('src')
    await full.click(); await expect(page.getByRole('dialog', { name: '全屏演示' })).toBeVisible()
    await expect(iframe(page)).toHaveAttribute('src', initialUrl)
    await expect.poll(async () => (await observed(page)).connects).toBe(1)
    assert.equal(requests.filter(([, origin, path]) => initialUrl === `${origin}${path}`).length, 1)
    if (shots) await page.screenshot({ path: resolve(shots, `code-fullscreen-${width}.png`) })
    await page.keyboard.press('Escape'); await expect(full).toBeFocused(); await expect(scrub).toHaveValue('1.4')
  }
  assert.equal(launchCount(version), 1)

  await player.getByRole('button', { name: '播放', exact: true }).click()
  await expect(player).toHaveAttribute('data-playing', 'true')
  await page.evaluate(() => { window.testActive = false; dispatchEvent(new Event('blur')) })
  await expect(iframe(page)).toHaveCount(0); await expect(player).toHaveAttribute('data-playing', 'false')
  const frozen = await scrub.inputValue()
  await page.evaluate(() => { window.testActive = true; dispatchEvent(new Event('focus')) })
  await ready(page); await expect(scrub).toHaveValue(frozen); assert.equal(launchCount(version), 2)
  await page.evaluate(() => { window.testVisible = false; document.dispatchEvent(new Event('visibilitychange')) })
  await expect(iframe(page)).toHaveCount(0)
  await page.evaluate(() => { window.testVisible = true; document.dispatchEvent(new Event('visibilitychange')) })
  await ready(page); assert.equal(launchCount(version), 3)

  const runtimeFrame = await (await iframe(page).elementHandle()).contentFrame()
  await runtimeFrame.evaluate(dest => { try { top.location.href = dest } catch { /* sandbox */ } }, `${app}/blocked`)
  assert.equal(page.url(), `${app}/`)
  assert(!requests.some(([, origin, path]) => origin === app && path === '/blocked'))
  await runtimeFrame.evaluate(() => { location.assign('./next-document') })
  await expect(player).toHaveAttribute('data-mode', '2d'); await expect(iframe(page)).toHaveCount(0)
  await expect(player.locator('canvas')).toHaveAttribute('data-renderer-mode', '2d')
  await expect(scrub).toHaveValue(frozen)
  await expect(comparison).toContainText('可信画面仅显示 A')
  await player.getByRole('button', { name: '参数与读数', exact: true }).click()
  const legacy3d = player.getByRole('group', { name: '画面模式' }).getByRole('button', { name: '三维场景' })
  await legacy3d.click(); await expect(player.locator('canvas')).toHaveAttribute('data-renderer-mode', 'webgl')
  await player.locator('canvas').evaluate(canvas => canvas.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext())
  await expect(player.locator('canvas')).toHaveAttribute('data-renderer-mode', '2d')
  await legacy3d.click(); await expect(player.locator('canvas')).toHaveAttribute('data-renderer-mode', 'webgl')
  await expect(iframe(page)).toHaveCount(0); await expect(scrub).toHaveValue(frozen)

  const [source] = await Promise.all([ctx.waitForEvent('page'), page.getByRole('link', { name: '查看源码' }).click()])
  assert.equal(source.url(), `${currentWork}?view=source`)
  await expect(source.locator('pre')).toHaveText(escapedSource)
  assert.equal(await source.evaluate(() => window.sourceExecuted), undefined)
  await expect(iframe(source)).toHaveCount(0)
  await source.getByRole('combobox', { name: '源码文件' }).selectOption('src/theme.ts')
  await expect(source.locator('pre')).toHaveText('export const ink = 2;')
  await source.getByRole('button', { name: '复制修改请求' }).click()
  assert.match(await source.evaluate(() => navigator.clipboard.readText()), /#\/visualizations\/vwork_current/)
  await source.getByRole('link', { name: '上一版本源码' }).click()
  await expect(source.locator('pre')).toHaveText('export const old = 1;')
  await source.reload(); await expect(source.locator('pre')).toHaveText('export const old = 1;')
  assert.equal(launchCount(parentVersion), 0)
  await source.goto(`${app}/#/visualizations/vwork_viewer?view=source`)
  await expect(source.getByRole('alert')).toContainText('没有访问权限')
  assert(!apiCalls.some(([, id, action]) => id === 'vwork_viewer' && (action === 'source' || action === 'playback')))
  await source.getByRole('link', { name: '返回演示' }).click(); await ready(source)
  await expect(source.getByRole('link', { name: '查看源码' })).toHaveCount(0)
  await source.close()

  for (const id of ['vwork_bad_origin', 'vwork_short_lease', 'vwork_no_paint']) {
    await page.goto(`${app}/?work=${id}`)
    await expect(player).toHaveAttribute('data-mode', '2d', { timeout: 10_000 })
    await expect(iframe(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: '重新加载 Three.js' })).toBeVisible()
    if (id === 'vwork_bad_origin') assert(!requests.some(([, origin, path]) => origin === app && path === assetPath))
    if (id === 'vwork_short_lease') await expect(player.getByText('播放租约已到期', { exact: true })).toBeVisible()
  }
  await page.goto(`${app}/?work=vwork_legacy`)
  await expect(player.locator('canvas')).toBeVisible()
  await expect(page.getByRole('button', { name: '同屏对照' })).toHaveCount(0)
  await expect(iframe(page)).toHaveCount(0)
  assert.equal(launchCount('vwork_legacy'), 0)
  assert.deepEqual(pageErrors, [])
  console.log('PASS Three.js player: pixels, comparison, narrow fullscreen, focus/visibility, navigation, lease/fallback, and private version source')
} finally { await browser.close() }
