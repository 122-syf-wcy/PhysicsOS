/** Compile the product's real experiment runtimes (engines + workspace bridges) into one module for the film.
 *  Same recipe as scripts/developers/compile-lab-runtimes.mjs, but read from the overlay (the current product source).
 *    node tools/compile-runtime.mjs            -> out/runtime.mjs   (Node: probing experiments, checks)
 *    node tools/compile-runtime.mjs --browser  -> js/runtime.js     (the film page runs the engine itself, frame by frame) */
import { createRequire } from 'node:module'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
const client = join(root, 'overlays/harness/files/packages/client/ui-physicsos')
const deps = join(root, 'vendor/deepseek-harness/packages/client/ui-physicsos')          // where the installed dependencies live
const require = createRequire(join(deps, 'package.json'))
const { Rolldown } = await import(pathToFileURL(require.resolve('tsdown')).href)
const browser = process.argv.includes('--browser')
const output = process.env.RUNTIME_OUT ?? join(here, browser ? '../js/runtime.js' : '../out/runtime.mjs')
const entry = output + '.entry.ts'
await mkdir(dirname(output), { recursive: true })
await writeFile(entry, `
import { EXPERIMENT_TEMPLATES } from ${JSON.stringify(join(client, 'src/client/physics/experiment-templates.ts'))};
import { buildWorkspaceRuntime } from ${JSON.stringify(join(client, 'src/client/physics/build-workspace-runtime.ts'))};
import { zh } from ${JSON.stringify(join(client, 'src/client/locales.ts'))};
export const templates = EXPERIMENT_TEMPLATES.filter(t => !t.comingSoon).map(t => ({ id: t.id, domain: t.domain, label: zh[t.label], raw: Object.fromEntries(Object.entries(t).filter(([k, v]) => typeof v !== 'function')) }));
export const strings = zh;
export function createExperiment(id) {
  const target = EXPERIMENT_TEMPLATES.find(t => t.id === id);
  if (!target || target.comingSoon) throw new Error('Unknown experiment');
  const runtime = buildWorkspaceRuntime(target.domain, target.createScene(zh[target.label]).scene);
  if (!runtime) throw new Error('No runtime');
  return runtime;
}
export function snapshotOf(runtime, id) {
  const {sampleReadout, ...value} = runtime.getSnapshot();
  return JSON.parse(JSON.stringify({...value, experimentId:id, revision:value.sceneRevision, source:'platform-engine'}));
}
`)
const build = await Rolldown.rolldown({ input: entry, platform: browser ? 'browser' : 'node', tsconfig: join(deps, 'tsconfig.json'),
  transform: { define: { 'process.env.NODE_ENV': '"production"' } }, plugins: [{ name: 'runtime-dependencies', resolveId(id) {
  if (id.startsWith('@physicsos/')) {
    const [name, ...subpath] = id.slice(11).split('/')
    const directory = join(root, 'packages', name)
    if (subpath.length === 0) return join(directory, 'src/index.ts')
    return createRequire(join(directory, 'package.json')).resolve(id)
  }
  if (!id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0') && !id.startsWith('node:')) { try { return require.resolve(id) } catch { return null } }
  return null
} }], onwarn(warning) { throw new Error(warning.message) } })
try { const result = await build.generate({ format: 'esm', codeSplitting: false }); await writeFile(output, result.output.find(p => p.type === 'chunk').code) }
finally { await build.close(); await rm(entry) }
console.log('compiled the product runtimes ->', output)
