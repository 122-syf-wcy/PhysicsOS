// Run with node apps/web/tests/visualization-chat.browser.mjs. Real React shell, HTTP/SSE fixtures, loopback only.
// Set VISUAL_CHAT_PREBUILT=1 to exercise the existing Vite production build.
// Pass --layout-only to exercise chat without opening separate projection or reader tabs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect as playwrightExpect } from '@playwright/test'
import { createServer, preview } from 'vite'

const expect = process.env.VISUAL_PLAYER_ASSERTION_TIMEOUT
  ? playwrightExpect.configure({ timeout: Number(process.env.VISUAL_PLAYER_ASSERTION_TIMEOUT) }) : playwrightExpect

const layoutOnly = process.argv.includes('--layout-only')
const web = resolve(dirname(fileURLToPath(import.meta.url)), '..'), api = resolve(web, '../../services/api')
const lesson = process.env.VISUAL_PLAYER_LESSONS ? JSON.parse(await readFile(process.env.VISUAL_PLAYER_LESSONS, 'utf8')).incline
  : JSON.parse(execFileSync(process.env.VISUAL_PYTHON || (existsSync(resolve(api, '.venv/bin/python')) ? resolve(api, '.venv/bin/python') : 'python3'), ['-c',
    `import json,sys\nfrom physicsos_api.generation.visual_contract_validation import parse_author\nfrom physicsos_api.generation.visual_physics_validation import compile_lesson\nprint(json.dumps(compile_lesson(parse_author(json.load(sys.stdin)['incline']),'test-incline',1)[0]))`],
  { input: await readFile(resolve(api, 'tests/fixtures/visual-lessons.json')), env: { ...process.env, PYTHONPATH: resolve(api, 'src'), PYTHONDONTWRITEBYTECODE: '1' }, maxBuffer: 8_000_000 }))
