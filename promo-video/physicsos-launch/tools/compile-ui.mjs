/** Compile the product's own interface code for the film: the React leaf components of the 实验工作台 and the 实验中心,
 *  with their CSS modules, read from the overlay (the current product source) and bundled for the film page.
 *    node tools/compile-ui.mjs   ->  js/ui.js  +  css/product-ui.css  +  css/product-theme.css  +  css/katex/
 *  What is swapped on the way in (see ui/shims/): image-backed parts (mascot, generated cover plates, the logo PNG)
 *  become code-drawn stand-ins, because this film uses no existing picture assets. */
import { createRequire } from 'node:module'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const film = resolve(here, '..')
const root = resolve(here, '../../..')
const client = join(root, 'overlays/harness/files/packages/client/ui-physicsos/src/client')
const harness = join(root, 'vendor/deepseek-harness')
const deps = join(harness, 'packages/client/ui-physicsos')          // where the installed dependencies live
const primitives = join(harness, 'packages/client/ui-primitives')
const require = createRequire(join(deps, 'package.json'))
const requirePrimitives = createRequire(join(primitives, 'package.json'))
const { Rolldown } = await import(pathToFileURL(require.resolve('tsdown')).href)
const { transform } = await import(pathToFileURL(require.resolve('lightningcss')).href)

const SHIMS = new Map([
  [join(client, 'Mascot.tsx'), join(film, 'ui/shims/Mascot.tsx')],
  [join(client, 'PhysicsOSMark.tsx'), join(film, 'ui/shims/PhysicsOSMark.tsx')],
  [join(client, 'physics/experiment-artwork.tsx'), join(film, 'ui/shims/experiment-artwork.tsx')],
])
const shimFiles = new Set(SHIMS.values())
const BARE = new Map([
  ['@deepseek-ai/dsh-client-ui-primitives', join(film, 'ui/shims/primitives.ts')],
])
const CSS = '\0film-css:'
const sheets = new Map()   // file -> compiled css, in import order

// Three navigation glyphs are alpha-mask picture files in the product. The film draws the same three signs as SVG paths.
const stroke = body => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.25' stroke-linecap='round' stroke-linejoin='round'>${body}</svg>`)}")`
const MASKS = {
  'projects.png': stroke("<path d='M1.9 4.4c0-.6.5-1.1 1.1-1.1h3.1l1.4 1.6h5.5c.6 0 1.1.5 1.1 1.1v5.9c0 .6-.5 1.1-1.1 1.1H3c-.6 0-1.1-.5-1.1-1.1z'/>"),
  'canvas.png': stroke("<rect x='1.7' y='3' width='12.6' height='10' rx='1.7'/><circle cx='5.1' cy='8' r='1.15'/><circle cx='10.9' cy='8' r='1.15'/><path d='M6.3 8h3.4M8.6 6.9 9.7 8 8.6 9.1'/>"),
  'whiteboard.png': stroke("<rect x='1.9' y='2.6' width='12.2' height='8.6' rx='1.3'/><path d='M5.2 11.3 4.2 13.8M10.8 11.3l1 2.5M5 8.4c1-.2 1.4-2.6 2.3-2.6.9 0 .5 2.3 1.4 2.3.6 0 .9-.7 1.4-.7'/><path d='M11.2 6.1l1.1-1.1'/>"),
}
const drawnMasks = css => css.replace(/url\("\/physicsos\/navigation\/([a-z]+\.png)"\)/g, (all, name) => MASKS[name] ?? all)

