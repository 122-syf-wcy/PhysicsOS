// Open the film page and evaluate an expression in it:  node tools/eval.mjs '<query>' '<js expression>' [t]
import { pathToFileURL } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url)), film = resolve(here, '..')
const LIB = process.env.LEMO_LIB ?? join(process.env.HOME, 'lemo-opuscar')
process.chdir(LIB)
const { openDemo, closeServer } = await import(pathToFileURL(join(LIB, 'core/render/page.mjs')).href)
const [q = '', expr = 'document.title', t] = process.argv.slice(2)
const { browser, page } = await openDemo(film, { q, warnings: false })
if (t !== undefined) await page.evaluate(x => window.render(x), Number(t))
const out = await page.evaluate(expr)
console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 1))
await browser.close(); closeServer()
