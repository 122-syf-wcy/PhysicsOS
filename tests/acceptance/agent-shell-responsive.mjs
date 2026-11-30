// Loopback-only Agent shell layout and navigation regression.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import process from 'node:process'
import { chromium, expect } from '@playwright/test'

const root = fileURLToPath(new URL('../../', import.meta.url))
const port = 43871
const base = new URL(`http://127.0.0.1:${port}/`)
const shots = process.env.PHYSICOS_AGENT_SHELL_SHOTS ?? '/tmp/physicsos-agent-shell'
await mkdir(shots, { recursive: true })
const vite = spawn(process.execPath, [join(root, 'apps', 'web', 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: join(root, 'apps', 'web'), stdio: 'inherit', env: { ...process.env, BROWSER: 'none' },
})
const waitForPreview = async () => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(base, { signal: AbortSignal.timeout(1000) })
      if (response.ok) return
      if (attempt === 99) console.error('Loopback probe status:', response.status)
    } catch (error) { if (attempt === 99) console.error('Loopback probe:', error) }
    if (vite.exitCode !== null) throw new Error(`Vite preview exited (${vite.exitCode}). Run the web build first.`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Vite preview did not start on the loopback port.')
}

const now = '2026-11-26T00:00:00Z'
const user = { id: 'fixture-admin', schoolId: 'fixture-school', schoolName: '物理OS开放学校', username: 'fixture', displayName: '平台管理员', role: 'SUPER_ADMIN' }
const modelCatalog = { models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindowTokens: 1_000_000 }], defaultModel: 'deepseek-v4.1-flash' }
const staticPath = /^\/physicsos\/(?:brand|navigation|mascot|avatars)\//
const apiReply = (pathname, method) => {
  if (pathname === '/physicsos/auth/me') return { user }
  if (pathname === '/physicsos/v1/models') return modelCatalog
  if (pathname === '/physicsos/v1/sessions') return method === 'GET' ? [] : { id: 'fixture-session', title: '新对话', seq: 0, status: 'active', updatedAt: now, modelId: modelCatalog.defaultModel }
  if (pathname === '/physicsos/projects') return { projects: [] }
  if (pathname === '/physicsos/learning/capabilities') return { schemaVersion: 1, lifecycleBridge: true, teachingToolsMode: 'disabled' }
  if (pathname === '/physicsos/learning/scenes' || pathname === '/physicsos/learning/attempts') return { items: [] }
  if (pathname === '/physicsos/notice/platform-notice') return { notice: { enabled: false } }
  if (pathname === '/physicsos/activity/v1/capabilities') return { collectionEnabled: false }
  if (pathname === '/physicsos/v1/agent/overview') return { skillsEnabled: 4, rulesEnabled: 2, subagentsEnabled: 4, memoriesCount: 0, mcpServersEnabled: 3, mcpToolsCount: 5, automationsEnabled: 2, tracesCount: 0, lastEval: null }
  if (pathname === '/physicsos/v1/agent/experiments' || pathname.includes('/physicsos/v1/agent/memories') || pathname.includes('/physicsos/v1/agent/customizations')) return { items: [] }
  if (pathname.endsWith('/events')) return ': connected\n\n'
  return { items: [] }
}

