import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir, copyFile, mkdtemp, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { chromium, expect } from '@playwright/test'
import { slides } from './lesson.mjs'
import { harmonicCoefficients, waveValue } from './model.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const url = pathToFileURL(resolve(here, '../sound-properties-guizhou-c.html'))
const problems = []
const report = { layouts: [], fonts: [], logos: [], toolbars: [], requests: [], tests: [] }
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] })
await mkdir(resolve(here, 'screens'), { recursive: true })
await mkdir(resolve(here, '.cache/isolated'), { recursive: true })

async function ready(page) {
  await page.waitForFunction(() => document.body.dataset.assetsReady === 'true', null, { timeout: 20000 })
}

async function checkLayout(page, size, number, state = 'initial') {
  const measurement = await page.evaluate(() => {
    const stage = document.getElementById('deckStage')
    const current = document.querySelector('.slide.active')
    const bounds = stage.getBoundingClientRect()
    const scale = bounds.width / 1920
    const outside = []
    const overflow = []
    const regions = [...current.querySelectorAll('[data-region],.slide-footer,.masthead')].filter(node => !node.closest('[hidden]') && getComputedStyle(node).visibility !== 'hidden')
    for (const node of current.querySelectorAll('[data-region],button,select,input,svg,img')) {
      if (node.closest('[hidden]') || getComputedStyle(node).visibility === 'hidden' || getComputedStyle(node).display === 'none') continue
      const box = node.getBoundingClientRect()
      if (box.left < bounds.left - 2 || box.right > bounds.right + 2 || box.top < bounds.top - 2 || box.bottom > bounds.bottom + 2) outside.push(node.id || node.className || node.tagName)
      if (node instanceof HTMLElement && node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 2) overflow.push(node.id || node.className || node.tagName)
    }
    const overlap = []
    for (let i = 0; i < regions.length; i++) for (let j = i + 1; j < regions.length; j++) {
      if (regions[i].contains(regions[j]) || regions[j].contains(regions[i])) continue
      const a = regions[i].getBoundingClientRect()
      const b = regions[j].getBoundingClientRect()
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 * scale && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2 * scale) overlap.push([regions[i].className, regions[j].className])
    }
    return { width: bounds.width, height: bounds.height, left: bounds.left, top: bounds.top, viewport: [innerWidth, innerHeight], design: [stage.offsetWidth, stage.offsetHeight], outside, overflow, overlap, scrolling: [document.documentElement.scrollWidth > innerWidth, document.documentElement.scrollHeight > innerHeight], inert: [...document.querySelectorAll('.slide:not(.active)')].every(node => node.inert) }
  })
  const id = `${number}-${slides[number - 1].id}-${size.width}x${size.height}-${state}`
  report.layouts.push({ id, ...measurement })
  try {
    assert.deepEqual(measurement.design, [1920, 1080])
    assert.ok(Math.abs(measurement.width / measurement.height - 16 / 9) < 0.002)
    assert.ok(measurement.width <= size.width + 1 && measurement.height <= size.height + 1)
    assert.deepEqual(measurement.outside, [], 'out of canvas')
    assert.deepEqual(measurement.overflow, [], 'horizontal content overflow')
    assert.deepEqual(measurement.overlap, [], 'overlapping content regions')
    assert.deepEqual(measurement.scrolling, [false, false])
    assert.equal(measurement.inert, true)
  } catch (error) { problems.push(`${id}: ${error.message}`) }
}

async function jump(page, id) {
  const index = slides.findIndex(slide => slide.id === id)
  assert.ok(index >= 0)
  await page.locator('.chrome [data-action="outline"]').click()
  await page.locator(`#outlineDialog [data-page="${index}"]`).click()
  await expect(page.locator('#deckStage')).toHaveAttribute('data-slide-id', id)
}

