// Run against a loopback Vite preview. Only static files reach Vite; API replies are fixtures.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { createMechanicsScene } from '../../packages/physics-scene/src/index.ts'

const base = new URL(process.env.PHYSICSOS_WORKBENCH_URL ?? 'http://127.0.0.1:4179')
if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.username || base.password || base.href !== `${base.origin}/`) {
  throw new Error('Use the root URL of a loopback Web preview, not a deployed site.')
}
const shots = process.env.PHYSICSOS_WORKBENCH_SHOTS
const now = '2026-11-23T18:00:00Z'
const recent = ['斜抛运动', '平抛运动', '自由落体', '匀速直线运动', '竖直上抛'].map((title, index) => {
  const scene = createMechanicsScene({ sceneId: `fixture-scene-${index}`, model: 'projectile_motion' })
  return { sceneId: scene.id, title, domain: 'mechanics', kind: 'experiment', updatedAt: new Date(Date.parse(now) - index * 60000).toISOString(), scene: { ...scene, metadata: { ...scene.metadata, title } } }
})
const scene = recent[0].scene, sha256 = 'a'.repeat(64)
const seeded = { id: 'fixture-session', title: '斜抛运动复习', seq: 2, status: 'active', updatedAt: now, workspaceId: 'physics-course' }
const old = { id: 'fixture-archive', title: '旧版力学笔记', seq: 1, status: 'archived', updatedAt: now, archived: true, isLegacyArchive: true }
const archived = { id: 'fixture-archived', title: '已归档电路', seq: 0, status: 'archived', updatedAt: now, archived: true }
const frame = (sessionId, seq, eventType, data, runId = null) => ({ sessionId, seq, eventType, data, runId, at: now, eventId: `${sessionId}-${seq}` })
const staticPath = /^\/physicsos\/(?:brand|navigation|splash|login|auth-heritage|avatars|mascot|experiment-art|pdfjs|website|katex|mechanics3d|parts3d)\//

