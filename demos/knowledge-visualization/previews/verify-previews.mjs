import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'

const directory = dirname(fileURLToPath(import.meta.url))
const errors = []
const report = { viewports: [], interactions: [], fonts: [], remoteRequests: [] }
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] })
const dimensions = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]
await mkdir(resolve(directory, 'shots'), { recursive: true })
await mkdir(resolve(directory, '.cache/isolated'), { recursive: true })

async function ready(page) {
  await page.waitForFunction(() => document.body.dataset.fontsReady === 'true', null, { timeout: 15000 })
  await page.evaluate(() => Promise.all([...document.images].map(image => image.decode())))
}

async function layout(page, variant, dimensions, number) {
  const result = await page.evaluate(() => {
    const stage = document.getElementById('deckStage')
    const active = document.querySelector('.slide.active')
    const boundary = stage.getBoundingClientRect()
    const scale = boundary.width / 1920
    const outside = []
    const clipped = []
    for (const element of active.querySelectorAll('[data-teaching],button,input,svg,.slide-footer,.masthead')) {
      const style = getComputedStyle(element)
      if (style.display === 'none' || style.visibility === 'hidden' || element.closest('[hidden]')) continue
      const rect = element.getBoundingClientRect()
      if (rect.left < boundary.left - 2 || rect.right > boundary.right + 2 || rect.top < boundary.top - 2 || rect.bottom > boundary.bottom + 2) outside.push(element.id || element.className)
      if (element instanceof HTMLElement && element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 2) clipped.push(element.id || element.className)
    }
    const selector = active.classList.contains('knowledge')
      ? '.knowledge-title,.knowledge-intro,.definition,.frequency-example,.conclusion-row,.slide-footer'
      : active.classList.contains('laboratory')
        ? '.lab-title,.lab-intro,.chart-area,.lab-controls,.slide-footer'
        : '.cover-heading,.cover-topics,.cover-photo,.cover-mascot,.slide-footer'
    const regions = [...active.querySelectorAll(selector)].filter(element => getComputedStyle(element).display !== 'none')
    const overlaps = []
    for (let i = 0; i < regions.length; i++) for (let j = i + 1; j < regions.length; j++) {
      const a = regions[i].getBoundingClientRect()
      const b = regions[j].getBoundingClientRect()
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > scale * 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > scale * 2) overlaps.push([regions[i].className, regions[j].className])
    }
    return {
      width: boundary.width, height: boundary.height, left: boundary.left, top: boundary.top,
      viewportWidth: innerWidth, viewportHeight: innerHeight,
      designWidth: stage.offsetWidth, designHeight: stage.offsetHeight,
      outside, clipped, overlaps,
      scroll: [document.documentElement.scrollWidth > innerWidth, document.documentElement.scrollHeight > innerHeight],
      hiddenSlidesInert: [...document.querySelectorAll('.slide:not(.active)')].every(slide => slide.inert),
    }
  })
  const id = `${variant} / ${number} / ${dimensions.width}×${dimensions.height}`
  report.viewports.push({ id, ...result })
  try {
    assert.equal(result.designWidth, 1920)
    assert.equal(result.designHeight, 1080)
    assert.ok(Math.abs(result.width / result.height - 16 / 9) < 0.003)
    assert.ok(result.left >= -1 && result.top >= -1)
    assert.ok(result.width <= result.viewportWidth + 1 && result.height <= result.viewportHeight + 1)
    assert.deepEqual(result.outside, [], 'content outside stage')
    assert.deepEqual(result.clipped, [], 'horizontally clipped text')
    assert.deepEqual(result.overlaps, [], 'major content areas overlap')
    assert.deepEqual(result.scroll, [false, false], 'document scrolling')
    assert.equal(result.hiddenSlidesInert, true)
  } catch (error) { errors.push(`${id}: ${error.message}`) }
}