/* These regressions use the ordinary file, never capture=1: capture deliberately disables motion. */
async function regressionContext(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference', ...options })
  await context.route(/^https?:\/\//, route => { report.requests.push(route.request().url()); return route.abort() })
  context.on('page', page => page.on('pageerror', error => problems.push(`regression: ${error.message}`)))
  return context
}

async function expectMotion(page, enabled, reduced = false) {
  await expect(page.locator('body')).toHaveAttribute('data-motion', enabled ? 'on' : 'off')
  await expect(page.locator('[data-action="motion-toggle"]')).toHaveCount(2)
  for (const toolbar of ['.chrome', '.deck-controls']) {
    const button = page.locator(`${toolbar} [data-action="motion-toggle"]`)
    await expect(button).toHaveAttribute('aria-pressed', String(enabled))
    if (reduced) await expect(button).toBeDisabled()
    else {
      await expect(button).toBeEnabled()
      await expect(button).toHaveText(enabled ? '动画开' : '动画关')
    }
  }
  const scanners = await page.locator('[data-action="scan"]').all()
  assert.ok(scanners.length > 0, 'scan controls must exist')
  for (const button of scanners) {
    if (enabled) await expect(button).toBeEnabled()
    else await expect(button).toBeDisabled()
  }
}

async function expectNoMotion(page, label) {
  const result = await page.evaluate(() => {
    const animations = document.getAnimations().filter(animation => animation.effect?.target?.closest('.slide') && animation.effect.getKeyframes().some(frame => 'opacity' in frame || 'transform' in frame))
      .map(animation => ({ target: animation.effect.target.id || animation.effect.target.className, state: animation.playState, pending: animation.pending }))
    const unrestored = []
    let checked = 0
    for (const node of document.querySelectorAll('.slide [data-region],.cover-heading,.chapter-copy,.revealed-answer,.cell-answer,.summary-answer,.choice-feedback,.parameter-value output')) {
      if (node.closest('[hidden],.concealed') || !node.textContent.trim()) continue
      checked++
      const style = getComputedStyle(node)
      const active = node.closest('.slide').classList.contains('active')
      const box = node.getBoundingClientRect()
      if (Number(style.opacity) !== 1 || style.transform !== 'none' || (active && (style.visibility !== 'visible' || !box.width || !box.height))) unrestored.push({ target: node.id || node.className, opacity: style.opacity, transform: style.transform, visibility: style.visibility })
    }
    return { animations, unrestored, checked }
  })
  assert.deepEqual(result.animations, [], `${label}: pending content animation`)
  assert.ok(result.checked > 0, `${label}: content must exist`)
  assert.deepEqual(result.unrestored, [], `${label}: cancelled motion must not leave invisible or translated text`)
}

async function logoReference() {
  const sourcePath = 'overlays/harness/files/apps/web/public/physicsos/website/assets/logo.png'
  const manifest = JSON.parse(await readFile(resolve(here, 'asset-manifest.json'), 'utf8'))
  const logos = manifest.images.filter(image => image.id === 'logo')
  assert.equal(logos.length, 1, 'asset manifest must contain one official logo')
  const [logo] = logos
  assert.equal(logo.mime, 'image/png')
  assert.equal(logo.source, sourcePath)
  const original = await readFile(resolve(here, '../../..', sourcePath))
  const derived = await readFile(resolve(here, logo.file))
  const hash = bytes => createHash('sha256').update(bytes).digest('hex')
  assert.equal(original.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'official source must be PNG')
  const sha256 = hash(original)
  const size = [original.readUInt32BE(16), original.readUInt32BE(20)]
  assert.equal(logo.sourceSha256, sha256, 'logo source SHA must match the official PNG')
  assert.equal(logo.sha256, sha256, 'logo derivative must retain original bytes')
  assert.equal(hash(derived), sha256, 'logo file must match its manifest and source')
  assert.equal(logo.bytes, original.length)
  assert.deepEqual(logo.size, size)
  return { sha256, size }
}

async function checkEmbeddedLogos(page, reference) {
  assert.equal(slides.length, 31)
  await expect(page.locator('.slide')).toHaveCount(31)
  const embedded = await page.locator('#course-config').evaluate(node => JSON.parse(node.textContent).assets.logo)
  assert.match(embedded, /^data:image\/png;base64,/, 'logo must be embedded as PNG, not a URL')
  assert.equal(createHash('sha256').update(Buffer.from(embedded.split(',')[1], 'base64')).digest('hex'), reference.sha256, 'embedded logo bytes must match the official source')
  const images = await page.locator('.masthead .brand-lockup img.course-logo,.chrome-brand img').evaluateAll(nodes => {
    const embedded = JSON.parse(document.getElementById('course-config').textContent).assets.logo
    return nodes.map(image => ({ slide: image.closest('.slide')?.dataset.slideId || 'chrome', asset: image.dataset.asset, complete: image.complete, size: [image.naturalWidth, image.naturalHeight], embedded: image.currentSrc === embedded && image.src === embedded }))
  })
  assert.equal(images.length, 32, '31 page logos and the top toolbar logo must exist')
  assert.deepEqual(images.map(image => image.slide).sort(), ['chrome', ...slides.map(slide => slide.id)].sort(), 'every page must have exactly one masthead logo')
  for (const image of images) {
    assert.equal(image.asset, 'logo', `${image.slide}: official asset binding`)
    assert.equal(image.complete, true, `${image.slide}: logo loaded`)
    assert.deepEqual(image.size, reference.size, `${image.slide}: natural logo dimensions`)
    assert.equal(image.embedded, true, `${image.slide}: logo must use the verified embedded PNG`)
  }
}

async function checkLogoGeometry(page, selector, reference, id) {
  const logo = page.locator(selector)
  await expect(logo).toHaveCount(1)
  await expect(logo).toBeVisible()
  const measurement = await logo.evaluate(image => {
    const box = image.getBoundingClientRect()
    const style = getComputedStyle(image)
    let opaque = true
    for (let node = image; node; node = node.parentElement) if (Number(getComputedStyle(node).opacity) !== 1) opaque = false
    return { rendered: [box.width, box.height], natural: [image.naturalWidth, image.naturalHeight], fit: style.objectFit, opaque }
  })
  assert.deepEqual(measurement.natural, reference.size, `${id}: logo dimensions`)
  assert.equal(measurement.opaque, true, `${id}: logo must not be faded out`)
  assert.ok(measurement.rendered.every(value => value > 0), `${id}: nonzero logo area`)
  assert.ok(measurement.fit === 'contain' || Math.abs(measurement.rendered[0] / measurement.rendered[1] - reference.size[0] / reference.size[1]) < 0.01, `${id}: logo must not be stretched or cropped`)
  report.logos.push({ id, ...measurement, sha256: reference.sha256 })
}

async function checkToolbars(page, size, number, trial = false) {
  for (const selector of ['.chrome [data-action="outline"]', '.chrome [data-action="motion-toggle"]', '.deck-controls [data-action="outline"]', '.deck-controls [data-action="motion-toggle"]', '#previous', '#next']) await expect(page.locator(selector)).toBeVisible()
  await expect(page.locator('#previous')).toHaveAttribute('aria-label', '上一页')
  await expect(page.locator('#next')).toHaveAttribute('aria-label', number === slides.length ? '返回封面' : '下一页')
  const measurement = await page.evaluate(() => {
    const outside = []
    const overflow = []
    const overlap = []
    const unreachable = []
    const controls = []
    const visible = node => {
      const box = node.getBoundingClientRect()
      if (!box.width || !box.height) return false
      for (let parent = node; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent)
        if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return false
      }
      return true
    }
    const inside = (box, bounds) => box.left >= bounds.left - 1 && box.top >= bounds.top - 1 && box.right <= bounds.right + 1 && box.bottom <= bounds.bottom + 1
    const viewport = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
    for (const toolbar of document.querySelectorAll('.chrome,.deck-controls')) {
      const bounds = toolbar.getBoundingClientRect()
      if (!visible(toolbar) || !inside(bounds, viewport)) outside.push(toolbar.className)
      const buttons = [...toolbar.querySelectorAll('button,a,input,select,[role="button"],[role="slider"]')].filter(visible)
      for (const button of buttons) {
        const box = button.getBoundingClientRect()
        const name = button.getAttribute('aria-label') || button.textContent.trim()
        const id = `${toolbar.className}/${button.id || button.dataset.action || name}`
        controls.push({ id, name, width: box.width, height: box.height, disabled: button.matches(':disabled') })
        if (!inside(box, bounds) || !inside(box, viewport)) outside.push(id)
        if (button.scrollWidth > button.clientWidth + 1 || button.scrollHeight > button.clientHeight + 1 || box.height > 44) overflow.push(id)
        if (!name || box.width < 24 || box.height < 28) unreachable.push(`${id}: empty name or undersized target`)
        if (!button.matches(':disabled')) {
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
          if (!hit || !button.contains(hit) || button.tabIndex < 0 || button.closest('[inert]')) unreachable.push(id)
        }
      }
      for (let i = 0; i < buttons.length; i++) for (let j = i + 1; j < buttons.length; j++) {
        const a = buttons[i].getBoundingClientRect()
        const b = buttons[j].getBoundingClientRect()
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) overlap.push([buttons[i].dataset.action, buttons[j].dataset.action])
      }
    }
    return { outside, overflow, overlap, unreachable, controls, scrolling: [document.documentElement.scrollWidth > innerWidth, document.documentElement.scrollHeight > innerHeight] }
  })
  const id = `${number}-${size.width}x${size.height}-ordinary-toolbars`
  report.toolbars.push({ id, ...measurement })
  assert.deepEqual(measurement.outside, [], `${id}: toolbar or operation outside viewport`)
  assert.deepEqual(measurement.overflow, [], `${id}: clipped or multiline controls`)
  assert.deepEqual(measurement.overlap, [], `${id}: overlapping controls`)
  assert.deepEqual(measurement.unreachable, [], `${id}: inaccessible controls`)
  assert.deepEqual(measurement.scrolling, [false, false], `${id}: page must not scroll`)
  if (trial) for (const button of await page.locator('.chrome button,.chrome a,.deck-controls button,.deck-controls a').all()) {
    if (!await button.isVisible() || !await button.isEnabled()) continue
    await button.click({ trial: true, timeout: 2000 })
    await button.focus()
    await expect(button).toBeFocused()
  }
}

