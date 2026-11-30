import { fileURLToPath } from 'node:url'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { existsSync, readFileSync, mkdirSync, copyFileSync, cpSync, realpathSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const product = resolve(root, 'packages/product-ui/src/client')
const dependencies = Object.keys(JSON.parse(readFileSync(resolve(here, 'package.json'), 'utf8')).dependencies as Record<string, string>)
/** Product source imports resolve to the canonical package, without a Harness module table. */
export function productSources(): Plugin {
  return {
    name: 'physicsos-static-product-sources', enforce: 'pre',
    async resolveId(source, importer) {
      if (source.startsWith('@product/')) {
        const path = source.slice('@product/'.length)
        return this.resolve(resolve(product, path), importer, { skipSelf: true })
      }
      const domain = /^@physicsos\/([^/]+)(?:\/(.*))?$/.exec(source)
      if (domain) {
        const subpath = domain[1] === 'product-ui' && domain[2]?.startsWith('physics/') ? `client/${domain[2]}` : domain[2] || 'index.ts'
        return this.resolve(resolve(root, 'packages', domain[1]!, 'src', subpath), importer, { skipSelf: true })
      }
      if (dependencies.some(name => source === name || source.startsWith(`${name}/`)) && importer && !importer.startsWith(here)) return this.resolve(source, resolve(here, 'src/main.tsx'), { skipSelf: true })
      return null
    },
  }
}

interface SourceClosureModule { readonly path: string; readonly sha256: string }

/** Emit hashes only for included source modules inside this repository checkout. */
export function sourceClosure(): Plugin {
  return {
    name: 'physicsos-web-source-closure',
    generateBundle() {
      const workspace = realpathSync(root), files = new Map<string, SourceClosureModule>()
      for (const id of this.getModuleIds()) {
        if (!this.getModuleInfo(id)?.isIncluded) continue
        const clean = id.replace(/[?#].*$/, '')
        if (!isAbsolute(clean)) continue
        const path = resolve(clean)
        if (!statSync(path, { throwIfNoEntry: false })?.isFile()) continue
        const name = relative(workspace, realpathSync(path))
        if (name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name) || name.split(sep).includes('node_modules')) continue
        const relativePath = name.split(sep).join('/')
        if (relativePath === 'apps/web/dist/source-closure.json') continue
        const content = readFileSync(path)
        files.set(relativePath, { path: relativePath, sha256: createHash('sha256').update(content).digest('hex') })
      }
      const modules = [...files.values()].sort((a, b) => a.path.localeCompare(b.path))
      const sourceDigest = process.env.PHYSICSOS_BUILD_SOURCE_DIGEST
      this.emitFile({
        type: 'asset',
        fileName: 'source-closure.json',
        source: `${JSON.stringify({ schemaVersion: 1, revision: process.env.PHYSICSOS_BUILD_REVISION || null,
          sourceDigest: sourceDigest || null, modules }, null, 2)}\n`,
      })
    },
  }
}

function matchingPdfAssets(): Plugin {
  return {
    name: 'physicsos-matching-pdf-assets',
    writeBundle() {
      const require = createRequire(import.meta.url), worker = require.resolve('pdfjs-dist/build/pdf.worker.min.mjs')
      const installed = dirname(dirname(worker)), output = resolve(here, 'dist/physicsos/pdfjs')
      mkdirSync(output, { recursive: true }); copyFileSync(worker, resolve(output, 'pdf.worker.min.js'))
      for (const directory of ['cmaps', 'standard_fonts', 'wasm']) if (existsSync(resolve(installed, directory))) cpSync(resolve(installed, directory), resolve(output, directory), { recursive: true })
    },
  }
}

export default defineConfig({
  root: here, plugins: [productSources(), react(), matchingPdfAssets(), sourceClosure()], publicDir: 'public',
  define: { __PHYSICSOS_OPTIONAL_BUNDLES__: 'false', __PHYSICSOS_VERSION__: JSON.stringify('1.0.0'), __PHYSICSOS_BUILT_AT__: JSON.stringify(new Date().toISOString()), __PHYSICSOS_BUILT_DAY__: JSON.stringify(new Date().toISOString().slice(0, 10)) },
  resolve: {
    dedupe: ['react', 'react-dom', '@xyflow/react', 'zustand'],
  },
  server: {
    fs: { allow: [root] },
    proxy: {
      // Static /physicsos/* assets stay in public/. Keep Host and Origin on Python requests.
      '^/physicsos/(?:v1|auth|admin|projects|knowledge|experiment-assets|experiments|visual-materials|developer-prompts|question-code|learning|whiteboards|courseware|usage|activity|experiment-runs|paper|model-pool|notice|ops/metrics)(?:/|[?]|$)': {
        target: 'http://127.0.0.1:8000', changeOrigin: false,
      },
    },
  },
  build: {
    target: 'es2022', outDir: 'dist', emptyOutDir: true,
    rollupOptions: { output: { manualChunks(id) { if (id.includes('pdfjs-dist')) return 'pdf'; if (id.includes('/three/')) return 'three'; if (id.includes('/@xyflow/')) return 'canvas-flow' } } },
  },
})
