import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'
import { createCoursewarePortSession } from '../../../packages/product-ui/src/client/courseware/protocol.ts'
import { decks, stages } from './decks.mjs'

const hosted = new URL('./hosted/', import.meta.url)
const read = name => readFile(new URL(name, hosted))
const sha256 = (bytes, encoding = 'hex') => createHash('sha256').update(bytes).digest(encoding)
const stage = { width: 1280, height: 720 }
const origin = 'http://127.0.0.1:41735'
const nonce = 'local_courseware_test'
const manifest = JSON.parse(await read('approved-courseware.json'))
assert.deepEqual(Object.keys(manifest).sort(), ['decks', 'schemaVersion'])
assert.equal(manifest.schemaVersion, 1)
assert.deepEqual(manifest.decks.map(entry => entry.file), decks.map(deck => `${deck.id}.html`))

const browser = await chromium.launch()
const failures = []
const active = frame => frame.locator('.slide.active')
const bench = frame => frame.locator('[data-lab-scene]')
const frames = async frame => Number(await bench(frame).getAttribute('data-frames'))

async function fit(frame, viewport, state) {
  const layout = await frame.locator('.stage-frame').evaluate(element => {
    const canvas = element.querySelector('.stage'), slide = element.querySelector('.active')
    const { x, y, width, height } = element.getBoundingClientRect()
    const footer = slide.querySelector('.slide-meta').getBoundingClientRect()
    const content = slide.querySelector('.slide-content').getBoundingClientRect()
    return { rect: { x, y, width, height }, logical: [canvas.offsetWidth, canvas.offsetHeight, slide.offsetWidth, slide.offsetHeight],
      contentBottom: content.bottom, footerTop: footer.top, scrollX, scrollY }
  })
  const scale = Math.min(viewport.width / stage.width, viewport.height / stage.height)
  const width = stage.width * scale, height = stage.height * scale
  const expected = { x: (viewport.width - width) / 2, y: (viewport.height - height) / 2, width, height }
  for (const key of Object.keys(expected)) assert.ok(Math.abs(layout.rect[key] - expected[key]) < .03, JSON.stringify({ key, layout, expected }))
  assert.deepEqual(layout.logical, [1280, 720, 1280, 720])
  assert.ok(layout.contentBottom < layout.footerTop, 'Slide content overlaps footer')
  assert.deepEqual([layout.scrollX, layout.scrollY], [0, 0])
  assert.deepEqual(state.stage, { ...stage, rect: layout.rect, scale: layout.rect.width / stage.width })
}

async function pixels(frame, canvas) {
  const png = await canvas.screenshot()
  return frame.evaluate(async base64 => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], { type: 'image/png' }))
    const bitmap = document.createElement('canvas')
    bitmap.width = 80; bitmap.height = 48
    const ctx = bitmap.getContext('2d')
    ctx.drawImage(image, 0, 0, bitmap.width, bitmap.height)
    image.close()
    const rgba = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data
    let foreground = 0
    for (let i = 0; i < rgba.length; i += 4) if ([0, 1, 2].reduce((total, k) => total + Math.abs(rgba[i + k] - rgba[k]), 0) > 32) foreground++
    return foreground / (bitmap.width * bitmap.height)
  }, png.toString('base64'))
}