async function verifyBrandAndControls() {
  const reference = await logoReference()
  const context = await regressionContext()
  try {
    const page = await context.newPage()
    await page.goto(url.href)
    await ready(page)
    await checkEmbeddedLogos(page, reference)
    await page.locator('.chrome [data-action="motion-toggle"]').click()
    await expectMotion(page, false)
    await checkLogoGeometry(page, '.chrome-brand img[data-asset="logo"]', reference, 'chrome-desktop')
    for (let number = 1; number <= slides.length; number++) {
      await expect(page.locator('#deckStage')).toHaveAttribute('data-slide', String(number))
      await checkLogoGeometry(page, '.slide.active .masthead .brand-lockup img.course-logo', reference, slides[number - 1].id)
      if (number < slides.length) await page.locator('#next').click()
    }
    report.tests.push('official PNG source/derivative/embedded SHA, 31 loaded proportional masthead logos and toolbar logo, no remote assets')

    const desktop = { width: 1920, height: 1080 }
    await page.setViewportSize(desktop)
    for (const id of ['language', 'instrument-transfer']) {
      await jump(page, id)
      await expect(page.locator('.slide.active [data-action="reveal-cell"]')).toHaveCount(3)
      for (const button of await page.locator('.slide.active [data-action="reveal-cell"]').all()) await button.click()
      for (const answer of await page.locator('.slide.active .cell-answer').all()) await expect(answer).toBeVisible()
      await checkLayout(page, desktop, slides.findIndex(slide => slide.id === id) + 1, 'all-revealed-motion-off')
      await page.screenshot({ path: resolve(here, `screens/${id}-all-revealed-1920.png`), animations: 'disabled' })
    }

    for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size)
      await page.goto(url.href)
      await ready(page)
      await page.locator('.chrome [data-action="motion-toggle"]').click()
      await expectMotion(page, false)
      await checkLogoGeometry(page, '.chrome-brand img[data-asset="logo"]', reference, `chrome-${size.width}`)
      for (let number = 1; number <= slides.length; number++) {
        await expect(page.locator('#deckStage')).toHaveAttribute('data-slide', String(number))
        await checkToolbars(page, size, number, [1, 11, 31].includes(number))
        if (['pitch-lab', 'amplitude-lab'].includes(slides[number - 1].id)) {
          await page.locator('.slide.active [data-action="preset"]').last().click()
          await page.locator('.slide.active [data-action="record-model"]').click()
          await checkLayout(page, size, number, 'compact-model-controls')
        }
        if (number < slides.length) await page.locator('#next').click()
      }
      for (const id of ['ruler-record', 'language', 'instrument-transfer']) {
        await jump(page, id)
        const buttons = await page.locator('.slide.active [data-action="reveal"],.slide.active [data-action="reveal-cell"]').all()
        assert.ok(buttons.length > 0, `${id}: reveal controls must exist`)
        for (const button of buttons) await button.click()
        for (const answer of await page.locator('.slide.active .revealed-answer,.slide.active .cell-answer').all()) await expect(answer).toBeVisible()
        await checkLayout(page, size, slides.findIndex(slide => slide.id === id) + 1, 'compact-revealed')
        if (id !== 'ruler-record') await page.screenshot({ path: resolve(here, `screens/${id}-all-revealed-${size.width}.png`), animations: 'disabled' })
      }
    }
    report.tests.push('320/390 ordinary toolbars on all 31 pages: bounds, single-line sizing, hit targets, keyboard focus, compact models and revealed answers')
  } finally { await context.close() }
}

async function checkReveals(page, animate) {
  for (const [id, kind, selector] of [['ruler-record', 'reveal', '.revealed-answer'], ['language', 'reveal-cell', '.cell-answer'], ['instrument-transfer', 'reveal-cell', '.cell-answer'], ['summary', 'summary-next', '.summary-answer'], ['quiz', 'choose', '.choice-feedback']]) {
    await jump(page, id)
    const result = await page.evaluate(({ kind, selector, animate }) => {
      const slide = document.querySelector('.slide.active')
      const targets = [...slide.querySelectorAll(selector)]
      const buttons = [...slide.querySelectorAll(`[data-action="${kind}"]`)]
      const fades = () => document.getAnimations().filter(animation => targets.includes(animation.effect?.target))
      const abandoned = []
      let started = 0
      const click = button => {
        const before = fades()
        button.click()
        started += fades().filter(animation => !before.includes(animation)).length
        for (const animation of before) if (animation.effect.target.closest('[hidden],.concealed') && animation.playState !== 'idle') abandoned.push(animation.effect.target.id || animation.effect.target.className)
      }
      for (let repeat = 0; repeat < 8; repeat++) {
        if (kind === 'summary-next') for (let step = 0; step < 4; step++) click(buttons[0])
        else if (kind === 'choose') {
          click(slide.querySelector('[data-question="quiz-volume"] [data-option="0"]'))
          click(slide.querySelector('[data-question="quiz-volume"] [data-option="1"]'))
        } else for (const button of buttons) { click(button); click(button) }
      }
      if (kind === 'summary-next') for (let step = 0; step < 3; step++) click(buttons[0])
      else if (kind === 'choose') click(slide.querySelector('[data-question="quiz-recognition"] [data-option="2"]'))
      else for (const button of buttons) click(button)
      const current = fades()
      const perTarget = targets.map(target => current.filter(animation => animation.effect.target === target).length)
      if (animate) document.querySelector('.chrome [data-action="motion-toggle"]').click()
      return { buttons: buttons.length, targets: targets.length, started, perTarget, abandoned, cancelled: current.every(animation => animation.playState === 'idle') }
    }, { kind, selector, animate })
    assert.ok(result.buttons > 0 && result.targets > 0, `${id}: reveal content must exist`)
    assert.deepEqual(result.abandoned, [], `${id}: hiding an answer must cancel its animation immediately`)
    assert.deepEqual(result.perTarget, Array(result.targets).fill(animate ? 1 : 0), `${id}: exactly one fade per revealed answer, none when motion is off`)
    assert.equal(result.started > 0, animate, `${id}: real reveal animation creation`)
    assert.equal(result.cancelled, true, `${id}: motion switch must cancel all answer fades`)
    await expectNoMotion(page, `${id}-${animate ? 'switched-off' : 'motion-off'}`)
    for (const target of await page.locator(`.slide.active ${selector}`).all()) {
      await expect(target).toBeVisible()
      await expect(target).not.toBeEmpty()
    }
    if (kind === 'choose') await expect(page.locator('#quiz-result')).toHaveText('已答 2 / 2　答对 2 / 2')
    if (animate) {
      await expectMotion(page, false)
      await page.locator('.deck-controls [data-action="motion-toggle"]').click()
      await expectMotion(page, true)
    }
  }
}

