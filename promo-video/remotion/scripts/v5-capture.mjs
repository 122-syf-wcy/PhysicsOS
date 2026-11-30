/**
 * v5《一束光》阶段 4：线上正式环境成片素材（2x，只读）。
 *
 *   ssh root@<server> 'cat /opt/physicsos/.env.admin_password' | node scripts/v5-capture.mjs [--only=home,ec,incline,pinhole,flux,transformer,bar,chat] [--headed]
 *
 * 登录：密码只从 stdin 进来，只发给线上认证接口；会话 Cookie 只留在内存里的浏览器上下文，不落盘、不打印。
 * 只读：不发送新对话、不新建试卷、不改任何配置。已知副作用：打开实验模板会在「最近实验」新增条目。
 * 实验画面：时间轴是 <input type=range>，逐帧 seek 到确定的仿真时刻再截（每一帧都是引擎的真实状态）；
 *           三维视角用真实的鼠标拖动旋转。
 * 输出：public/v5/live/（图片不入库）+ layout.json（元素位置，CSS px，1920×1080 视口）。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const here = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(here, '../public/v5/live')
mkdirSync(OUT, { recursive: true })
const BASE = 'https://physics.dongsiwei.com'
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',')
const HEADED = process.argv.includes('--headed')
const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`)
const layoutPath = path.join(OUT, 'layout.json')
const layout = existsSync(layoutPath) ? JSON.parse(readFileSync(layoutPath, 'utf8')) : {}
const save = () => writeFileSync(layoutPath, JSON.stringify(layout, null, 1) + '\n')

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

const browser = await chromium.launch({ channel: 'chromium', headless: !HEADED, args: ['--ignore-gpu-blocklist', '--use-angle=metal', '--enable-gpu'] })
const context = await browser.newContext({ storageState: { cookies, origins: [] }, viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2, colorScheme: 'light', locale: 'zh-CN' })
const page = await context.newPage()
const wait = (ms) => page.waitForTimeout(ms)
const visible = (loc, timeout = 30_000) => loc.first().waitFor({ state: 'visible', timeout }).then(() => true).catch(() => false)
const box = async (loc) => {
  const b = await loc.first().boundingBox({ timeout: 6000 }).catch(() => null)
  return b ? { x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10, w: Math.round(b.width * 10) / 10, h: Math.round(b.height * 10) / 10 } : null
}
const shot = async (name) => { await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'disabled', caret: 'hide' }).catch((e) => log(`  shot ${name} failed: ${e.message.split('\n')[0]}`)); log(`shot ${name}`) }
const jpg = async (file, clip) => { await page.screenshot({ path: path.join(OUT, file), type: 'jpeg', quality: 93, clip, caret: 'hide' }) }
const nav = async (label, marker) => {
  for (let i = 0; i < 3; i++) {
    await page.getByRole('button', { name: label, exact: true }).first().click().catch(() => {})
    if (!marker || await visible(page.getByText(marker, { exact: false }), 45_000)) { await wait(2500); return true }
    log(`  ${label}: no "${marker}" yet, retry`)
  }
  return false
}
const section = async (name, fn) => { if (ONLY && !ONLY.includes(name)) return; try { await fn(); save(); log(`${name} done`) } catch (e) { save(); log(`${name} FAILED: ${e.message.split('\n')[0]}`) } }
const status = () => page.evaluate(() => document.querySelector('[data-community-status]')?.getAttribute('data-community-status') ?? 'none')
const reconnecting = () => page.getByText('重新连接中', { exact: false }).first().isVisible().catch(() => false)
/** 等视口内（或某个元素内）的 <img> 都解码完：线上图片走懒加载，本机拉取慢，不等会拍到空白缩略图。 */
const imagesReady = async (loc, timeout = 25_000) => {
  const t = Date.now()
  for (;;) {
    const pending = await (loc ?? page.locator('body')).evaluate((root) => [...root.querySelectorAll('img')].filter((im) => {
      const r = im.getBoundingClientRect()
      return r.width > 4 && r.bottom > 0 && r.top < innerHeight && !(im.complete && im.naturalWidth > 0)
    }).length).catch(() => 0)
    if (!pending) return true
    if (Date.now() - t > timeout) { log(`  images still pending: ${pending}`); return false }
    await wait(300)
  }
}