async function connect(page, entry, html) {
  // Local-only iframe fixture. Run the emitted file verbatim, under its registry CSP.
  const contentUrl = new URL(`/deck/${entry.file}`, origin)
  contentUrl.search = new URLSearchParams({ cwNonce: nonce, parentOrigin: origin })
  const csp = `default-src 'none'; script-src ${entry.scriptHashes.map(hash => `'${hash}'`).join(' ')}; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.href === origin + '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>iframe { position:fixed; inset:0; width:100%; height:100%; border:0 }</style><iframe sandbox="allow-scripts" id="deck"></iframe>' })
    if (url.origin === origin && url.pathname === contentUrl.pathname) return route.fulfill({ contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': csp }, body: html })
    failures.push(`Unexpected request: ${url.href}`)
    return route.abort()
  })
  page.on('pageerror', error => failures.push(error.message))
  page.on('console', message => { if (message.type() === 'error') failures.push(message.text()) })
  await page.goto(origin)
  await page.evaluate(url => {
    const child = document.querySelector('#deck')
    window.ready = []
    window.addEventListener('message', event => window.ready.push({ sameSource: event.source === child.contentWindow, origin: event.origin, data: event.data }))
    child.src = url
  }, contentUrl.href)
  const frame = page.frame({ url: contentUrl.href }) ?? await page.waitForEvent('framenavigated', frame => frame.url() === contentUrl.href)
  const handshake = { type: 'courseware/connect', protocol: 1, nonce }
  await expect.poll(() => page.evaluate(() => window.ready)).toEqual([{ sameSource: true, origin: 'null', data: { ...handshake, type: 'courseware/ready' } }])
  // Vary source and origin independently before transferring the real parent channel.
  await frame.evaluate(({ data, origin }) => {
    for (const sender of [{ source: window.parent, origin: 'http://127.0.0.1:41736' }, { source: window, origin }]) {
      const { port1, port2 } = new MessageChannel()
      window.dispatchEvent(new MessageEvent('message', { ...sender, data, ports: [port2] }))
      port1.close()
    }
  }, { data: handshake, origin })
  await page.evaluate(data => {
    const child = document.querySelector('#deck').contentWindow
    window.messages = []; window.rejectedMessages = []
    const send = (data, count, inbox) => {
      const channels = Array.from({ length: count }, () => new MessageChannel())
      channels.forEach(channel => { channel.port1.onmessage = event => inbox.push(event.data) })
      // An opaque child can only be targeted with '*'; it checks the sender's exact origin.
      child.postMessage(data, '*', channels.map(channel => channel.port2))
      return channels[0]?.port1
    }
    send({ ...data, nonce: 'wrong' }, 1, window.rejectedMessages)
    send({ ...data, extra: true }, 1, window.rejectedMessages)
    send(data, 0, window.rejectedMessages)
    send(data, 2, window.rejectedMessages)
    window.port = send(data, 1, window.messages)
    send(data, 1, window.rejectedMessages)
  }, handshake)

  let state, cursor = 0
  const outgoing = []
  const presentation = { mode: 'slides', adapterVersion: 'local-test', slideIds: entry.slideIds, ...stage }
  const session = createCoursewarePortSession({ presentation, post: data => outgoing.push(data), onState: value => { state = value }, onError: error => failures.push(error.message), onFullscreen: () => assert.fail('Unexpected fullscreen'), onClose: () => {} })
  const inbox = () => page.evaluate(() => window.messages)
  async function receive(count) {
    await expect.poll(async () => (await inbox()).length).toBeGreaterThanOrEqual(cursor + count)
    const received = (await inbox()).slice(cursor)
    cursor += received.length
    received.forEach(data => session.receive(data))
    assert.ok(state)
    return received
  }
  await receive(1)
  async function command(name, slideId, ok = true) {
    const done = session.command(name, slideId).then(() => undefined, error => error)
    const data = outgoing.shift()
    assert.ok(data, `${name}: no command posted`)
    await page.evaluate(data => window.port.postMessage(data), data)
    const replies = await receive(2)
    assert.deepEqual(replies.map(reply => reply.type), ['courseware/ack', 'courseware/state'])
    assert.equal(replies[0].requestId, data.requestId)
    assert.equal(replies[0].ok, ok)
    if (ok) assert.equal(await done, undefined)
    else assert.ok((await done) instanceof Error)
    return state
  }
  return { frame, state: () => state, command, update: async () => { await receive(1); return state }, session }
}

try {
  for (const [index, entry] of manifest.decks.entries()) {
    const { id } = decks[index]
    assert.deepEqual(Object.keys(entry).sort(), ['bytes', 'coverFile', 'coverSha256', 'file', 'height', 'scriptHashes', 'sha256', 'slideIds', 'width'])
    assert.deepEqual([entry.width, entry.height], [stage.width, stage.height])
    assert.deepEqual(entry.slideIds, stages.map(([key]) => `${id}-${key}`))
    const html = await read(entry.file), cover = await read(entry.coverFile)
    assert.equal(entry.bytes, html.length)
    assert.equal(entry.sha256, sha256(html))
    assert.equal(entry.coverFile, `${id}-cover.png`)
    assert.equal(entry.coverSha256, sha256(cover))
    assert.equal(cover.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.deepEqual([cover.readUInt32BE(16), cover.readUInt32BE(20)], [1280, 720])

    const viewport = { width: 1350, height: 740 }
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1, reducedMotion: 'no-preference', hasTouch: true })
    const player = await connect(page, entry, html)
    const { frame, command, update } = player
    await frame.evaluate(() => document.fonts.ready)
    const scripts = await frame.locator('script').allTextContents()
    assert.equal(scripts.length, 1)
    assert.deepEqual(entry.scriptHashes, scripts.map(script => `sha256-${sha256(script, 'base64')}`))
    await expect(frame.locator('script[src], a[href], nav, .topbar, .player-controls')).toHaveCount(0)
    await expect(active(frame)).toHaveAttribute('data-slide-id', entry.slideIds[0])
    assert.deepEqual(player.state().slides.map(slide => slide.id), entry.slideIds)
    assert.ok(player.state().slides.every(slide => slide.title.length > 0))
    await page.evaluate(() => {
      const data = { type: 'courseware/command', protocol: 1, seq: 1000, requestId: 'invalid', command: 'next' }
      window.port.postMessage({ ...data, extra: true })
      window.port.postMessage({ ...data, protocol: 2 })
      window.port.postMessage({ ...data, command: 'goto' })
      window.port.postMessage({ ...data, seq: 0 })
    })
    assert.equal((await command('not-a-command', undefined, false)).index, 0)
    assert.equal((await command('prev')).index, 0)
    assert.equal((await command('next')).index, 1)
    assert.equal((await command('prev')).index, 0)
    for (const slideId of entry.slideIds) {
      const state = await command('goto', slideId)
      await expect(active(frame)).toHaveAttribute('data-slide-id', slideId)
      await fit(frame, viewport, state)
    }
    assert.equal((await command('next')).index, entry.slideIds.length - 1)
    assert.equal((await command('outline')).interactive, false)
    await expect(frame.locator('#slide-directory')).toBeVisible()
    await frame.locator(`[data-goto="${id}-lab"]`).click()
    assert.deepEqual([(await update()).slideId, player.state().interactive], [`${id}-lab`, true])
    assert.equal((await command('notes')).interactive, false)
    await expect(frame.locator('#teacher-notes')).toBeVisible()
    await frame.locator('[data-action=notes-close]').press('Escape')
    assert.equal((await update()).interactive, true)
    assert.equal((await command('stop-audio')).slideId, `${id}-lab`)
    await command('motion')
    await expect(frame.locator('body')).toHaveClass('motion-off')
    await command('motion')
    await expect(frame.locator('body')).not.toHaveClass('motion-off')

    const lab = bench(frame), canvas = lab.locator('canvas')
    await expect(lab).toHaveAttribute('data-webgl', 'ready')
    assert.ok(Number(await lab.getAttribute('data-render-calls')) > 20)
    const desktopFill = await pixels(frame, canvas)
    assert.ok(desktopFill > .07 && desktopFill < .91, `${id}: desktop WebGL foreground ${desktopFill}`)
    const oldSize = await canvas.evaluate(element => [element.width, element.height])
    const mobile = { width: 390, height: 844 }
    await page.setViewportSize(mobile)
    const resized = await update()
    await fit(frame, mobile, resized)
    assert.deepEqual((await command('state')).stage, resized.stage)
    const newSize = await canvas.evaluate(element => [element.width, element.height])
    assert.ok(newSize[0] < oldSize[0] && newSize[1] < oldSize[1])
    const mobileFill = await pixels(frame, canvas)
    assert.ok(mobileFill > .07 && mobileFill < .91, `${id}: mobile WebGL foreground ${mobileFill}`)
    const camera = await lab.getAttribute('data-camera')
    await frame.locator('[data-scene-view=side]').tap()
    await expect.poll(() => lab.getAttribute('data-camera')).not.toBe(camera)

    if (id === 'crystal-melting') {
      await frame.locator('[data-thermal-sample="84"]').tap()
      await expect(frame.locator('#thermal-temp')).toHaveText('0.0 °C')
      await frame.locator('[data-action=thermal-play]').click()
      await expect.poll(() => frame.locator('#thermal-time').inputValue()).not.toBe('84')
    } else if (id === 'convex-lens') {
      await frame.locator('[data-lens-sample="5"]').tap()
      await expect(frame.locator('#lens-image-distance')).toHaveText('−10.0 cm')
    } else if (id === 'buoyancy') {
      await frame.locator('[data-depth-sample="10"]').tap()
      await expect(frame.locator('#buoyancy-scale')).toHaveText('1.666 N')
      const summary = frame.locator('.lab-data summary')
      await summary.tap()
      assert.equal((await update()).interactive, false)
      await summary.press('Escape')
      assert.equal((await update()).interactive, true)
    } else {
      await frame.locator('[data-circuit-mode=parallel]').tap()
      await expect(frame.locator('#circuit-current')).toHaveText('0.90 A')
    }
    await command('next')
    const lastFrame = await frames(frame), lastTime = id === 'crystal-melting' ? await frame.locator('#thermal-time').inputValue() : null
    await page.waitForTimeout(200)
    assert.equal(await frames(frame), lastFrame, `${id}: off-slide renderer is still running`)
    if (lastTime !== null) assert.equal(await frame.locator('#thermal-time').inputValue(), lastTime)
    assert.deepEqual(await page.evaluate(() => window.rejectedMessages), [])
    if (index === 0) {
      // Simulate bfcache entry while keeping the document available for assertions.
      await frame.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
      const before = await page.evaluate(() => {
        window.port.postMessage({ type: 'courseware/command', protocol: 1, seq: 1000, requestId: 'closed', command: 'next' })
        return window.messages.length
      })
      await page.waitForTimeout(150)
      assert.equal(await page.evaluate(() => window.messages.length), before, 'Port must be closed on pagehide')
    }
    player.session.close()
    await page.close()
    console.log(`PASS ${id}: registry, strict CSP, nine slides, command/ack, resize and real desktop/mobile WebGL`)
  }
  assert.deepEqual(failures, [])
  console.log('PASS: local hosted files only; no platform, uploads, or external requests')
} finally { await browser.close() }