async function verifyMotionControls() {
  const context = await regressionContext()
  try {
    const page = await context.newPage()
    await page.goto(url.href)
    await ready(page)
    assert.equal(await page.evaluate(() => document.body.classList.contains('capture')), false)
    await expectMotion(page, true)
    await page.locator('.chrome [data-action="motion-toggle"]').click()
    await expectMotion(page, false)
    await expectNoMotion(page, 'initial entry cancelled by top switch')
    await page.locator('.deck-controls [data-action="motion-toggle"]').click()
    await expectMotion(page, true)
    await page.keyboard.press('m')
    await expectMotion(page, false)
    await page.keyboard.press('Shift+M')
    await expectMotion(page, true)

    for (const [id, selector] of [['ruler-record', '[data-observation="0-speed"]'], ['pitch-lab', '[data-parameter="pitch"]'], ['pitch-lab', '[role="slider"][aria-label="波形取样时间"]']]) {
      await jump(page, id)
      const control = page.locator(`.slide.active ${selector}`)
      const value = await control.evaluate(node => [node.value ?? null, node.getAttribute('aria-valuenow')])
      await control.focus()
      await page.keyboard.press('m')
      await expect(control).toBeFocused()
      await expectMotion(page, true)
      await expect(page.locator('#deckStage')).toHaveAttribute('data-slide-id', id)
      assert.deepEqual(await control.evaluate(node => [node.value ?? null, node.getAttribute('aria-valuenow')]), value, `${id}: M must not hijack an input or graph slider`)
    }

    const entry = await page.evaluate(index => {
      document.querySelector('.chrome [data-action="outline"]').click()
      document.querySelector(`#outlineDialog [data-page="${index}"]`).click()
      const slide = document.querySelector('.slide.active')
      const animations = document.getAnimations().filter(animation => animation.effect?.target?.closest('.slide') === slide)
      const title = slide.querySelector('.slide-title')
      const regions = [...slide.querySelectorAll('[data-region]')].filter(node => !node.parentElement.closest('[data-region]'))
      const result = { title: animations.some(animation => animation.effect.target === title), regions: regions.map(node => animations.some(animation => animation.effect.target === node)), timings: animations.map(animation => animation.effect.getComputedTiming().endTime) }
      document.querySelector('.chrome [data-action="motion-toggle"]').click()
      return { ...result, cancelled: animations.every(animation => animation.playState === 'idle') }
    }, slides.findIndex(slide => slide.id === 'goals'))
    assert.equal(entry.title, true, 'first visit must animate the title')
    assert.ok(entry.regions.length > 1 && entry.regions.every(Boolean), 'first visit must animate top-level teaching regions')
    assert.ok(entry.timings.every(time => time > 0 && time <= 1000), 'entry animations must be short and finite')
    assert.equal(entry.cancelled, true, 'switching off must synchronously cancel in-flight entry animations')
    await expectMotion(page, false)
    await expectNoMotion(page, 'first-visit entry cancellation')
    await page.locator('.deck-controls [data-action="motion-toggle"]').click()
    const replay = await page.evaluate(() => {
      document.getElementById('previous').click()
      document.getElementById('next').click()
      return document.getAnimations().filter(animation => animation.effect?.target?.closest('.slide') && animation.effect.getKeyframes().some(frame => 'opacity' in frame || 'transform' in frame)).length
    })
    assert.equal(replay, 0, 'returning to a visited page must not replay its entry animation')
    await expectNoMotion(page, 'return to visited page')

    const modalEntry = await page.evaluate(index => {
      document.querySelector('.chrome [data-action="outline"]').click()
      document.querySelector(`#outlineDialog [data-page="${index}"]`).click()
      const animations = document.getAnimations().filter(animation => animation.effect?.target?.closest('.slide.active'))
      document.querySelector('.chrome [data-action="notes"]').click()
      return { count: animations.length, cancelled: animations.every(animation => animation.playState === 'idle') }
    }, slides.findIndex(slide => slide.id === 'vibration'))
    assert.ok(modalEntry.count > 0, 'dialog cancellation must be tested during a real entry animation')
    assert.equal(modalEntry.cancelled, true, 'opening a modal must cancel entry animations')
    await expect(page.locator('#notesDialog')).toBeVisible()
    await page.keyboard.press('m')
    await expectMotion(page, true)
    await expect(page.locator('#notesDialog')).toBeVisible()
    await expect(page.locator('#deckStage')).toHaveAttribute('data-slide-id', 'vibration')
    await expectNoMotion(page, 'modal over freshly entered page')
    await page.keyboard.press('Escape')

    const rapid = await page.evaluate(turns => {
      const abandoned = []
      for (let index = 0; index < turns; index++) {
        const before = document.getAnimations().filter(animation => animation.effect?.target?.closest('.slide') && animation.effect.getKeyframes().some(frame => 'opacity' in frame || 'transform' in frame))
        document.getElementById('next').click()
        for (const animation of before) if (animation.playState !== 'idle') abandoned.push(animation.effect.target.id || animation.effect.target.className)
      }
      return abandoned
    }, slides.length * 2)
    assert.deepEqual(rapid, [], 'rapid navigation must cancel each departing page animation')
    await expectNoMotion(page, 'two rapid complete tours')
    await checkReveals(page, true)
    const finishing = await page.locator('.slide.active [data-question="quiz-volume"] [data-option="1"]').evaluate(button => {
      button.click()
      return button.closest('[data-question]').querySelector('.choice-feedback').getAnimations().length
    })
    assert.equal(finishing, 1, 'answer feedback must actually fade before natural completion')
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter(animation => animation.effect?.target?.closest('.slide') && animation.effect.getKeyframes().some(frame => 'opacity' in frame || 'transform' in frame)).length), { timeout: 2000 }).toBe(0)
    await expectNoMotion(page, 'naturally completed feedback')
    report.tests.push('both motion buttons and M/Shift+M stay synchronized; inputs, graph sliders and dialogs keep keyboard scope')
    report.tests.push('first-visit entry, no entry replay, modal/off/navigation cancellation, rapid reveals, feedback completion and restored text')
  } finally { await context.close() }
}

