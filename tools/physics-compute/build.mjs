import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

async function loadEsbuild() {
  for (const specifier of [
    'esbuild',
    new URL('../../node_modules/esbuild/lib/main.js', import.meta.url).href,
    new URL('../../node_modules/.pnpm/esbuild@0.28.1/node_modules/esbuild/lib/main.js', import.meta.url).href,
  ]) {
    if (specifier.startsWith('file:') && !existsSync(fileURLToPath(specifier))) continue
    try {
      return await import(specifier)
    } catch {
      // try next candidate
    }
  }
  throw new Error('Physics compute requires locked esbuild 0.28.1')
}

const { build, version } = await loadEsbuild()
if (version !== '0.28.1') throw new Error('Physics compute requires the locked esbuild 0.28.1')

const result = await build({
  absWorkingDir: fileURLToPath(new URL('../..', import.meta.url)),
  entryPoints: ['tools/physics-compute/src/server.ts'],
  tsconfig: 'tools/physics-compute/tsconfig.json',
  outfile: 'tools/physics-compute/dist/server.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  metafile: true,
  write: false,
})

const allowedSource = /^(?:tools\/physics-compute\/src|packages\/(?:agent-tools|question-core|shared|engine-[a-z-]+|physics-[a-z-]+)\/src)\//
for (const file of Object.keys(result.metafile.inputs)) {
  if (!allowedSource.test(file)) throw new Error(`Unexpected physics compute source: ${file}`)
}
for (const output of Object.values(result.metafile.outputs)) {
  for (const dependency of output.imports) {
    if (!dependency.external || !dependency.path.startsWith('node:')) {
      throw new Error(`Unexpected physics compute bundle dependency: ${dependency.path}`)
    }
  }
}

await mkdir(new URL('./dist/', import.meta.url), { recursive: true })
await writeFile(new URL('./dist/server.mjs', import.meta.url), result.outputFiles[0].contents)