const browser = await chromium.launch()
try {
  await waitForPreview()
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme: 'light', locale: 'zh-CN', reducedMotion: 'no-preference', serviceWorkers: 'block' })
  await context.addInitScript(() => { if (localStorage.getItem('physicsos.sidebarCollapsed') === null) localStorage.setItem('physicsos.sidebarCollapsed', 'false') })
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== base.origin) return route.abort()
    if (!url.pathname.startsWith('/physicsos/') || staticPath.test(url.pathname)) return route.continue()
    const method = request.method()
    if (url.pathname === '/physicsos/v1/sessions/fixture-session/events') {
      return route.fulfill({ contentType: 'text/event-stream', body: ': connected\n\n' })
    }
    return route.fulfill({ status: 200, json: apiReply(url.pathname, method) })
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(base.href, { waitUntil: 'commit', timeout: 60_000 })
  await expect(page.locator('#startup')).toHaveCount(0, { timeout: 30_000 })
  await expect(page.getByRole('heading', { name: /欢迎回来，平台管理员/ })).toBeVisible()
  const track = page.locator('[data-sidebar-track]')
  await expect(track).toHaveAttribute('data-collapsed', 'false')
  await expect(page.locator('[data-agent-sidebar]').getByRole('button', { name: '3D 实验室' })).toBeVisible()
  const main = page.locator('main')
  const composer = page.locator('[data-agent-composer]')
  const textarea = page.locator('[data-composer-input]')
  await textarea.fill('保留此草稿，不随侧栏动画重置')
  await textarea.evaluate(element => { window.__composerBefore = element })
  const expandedBounds = await track.boundingBox()
  assert.ok(expandedBounds)
  const expandedWidth = expandedBounds.width
  await page.evaluate(() => {
    window.__railSamples = []
    document.addEventListener('click', event => {
      if (!(event.target instanceof Element) || !event.target.closest('[aria-label="收起侧边栏"]')) return
      const started = performance.now()
      const sample = () => {
        window.__railSamples.push({ width: document.querySelector('[data-sidebar-track]').getBoundingClientRect().width, at: performance.now() - started })
        if (performance.now() - started < 260) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }, { once: true, capture: true })
  })
  await page.getByRole('button', { name: '收起侧边栏' }).click()
  await page.waitForTimeout(280)
  const samples = await page.evaluate(() => window.__railSamples)
  const collapsedBounds = await track.boundingBox()
  assert.ok(collapsedBounds)
  const collapsedWidth = collapsedBounds.width
  assert.ok(expandedWidth > 250 && collapsedWidth < 100, `track width ${expandedWidth} → ${collapsedWidth}`)
  assert.ok(samples.length >= 6, 'the rail transition should be observable across animation frames')
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1]
    const current = samples[index]
    assert.ok(current.width <= previous.width + 1.5, `rail reverses during collapse: ${JSON.stringify(samples)}`)
    const elapsed = current.at - previous.at
    const maximumContinuousTravel = Math.max(72, (expandedWidth - collapsedWidth) * Math.max(0, elapsed) / 120 + 4)
    assert.ok(previous.width - current.width <= maximumContinuousTravel, `rail jumps between frames: ${JSON.stringify(samples)}`)
  }
  assert.equal(await textarea.evaluate(element => element === window.__composerBefore), true)
  await expect(textarea).toHaveValue('保留此草稿，不随侧栏动画重置')
  await expect(page.getByRole('navigation', { name: '快捷导航' })).toBeVisible()
  const desktopBounds = await main.boundingBox()
  assert.ok(desktopBounds && desktopBounds.x >= 80, 'desktop main content remains beside the reserved rail')
  await page.screenshot({ path: join(shots, 'desktop-collapsed.png'), animations: 'disabled' })
  await page.reload({ waitUntil: 'commit' })
  await expect(track).toHaveAttribute('data-collapsed', 'true')
  await page.getByRole('button', { name: '展开项目与对话' }).click()
  await expect(track).toHaveAttribute('data-collapsed', 'false')
  await context.close()

  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'light', locale: 'zh-CN', serviceWorkers: 'block' })
  await mobileContext.addInitScript(() => localStorage.setItem('physicsos.sidebarCollapsed', 'true'))
  await mobileContext.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== base.origin) return route.abort()
    if (!url.pathname.startsWith('/physicsos/') || staticPath.test(url.pathname)) return route.continue()
    return route.fulfill({ status: 200, json: apiReply(url.pathname, request.method()) })
  })
  const mobile = await mobileContext.newPage()
  mobile.on('pageerror', error => errors.push(error.message))
  await mobile.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 })
  await expect(mobile.locator('#startup')).toHaveCount(0, { timeout: 30_000 })
  const mobileTrack = mobile.locator('[data-sidebar-track]')
  const mobileHeader = mobile.locator('[data-agent-mobile-header]')
  const greeting = mobile.getByRole('heading', { name: /欢迎回来，平台管理员/ })
  const mobileComposer = mobile.locator('[data-agent-composer]')
  await expect(mobileHeader).toBeVisible()
  await expect(mobile.locator('[data-agent-sidebar-collapsed]')).toBeHidden()
  await expect(greeting).toBeVisible()
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390, 'mobile content has no horizontal overflow')
  const headerBounds = await mobileHeader.boundingBox()
  const greetingBounds = await greeting.boundingBox()
  const composerBounds = await mobileComposer.boundingBox()
  assert.ok(headerBounds && greetingBounds && composerBounds)
  assert.ok(headerBounds.y + headerBounds.height <= greetingBounds.y, 'mobile header does not overlap the welcome content')
  assert.ok(greetingBounds.y + greetingBounds.height <= composerBounds.y, 'welcome content does not overlap the composer')
  await mobile.screenshot({ path: join(shots, 'mobile-home.png'), animations: 'disabled' })
  for (const width of [360, 430, 390]) {
    await mobile.setViewportSize({ width, height: 844 })
    await expect(mobileHeader).toBeVisible()
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), width, `no horizontal overflow at ${width}px`)
    const frame = await mobile.evaluate(() => {
      const header = document.querySelector('[data-agent-mobile-header]').getBoundingClientRect()
      const hero = document.querySelector('[aria-label="PhysicsOS Agent 对话"] h1').getBoundingClientRect()
      const composer = document.querySelector('[data-agent-composer]').getBoundingClientRect()
      return { headerBottom: header.bottom, heroTop: hero.top, heroBottom: hero.bottom, composerTop: composer.top }
    })
    assert.ok(frame.headerBottom <= frame.heroTop, `header overlaps hero at ${width}px`)
    assert.ok(frame.heroBottom <= frame.composerTop, `hero overlaps composer at ${width}px`)
  }
  const mainBeforeDrawer = await mobile.locator('main').boundingBox()
  await mobile.getByRole('button', { name: '打开工作区导航' }).click()
  const drawer = mobile.getByRole('dialog', { name: 'PhysicsOS 工作区导航' })
  await expect(drawer).toBeVisible()
  await expect(drawer.getByRole('button', { name: '管理后台' })).toBeVisible()
  assert.equal(await mobile.evaluate(() => localStorage.getItem('physicsos.sidebarCollapsed')), 'true', 'mobile navigation must not rewrite the desktop fold preference')
  const drawerBounds = await drawer.boundingBox()
  await mobile.waitForFunction(() => {
    const bounds = document.querySelector('[data-agent-sidebar][data-mobile-open="true"]')?.getBoundingClientRect()
    return bounds !== undefined && bounds.left >= 0 && bounds.right <= innerWidth
  })
  const settledDrawerBounds = await drawer.boundingBox()
  assert.ok(settledDrawerBounds && settledDrawerBounds.x >= 0 && settledDrawerBounds.x + settledDrawerBounds.width <= 390)
  await mobile.screenshot({ path: join(shots, 'mobile-drawer.png'), animations: 'disabled' })
  await mobile.keyboard.press('Escape')
  await expect(drawer).toBeHidden()
  await expect(mobile.getByRole('button', { name: '打开工作区导航' })).toBeFocused()
  const mainAfterDrawer = await mobile.locator('main').boundingBox()
  assert.deepEqual(mainAfterDrawer, mainBeforeDrawer, 'opening the drawer must not reflow the mobile work area')

  await mobile.getByRole('button', { name: '打开工作区导航' }).click()
  await mobile.getByRole('button', { name: /Automations · 自动化/ }).click()
  const automationPage = mobile.locator('[data-automations-page]')
  await expect(automationPage).toBeVisible()
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390, 'automation console has no horizontal overflow')
  assert.equal(await automationPage.evaluate(element => element.scrollWidth), await automationPage.evaluate(element => element.clientWidth), 'automation page content stays within its viewport')
  await mobile.screenshot({ path: join(shots, 'mobile-automations.png'), animations: 'disabled' })

  await mobile.getByRole('button', { name: '打开工作区导航' }).click()
  await mobile.getByRole('button', { name: /Customizations · 自定义/ }).click()
  const customizationPage = mobile.locator('[data-customizations-page]')
  await expect(customizationPage).toBeVisible()
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390, 'customizations console has no horizontal overflow')
  assert.equal(await customizationPage.evaluate(element => element.scrollWidth), await customizationPage.evaluate(element => element.clientWidth), 'customizations page content stays within its viewport')
  assert.equal(await customizationPage.locator('[role="tablist"]').evaluate(element => element.scrollWidth), await customizationPage.locator('[role="tablist"]').evaluate(element => element.clientWidth), 'customization tabs are visible without a clipped horizontal strip')
  await mobile.screenshot({ path: join(shots, 'mobile-customizations.png'), animations: 'disabled' })

  await mobile.locator('[data-agent-mobile-header] [aria-label="PhysicsOS 首页"]').click()
  await expect(mobile.getByRole('heading', { name: /欢迎回来，平台管理员/ })).toBeVisible()
  await mobile.getByRole('button', { name: '切换右侧分屏工作台' }).click()
  const splitPane = mobile.locator('[data-agent-split-pane]')
  await expect(splitPane).toBeVisible()
  const splitBounds = await splitPane.boundingBox()
  assert.ok(splitBounds && splitBounds.x >= 0 && splitBounds.x + splitBounds.width <= 390, 'mobile split inspector fits the viewport')
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390, 'split inspector does not create horizontal page overflow')
  await mobile.screenshot({ path: join(shots, 'mobile-split-pane.png'), animations: 'disabled' })
  await splitPane.getByRole('button', { name: '关闭分屏' }).click()
  await expect(splitPane).toHaveCount(0)
  await mobile.locator('[data-composer-input]').focus()
  const composerAfterFocus = await mobileComposer.boundingBox()
  assert.ok(composerAfterFocus && composerAfterFocus.x >= 0 && composerAfterFocus.x + composerAfterFocus.width <= 390, 'focused composer stays reachable on mobile')
  assert.deepEqual(errors, [])
  await mobileContext.close()
  console.log(`Agent shell responsive checks passed. Screenshots: ${shots}`)
} finally {
  await browser.close()
  vite.kill('SIGTERM')
}