async function cursorSample(page) {
  return page.locator('.plot[data-plot-id="plot-pitch"]').evaluate(plot => ({
    time: plot.dataset.cursorTime,
    frequency: plot.dataset.currentFrequency,
    curve: plot.querySelector('.wave').getAttribute('d'),
    x: Number(plot.querySelector('.cursor-line').getAttribute('x1')),
    wash: Number(plot.querySelector('.scan-wash').getAttribute('width')),
  }))
}

async function expectFrozenCursor(page, label) {
  const plot = page.locator('.plot[data-plot-id="plot-pitch"]')
  await expect(plot).toHaveAttribute('data-scanning', 'false')
  await expect(plot.locator('[data-action="scan"]')).toHaveAttribute('aria-pressed', 'false')
  const stopped = await cursorSample(page)
  assert.equal(stopped.wash, 0, `${label}: scan wash must be cleared`)
  await page.clock.runFor(1000)
  assert.deepEqual(await cursorSample(page), stopped, `${label}: cursor or curve changed after cancellation`)
}

async function verifyScanMotion() {
  const context = await regressionContext()
  try {
    const page = await context.newPage()
    /* Installed Playwright 1.62.1 clocks control RAF/performance, not the frequency model or WAAPI. */
    await page.clock.install({ time: new Date('2026-11-16T12:00:00Z') })
    await page.goto(url.href)
    await ready(page)
    await page.clock.pauseAt(new Date('2026-11-16T13:00:00Z'))
    await jump(page, 'pitch-lab')
    await expectMotion(page, true)
    const plot = page.locator('.plot[data-plot-id="plot-pitch"]')
    const scan = plot.locator('[data-action="scan"]')
    const rates = []
    for (const frequency of [200, 800]) {
      await page.locator('.slide.active [data-action="reset-model"]').click()
      await page.locator(`.slide.active [data-action="preset"][data-value="${frequency}"]`).click()
      const start = await cursorSample(page)
      assert.equal(start.time, '0.0000')
      await scan.click()
      await expect(scan).toHaveAttribute('aria-pressed', 'true')
      await expect(plot).toHaveAttribute('data-scanning', 'true')
      await page.clock.runFor(2500)
      const middle = await cursorSample(page)
      assert.match(middle.time, /^\d+\.\d{4}$/, 'scan cursor must expose four decimal places')
      /* One 16 ms RAF can lag by 0.032 ms in the 10 ms teaching window. */
      assert.ok(Math.abs(Number(middle.time) - 5) < 0.04, `${frequency} Hz: halfway through a 5 s scan must be 5 ms, got ${middle.time}`)
      assert.ok(middle.x > start.x && middle.wash > 0, 'the visible SVG cursor and scan wash must move')
      assert.equal(middle.curve, start.curve, 'scanning must not animate or change the frequency model')
      await page.clock.runFor(2499)
      await expect(scan).toHaveAttribute('aria-pressed', 'true')
      const beforeEnd = await cursorSample(page)
      assert.ok(Number(beforeEnd.time) < 10 && Number(beforeEnd.time) > 9.96, 'scan must not finish before 5 seconds')
      await page.clock.runFor(17)
      const end = await cursorSample(page)
      assert.equal(end.time, '10.0000', 'a completed scan must reach exactly 10 ms')
      assert.equal(end.frequency, String(frequency))
      assert.equal(end.curve, start.curve)
      assert.ok(Math.abs((middle.x - start.x) / (end.x - start.x) - 0.5) < 0.004, 'SVG cursor position must agree with the sampled time')
      await expect(plot.locator('.plot-tooltip')).toContainText('10.0 ms')
      await expectFrozenCursor(page, `completed ${frequency} Hz scan`)
      rates.push(Number(middle.time))
    }
    assert.ok(Math.abs(rates[0] - rates[1]) < 0.04, 'scan speed must be independent of model frequency')

    await scan.click()
    await expect(scan).toHaveAttribute('aria-pressed', 'true')
    await expect(plot).toHaveAttribute('data-cursor-time', '0.0000')
    await page.clock.runFor(700)
    await expect(scan).toHaveAttribute('aria-pressed', 'true')
    await page.locator('.chrome [data-action="motion-toggle"]').click()
    await expectMotion(page, false)
    await expectNoMotion(page, 'motion-off during scan')
    await expectFrozenCursor(page, 'motion-off')
    const model = await cursorSample(page)
    await plot.getByRole('slider', { name: '波形取样时间', exact: true }).focus()
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowRight')
    await expect(plot).toHaveAttribute('data-cursor-time', '0.1000')
    await expect(plot.locator('.plot-tooltip')).toContainText('0.1 ms')
    const manual = await cursorSample(page)
    assert.equal(manual.frequency, model.frequency, 'manual reading after motion-off must retain the chosen frequency')
    assert.equal(manual.curve, model.curve, 'manual reading must not change the wave model')
    await checkReveals(page, false)
    await jump(page, 'pitch-lab')
    await page.locator('.deck-controls [data-action="motion-toggle"]').click()
    await expectMotion(page, true)
    await expect(scan).toHaveAttribute('aria-pressed', 'false')

    await scan.click()
    await expect(scan).toHaveAttribute('aria-pressed', 'true')
    await page.clock.runFor(512)
    await expect(scan).toHaveAttribute('aria-pressed', 'true')
    await page.locator('.chrome [data-action="notes"]').click()
    await expect(page.locator('#notesDialog')).toBeVisible()
    await page.keyboard.press('m')
    await expectMotion(page, true)
    await expectNoMotion(page, 'modal during scan')
    await expectFrozenCursor(page, 'modal')
    await page.keyboard.press('Escape')
    await expect(scan).toHaveAttribute('aria-pressed', 'false')

    await scan.click()
    await expect(scan).toHaveAttribute('aria-pressed', 'true')
    await page.clock.runFor(512)
    await expect(scan).toHaveAttribute('aria-pressed', 'true')
    await page.locator('#next').click()
    await expect(page.locator('#deckStage')).toHaveAttribute('data-slide-id', 'hearing-range')
    await expectFrozenCursor(page, 'leaving scan page')
    const inactiveMotion = await page.evaluate(() => document.getAnimations().filter(animation => animation.effect?.target?.closest('.slide:not(.active)') && animation.effect.getKeyframes().some(frame => 'opacity' in frame || 'transform' in frame)).map(animation => animation.effect.target.id || animation.effect.target.className))
    assert.deepEqual(inactiveMotion, [], 'leaving a page must immediately cancel opacity/transform animations')
    /* The 160 ms native hover-color transition needs real time, not RAF-clock time, to finish. */
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter(animation => animation.effect?.target?.closest('.slide:not(.active)')).map(animation => ({ type: animation.constructor.name, target: animation.effect.target.id || animation.effect.target.className, property: animation.transitionProperty, state: animation.playState, currentTime: animation.currentTime }))), { timeout: 300, intervals: [25, 50] }).toEqual([])
    await page.locator('#previous').click()
    await expect(scan).toHaveAttribute('aria-pressed', 'false')
    await expectNoMotion(page, 'return to stopped scan')

    await scan.click()
    await expect(scan).toHaveAttribute('aria-pressed', 'true')
    await page.clock.runFor(512)
    await expect(scan).toHaveAttribute('aria-pressed', 'true')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expectMotion(page, false, true)
    await page.keyboard.press('m')
    await expectMotion(page, false, true)
    await expectNoMotion(page, 'live reduced-motion change')
    await expectFrozenCursor(page, 'live reduced-motion change')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expectMotion(page, true)
    await expectFrozenCursor(page, 'reduced-motion lifted without automatic scan restart')
    await page.locator('.chrome [data-action="motion-toggle"]').click()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expectMotion(page, false, true)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expectMotion(page, false)
    await expectNoMotion(page, 'explicit user-off survives OS preference changes')
    report.tests.push('RAF-clocked 5 s / 10 ms scan at 200 and 800 Hz, four-place cursor, SVG readout agreement and unchanged frequency model')
    report.tests.push('scan cancellation on motion-off, modal and navigation; immediate opacity/transform cleanup and bounded native CSS completion; manual reading and reveals remain usable')
    report.tests.push('live OS reduced motion disables both switches and scan, ignores M, preserves user-off and never restarts a stopped scan')
  } finally { await context.close() }
}