const user = { role: 'TEACHER', schoolId: 'mock-school', schoolName: '测试学校', id: 'teacher', username: 'teacher', displayName: '教师' }
const events = [], jobs = new Map(), clients = new Set(), runs = [], reads = [], grants = []
const workSource = { problemRef: { problemId: 'p1', revision: 2, digest: 'a'.repeat(64) }, originalFacts: [
  { kind: 'quantity', key: 'mass', value: 2, unit: 'kg' }, { kind: 'quantity', key: 'incline_angle', value: 30, unit: 'deg' },
] }
let workSuperseded = false
const session = () => ({ id: 's1', title: '斜面受力讨论', mode: 'tutor', status: 'active', updatedAt: '2026-11-26T12:00:00Z', seq: events.length })
const frame = e => `id: ${e.seq}\nevent: ${e.eventType}\ndata: ${JSON.stringify(e)}\n\n`
function publish(eventType, runId, data) {
  const seq = events.length + 1, e = { eventType, runId, data, seq, eventId: `e${seq}`, sessionId: 's1', at: new Date().toISOString() }
  events.push(e); for (const client of clients) client.write(frame(e))
}
function change(id, patch) {
  const job = { ...jobs.get(id), ...patch, id, revision: 1, sessionId: 's1', eventSeq: events.length + 1 }
  jobs.set(id, job); publish('visualization.job', job.parentRunId, { job }); return job
}
const json = (res, payload, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)) }
const body = async req => { let data = ''; for await (const chunk of req) data += chunk; return JSON.parse(data) }
async function serve(req, res, next) {
  const url = new URL(req.url, 'http://127.0.0.1'), path = url.pathname
  if (!/^\/physicsos\/(?:v1|auth|learning|projects|usage|activity|notice|experiment-runs|whiteboards|courseware)(?:\/|$)/.test(path)) return next()
  if (path === '/physicsos/auth/me') return json(res, { user })
  if (path === '/physicsos/learning/capabilities') return json(res, { schemaVersion: 1, lifecycleBridge: true, teachingToolsMode: 'readonly' })
  if (path === '/physicsos/projects') return json(res, { projects: [] })
  if (!path.startsWith('/physicsos/v1/')) return json(res, { items: [], records: [], notice: { enabled: false }, acknowledgedVersion: null })
  const resource = path.slice('/physicsos/v1/'.length)
  if (resource === 'sessions') return json(res, req.method === 'GET' ? [session()] : session())
  if (resource === 'sessions/s1') return json(res, session())
  if (resource === 'models') return json(res, { models: [{ id: 'tutor', name: '助教' }] })
  if (resource === 'agent/overview') return json(res, { skillsEnabled: 4, rulesEnabled: 2, subagentsEnabled: 5,
    memoriesCount: 0, mcpServersEnabled: 4, mcpToolsCount: 9, automationsEnabled: 0, tracesCount: 0 })
  if (resource.startsWith('agent/')) return json(res, { items: [] })
  if (resource === 'sessions/s1/history') return json(res, events.filter(e => e.seq > Number(url.searchParams.get('after') || 0)).slice(0, 50))
  if (resource === 'sessions/s1/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); res.write(': ok\n\n')
    for (const e of events.filter(e => e.seq > Number(url.searchParams.get('after')))) res.write(frame(e))
    clients.add(res); res.on('close', () => clients.delete(res)); return
  }
  if (resource === 'attachments') { for await (const _ of req) { /* drain upload */ }
    return json(res, { id: 'att-1', name: '题目.txt', mimeType: 'text/plain', size: 4, sha256: 'a'.repeat(64), url: '/physicsos/v1/attachments/att-1' }) }
  if (resource === 'sessions/s1/runs') {
    const input = await body(req); runs.push(input); const runId = `r${runs.length}`
    publish('user.message', runId, { request_id: input.requestId, content: input.content, attachments: input.attachments ?? [] })
    if (input.slashCommand === 'visualize') {
      const id = `j${jobs.size + 1}`
      change(id, { parentRunId: runId, title: `斜面演示 ${id}`, status: 'queued', stage: 'queued', message: '已排队' })
      publish('assistant.message', runId, { content: '已交给演示助手。', jobId: id })
    } else publish('assistant.message', runId, { content: '支持力垂直于位移。' })
    return json(res, { runId, sessionId: 's1', requestId: input.requestId, status: 'completed', queued: false })
  }
  if (resource === 'visualizations/jobs') return json(res, { jobs: [...jobs.values()] })
  const op = /^visualizations\/jobs\/(j\d+)(?:\/(supplement|cancel))?$/.exec(resource)
  if (op) {
    if (op[2] === 'supplement') { const data = await body(req); assert.equal(data.text, '倾角为 30°'); return json(res, { job: change(op[1], { status: 'queued', stage: 'queued' }) }) }
    return json(res, { job: op[2] === 'cancel' ? change(op[1], { status: 'cancelled', stage: 'cancelled' }) : jobs.get(op[1]) })
  }
  if (resource.startsWith('visualizations/works/')) {
    reads.push([req.method, resource]); const [, , version, sub] = resource.split('/')
    const owner = user.role === 'TEACHER', granted = grants.some(grant => grant.accountId === user.id)
    if (version !== 'v1' || (!owner && (!granted || sub))) return json(res, { error: { message: '禁止向页面展示的私有作品标题' } }, 404)
    if (!sub) return json(res, { work: { versionId: 'v1', jobId: 'j1', title: '斜面受力分析', lesson,
      isOriginal: true, superseded: workSuperseded, canShare: owner && !workSuperseded, ...(owner ? workSource : {}) } })
    if (req.method === 'GET') return json(res, { grants })
    if (req.method === 'DELETE') { grants.length = 0; res.writeHead(204); return res.end() }
    const input = await body(req); grants.push({ ...input, id: 'g1', revokedAt: null }); return json(res, { grant: grants[0] })
  }
  return json(res, {}, 404)
}
function mountFixtures(server) {
  server.middlewares.use((req, res, next) => { void serve(req, res, next).catch(next) })
}
const prebuilt = process.env.VISUAL_CHAT_PREBUILT === '1'
const config = { configFile: resolve(web, 'vite.config.ts'), logLevel: 'error',
  plugins: [{ name: 'visual-chat-fixtures', enforce: 'pre', configureServer: mountFixtures, configurePreviewServer: mountFixtures }] }
const loopback = { host: '127.0.0.1', port: 0, proxy: {} }
const server = prebuilt ? await preview({ ...config, preview: loopback })
  : await createServer({ ...config, server: { ...loopback, hmr: false } })
