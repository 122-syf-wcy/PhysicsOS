import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const { chromium, expect } = createRequire('/app/package.json')('@playwright/test')
const base = 'http://127.0.0.1:8000'
const password = (await readFile('/run/configs/browser-password', 'utf8')).trim()
const timeout = 120_000
const api = '/physicsos/v1/agent/memories'
const browser = await chromium.launch({ chromiumSandbox: true, args: ['--disable-background-networking'] })
const results = []
let page

function passed(step) {
  results.push(step)
  console.log(step)
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block' })
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort())
  const login = await context.request.post(`${base}/physicsos/auth/login`, {
    data: { schoolId: 'memory-browser', username: 'teacher', password }, headers: { origin: base }, timeout,
  })
  assert.equal(login.status(), 200)
  const { id, schoolId, displayName } = (await login.json()).user
  await context.addInitScript(user => {
    localStorage.setItem('physicsos.auth.user', JSON.stringify(user))
    localStorage.setItem('physicsos.chat-search-enabled', 'false')
  }, { id, schoolId })
  const previous = await context.request.get(base + api, { timeout })
  assert(previous.ok())
  for (const item of (await previous.json()).items) {
    assert.equal(item.title, '讲题偏好')
    assert(['先给提示再讲解。', '先给结论再解释。'].includes(item.content))
    const query = new URLSearchParams({ expectedVersion: String(item.version), operationId: randomUUID() })
    const removed = await context.request.delete(base + api + '/' + item.id + '?' + query, {
      headers: { origin: base }, timeout,
    })
    assert.equal(removed.status(), 204)
  }
  async function home(viewport = { width: 1440, height: 900 }) {
    await page?.close()
    page = await context.newPage()
    await page.setViewportSize(viewport)
    await page.goto(base + '/#/', { waitUntil: 'domcontentloaded', timeout })
    await expect(page.getByText(`欢迎回来，${displayName}。接下来想探究什么？`, { exact: true })).toBeVisible({ timeout })
    await expect(page.locator('#startup')).toHaveCount(0, { timeout })
    await expect(page.locator('[data-composer-input]')).toBeVisible({ timeout })
  }
  async function send(text, reply) {
    const composer = page.locator('[data-composer-input]')
    const sendButton = page.locator('[data-composer-send]')
    await expect(async () => {
      await composer.fill(text, { timeout })
      await expect(composer).toHaveValue(text, { timeout: 2_000 })
      await expect(sendButton).toBeEnabled({ timeout: 2_000 })
    }).toPass({ timeout })
    const [run] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname.endsWith('/runs'), { timeout }),
      sendButton.click({ timeout }),
    ])
    assert.equal(run.status(), 202)
    await expect(page.getByText(reply, { exact: true })).toBeVisible({ timeout })
    return run.request().postDataJSON()
  }

  await home()
  await send('记住：先给提示再讲解。', '已记住。可以在「自定义 → 记忆」中编辑或遗忘。')
  passed('chat-save')
  await home()
  await send('什么是惯性？', '先想一想：物体会保持原来的运动状态。')
  passed('fresh-session-recall')

  await page.goto(`${base}/#/customizations`, { waitUntil: 'domcontentloaded', timeout })
  await page.getByRole('button', { name: /记忆 Memory/ }).click({ timeout })
  await page.getByRole('button', { name: '编辑', exact: true }).click({ timeout })
  const edit = page.getByRole('dialog', { name: '编辑记忆' })
  await edit.getByLabel('记忆内容').fill('先给结论再解释。')
  await edit.getByRole('button', { name: '保存修改' }).click()
  await expect(edit).toHaveCount(0, { timeout })
  const list = await context.request.get(base + api, { timeout })
  const [record] = (await list.json()).items
  assert.equal(record.version, 2)
  assert.equal(record.content, '先给结论再解释。')
  passed('versioned-edit')
  await home()
  await send('什么是惯性？', '结论：惯性不是一种力。')
  passed('recall-updated-version')

  await home({ width: 390, height: 844 })
  await page.getByRole('button', { name: /^选择上下文/ }).click({ timeout })
  await page.getByRole('checkbox', { name: '本轮不使用长期记忆' }).check()
  await page.keyboard.press('Escape')
  const turn = await send('什么是惯性？', '惯性是物体保持原来运动状态的性质。')
  assert.equal(turn.memoryMode, 'off')
  assert.equal(turn.contextScope, 'auto')
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.screenshot({ path: '/evidence/pi-memory-mobile.png' })
  passed('mobile-turn-opt-out')

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${base}/#/customizations`, { waitUntil: 'domcontentloaded', timeout })
  const tab = page.getByRole('button', { name: /记忆 Memory/ })
  await tab.click({ timeout })
  await page.getByRole('button', { name: '遗忘', exact: true }).click({ timeout })
  await page.getByRole('dialog', { name: '遗忘记忆' }).getByRole('button', { name: '确认遗忘' }).click()
  await expect(page.getByRole('heading', { name: '讲题偏好' })).toHaveCount(0, { timeout })
  await home()
  const after = await send('什么是惯性？', '惯性是物体保持原来运动状态的性质。')
  assert.equal(after.memoryMode, undefined)
  passed('forget-prevents-recall')
  await page.screenshot({ path: '/evidence/pi-memory-desktop.png' })
  await writeFile('/evidence/pi-memory-browser.json', JSON.stringify({ browser: browser.version(), passed: results }, null, 2) + '\n')
} catch (error) {
  await page?.screenshot({ path: '/evidence/pi-memory-failed.png', timeout: 10_000 }).catch(() => undefined)
  await writeFile('/evidence/pi-memory-browser-partial.json', JSON.stringify({ passed: results }, null, 2) + '\n')
  throw error
} finally {
  await browser.close()
}