async function verifyVisibilityMotion() {
  /* Normal Playwright pages are always active. noDefaults applies only to an existing default context. */
  const profile = await mkdtemp(resolve(tmpdir(), 'physicsos-course-visibility-'))
  const child = spawn(chromium.executablePath(), ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run', '--no-default-browser-check', '--mute-audio', 'about:blank'], { stdio: 'ignore' })
  let startupError
  const exited = new Promise(resolve => { child.once('exit', resolve); child.once('error', error => { startupError = error; resolve() }) })
  let nativeBrowser
  try {
    let port
    for (let attempt = 0; attempt < 100; attempt++) {
      if (startupError) throw startupError
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Visibility browser exited before startup: ${child.exitCode ?? child.signalCode}`)
      try {
        port = Number((await readFile(resolve(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
        if (port > 0) break
      } catch (error) { if (error.code !== 'ENOENT') throw error }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.ok(Number.isInteger(port) && port > 0 && port < 65536, 'isolated visibility browser must start within 10 seconds')
    nativeBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true })
    const context = nativeBrowser.contexts()[0]
    await context.route(/^https?:\/\//, route => { report.requests.push(route.request().url()); return route.abort() })
    assert.equal(context.pages().length, 1, 'visibility browser must contain only its own startup tab')
    const page = context.pages()[0]
    page.on('pageerror', error => problems.push(`visibility: ${error.message}`))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.clock.install({ time: new Date('2026-11-16T12:00:00Z') })
    await page.goto(`${url.href}#slide-11`)
    await ready(page)
    await page.clock.pauseAt(new Date('2026-11-16T13:00:00Z'))
    const away = await context.newPage()
    const cdp = await context.newCDPSession(page)
    const { windowId } = await cdp.send('Browser.getWindowForTarget')
    report.visibility = { browser: nativeBrowser.version(), mode: 'isolated headless Chromium, CDP noDefaults default context', cases: [] }
    await page.evaluate(() => {
      window.courseVisibilityEvents = []
      window.courseVisibilityAnimations = []
      document.addEventListener('visibilitychange', event => window.courseVisibilityEvents.push({
        hidden: document.hidden,
        trusted: event.isTrusted,
        motion: document.body.dataset.motion,
        scanning: document.querySelector('[data-plot-id="plot-pitch"]').dataset.scanning,
        animations: document.getAnimations().filter(animation => animation.effect?.target?.closest('.slide')).length,
        cancelled: window.courseVisibilityAnimations.every(animation => animation.playState === 'idle'),
      }))
    })
    for (const trigger of ['background-tab', 'minimized-window']) {
      await page.bringToFront()
      await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible')
      await expectMotion(page, true)
      const started = await page.evaluate(() => {
        window.courseVisibilityEvents.length = 0
        document.querySelector('.slide.active [data-action="reset-model"]').click()
        const scan = document.querySelector('.slide.active [data-action="scan"]')
        scan.click()
        window.courseVisibilityAnimations = document.getAnimations().filter(animation => animation.effect?.target?.closest('.slide') && animation.effect.getKeyframes().some(frame => 'opacity' in frame || 'transform' in frame))
        return { scanning: scan.getAttribute('aria-pressed'), animations: window.courseVisibilityAnimations.length }
      })
      assert.equal(started.scanning, 'true', `${trigger}: start a real scan before hiding`)
      assert.ok(started.animations > 0, `${trigger}: start a real readout animation before hiding`)
      await page.clock.runFor(64)
      assert.ok(Number((await cursorSample(page)).time) > 0, `${trigger}: cursor must move before cancellation`)
      if (trigger === 'background-tab') await away.bringToFront()
      else await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } })
      await expect.poll(() => page.evaluate(() => document.visibilityState), { timeout: 2000 }).toBe('hidden')
      await expectMotion(page, false)
      const hidden = await page.evaluate(() => window.courseVisibilityEvents.filter(event => event.hidden).at(-1))
      assert.ok(hidden?.trusted, `${trigger}: require a native, trusted visibilitychange, not a mocked getter/event`)
      assert.equal(hidden.motion, 'off')
      assert.equal(hidden.scanning, 'false')
      assert.equal(hidden.animations, 0, `${trigger}: hidden document must have no content animations`)
      assert.equal(hidden.cancelled, true, `${trigger}: the in-flight readout animation must be cancelled`)
      await expectNoMotion(page, trigger)
      await expectFrozenCursor(page, trigger)
      if (trigger === 'minimized-window') await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } })
      await page.bringToFront()
      await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible')
      await expectMotion(page, true)
      await expectFrozenCursor(page, `${trigger}: restored without automatic scan restart`)
      const events = await page.evaluate(() => window.courseVisibilityEvents)
      assert.ok(events.some(event => !event.hidden && event.trusted), `${trigger}: require a native visibility restoration`)
      report.visibility.cases.push({ trigger, events })
    }
    await cdp.detach()
    report.tests.push('native trusted tab/window visibility changes: scan and in-flight animation cancellation, restored text, no automatic scan restart; no focus emulation or mocked hidden state')
  } finally {
    try { if (nativeBrowser) await nativeBrowser.close() }
    finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))])
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited }
      await rm(profile, { recursive: true, force: true })
    }
  }
}