async function fixturePage(browser, role, viewport, touch = false) {
  const context = await browser.newContext({ viewport, colorScheme: 'light', locale: 'zh-CN', isMobile: touch, hasTouch: touch, serviceWorkers: 'block', reducedMotion: role ? 'no-preference' : 'reduce' })
  const entry = Promise.withResolvers()
  const sessions = new Map([seeded, old, archived].map(session => [session.id, { ...session }]))
  const history = new Map([
    [seeded.id, [frame(seeded.id, 1, 'user.message', { content: '斜抛运动中，水平速度为什么不变？' }), frame(seeded.id, 2, 'assistant.message', {
      content: '忽略空气阻力时，水平方向没有受力，所以 **水平速度不变**。', scene: { id: scene.id, revision: scene.revision, sha256 },
    })]],
    [old.id, [frame(old.id, 1, 'assistant.message', { content: '迁移后的历史记录。', legacyArchive: true })]],
  ])
  const calls = { created: [], runs: [], cancelled: [] }, live = new Map()
  const user = { id: 'fixture-account', schoolId: 'fixture-school', schoolName: 'PhysicsOS 开放学校', username: 'fixture', displayName: '平', role }
  const replies = new Map([
    ['/physicsos/auth/me', { user }],
    ['/physicsos/projects', { projects: [{ id: 'physics-course', title: '高中物理备课' }] }],
    ['/physicsos/learning/capabilities', { schemaVersion: 1, lifecycleBridge: true, teachingToolsMode: 'disabled' }],
    ['/physicsos/learning/scenes', { items: recent }],
    ['/physicsos/learning/attempts', { items: [] }],
    ['/physicsos/notice/platform-notice', { notice: { enabled: false } }],
    ...(role === 'SUPER_ADMIN' ? [['/physicsos/notice/website', { content: { version: 1, testimonials: [], contributors: [], updatedAt: now, updatedBy: 'fixture' } }]] : []),
    ['/physicsos/activity/v1/capabilities', { collectionEnabled: false }],
    ['/physicsos/v1/models', { models: [{ id: 'public', name: '平台公益模型 High' }, { id: 'alternative', name: '课堂模型' }], defaultModel: 'public' }],
  ])
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method()
    if (url.origin !== base.origin) return route.abort()
    if (path === '/src/main.tsx' || /^\/assets\/index-[\w-]+\.js$/.test(path)) await entry.promise
    if (!path.startsWith('/physicsos/') || staticPath.test(path)) return method === 'GET' || method === 'HEAD' ? route.continue() : route.abort()
    const json = value => route.fulfill({ json: value })
    if (!role && path === '/physicsos/auth/me') return route.fulfill({ status: 401, json: { message: 'Not signed in.' } })
    if (replies.has(path) && method === 'GET') return json(replies.get(path))
    if (path === '/physicsos/v1/attachments' && method === 'POST') return json({ id: 'fixture-file', name: '练习.txt', mimeType: 'text/plain', size: 8, sha256, url: '/physicsos/v1/attachments/fixture-file' })
    if (path === '/physicsos/v1/sessions') {
      if (method === 'GET') return json([...sessions.values()])
      const payload = request.postDataJSON()
      calls.created.push(payload)
      const session = { ...seeded, id: 'new-session', title: '新对话', seq: 0, ...payload }
      sessions.set(session.id, session)
      return json(session)
    }
    const match = /^\/physicsos\/v1\/sessions\/([^/]+)(?:\/(.*))?$/.exec(path)
    const id = match?.[1], action = match?.[2] ?? '', session = sessions.get(id)
    if (session) {
      const events = history.get(id) ?? []
      const after = Number(url.searchParams.get('after') ?? 0)
      if (action === '' && method === 'GET') return json(session)
      if (action === '' && method === 'PATCH') { Object.assign(session, request.postDataJSON()); return json(session) }
      if (action === 'history') return json(events.filter(event => event.seq > after))
      if (action === `scenes/${scene.id}`) return json({ scene, sha256 })
      if (action === 'events') {
        const data = events.filter(event => event.seq > after)
        const delta = live.get(id)
        return route.fulfill({ contentType: 'text/event-stream', body: [...data, ...(delta ? [delta] : [])].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') || ': ready\n\n' })
      }
      if (action === 'runs' && method === 'POST') {
        const payload = request.postDataJSON(), runId = `fixture-run-${calls.runs.length + 1}`
        calls.runs.push(payload)
        if (!payload.interrupt) {
          history.set(id, [...events, frame(id, events.length + 1, 'user.message', { request_id: payload.requestId, content: payload.content }, runId)])
          live.set(id, { type: 'delta', sessionId: id, runId, revision: 1, content: '这是流式回复。' })
        }
        return json({ runId, sessionId: id, requestId: payload.requestId, status: payload.interrupt ? 'queued' : 'running', queued: Boolean(payload.interrupt) })
      }
      if (action === 'cancel' && method === 'POST') {
        calls.cancelled.push(id)
        history.set(id, [...events, frame(id, events.length + 1, 'run.cancelled', {}, live.get(id)?.runId)])
        live.delete(id)
        return json({ accepted: true })
      }
    }
    return route.fulfill({ status: 404, json: { message: 'Not part of this browser fixture.' } })
  })
  const page = await context.newPage(), errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(base.href, { waitUntil: 'commit', timeout: 60_000 })
    const cover = page.locator('#startup'), artwork = cover.locator('img')
    await expect(cover.getByRole('status')).toHaveText('正在准备物理世界…')
    await expect(page.locator('#root')).toHaveAttribute('inert', '')
    assert.equal(await artwork.evaluate(async image => { await image.decode(); return image.currentSrc.includes('splash-portrait-') }), viewport.width <= 860)
    if ((role === 'TEACHER' || touch) && shots) await capture(page, `restored-startup-${touch ? 'mobile' : 'desktop'}`)
  } finally { entry.resolve() }
  await expect(page.locator('#startup')).toHaveCount(0, { timeout: 30_000 })
  if (role) await expect(page.getByRole('heading', { name: '今天，想探索什么？' })).toBeVisible({ timeout: 30_000 })
  else await expect(page.locator('[data-physicsos-auth-view="login"]')).toBeVisible()
  return { page, context, calls, errors }
}