let browser
try {
  if (!prebuilt) await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await chromium.launch({ chromiumSandbox: process.env.VISUAL_PLAYER_SANDBOX === '1', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'], ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) })
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })
  await ctx.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort())
  const page = await ctx.newPage(), errors = []
  ctx.on('page', p => p.on('pageerror', e => errors.push(e.message))); page.on('pageerror', e => errors.push(e.message))
  const shots = process.env.VISUAL_CHAT_SHOTS; if (shots) await mkdir(shots, { recursive: true })
  const shot = async name => {
    if (!shots) return
    const session = await page.context().newCDPSession(page)
    try {
      const { data } = await session.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
      await writeFile(resolve(shots, `${name}.png`), Buffer.from(data, 'base64'))
    } finally { await session.detach() }
  }
  const draft = page.getByRole('textbox', { name: '对话草稿' }), generate = page.getByRole('button', { name: '生成演示', exact: true })
  const send = page.getByRole('button', { name: '发送', exact: true }), card = id => page.locator(`[data-visualization-job="${id}"]`)
  const waitForCanvas = scope => expect(scope.locator('canvas')).toBeVisible({ timeout: 30_000 })
  await page.goto(`${origin}/?previewTicket=discard#/chat/s1`); await draft.waitFor({ timeout: 90000 })
  await page.locator('[data-agent-composer] input[type=file]').setInputFiles({ name: '题目.txt', mimeType: 'text/plain', buffer: Buffer.from('斜面') })
  await expect(send).toBeEnabled(); assert.equal(runs.length, 0); await send.click(); await expect.poll(() => runs.length).toBe(1)
  assert.deepEqual(runs[0].attachments, ['att-1']); assert.equal(runs[0].slashCommand, undefined); assert.equal(jobs.size, 0)
  await draft.fill('把斜面受力做成可暂停演示'); await generate.click(); assert.equal(jobs.size, 0); await send.click()
  await expect(card('j1')).toHaveAttribute('data-status', 'queued'); assert.equal(runs[1].slashCommand, 'visualize')
  await draft.fill('支持力做功吗？'); await send.click(); await expect.poll(() => runs.length).toBe(3); assert.equal(runs[2].slashCommand, undefined)
  await draft.fill('第二个演示'); await generate.click(); await send.click(); await expect(card('j2')).toBeVisible()
  await card('j2').getByRole('button', { name: '取消生成' }).click(); await expect(card('j2')).toHaveAttribute('data-status', 'cancelled')
  assert.match(await card('j1').evaluate(el => el.parentElement.previousElementSibling.textContent), /把斜面受力/)
  assert.match(await card('j2').evaluate(el => el.parentElement.previousElementSibling.textContent), /第二个演示/)
  change('j1', { status: 'needs_input', stage: 'needs_input', message: '请补充倾角。' }); await card('j1').getByRole('textbox').fill('倾角为 30°')
  await card('j1').getByRole('button', { name: '提交补充' }).click(); await expect(card('j1')).toHaveAttribute('data-status', 'queued')
  await draft.fill('下一轮草稿'); change('j1', { status: 'ready', stage: 'ready', versionId: 'v1', message: '已完成' })
  publish('assistant.message', 'vpresent_j1', { content: '先暂停在受力步骤。', visualizationJobId: 'j1', parentRunId: 'r2', versionId: 'v1' })
  await expect(page.getByText('先暂停在受力步骤。')).toBeVisible(); await expect(draft).toBeFocused(); assert.deepEqual(reads, [])
  await card('j1').getByRole('button', { name: '复制私有链接' }).click(); assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `${origin}/#/visualizations/v1`)
  const openedAt = performance.now()
  await card('j1').getByRole('button', { name: '打开演示' }).click()
  const pane = page.locator('[data-visualization-split]'); await waitForCanvas(pane); await expect(draft).toHaveValue('下一轮草稿')
  const firstCanvasMs = Math.round(performance.now() - openedAt)
  const ratio = await pane.evaluate(el => el.clientWidth / el.parentElement.clientWidth); assert.ok(ratio > .60 && ratio < .70, `split ratio ${ratio}`)
  await expect(pane.getByRole('region', {name:'原题条件'})).toContainText('第 2 版')
  const afterOpen = reads.length, angle = pane.getByRole('slider',{name:'倾角'}); await angle.press('ArrowRight')
  await expect(angle).toHaveAttribute('aria-valuetext','40°'); await expect(pane.getByText(/正在探索/)).toBeVisible()
  await expect(pane.getByLabel('本版原题条件')).toContainText('30°'); await pane.getByRole('button',{name:'恢复原题'}).click()
  await expect(angle).toHaveAttribute('aria-valuetext','30°'); assert.deepEqual(reads.slice(afterOpen),[])
  await shot('desktop-chat-split')
  if (!layoutOnly) {
    await pane.getByRole('button', { name: '授权账号' }).click(); await pane.getByLabel('同校账号 ID').fill('learner')
    await pane.getByRole('button', { name: '授予只读访问' }).click(); await expect(pane.getByText(/learner ·/)).toBeVisible(); await pane.getByRole('button', { name: '撤销授权' }).click()
    await expect.poll(() => grants.length).toBe(0); await pane.getByRole('button', { name: '授权账号' }).click()
    const [projector] = await Promise.all([ctx.waitForEvent('page'), pane.getByRole('link', { name: '独立投影' }).click()]); await waitForCanvas(projector)
    await expect(projector.getByRole('textbox', { name: '对话草稿' })).toHaveCount(0)
    workSuperseded=true;await projector.reload();await expect(projector.getByText('原题已更正，该版待重算',{exact:true})).toBeVisible()
    await expect(projector.getByText('按原题演示',{exact:true})).toHaveCount(0);await expect(projector.getByRole('button',{name:'授权账号'})).toHaveCount(0)
    await expect(projector.getByLabel('本版原题条件')).toContainText('30°');await projector.close()
  }
  await page.setViewportSize({ width: 390, height: 740 }); await expect(draft).not.toBeVisible(); await expect(pane).toBeVisible()
  const mobile = await pane.boundingBox(); assert.ok(mobile.width >= 389 && mobile.height >= 739); await shot('mobile-work')
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 740 })
    const picker = pane.getByRole('combobox', { name: '选择教学步骤' })
    const time = pane.getByRole('slider', { name: '演示时间' })
    const heading = pane.getByRole('region', { name: '当前教学步骤' }).getByRole('heading')
    const canv = pane.locator('canvas')
    const dims = () => canv.evaluate(el => [el.clientWidth, el.clientHeight])
    const before = await dims()
    await picker.selectOption('1')
    await expect(heading).toHaveText(lesson.steps[1].title)
    await expect(time).toHaveValue(String(lesson.steps[1].at))
    await expect(pane.getByLabel('播放速度')).toHaveValue('teaching')
    assert.deepEqual(await dims(), before)
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const scrub = await time.boundingBox()
    assert(scrub.width >= 180 && scrub.height >= 44)
    const full = pane.getByRole('button', { name: '全屏演示', exact: true })
    const workRequests = reads.length
    await full.click()
    const projected = page.getByRole('region', { name: '物理作品播放器' })
    await expect(projected.getByRole('heading', { name: lesson.steps[1].title })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(full).toBeFocused(); await expect(time).toHaveValue(String(lesson.steps[1].at))
    assert.equal(reads.length, workRequests)
  }
  await pane.getByRole('button', { name: '返回对话' }).click(); await expect(draft).toBeVisible(); await expect(draft).toHaveValue('下一轮草稿'); await shot('mobile-return')
  await page.goForward(); await expect(pane).toBeVisible(); await page.goBack(); await expect(draft).toHaveValue('下一轮草稿')
  if (!layoutOnly) {
    user.role = 'STUDENT'; const denied = await ctx.newPage(); await denied.goto(`${origin}/#/visualizations/v1`)
    await expect(denied.getByRole('alert')).toContainText('内容不可用'); await expect(denied.getByText('禁止向页面展示的私有作品标题')).toHaveCount(0)
    await expect(denied.getByRole('button', { name: '授权账号' })).toHaveCount(0); await expect(denied.locator('canvas')).toHaveCount(0)
    grants.push({ id: 'g2', accountId: 'learner' }); user.id = 'learner'; const readerCalls = reads.length
    await denied.getByRole('button', { name: '重新加载' }).click(); await waitForCanvas(denied)
    await expect(denied.getByRole('button', { name: '授权账号' })).toHaveCount(0); await expect(denied.getByRole('region',{name:'原题条件'})).toHaveCount(0)
    await expect(denied.getByText('原题已更正，该版待重算',{exact:true})).toHaveCount(0); assert.deepEqual(reads.slice(readerCalls), [['GET', 'visualizations/works/v1']])
  }
  assert.deepEqual(errors, []); console.log(JSON.stringify({ passed: true, scope: layoutOnly ? 'layout' : 'full', splitRatio: ratio, firstCanvasMs, mobile, runs: runs.length, shots: shots || null }))
} finally { await browser?.close(); for (const client of clients) client.end(); await server.close() }