async function verifyReducedStartup() {
  const context = await regressionContext({ offline: true, reducedMotion: 'reduce' })
  try {
    const page = await context.newPage()
    await page.goto(pathToFileURL(resolve(here, '.cache/isolated/lesson.html')).href)
    await ready(page)
    await checkEmbeddedLogos(page, await logoReference())
    await expectMotion(page, false, true)
    await expectNoMotion(page, 'offline reduced-motion startup')
    await page.keyboard.press('m')
    await expectMotion(page, false, true)
    await checkReveals(page, false)
    await jump(page, 'pitch-lab')
    const plot = page.locator('.plot[data-plot-id="plot-pitch"]')
    await plot.getByRole('slider', { name: '波形取样时间', exact: true }).focus()
    await page.keyboard.press('End')
    await expect(plot).toHaveAttribute('data-cursor-time', '10.0000')
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowRight')
    await expect(plot).toHaveAttribute('data-cursor-time', '0.1000')
    await expect(plot.locator('.plot-tooltip')).toContainText('+0.174')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expectMotion(page, false)
    await page.locator('.deck-controls [data-action="motion-toggle"]').click()
    await expectMotion(page, true)
    await expect(plot.locator('[data-action="scan"]')).toHaveAttribute('aria-pressed', 'false')
    report.tests.push('isolated offline PNG logos and OS-reduced startup: no entry/reveal motion, working answers/manual reading, explicit opt-in only after OS restriction lifts')
  } finally { await context.close() }
}