const build = await Rolldown.rolldown({
  input: join(film, 'ui/film-ui.tsx'), platform: 'browser', tsconfig: join(deps, 'tsconfig.json'),
  transform: { define: { 'process.env.NODE_ENV': '"production"', __PHYSICSOS_VERSION__: '"film"', __PHYSICSOS_BUILT_AT__: '""', __PHYSICSOS_BUILT_DAY__: '""', __PHYSICSOS_OPTIONAL_BUNDLES__: 'false' }, jsx: 'react-jsx' },
  plugins: [{
    name: 'film-ui',
    resolveId(id, importer) {
      if (id.startsWith(CSS)) return id
      if (BARE.has(id)) return BARE.get(id)
      if (id.startsWith('@client/')) id = join(client, id.slice(8))
      else if (id.startsWith('@primitives/')) id = join(primitives, 'src', id.slice(12))
      else if (id.startsWith('@harness/')) id = join(harness, 'packages/client', id.slice(9))
      const absolute = id.startsWith('/') ? id : id.startsWith('.') && importer && !importer.startsWith('\0') ? resolve(dirname(importer), id) : undefined
      if (absolute !== undefined) {
        const plain = absolute.replace(/\?real$/, '')
        if (absolute.endsWith('?real')) return plain                                   // a shim asking for the file it stands in for
        if (SHIMS.has(plain) && !shimFiles.has(importer)) return SHIMS.get(plain)
        if (plain.endsWith('.module.css')) return CSS + plain + '.mjs'
        if (plain.endsWith('.css')) return CSS + plain + '.mjs'
        return existsSync(plain) ? plain : null
      }
      if (id.startsWith('@physicsos/')) {
        const [name, ...subpath] = id.slice(11).split('/')
        const directory = join(root, 'packages', name)
        if (subpath.length === 0) return join(directory, 'src/index.ts')
        return createRequire(join(directory, 'package.json')).resolve(id)
      }
      if (!id.startsWith('\0') && !id.startsWith('node:')) {
        const from = importer && importer.startsWith(primitives) ? requirePrimitives : require
        try { return from.resolve(id) } catch { try { return require.resolve(id) } catch { return null } }
      }
      return null
    },
    async load(id) {
      if (!id.startsWith(CSS)) return null
      const file = id.slice(CSS.length, -4), source = await readFile(file)
      if (!file.endsWith('.module.css')) { sheets.set(file, transform({ filename: file, code: source }).code.toString()); return 'export {}' }
      // readable, stable class names: <file>_<local>, e.g. LabWorkspace_toolbar
      const name = basename(file).replace('.module.css', '')
      const { code, exports } = transform({ filename: file, code: source, cssModules: { pattern: `${name}_[local]` } })
      sheets.set(file, code.toString())
      const map = Object.fromEntries(Object.entries(exports ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([local, e]) => [local, [e.name, ...e.composes.map(c => c.name)].join(' ')]))
      return `export default ${JSON.stringify(map)}`
    },
    transform(code, id) {
      // the product links KaTeX's stylesheet from its own static path; the film serves the same file from css/katex/
      if (id.endsWith('physics/MathText.tsx')) return code.replace("'/physicsos/katex/katex.min.css'", "'css/katex/katex.min.css'")
      return null
    },
  }],
  onwarn(warning) { if (!/sourcemap|Sourcemap/.test(warning.message)) console.warn('[warn]', warning.message.slice(0, 300)) },
})
try {
  const result = await build.generate({ format: 'esm', codeSplitting: false })
  const chunk = result.output.find(p => p.type === 'chunk')
  await mkdir(join(film, 'js'), { recursive: true }); await mkdir(join(film, 'css'), { recursive: true })
  // Rolldown 1.1 folds KaTeX's lexer strings together and loses their lone surrogates (\uD800 comes out as U+FFFD + "d800",
  // which turns a character class into "almost anything" and breaks every \command). Put the escapes back.
  const code = chunk.code.replace(/\uFFFD(d[89a-f][0-9a-f]{2})/g, '\\u$1')
  if (code.includes('\uFFFD')) throw new Error('a replacement character is left in the bundle: a string lost its encoding')
  await writeFile(join(film, 'js/ui.js'), code)
  // stylesheets in the order their modules run (the order the product injects its style tags), so the file is the same every build
  const order = Object.keys(chunk.modules ?? {}).filter(id => id.startsWith(CSS)).map(id => id.slice(CSS.length, -4))
  const css = order.filter(file => sheets.has(file)).map(file => `/* ${file.replace(root + '/', '')} */\n${sheets.get(file)}`).join('\n\n')
  await writeFile(join(film, 'css/product-ui.css'), drawnMasks(css))
  console.log(`js/ui.js ${(code.length / 1024).toFixed(0)} KB · css/product-ui.css ${(css.length / 1024).toFixed(0)} KB from ${order.length} stylesheets`)
} finally { await build.close() }

// theme tokens: the harness token sheets, as the product loads them (PhysicsOS's own tokens are installed by mountPhysicsOSChrome() in the page)
const theme = join(harness, 'packages/client/ui-theme/src/styles')
await writeFile(join(film, 'css/product-theme.css'), (await Promise.all(['base.css', 'design-platform.css'].map(async f => `/* ui-theme/${f} */\n${await readFile(join(theme, f), 'utf8')}`))).join('\n\n'))
// KaTeX stylesheet and its fonts (from the katex npm package the product depends on)
const katex = dirname(require.resolve('katex/package.json'))
await mkdir(join(film, 'css/katex/fonts'), { recursive: true })
await cp(join(katex, 'dist/katex.min.css'), join(film, 'css/katex/katex.min.css'))
await cp(join(katex, 'dist/fonts'), join(film, 'css/katex/fonts'), { recursive: true, filter: s => !/\.(ttf|woff)$/.test(s) })
console.log('theme + katex copied')

// The 3D stage's own stylesheet. In the product the experiment package lives in an iframe, so its bare `button`, `main` and
// `:root` rules stay inside it; here the same rules are scoped to #stagebox (embedded presentation, as the host shows it).
{
  const { Features } = await import(pathToFileURL(require.resolve('lightningcss')).href)
  let text = await readFile(join(root, 'experiment-packages/lab-collection/public/assets/experiment.css'), 'utf8')
  text = text
    .replace(/html\[data-presentation='embedded'\],\s*html\[data-presentation='embedded'\] body/g, '&')
    .replace(/html\[data-presentation='embedded'\] /g, '& ')
    .replace(/:root\{/g, '&{').replace(/(^|\})body\{/g, '$1&{')
  const scoped = transform({ filename: 'lab-stage.css', code: Buffer.from(`#stagebox{${text}}`), include: Features.Nesting }).code.toString()
  await writeFile(join(film, 'css/lab-stage.css'), `/* experiment-packages/lab-collection/public/assets/experiment.css, scoped to #stagebox */\n${scoped}`)
  console.log('css/lab-stage.css', (scoped.length / 1024).toFixed(1), 'KB')
}
