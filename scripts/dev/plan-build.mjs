#!/usr/bin/env node
/** Read-only build planning for canonical working-tree sources; never builds or publishes. */
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { indexPackages, isSourcePath, planBuild, scopedBuildCommands } from '../deploy/release-build.mjs'
import { readHarnessPruning } from '../deploy/harness-prune.mjs'
import { planProductBuilds } from './product-build-plan.mjs'

const HARNESS = 'vendor/deepseek-harness'
const OVERLAY = 'overlays/harness/files/'
const defaultRoot = fileURLToPath(new URL('../../', import.meta.url))
function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Cannot inspect build inputs: ' + result.stderr.trim())
  return result.stdout.split('\0').filter(Boolean)
}
const canonical = name => name.startsWith(OVERLAY) ? HARNESS + '/' + name.slice(OVERLAY.length) : name

export async function planWorkingTree({ root = defaultRoot, changed, base = 'HEAD' } = {}) {
  root = resolve(root)
  const removed = await readHarnessPruning(root)
  const pruned = name => removed.some(path => name === HARNESS + '/' + path || name.startsWith(HARNESS + '/' + path + '/'))
  const patch = await readFile(join(root, 'overlays/harness/upstream-changes.patch'), 'utf8').catch(error => error.code === 'ENOENT' ? '' : Promise.reject(error))
  const patchTargets = [...patch.matchAll(/^diff --git a\/(.+) b\/(.+)$/gm)].map(match => HARNESS + '/' + match[2])
  const files = new Map(), overlayDeleted = [], vendorUntracked = []
  for (const directory of ['', HARNESS]) {
    const cwd = join(root, directory), deleted = new Set(git(cwd, ['ls-files', '--deleted', '-z']))
    if (!directory) overlayDeleted.push(...[...deleted].filter(name => name.startsWith(OVERLAY)).map(canonical))
    else vendorUntracked.push(...git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']).map(name => HARNESS + '/' + name))
    for (const name of git(cwd, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])) {
      const full = directory ? directory + '/' + name : name
      if (!deleted.has(name) && isSourcePath(full) && !pruned(full)) files.set(full, full)
    }
  }
  const managed = new Set([...patchTargets, ...overlayDeleted])
  for (const [name] of files) if (name.startsWith(OVERLAY) && !pruned(canonical(name))) { files.set(canonical(name), name); managed.add(canonical(name)) }
  for (const name of overlayDeleted) files.delete(name)
  const sources = new Map()
  const readSource = name => {
    if (!sources.has(name)) sources.set(name, files.has(name) ? readFile(join(root, files.get(name)), 'utf8') : Promise.reject(Object.assign(new Error('Source is not in the canonical inventory: ' + name), { code: 'ENOENT' })))
    return sources.get(name)
  }
  const packages = await indexPackages(root, { files: Object.fromEntries([...files.keys()].map(name => [name, true])) }, { readSource })
  let inputs = changed, pinChanged = false
  if (!inputs || base !== 'HEAD') {
    const revision = git(root, ['rev-parse', '--verify', '--end-of-options', base + '^{commit}'])[0].trim()
    const basePin = /^160000 commit ([0-9a-f]{40})\t/.exec(git(root, ['ls-tree', revision, HARNESS]).join(''))?.[1]
    pinChanged = Boolean(basePin && basePin !== git(join(root, HARNESS), ['rev-parse', 'HEAD'])[0].trim())
    if (!inputs) {
      inputs = [...git(root, ['diff', '--name-only', '-z', revision, '--']), ...git(root, ['ls-files', '--others', '--exclude-standard', '-z'])].filter(name => name !== HARNESS)
      const vendorChanges = [...git(join(root, HARNESS), ['diff', '--name-only', '-z', 'HEAD', '--']).map(name => HARNESS + '/' + name), ...vendorUntracked]
      inputs.push(...vendorChanges.filter(name => !managed.has(name) && !pruned(name)))
    }
  }
  if (inputs.includes('overlays/harness/upstream-changes.patch')) inputs = [...inputs, ...patchTargets]
  const sourceInputs = []
  for (const name of inputs) {
    // Git reports an untracked nested repository as a directory ending in '/'.
    // Apply source exclusions to that directory before requiring a file path.
    const directory = typeof name === 'string' && name.endsWith('/')
    const path = directory ? name.slice(0, -1) : name
    if (typeof path !== 'string' || isAbsolute(path) || /[\\\0\r\n]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Expected a repository-relative source path: ' + name)
    if (!isSourcePath(path)) continue
    if (directory) throw new Error('Expected a repository-relative source path: ' + name)
    sourceInputs.push(name)
  }
  const selected = [...new Set(sourceInputs.map(canonical))].sort()
  const plan = planBuild({ packages, changed: selected.filter(name => files.has(name)), deleted: selected.filter(name => !files.has(name)) })
  if (pinChanged || selected.includes('overlays/harness/prune.json')) { plan.fullBuild = true; plan.requiresBuilderPreparation = true }
  const product = await planProductBuilds({ files, packages, changed: selected, readSource })
  const compatibilityCommands = scopedBuildCommands(plan)
  return { dryRun: true, source: 'working-tree', summary: { indexedPackages: packages.length, changedInputs: selected.length, compilePackages: plan.packageScopes.filter(pkg => pkg.mode !== 'files').length, fileOnlyPackages: plan.packageScopes.filter(pkg => pkg.mode === 'files').length, compilerProcesses: compatibilityCommands.filter(step => step.tool === 'typescript').length, bundles: compatibilityCommands.filter(step => step.tool === 'tsdown').length, vite: plan.vite, requiresBuilderPreparation: plan.requiresBuilderPreparation, fullBuild: plan.fullBuild, productUnits: product.productSummary.affectedUnits, productDependencyRefresh: product.productSummary.dependencyRefreshUnits }, ...plan, ...product, compatibilityCommands, commands: [...compatibilityCommands, ...product.productCommands] }
}

async function main() {
  const args = process.argv.slice(2), changed = []
  let base = 'HEAD'
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--base' && args[index + 1]) base = args[++index]
    else if (args[index] === '--changed') {
      while (args[index + 1] && !args[index + 1].startsWith('--')) changed.push(args[++index])
      if (!changed.length) throw new Error('--changed requires repository-relative paths')
    } else throw new Error('Use --base <revision> or --changed <paths...>')
  }
  console.log(JSON.stringify(await planWorkingTree({ base, changed: changed.length ? changed : undefined }), null, 2))
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error('build-plan: ' + error.message); process.exitCode = 1 })