const t0 = Date.now()
// 线上首屏资源从本机拉取很慢（实测 2–4 分钟），不等 load 事件，只等应用自己的导航出现
let ready = false
for (let attempt = 0; attempt < 2 && !ready; attempt++) {
  await page.goto(BASE, { timeout: 120_000, waitUntil: 'commit' }).catch((e) => log(`  goto: ${e.message.split('\n')[0]}`))
  ready = await visible(page.getByRole('button', { name: '物理实验室', exact: true }), 420_000)
  if (!ready) log('  app not ready after 7 min, reloading')
}
if (!ready) { await browser.close(); log('app never became ready'); process.exit(1) }
log(`app ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
await wait(7000)

await section('home', async () => {
  await nav('首页', '探索一个物理世界'); await wait(2500)
  for (let i = 0; i < 20 && await reconnecting(); i++) await wait(1500)
  await imagesReady(); await wait(1500)
  await shot('home')
  layout.home = {
    hero: await box(page.getByText('探索一个物理世界', { exact: true })),
    wordmark: await box(page.getByText('探索未至之境', { exact: true })),
    labCard: await box(page.getByText('选一个实验，调整参数', { exact: false })),
    reconnecting: await reconnecting(),
  }
})

await section('ec', async () => {
  await nav('物理实验室', '实验中心'); await wait(2500)
  await imagesReady(); await wait(800)
  await shot('ec')
  layout.ec = {
    title: await box(page.getByText('实验中心', { exact: true })),
    count: await box(page.getByText('76', { exact: true })),
    countLabel: await box(page.getByText('可用实验', { exact: true })),
    countText: await page.getByText('可用实验', { exact: true }).first().locator('xpath=ancestor::*[1]').innerText().catch(() => ''),
    allTitle: await box(page.getByText('所有实验', { exact: true })),
  }
  await page.getByText('所有实验', { exact: true }).first().evaluate((el) => el.scrollIntoView({ block: 'start' })); await wait(1000)
  await imagesReady(); await wait(500)
  await shot('ec-grid')
  mkdirSync(path.join(OUT, 'cards'), { recursive: true })
  const cards = page.locator('button[data-template-id]:not([data-reason])')
  const n = await cards.count()
  log(`  cards: ${n}`)
  layout.ec.cards = []
  for (let i = 0; i < n; i++) {
    const c = cards.nth(i)
    const id = (await c.getAttribute('data-template-id')) ?? `card-${i}`
    const cls = (await c.getAttribute('class')) ?? ''
    const subject = cls.match(/subject-([a-z-]+)/)?.[1] ?? ''
    const stage = (await c.getAttribute('data-stage')) ?? ''
    const text = (await c.innerText()).split('\n').map((s) => s.trim()).filter(Boolean)
    await c.scrollIntoViewIfNeeded(); await wait(90)
    await imagesReady(c, 20_000); await wait(60)
    const b = await box(c)
    try { await c.screenshot({ path: path.join(OUT, 'cards', `${id}.png`), animations: 'disabled' }); layout.ec.cards.push({ id, subject, stage, text, w: b?.w, h: b?.h }) }
    catch (e) { log(`  card miss ${id}: ${e.message.split('\n')[0]}`) }
  }
  log(`  cards saved: ${layout.ec.cards.length}`)
})

/** 打开实验中心里的一个模板，等三维舞台 ready。 */
const openLab = async (title) => {
  for (let attempt = 0; attempt < 2; attempt++) {
    await nav('物理实验室', '实验中心'); await wait(1200)
    const card = page.locator('button[data-template-id]:not([data-reason])').filter({ hasText: title }).first()
    await card.scrollIntoViewIfNeeded({ timeout: 15_000 }); await wait(500); await card.click()
    if (!await visible(page.getByText('检查器', { exact: true }), 60_000)) { log(`  ${title}: no inspector (attempt ${attempt + 1})`); continue }
    let s = 'none'
    for (let i = 0; i < 60; i++) { s = await status(); if (s === 'ready' || s === 'failed') break; await wait(1000) }
    log(`  ${title}: stage status = ${s}`)
    if (s === 'ready') { await wait(3000); return true }
  }
  return false
}
const slider = () => page.locator('input[type=range][aria-valuetext*=" / "]').first()
const seek = async (t) => {
  await slider().evaluate((el, v) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }))
  }, t)
}
const labBoxes = async () => {
  const host = await box(page.locator('[data-community-status]'))
  return {
    host,
    slider: await box(slider()),
    inspector: await box(page.getByText('检查器', { exact: true })),
    badge: await box(page.getByText('引擎已验证', { exact: true })),
    valuetext: await slider().getAttribute('aria-valuetext').catch(() => null),
  }
}
/** 中间一栏（视角页签 + 三维舞台 + 读数条 + 时间轴 + 数据面板）的截取范围。 */
const centerClip = (host) => ({ x: Math.max(0, Math.floor(host.x - 8)), y: Math.max(0, Math.floor(host.y - 64)), width: Math.ceil(host.w + 16), height: 1080 - Math.max(0, Math.floor(host.y - 64)) })

const seekSeq = async (id, { from, to, step }) => {
  const dir = path.join(OUT, 'seq', id); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true })
  const host = (await labBoxes()).host
  const clip = centerClip(host)
  const frames = []
  for (let i = 0, t = from; t <= to + 1e-9; i++, t = from + i * step) {
    await seek(Number(t.toFixed(4))); await wait(110)
    await jpg(`seq/${id}/f_${String(i).padStart(3, '0')}.jpg`, clip)
    frames.push(Number(t.toFixed(4)))
    if (i % 25 === 0) log(`  ${id} seek ${t.toFixed(2)}s → ${await slider().getAttribute('aria-valuetext').catch(() => '?')}`)
  }
  return { clip, times: frames }
}
const orbitSeq = async (id, { n, dx, dy = 0 }) => {
  const dir = path.join(OUT, 'orbit', id); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true })
  const host = (await labBoxes()).host
  const clip = centerClip(host)
  const cx = host.x + host.w * 0.5, cy = host.y + host.h * 0.55
  await page.mouse.move(cx, cy); await wait(200)
  await jpg(`orbit/${id}/f_000.jpg`, clip)
  await page.mouse.down(); await wait(80)
  for (let i = 1; i <= n; i++) {
    await page.mouse.move(cx + dx * i, cy + dy * i, { steps: 2 }); await wait(90)
    await jpg(`orbit/${id}/f_${String(i).padStart(3, '0')}.jpg`, clip)
  }
  await page.mouse.up(); await wait(300)
  await page.mouse.move(host.x + host.w + 60, 30)
  return { clip, n: n + 1, dx, dy }
}

await section('incline', async () => {
  if (!await openLab('斜面运动')) throw new Error('stage not ready')
  await seek(0); await wait(800)
  await shot('lab-incline'); layout.incline = await labBoxes()
  layout.incline.texts = await page.evaluate(() => document.body.innerText.replace(/\n{2,}/g, '\n').slice(0, 6000))
  layout.incline.seq = await seekSeq('incline', { from: 0, to: 4.2, step: 0.04 })
  await shot('lab-incline-end')
  await seek(0); await wait(400)
})

await section('pinhole', async () => {
  if (!await openLab('小孔成像')) throw new Error('stage not ready')
  await shot('lab-pinhole'); layout.pinhole = await labBoxes()
  layout.pinhole.texts = await page.evaluate(() => document.body.innerText.replace(/\n{2,}/g, '\n').slice(0, 6000))
  layout.pinhole.orbit = await orbitSeq('pinhole', { n: 70, dx: 3.2, dy: 0.25 })
  await shot('lab-pinhole-end')
})

await section('flux', async () => {
  if (!await openLab('磁通量变化产生感应电动势')) throw new Error('stage not ready')
  await seek(0); await wait(800)
  await shot('lab-flux'); layout.flux = await labBoxes()
  layout.flux.texts = await page.evaluate(() => document.body.innerText.replace(/\n{2,}/g, '\n').slice(0, 6000))
  layout.flux.seq = await seekSeq('flux', { from: 0, to: 4.5, step: 0.05 })
  await shot('lab-flux-end')
  await seek(0); await wait(400)
  layout.flux.orbit = await orbitSeq('flux', { n: 60, dx: 3.2, dy: 0.25 })
})

/** 备选的电磁感应实验（成片里「法拉第的线圈」用哪个，看实拍画面再定）。 */
const extraLab = (key, title) => section(key, async () => {
  if (!await openLab(title)) throw new Error('stage not ready')
  const hasSlider = await slider().count().catch(() => 0)
  if (hasSlider) { await seek(0); await wait(800) }
  await shot(`lab-${key}`); layout[key] = await labBoxes()
  layout[key].texts = await page.evaluate(() => document.body.innerText.replace(/\n{2,}/g, '\n').slice(0, 6000))
  if (hasSlider) {
    const max = Number(await slider().getAttribute('max').catch(() => '0')) || 0
    log(`  ${key}: timeline max = ${max}`)
    if (max > 0) {
      const to = Math.min(max, 6)
      layout[key].seq = await seekSeq(key, { from: 0, to, step: to / 90 })
      await shot(`lab-${key}-end`)
      await seek(Number((to * 0.35).toFixed(3))); await wait(500)
    }
  }
  layout[key].orbit = await orbitSeq(key, { n: 60, dx: 3.2, dy: 0.25 })
})
await extraLab('transformer', '变压器')
await extraLab('bar', '导体棒切割磁感线')

await section('chat', async () => {
  await nav('首页', '探索一个物理世界'); await wait(800)
  const item = page.getByText('为什么洛伦兹力不做功', { exact: false })
  if (!await visible(item, 8000)) throw new Error('no 洛伦兹力 conversation in the sidebar')
  await item.first().click({ timeout: 15_000 }); await wait(9000)
  for (let i = 0; i < 20 && await reconnecting(); i++) await wait(1500)
  // 对话滚动容器：从「结论」往上找第一个可滚动的祖先
  const probe = page.getByText('校验 passed', { exact: false }).first()
  const info = await probe.evaluate((el) => {
    let p = el.parentElement
    while (p && !(p.scrollHeight > p.clientHeight + 80 && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement
    if (!p) return null
    p.setAttribute('data-v5-scroller', '1')
    const r = p.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height, scrollHeight: p.scrollHeight, clientHeight: p.clientHeight }
  })
  log(`  chat scroller: ${JSON.stringify(info)}`)
  if (!info) throw new Error('no chat scroller')
  const sc = page.locator('[data-v5-scroller]')
  mkdirSync(path.join(OUT, 'chat'), { recursive: true })
  const clip = { x: Math.floor(info.x), y: Math.floor(info.y), width: Math.ceil(info.w), height: Math.ceil(info.h) }
  const strips = []
  const stepPx = Math.floor(info.clientHeight * 0.8)
  for (let i = 0, top = 0; i < 40; i++, top += stepPx) {
    const real = await sc.evaluate((el, v) => { el.scrollTop = v; return el.scrollTop }, top)
    await wait(450)
    await jpg(`chat/s_${String(i).padStart(2, '0')}.jpg`, clip)
    strips.push(real)
    if (real < top - 2) break
  }
  const anchors = {}
  for (const [key, text] of Object.entries({ question: '为什么洛伦兹力不做功？', conclusion: '结论', proof: '引擎里的实证', verify: '物理验证', passed: '校验 passed', conserve: '守恒校验' })) {
    const loc = page.locator('[data-v5-scroller]').getByText(text, { exact: false })
    const n = await loc.count()
    anchors[key] = []
    for (let i = 0; i < Math.min(n, 4); i++) {
      anchors[key].push(await loc.nth(i).evaluate((el) => {
        const sc = document.querySelector('[data-v5-scroller]'); const r = el.getBoundingClientRect(); const s = sc.getBoundingClientRect()
        return { x: r.x - s.x, y: r.y - s.y + sc.scrollTop, w: r.width, h: r.height, text: el.textContent.slice(0, 80) }
      }).catch(() => null))
    }
  }
  layout.chat = { clip, stepPx, strips, scrollHeight: info.scrollHeight, clientHeight: info.clientHeight, anchors, reconnecting: await reconnecting() }
  log(`  chat strips: ${strips.length}, scrollHeight ${info.scrollHeight}`)
})

await browser.close()
save()
log('all done')
