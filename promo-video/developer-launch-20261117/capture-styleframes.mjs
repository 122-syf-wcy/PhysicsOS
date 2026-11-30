import { chromium } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const output = path.resolve(root, process.argv[2] ?? 'out/styleframes-v2')
await mkdir(path.dirname(output), { recursive: true })
await mkdir(output)
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })
await page.goto(pathToFileURL(path.join(root, 'styleframes.html')).href, { waitUntil: 'load' })
await page.evaluate(async () => {
  await document.fonts.ready
  await Promise.all([...document.images].map((image) => image.decode()))
})
const checks = await page.evaluate(() => ({
  images: [...document.images].every((image) => image.complete && image.naturalWidth > 0),
  frames: [...document.querySelectorAll('.frame')].map((frame) => ({
    label: frame.getAttribute('aria-label'),
    width: frame.offsetWidth,
    height: frame.offsetHeight,
  })),
}))
if (!checks.images || checks.frames.length !== 3 || checks.frames.some((frame) => frame.width !== 1920 || frame.height !== 1080)) {
  throw new Error('Styleframe image or size verification failed')
}
for (const [index, frame] of (await page.locator('.frame').all()).entries()) {
  const file = path.join(output, `${String(index + 1).padStart(2, '0')}.png`)
  await frame.screenshot({ path: file })
  console.log(file)
}
await page.screenshot({ path: path.join(output, 'page.png'), fullPage: true })
await writeFile(path.join(output, 'checks.json'), JSON.stringify(checks, null, 2) + '\n')
await browser.close()