try {
  const html = await readFile(fileURLToPath(url))
  report.html = { file: fileURLToPath(url), bytes: html.length, sha256: createHash('sha256').update(html).digest('hex') }
  for (const size of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
    const context = await browser.newContext({ viewport: size })
    await context.route(/^https?:\/\//, route => { report.requests.push(route.request().url()); return route.abort() })
    const page = await context.newPage()
    page.on('pageerror', error => problems.push(`render: ${error.message}`))
    const capture = new URL(url.href)
    capture.searchParams.set('capture', '1')
    await page.goto(capture.href)
    await ready(page)
    for (let number = 1; number <= slides.length; number++) {
      await expect(page.locator('#deckStage')).toHaveAttribute('data-slide', String(number))
      await checkLayout(page, size, number)
      if (size.width === 1920) {
        await page.screenshot({ path: resolve(here, `screens/${String(number).padStart(2, '0')}-${slides[number - 1].id}.png`), animations: 'disabled' })
        if ([1, 9, 11, 25].includes(number)) {
          const cdp = await context.newCDPSession(page)
          await cdp.send('DOM.enable')
          await cdp.send('CSS.enable')
          const { root } = await cdp.send('DOM.getDocument', { depth: 0 })
          const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.slide.active h1,.slide.active .slide-title' })
          const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
          assert.ok(fonts.length && fonts.every(font => font.isCustomFont))
          report.fonts.push({ number, fonts })
          await cdp.detach()
        }
      }
      if (size.width === 390 && [1, 8, 11, 17, 22, 28].includes(number)) await page.screenshot({ path: resolve(here, `.cache/mobile-${number}.png`), animations: 'disabled' })
      if (number < slides.length) await page.keyboard.press('ArrowRight')
    }
    await context.close()
  }

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
  await context.route(/^https?:\/\//, route => { report.requests.push(route.request().url()); return route.abort() })
  await context.addInitScript(() => {
    window.audioEvents = []
    const NativeAudio = window.AudioContext
    window.AudioContext = class extends NativeAudio {
      createPeriodicWave(real, imaginary, options) {
        window.audioEvents.push({ event: 'coefficients', real: [...real], imaginary: [...imaginary], options })
        return super.createPeriodicWave(real, imaginary, options)
      }
      createOscillator() {
        const osc = super.createOscillator()
        const start = osc.start.bind(osc)
        osc.start = (...args) => { window.audioEvents.push({ event: 'start', frequency: osc.frequency.value, type: osc.type }); return start(...args) }
        return osc
      }
      createGain() {
        const gain = super.createGain()
        const ramp = gain.gain.linearRampToValueAtTime.bind(gain.gain)
        gain.gain.linearRampToValueAtTime = (value, time) => { window.audioEvents.push({ event: 'gain', value }); return ramp(value, time) }
        return gain
      }
    }
  })
  const page = await context.newPage()
  page.on('pageerror', error => problems.push(`interaction: ${error.message}`))
  await page.goto(url.href)
  await ready(page)
  const active = () => page.locator('.slide.active')
  assert.equal(await page.evaluate(() => window.audioEvents.length), 0)

  await jump(page, 'ruler-record')
  for (const selector of await active().locator('select').all()) await expect(selector).toHaveValue('')
  await active().getByLabel('较长时的振动快慢').selectOption('较慢')
  await active().getByLabel('较长时的音调高低').selectOption('较低')
  await active().locator('[data-action="reveal"]').click()
  await expect(active().locator('.revealed-answer')).toBeVisible()
  await checkLayout(page, { width: 1440, height: 900 }, 8, 'revealed')

  await jump(page, 'pitch-lab')
  await active().locator('[data-action="preset"][data-value="800"]').click()
  await expect(active().locator('output#output-pitch')).toHaveText('800')
  await expect(active().locator('[data-plot-id]')).toHaveAttribute('data-current-frequency', '800')
  await active().locator('[data-action="record-model"]').click()
  await active().locator('[data-action="record-model"]').click()
  await expect(active().locator('.record-status')).toContainText('已有本组')
  await active().locator('[data-action="play"]').click()
  await expect.poll(() => page.evaluate(() => window.audioEvents.filter(event => event.event === 'start').at(-1)?.frequency)).toBe(800)
  await active().locator('[data-parameter]').focus()
  await page.keyboard.press('ArrowLeft')
  await expect(active().locator('#output-pitch')).toHaveText('750')
  await expect(active().locator('[data-action="stop-audio"]')).toBeDisabled()
  await expect(page.locator('#deckStage')).toHaveAttribute('data-slide-id', 'pitch-lab')
  await active().locator('[data-action="reset-model"]').click()
  await active().getByRole('slider', { name: '波形取样时间', exact: true }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(active().locator('.plot-tooltip')).toContainText('0.1 ms')
  await expect(active().locator('.plot-tooltip')).toContainText('+0.174')
  await active().locator('[data-action="scan"]').click()
  await expect(active().locator('[data-action="scan"]')).toHaveAttribute('aria-pressed', 'true')
  await active().locator('[data-action="reset-model"]').click()
  await expect(active().locator('[data-action="scan"]')).toHaveAttribute('aria-pressed', 'false')
  await expect(active().locator('.plot-tooltip')).toContainText('0.0 ms')
  await checkLayout(page, { width: 1440, height: 900 }, 11, 'recorded')

  await jump(page, 'amplitude-lab')
  await active().locator('[data-action="preset"][data-value="0.8"]').click()
  await expect(active().locator('[data-plot-id]')).toHaveAttribute('data-current-frequency', '400')
  await expect(active().locator('[data-plot-id]')).toHaveAttribute('data-current-amplitude', '0.8')
  await active().locator('[data-action="play"]').click()
  await expect.poll(() => page.evaluate(() => window.audioEvents.filter(event => event.event === 'start').at(-1)?.frequency)).toBe(400)
  const gains = await page.evaluate(() => window.audioEvents.filter(event => event.event === 'gain' && event.value > 0).map(event => event.value))
  assert.ok(Math.abs(gains.at(-1) - 0.028) < 1e-6)
  await active().locator('[data-action="record-model"]').click()
  await active().locator('[data-action="reset-model"]').click()
  await expect(active().locator('[data-action="stop-audio"]')).toBeDisabled()

  await jump(page, 'timbre-lab')
  await active().locator('[data-action="play"][data-kind="compound"]').click()
  await expect.poll(() => page.evaluate(() => window.audioEvents.filter(event => event.event === 'start').at(-1)?.type)).toBe('custom')
  const audio = await page.evaluate(() => window.audioEvents.find(event => event.event === 'coefficients'))
  assert.equal(audio.options.disableNormalization, true)
  harmonicCoefficients('compound').forEach((value, index) => assert.ok(Math.abs(value - audio.imaginary[index]) < 1e-6))
  await active().locator('[data-action="plot-data"]').click()
  await expect(page.locator('#numericBody tr')).toHaveCount(101)
  const data = await page.locator('#numericBody tr').nth(1).locator('td').allTextContents()
  assert.ok(Math.abs(Number(data[1].replace('−', '-')) - waveValue(0.1, { frequency: 400, amplitude: 0.62, kind: 'pure' })) < 0.0006)
  assert.ok(Math.abs(Number(data[2].replace('−', '-')) - waveValue(0.1, { frequency: 400, amplitude: 0.62, kind: 'compound' })) < 0.0006)
  await page.keyboard.press('Escape')
  await expect(active().locator('[data-action="stop-audio"]')).toBeDisabled()

  await jump(page, 'hearing-range')
  const audioBefore = await page.evaluate(() => window.audioEvents.filter(event => event.event === 'start').length)
  await active().locator('[data-frequency="30000"]').click()
  await expect(active().locator('#range-feedback')).toContainText('超声波')
  assert.equal(await page.evaluate(() => window.audioEvents.filter(event => event.event === 'start').length), audioBefore)

  await jump(page, 'summary')
  for (let step = 1; step <= 3; step++) await active().locator('[data-action="summary-next"]').click()
  await expect(active().locator('.summary-answer.concealed')).toHaveCount(0)
  await checkLayout(page, { width: 1440, height: 900 }, 24, 'revealed')

  await jump(page, 'quiz')
  await active().locator('[data-question="quiz-volume"] [data-option="0"]').click()
  await expect(active().locator('#quiz-result')).toHaveText('已答 1 / 2　答对 0 / 2')
  await active().locator('[data-question="quiz-volume"] [data-option="1"]').click()
  await active().locator('[data-question="quiz-recognition"] [data-option="2"]').click()
  await expect(active().locator('#quiz-result')).toHaveText('已答 2 / 2　答对 2 / 2')
  await checkLayout(page, { width: 1440, height: 900 }, 28, 'answered')

  await jump(page, 'exit')
  await active().locator('[data-action="check-exit"]').click()
  await expect(active().locator('#exit-feedback')).toContainText('请先完成')
  for (const value of ['pitch', 'loudness', 'timbre']) await active().locator(`[data-exit="${value}"]`).selectOption(value)
  await active().locator('[data-action="check-exit"]').click()
  await expect(active().locator('#exit-feedback')).toContainText('正确3项')

  await page.locator('.chrome [data-action="records"]').click()
  await expect(page.locator('#modelRows tr')).toHaveCount(2)
  await expect(page.locator('#observationRows tr').first()).toContainText('较慢')
  const downloadPromise = page.waitForEvent('download')
  await page.locator('#recordsDialog [data-action="export-records"]').click()
  const download = await downloadPromise
  const exported = JSON.parse(await readFile(await download.path(), 'utf8'))
  assert.equal(exported.simulatedRecords.length, 2)
  assert.equal(exported.observations[0].pitch, '较低')
  await page.keyboard.press('Escape')
  await page.locator('.chrome [data-action="notes"]').click()
  await expect(page.locator('#notesText')).not.toBeEmpty()
  await page.keyboard.press('Escape')
  await page.locator('#fullscreen').click()
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true)
  await page.evaluate(() => document.exitFullscreen())
  report.tests.push('observation, scoped models, audio, harmonics, reading tables, records, export, quizzes, notes, fullscreen')
  await context.close()

  const standalone = resolve(here, '.cache/isolated/lesson.html')
  await copyFile(fileURLToPath(url), standalone)
  const offline = await browser.newContext({ viewport: { width: 1280, height: 720 }, offline: true, reducedMotion: 'reduce' })
  const offlinePage = await offline.newPage()
  offlinePage.on('pageerror', error => problems.push(`offline: ${error.message}`))
  await offlinePage.goto(pathToFileURL(standalone).href)
  await ready(offlinePage)
  await jump(offlinePage, 'pitch-lab')
  await expect(offlinePage.locator('.slide.active [data-action="scan"]')).toBeDisabled()
  await checkLayout(offlinePage, { width: 1280, height: 720 }, 11, 'isolated-offline-reduced-motion')
  await offline.close()
  report.tests.push('isolated standalone file, offline, reduced motion')
  assert.equal(report.layouts.length, 129, 'retain the original 129 layout checks')

  for (const regression of [verifyBrandAndControls, verifyMotionControls, verifyScanMotion, verifyReducedStartup, verifyVisibilityMotion]) {
    try { await regression() }
    catch (error) { problems.push(`${regression.name}: ${error.stack}`) }
  }
} catch (error) {
  problems.push(error.stack)
} finally {
  await browser.close()
  if (report.html) {
    try {
      const sha256 = createHash('sha256').update(await readFile(fileURLToPath(url))).digest('hex')
      if (sha256 !== report.html.sha256) problems.push(`Generated HTML changed during verification: ${report.html.sha256} -> ${sha256}`)
    } catch (error) { problems.push(`Cannot recheck verified HTML: ${error.message}`) }
  }
  if (report.requests.length) problems.push(`Unexpected remote requests: ${report.requests.join(', ')}`)
  report.problems = problems
  report.passed = problems.length === 0
  await writeFile(resolve(here, 'verification.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify({ html: report.html, layoutChecks: report.layouts.length, logoChecks: report.logos.length, toolbarChecks: report.toolbars.length, tests: report.tests, problems }, null, 2))
  if (problems.length) process.exitCode = 1
}
