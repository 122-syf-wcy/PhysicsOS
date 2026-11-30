/**
 * v5《一束光》阶段 0：线上产品只读检查（1x 截图 + 页面文字），用来定分镜，不是成片素材。
 *
 *   ssh root@<server> 'cat /opt/physicsos/.env.admin_password' | node scripts/v5-audit.mjs [--only=home,ec,labs,chat] [--headed]
 *
 * 登录：密码只从 stdin 进来，只发给线上认证接口；会话 Cookie 只留在内存里的浏览器上下文，不落盘、不打印。
 * 副作用：打开实验模板会在「最近空间」新增条目；不发送新对话、不新建试卷、不改任何配置。
 * 输出：/tmp/onebeam-audit/（不入库）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'

const OUT = '/tmp/onebeam-audit'
mkdirSync(OUT, { recursive: true })
const BASE = 'https://physics.dongsiwei.com'
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',')
const HEADED = process.argv.includes('--headed')
const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`)

const password = (await new Promise((r) => { let s = ''; process.stdin.on('data', (d) => (s += d)); process.stdin.on('end', () => r(s)) })).trim()
const res = await fetch(`${BASE}/physicsos/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.PROMO_USER || 'PhysicsOS', password }) })
log(`login ${res.status}`)
if (!res.ok) process.exit(1)
const cookies = (res.headers.getSetCookie?.() ?? []).map((c) => {
  const [pair, ...attrs] = c.split(';').map((s) => s.trim()); const [name, ...v] = pair.split('=')
  const a = Object.fromEntries(attrs.map((x) => { const [k, ...vv] = x.split('='); return [k.toLowerCase(), vv.join('=') || true] }))
  return { name, value: v.join('='), domain: 'physics.dongsiwei.com', path: a.path || '/', expires: a['max-age'] ? Math.floor(Date.now() / 1000) + Number(a['max-age']) : -1,
    httpOnly: !!a.httponly, secure: !!a.secure, sameSite: (a.samesite && { strict: 'Strict', lax: 'Lax', none: 'None' }[String(a.samesite).toLowerCase()]) || 'Lax' }
})

// 新版 headless（完整 Chromium + Metal）可以渲染沙箱 iframe 里的 WebGL；渲不出来再用 --headed
const browser = await chromium.launch({ channel: 'chromium', headless: !HEADED, args: ['--ignore-gpu-blocklist', '--use-angle=metal', '--enable-gpu'] })
const context = await browser.newContext({ storageState: { cookies, origins: [] }, viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, colorScheme: 'light', locale: 'zh-CN' })
const page = await context.newPage()
const texts = {}
const shot = async (name) => { await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'disabled', caret: 'hide' }).catch((e) => log(`  shot ${name} failed: ${e.message.split('\n')[0]}`)); log(`shot ${name}`) }
const dump = async (name) => { texts[name] = await page.evaluate(() => document.body.innerText.replace(/\n{2,}/g, '\n').slice(0, 14000)).catch(() => ''); writeFileSync(path.join(OUT, 'texts.json'), JSON.stringify(texts, null, 1)) }
const wait = (ms) => page.waitForTimeout(ms)
const visible = (loc, timeout = 30_000) => loc.first().waitFor({ state: 'visible', timeout }).then(() => true).catch(() => false)
const nav = async (label, marker) => {
  for (let i = 0; i < 3; i++) {
    await page.getByRole('button', { name: label, exact: true }).first().click().catch(() => {})
    if (!marker || await visible(page.getByText(marker, { exact: false }), 45_000)) { await wait(2500); return true }
    log(`  ${label}: no "${marker}" yet, retry`)
  }
  return false
}
const section = async (name, fn) => { if (ONLY && !ONLY.includes(name)) return; try { await fn(); log(`${name} done`) } catch (e) { log(`${name} FAILED: ${e.message.split('\n')[0]}`) } }
const status = () => page.evaluate(() => document.querySelector('[data-community-status]')?.getAttribute('data-community-status') ?? 'none')

const t0 = Date.now()
await page.goto(BASE, { timeout: 180_000 })
for (let i = 0; i < 6; i++) { await wait(350); await page.screenshot({ path: path.join(OUT, `splash-${i}.png`) }).catch(() => {}) }
await visible(page.getByRole('button', { name: '物理实验室', exact: true }), 180_000)
log(`app ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
await wait(7000)
log(`gpu: ${await page.evaluate(() => { const c = document.createElement('canvas'); const gl = c.getContext('webgl2') || c.getContext('webgl'); if (!gl) return 'no webgl'; const e = gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'webgl ok' })}`)

await section('home', async () => { await nav('首页', '探索一个物理世界'); await wait(1500); await shot('home'); await dump('home') })

await section('ec', async () => {
  await nav('物理实验室', '实验中心'); await wait(1500); await shot('ec'); await dump('ec')
  await page.getByText('所有实验', { exact: true }).first().scrollIntoViewIfNeeded(); await wait(800); await shot('ec-all')
})

const LABS = [
  ['average-speed', '测量平均速度'], ['incline', '斜面运动'], ['flux', '磁通量变化产生感应电动势'], ['bar', '导体棒切割磁感线'],
  ['lens', '凸透镜成像规律'], ['tir', '全反射'], ['pinhole', '小孔成像'], ['energy', '动能与势能的转化'],
]
await section('labs', async () => {
  for (const [id, title] of LABS) {
    try {
      await nav('物理实验室', '实验中心'); await wait(1200)
      const card = page.getByText(title, { exact: true })
      await card.first().scrollIntoViewIfNeeded({ timeout: 15_000 }); await wait(500); await card.first().click()
      if (!await visible(page.getByText('检查器', { exact: true }), 60_000)) { log(`  ${title}: no inspector`); await shot(`lab-${id}-noinspector`); continue }
      let s = 'none'
      for (let i = 0; i < 45; i++) { s = await status(); if (s === 'ready' || s === 'failed') break; await wait(1000) }
      log(`  ${title}: stage status = ${s}`)
      await wait(2500); await shot(`lab-${id}-0`); await dump(`lab-${id}`)
      const run = page.getByRole('button', { name: /^运行|运行$|播放/ })
      if (await visible(run, 4000)) { await run.first().click().catch(() => {}); await wait(1500); await shot(`lab-${id}-1`); await wait(2500); await shot(`lab-${id}-2`) }
      else log(`  ${title}: no run button by role; buttons = ${(await page.getByRole('button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.textContent?.trim()).filter(Boolean).slice(0, 60))).join(' | ').slice(0, 600)}`)
    } catch (e) { log(`  ${title}: ${e.message.split('\n')[0]}`) }
  }
})

await section('chat', async () => {
  await nav('首页', '探索一个物理世界'); await wait(800)
  const item = page.getByText('为什么洛伦兹力不做功', { exact: false })
  if (await visible(item, 8000)) { await item.first().click({ timeout: 15_000 }); await wait(7000); await shot('chat'); await dump('chat'); await page.mouse.move(1100, 500); await page.mouse.wheel(0, -3000); await wait(1500); await shot('chat-up') }
  else log('  no existing 洛伦兹力 conversation in the sidebar')
})

await browser.close()
log('all done')