try {
  for (const viewport of dimensions) {
    const context = await browser.newContext({ viewport, reducedMotion: 'no-preference' })
    await context.route(/^https?:\/\//, route => {
      report.remoteRequests.push(route.request().url())
      return route.abort()
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(`render script: ${error.message}`))
    for (const variant of ['a', 'b', 'c']) {
      const url = pathToFileURL(resolve(directory, `style-${variant}.html`))
      url.searchParams.set('capture', '1')
      await page.goto(url.href)
      await ready(page)
      for (let number = 1; number <= 3; number += 1) {
        await expect(page.locator('#deckStage')).toHaveAttribute('data-slide', String(number))
        await layout(page, variant, viewport, number)
        if (viewport.width === 1920) {
          await page.screenshot({ path: resolve(directory, `shots/style-${variant}-${number}.png`), animations: 'disabled' })
          if (number === 1) {
            const cdp = await context.newCDPSession(page)
            await cdp.send('DOM.enable')
            await cdp.send('CSS.enable')
            const { root } = await cdp.send('DOM.getDocument', { depth: 0 })
            const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#cover-title' })
            const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
            report.fonts.push({ variant, fonts })
            assert.ok(fonts.length > 0 && fonts.every(font => font.isCustomFont), `${variant}: Chinese heading fell back to a system font`)
            await cdp.detach()
          }
        } else {
          await page.screenshot({ path: resolve(directory, `.cache/style-${variant}-${number}-${viewport.width}.png`), animations: 'disabled' })
        }
        if (number < 3) await page.keyboard.press('ArrowRight')
      }
    }
    await context.close()
  }

  for (const variant of ['a', 'b', 'c']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    await context.addInitScript(() => {
      const NativeAudioContext = window.AudioContext
      window.audioStarts = []
      window.createdAudioContexts = []
      if (NativeAudioContext) window.AudioContext = class extends NativeAudioContext {
        constructor(...args) { super(...args); window.createdAudioContexts.push(this) }
        createOscillator() {
          const oscillator = super.createOscillator()
          const start = oscillator.start.bind(oscillator)
          oscillator.start = (...args) => { window.audioStarts.push({ frequency: oscillator.frequency.value, type: oscillator.type }); return start(...args) }
          return oscillator
        }
      }
    })
    await context.route(/^https?:\/\//, route => {
      report.remoteRequests.push(route.request().url())
      return route.abort()
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(`${variant} interaction: ${error.message}`))
    await page.goto(pathToFileURL(resolve(directory, `style-${variant}.html`)).href)
    await ready(page)
    try {
      assert.equal(await page.evaluate(() => window.audioStarts.length), 0)
      await page.getByRole('button', { name: '讲解', exact: true }).click()
      await expect(page.locator('#conclusion')).toBeHidden()
      await page.locator('#revealConclusion').click()
      await expect(page.locator('#conclusion')).toBeVisible()
      await page.getByRole('button', { name: '实验', exact: true }).click()
      await page.getByRole('button', { name: '800 Hz', exact: true }).click()
      await expect(page.locator('#frequencyOutput')).toHaveText('800')
      await expect(page.locator('#wavePlot')).toHaveAttribute('data-frequency', '800')
      await expect(page.locator('#cycleCount')).toHaveText('10 ms 内：8 个周期')
      const plotted = await page.locator('#wavePlot .plot-line').getAttribute('d')
      const points = [...plotted.matchAll(/[ML]([\d.-]+),([\d.-]+)/g)].map(match => [Number(match[1]), Number(match[2])])
      const mid = variant === 'b' ? 130 : 206
      const halfHeight = variant === 'b' ? 80 : 148
      assert.equal(points.length, 801)
      assert.ok(Math.abs(points[25][1] - (mid - 0.7 * halfHeight)) < 0.002, '800Hz quarter-period peak')
      const upwardCrossings = points.slice(1).filter((point, index) => points[index][1] >= mid && point[1] < mid).length
      assert.equal(upwardCrossings, 8, 'eight cycles in the actual SVG curve')
      await page.getByRole('button', { name: '试听纯音', exact: true }).click()
      await expect.poll(() => page.evaluate(() => window.audioStarts.at(-1)?.frequency)).toBe(800)
      await page.getByRole('button', { name: '停止', exact: true }).click()
      await expect(page.locator('#stopSound')).toBeDisabled()
      await expect(page.locator('#playSound')).toBeEnabled()
      await page.locator('#frequency').focus()
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowRight')
      await expect(page.locator('#frequencyOutput')).toHaveText('250')
      await expect(page.locator('#deckStage')).toHaveAttribute('data-slide', '3')
      await page.getByRole('button', { name: '400', exact: true }).click()
      await page.getByRole('slider', { name: '波形取样时间', exact: true }).focus()
      await page.keyboard.press('ArrowRight')
      await expect(page.locator('#plotTooltip')).toContainText('0.1 ms')
      await expect(page.locator('#plotTooltip')).toContainText('+0.17')
      await expect(page.locator('#deckStage')).toHaveAttribute('data-slide', '3')
      await page.getByRole('button', { name: '查看数据', exact: true }).click()
      await expect(page.locator('#tableBody tr')).toHaveCount(101)
      await expect(page.locator('#tableBody tr').nth(25)).toContainText('2.5')
      await expect(page.locator('#tableBody tr').nth(25)).toContainText('0.00')
      await page.keyboard.press('Escape')
      await expect(page.locator('#dataDialog')).not.toBeVisible()
      await page.getByRole('button', { name: '播放读图游标', exact: true }).click()
      await expect(page.locator('#scanToggle')).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('button', { name: '复位', exact: true }).click()
      await expect(page.locator('#frequencyOutput')).toHaveText('400')
      await expect(page.locator('#scanToggle')).toHaveAttribute('aria-pressed', 'false')
      await expect(page.locator('#plotTooltip')).toContainText('0.0 ms')
      await page.getByRole('button', { name: '试听纯音', exact: true }).click()
      await expect.poll(() => page.evaluate(() => window.audioStarts.length)).toBe(2)
      await page.getByRole('button', { name: '讲解', exact: true }).click()
      await expect(page.locator('#stopSound')).toBeDisabled()
      await expect(page.locator('#conclusion')).toBeVisible()
      await page.getByRole('button', { name: '讲者备注', exact: true }).click()
      await expect(page.locator('#notesText')).toContainText('400 Hz')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: '资料与许可', exact: true }).click()
      await expect(page.locator('#sourcesDialog')).toContainText('SIL OPEN FONT LICENSE')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: '全屏', exact: true }).click()
      await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true)
      await page.evaluate(() => document.exitFullscreen())
      report.interactions.push({ variant, result: 'passed', audio: await page.evaluate(() => window.audioStarts) })
    } catch (error) { errors.push(`${variant} interaction: ${error.stack}`) }
    await context.close()
  }

  const isolatedPath = resolve(directory, '.cache/isolated/lesson.html')
  await copyFile(resolve(directory, 'style-c.html'), isolatedPath)
  const isolated = await browser.newContext({ viewport: { width: 1280, height: 720 }, offline: true, reducedMotion: 'reduce' })
  const isolatedPage = await isolated.newPage()
  isolatedPage.on('pageerror', error => errors.push(`offline: ${error.message}`))
  await isolatedPage.goto(pathToFileURL(isolatedPath).href)
  await ready(isolatedPage)
  await isolatedPage.getByRole('button', { name: '实验', exact: true }).click()
  await expect(isolatedPage.locator('#scanToggle')).toBeDisabled()
  await isolatedPage.getByRole('button', { name: '800 Hz', exact: true }).click()
  await expect(isolatedPage.locator('#frequencyOutput')).toHaveText('800')
  report.isolatedOffline = 'passed'
  await isolated.close()

  const galleryContext = await browser.newContext({ viewport: { width: 1462, height: 900 } })
  const gallery = await galleryContext.newPage()
  gallery.on('pageerror', error => errors.push(`gallery: ${error.message}`))
  await gallery.goto(pathToFileURL(resolve(directory, 'index.html')).href)
  await gallery.evaluate(() => document.fonts.ready)
  for (const page of ['封面', '知识讲解', '互动实验']) {
    await gallery.getByRole('button', { name: page, exact: true }).click()
    await gallery.evaluate(() => Promise.all([...document.images].map(image => image.decode())))
    assert.equal(await gallery.locator('.preview-link').count(), 3)
  }
  await gallery.getByRole('button', { name: '封面', exact: true }).click()
  await gallery.evaluate(() => Promise.all([...document.images].map(image => image.decode())))
  await gallery.screenshot({ path: resolve(directory, 'shots/comparison.png'), fullPage: true })
  report.gallery = 'passed'
  await galleryContext.close()
} catch (error) {
  errors.push(error.stack)
} finally {
  await browser.close()
  if (report.remoteRequests.length) errors.push(`Unexpected remote requests: ${report.remoteRequests.join(', ')}`)
  report.errors = errors
  report.passed = errors.length === 0
  await writeFile(resolve(directory, 'verification.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify({ layoutChecks: report.viewports.length, interactions: report.interactions, isolatedOffline: report.isolatedOffline, errors }, null, 2))
  if (errors.length) process.exitCode = 1
}
