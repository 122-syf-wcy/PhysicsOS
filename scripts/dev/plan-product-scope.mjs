import { execFileSync } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { planProductBuilds } from './product-build-plan.mjs'

const projectRoot = fileURLToPath(new URL('../../', import.meta.url))
// Restrict Git's inventory to native product inputs; never walk reference trees or build caches.
const roots = ['apps/web', 'packages', 'tools/validation-worker', 'tools/physics-compute', 'services/api', 'services/pi-agent',
  'scripts/deploy', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json', '.npmrc', 'patches']
const noise = /(?:^|\/)(?:node_modules|dist|coverage|__pycache__|\.venv|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.env(?:[._][^/]*)?)(?:\/|$)|\.(?:py[co]|tsbuildinfo)$/

function git(root, ...args) {
  return execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', root, ...args],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
}

function checkPath(name) {
  if (typeof name !== 'string' || /[\\\0\r\n]|^[A-Za-z]:/.test(name) || name.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Expected a repository-relative file path: ' + JSON.stringify(name))
  }
  return name
}

export async function planProductScope({ root = projectRoot, base = 'HEAD', changed } = {}) {
  root = await realpath(root)
  const names = (...args) => git(root, ...args, '-z', '--', ...roots).split('\0').filter(name => name && !name.endsWith('/') && !noise.test(name))
  const untracked = names('ls-files', '--others', '--exclude-standard')
  const missing = new Set(names('ls-files', '--deleted'))
  const files = new Set([...names('ls-files', '--cached'), ...untracked].filter(name => !missing.has(name)))
  let inputs = changed
  if (inputs === undefined) {
    const revision = git(root, 'rev-parse', '--verify', '--end-of-options', base + '^{commit}').trim()
    // Count both ends of a rename, including a move out of a product root.
    inputs = [...names('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', revision), ...untracked]
  }
  inputs = [...new Set(inputs.map(checkPath).filter(name => !noise.test(name)))].sort()

  const readSource = async name => {
    const path = join(root, name)
    if (!files.has(name) || await realpath(path) !== path) throw new Error('Not a regular repository input: ' + name)
    return readFile(path, 'utf8')
  }
  const manifests = [...files].filter(name => /^packages\/[^/]+\/package\.json$/.test(name))
  const packages = await Promise.all(manifests.map(async file => {
    const meta = JSON.parse(await readSource(file))
    return { name: meta.name, path: posix.dirname(file), dependencies: Object.keys({ ...meta.dependencies, ...meta.optionalDependencies, ...meta.peerDependencies }) }
  }))
  const { productSummary, productUnits } = await planProductBuilds({ files, packages, changed: inputs, readSource })
  // This is a scope report, not a release recipe. In particular, don't suggest retagging a runtime image.
  return { dryRun: true, source: 'working-tree', productSummary, productUnits: productUnits.map(
    ({ id, path, affected, inputs, dependencyInputs, requiresDependencyRefresh }) => ({ id, path, affected, inputs, dependencyInputs, requiresDependencyRefresh }),
  ) }
}

const usage = 'Usage: pnpm build:plan [--base <revision> | --changed <repository-relative files...>]'
async function main(args) {
  if (args[0] === '--') args = args.slice(1)
  if (args.length === 1 && args[0] === '--help') return console.log(usage)
  let options = {}
  if (args[0] === '--base' && args.length === 2 && !args[1].startsWith('-')) options = { base: args[1] }
  else if (args[0] === '--changed' && args.length > 1 && args.slice(1).every(arg => !arg.startsWith('--'))) options = { changed: args.slice(1) }
  else if (args.length) throw new Error(usage)
  console.log(JSON.stringify(await planProductScope(options), null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { console.error('build:plan: ' + error.message); process.exitCode = 1 })
}