async function capture(page, name) {
  if (!shots) return
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all([...document.images].filter(image => image.loading !== 'lazy').map(image => image.decode().catch(() => {})))
  })
  await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' })
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
const home = page => button(page, '首页')
const dock = page => page.locator('[data-product-dock]')
const historyButton = page => button(page, '历史对话')
const settings = page => button(page, '偏好设置')
const browser = await chromium.launch()
try {
  const { page, calls, errors } = await fixturePage(browser, 'TEACHER', { width: 1600, height: 1000 })
  const editor = page.getByRole('textbox', { name: '物理问题' })
  const image = await page.request.get(new URL('/physicsos/brand/physicsos-mark-128.png', base).href)
  assert.equal(image.status(), 200)
  assert.match(image.headers()['content-type'], /^image\/png/)
  assert.ok((await dock(page).boundingBox()).x < 40, 'desktop navigation floats at the left edge')
  await expect(page.getByRole('button', { name: /斜抛运动/ }).first()).toBeVisible()
  await button(page, '我的工作区').click()
  const workspace = page.getByRole('dialog', { name: '我的工作区' })
  await expect(workspace.getByText('高中物理备课')).toBeVisible()
  await button(workspace, '打开').click()
  await expect(button(page, '我的工作区 · 高中物理备课')).toBeVisible()
  await capture(page, 'restored-desktop')

  await historyButton(page).click()
  const drawer = page.getByRole('dialog', { name: '历史对话' })
  await expect(drawer.getByText('最近实验')).toBeVisible()
  assert.ok((await drawer.boundingBox()).x > 1100, 'history opens from the right')
  await capture(page, 'restored-history')
  await drawer.getByRole('searchbox', { name: '搜索历史' }).fill('旧版力学')
  await expect(button(drawer, '斜抛运动复习')).toHaveCount(0)
  await button(drawer, '旧版力学笔记（旧版只读归档）').click()
  await expect(page.locator('[data-legacy-archive-banner]')).toBeVisible()
  await expect(editor).toHaveCount(0)
  await expect(button(page, '基于此继续')).toBeVisible()
  await historyButton(page).click()
  await button(drawer, '恢复 · 已归档电路').click()
  await expect(button(drawer, '已归档电路')).toBeVisible()
  await button(drawer, '斜抛运动复习').click()
  await expect(page).toHaveURL(/#\/chat\/fixture-session$/)
  const preview = page.getByRole('complementary', { name: '实验预览' })
  await expect(preview.getByRole('heading', { name: '实验预览' })).toBeVisible()
  await expect(preview.locator('[data-scene-card]')).toBeVisible({ timeout: 30_000 })
  await capture(page, 'restored-conversation')
  await button(preview, '关闭实验预览').click()
  await expect(preview).toHaveCount(0)
  await button(page, '实验预览').click()
  await expect(preview).toBeVisible()
  await home(page).click()
  const hero = page.getByRole('heading', { name: '今天，想探索什么？' })
  await expect(hero).toBeVisible()
  await expect(drawer).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL(/#\/chat\/fixture-session$/)
  await expect(button(page, '斜抛运动复习')).toBeVisible()
  await page.goForward()
  await expect(hero).toBeVisible()

  await settings(page).click()
  const settingsDialog = page.getByRole('dialog', { name: '设置' })
  const settingsBox = await settingsDialog.boundingBox()
  assert.ok(settingsBox.width >= 800 && settingsBox.y >= 12 && settingsBox.y + settingsBox.height <= 988, 'two-column settings dialog matches original proportions')
  await capture(page, 'restored-settings-general-light')
  await settingsDialog.getByRole('tab', { name: '学习模式' }).click()
  await expect(settingsDialog.getByRole('heading', { name: '学习模式' })).toBeVisible()
  await capture(page, 'restored-settings-learning-light')
  await settingsDialog.getByRole('tab', { name: '通用设置' }).click()
  await settingsDialog.getByRole('radio', { name: '深色' }).click()
  await capture(page, 'restored-settings-general-dark')
  await button(settingsDialog, '关闭').click()
  await expect(page.locator('body')).toHaveAttribute('data-ds-dark-theme', '')
  await capture(page, 'restored-dark')
  await settings(page).click()
  await settingsDialog.getByRole('radio', { name: '浅色' }).click()
  await button(settingsDialog, '关闭').click()

  await editor.fill('分析斜抛运动。')
  await button(page, '选择模型').click()
  await page.getByRole('menuitem', { name: '课堂模型' }).click()
  await expect(button(page, '选择模型')).toHaveText('课堂模型')
  await expect(editor).toHaveValue('分析斜抛运动。')
  assert.deepEqual(calls.created, [], 'choosing a model does not turn a draft into a session')
  await button(page, '学习模式').click()
  await page.getByRole('menuitem', { name: /解题模式/ }).click()
  await button(page, '联网检索').click()
  await expect(button(page, '联网检索')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '添加附件').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('menuitem', { name: '添加文件' }).click()
  await (await chooser).setFiles({ name: '练习.txt', mimeType: 'text/plain', buffer: Buffer.from('exercise') })
  await expect(button(page, '移除 练习.txt')).toBeVisible()
  await button(page, '发送').click()
  await expect(page.getByText('这是流式回复。')).toBeVisible({ timeout: 12_000 })
  assert.equal(calls.created[0].workspaceId, 'physics-course')
  assert.equal(calls.created[0].modelId, 'alternative')
  assert.equal(calls.created[0].mode, 'physics-question')
  assert.deepEqual(calls.runs[0].attachments, ['fixture-file'])
  assert.equal(calls.runs[0].searchEnabled, true)
  await editor.fill('继续。')
  await expect(button(page, '排队发送')).toBeEnabled()
  await button(page, '打断并发送').click()
  await expect(page.getByText('已排队')).toBeVisible()
  assert.equal(calls.runs[1].interrupt, true)
  await button(page, '停止').click()
  await expect(button(page, '停止')).toHaveCount(0, { timeout: 12_000 })
  assert.deepEqual(calls.cancelled, ['new-session'])
  assert.deepEqual(errors, [])

  const mobile = await fixturePage(browser, 'STUDENT', { width: 390, height: 852 }, true)
  const mobilePage = mobile.page, mobileDock = await dock(mobilePage).boundingBox()
  assert.ok(mobileDock.y > 770 && mobileDock.y + mobileDock.height <= 852, 'compact navigation stays at the bottom')
  assert.equal(await mobilePage.evaluate(() => document.documentElement.scrollWidth), 390)
  await expect(mobilePage.getByRole('button', { name: /斜抛运动/ }).first()).toBeVisible()
  await capture(mobilePage, 'restored-mobile')
  await button(mobilePage, '更多功能').click()
  await expect(mobilePage.getByRole('menuitem', { name: '出卷专区' })).toHaveCount(0)
  await mobilePage.keyboard.press('Escape')
  await button(mobilePage, '账户菜单').click()
  await expect(mobilePage.getByRole('menuitem', { name: '管理后台' })).toHaveCount(0)
  await mobilePage.keyboard.press('Escape')
  await mobilePage.getByRole('textbox', { name: '物理问题' }).focus()
  await expect(dock(mobilePage)).toBeHidden()
  assert.deepEqual(mobile.errors, [])

  const admin = await fixturePage(browser, 'SUPER_ADMIN', { width: 1280, height: 900 })
  await button(admin.page, '账户菜单').click()
  await admin.page.getByRole('menuitem', { name: '管理后台' }).click()
  await expect(admin.page).toHaveURL(/#\/admin$/)
  await admin.page.getByRole('tab', { name: '官网管理', exact: true }).click()
  const website = admin.page.locator('[data-admin-website]')
  await expect(website.getByRole('group', { name: '官网管理分区' })).toBeVisible()
  await expect(website.getByText('fixture ·', { exact: false })).toBeVisible()
  assert.deepEqual(admin.errors, [])
  const guest = await fixturePage(browser, undefined, { width: 1280, height: 900 })
  await capture(guest.page, 'restored-login')
  assert.deepEqual(guest.errors, [])
  console.log('Workbench preview passed: startup and login handoff, desktop, compact, history, model/attachment, SSE controls, theme and role entry points.')
} finally {
  await browser.close()
}
