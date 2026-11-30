import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'

const here = dirname(fileURLToPath(import.meta.url))
const output = resolve(here, 'teacher-guide.html')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const html = await readFile(output)
const original = await readFile(resolve(here, '../../../overlays/harness/files/apps/web/public/physicsos/website/assets/logo.png'))
const natural = [original.readUInt32BE(16), original.readUInt32BE(20)]
const report = { file: 'teacher-guide.html', bytes: html.length, sha256: hash(html), logoSha256: hash(original), viewports: [], requests: [], errors: [], passed: false }
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] })

try {
  await mkdir(resolve(here, 'screens'), { recursive: true })
  const context = await browser.newContext()
  await context.route(/^https?:\/\//, route => { report.requests.push(route.request().url()); return route.abort() })
  const page = await context.newPage()
  page.on('pageerror', error => report.errors.push(error.message))
  for (const size of [{ width: 1360, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(size)
    await page.goto(pathToFileURL(output).href)
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all([...document.images].map(image => image.decode()))
    })
    const logos = page.locator('.guide-brand img')
    assert.equal(await logos.count(), 1, 'teacher guide must have one brand logo')
    const src = await logos.getAttribute('src')
    assert.match(src, /^data:image\/png;base64,/)
    assert.equal(hash(Buffer.from(src.split(',')[1], 'base64')), report.logoSha256, 'guide logo must preserve official PNG bytes')
    const measurement = await page.evaluate(() => {
      const image = document.querySelector('.guide-brand img')
      const bounds = image.getBoundingClientRect()
      return {
        viewport: [innerWidth, innerHeight], documentWidth: document.documentElement.scrollWidth,
        logo: { complete: image.complete, natural: [image.naturalWidth, image.naturalHeight], rendered: [bounds.width, bounds.height] },
        fonts: ['Sans', 'Serif'].map(kind => {
          const family = `PhysicsOS Course ${kind}`
          const element = kind === 'Sans' ? document.body : document.querySelector('h1')
          return [...document.fonts].some(font => font.family.includes(family) && font.status === 'loaded')
            && getComputedStyle(element).fontFamily.includes(family)
            && document.fonts.check(`500 24px "${family}"`, '声音的特性')
        }),
      }
    })
    report.viewports.push(measurement)
    assert.ok(measurement.documentWidth <= size.width + 1, `${size.width}: teacher guide must not scroll horizontally`)
    assert.equal(measurement.logo.complete, true)
    assert.deepEqual(measurement.logo.natural, natural)
    assert.ok(measurement.logo.rendered.every(value => value > 0))
    assert.ok(Math.abs(measurement.logo.rendered[0] / measurement.logo.rendered[1] - natural[0] / natural[1]) < 0.01, 'logo must retain its aspect ratio')
    assert.deepEqual(measurement.fonts, [true, true], 'embedded Chinese fonts must load')
    await page.screenshot({ path: resolve(here, `screens/teacher-guide-${size.width}.png`) })
  }
  assert.deepEqual(report.requests, [], 'guide must not load remote resources')
  assert.deepEqual(report.errors, [], 'guide must not have page errors')
  assert.equal(hash(await readFile(output)), report.sha256, 'guide changed during verification')
  report.passed = true
} catch (error) {
  report.errors.push(error.message)
  process.exitCode = 1
} finally {
  await browser.close()
  await writeFile(resolve(here, 'guide-verification.json'), `${JSON.stringify(report, null, 2)}\n`)
}
console.log(JSON.stringify(report, null, 2))
