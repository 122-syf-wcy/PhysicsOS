import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const fileCandidate = value => [value, `${value}.ts`, `${value}.tsx`, `${value}.js`, `${value}.json`, path.join(value, 'index.ts')].find(file => { try { return existsSync(file) && !readdirSafe(file) } catch { return false } })
const readdirSafe = value => { try { readdirSync(value); return true } catch { return false } }
const authoritativeFile = (target, root) => {
  const overlay = path.join(root, 'overlays/harness/files')
  const vendor = path.join(root, 'vendor/deepseek-harness')
  if (target.startsWith(`${overlay}${path.sep}`)) return fileCandidate(target) ?? fileCandidate(path.join(vendor, path.relative(overlay, target)))
  if (target.startsWith(`${vendor}${path.sep}`)) return fileCandidate(path.join(overlay, path.relative(vendor, target))) ?? fileCandidate(target)
  return fileCandidate(target)
}
const packageEntries = root => {
  const rows = new Map()
  const visit = (directory, depth) => {
    if (depth > 4) return
    const manifestPath = path.join(directory, 'package.json')
    if (existsSync(manifestPath)) {
      try {
        const manifest = readJson(manifestPath)
        if (typeof manifest.name === 'string' && !rows.has(manifest.name)) rows.set(manifest.name, { directory, manifest })
      } catch { /* Incomplete workspaces are not source packages. */ }
      return
    }
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.')) visit(path.join(directory, entry.name), depth + 1)
    }
  }
  for (const parent of [path.join(root, 'packages'), path.join(root, 'overlays/harness/files/packages'), path.join(root, 'vendor/deepseek-harness/packages'), path.join(root, 'vendor/deepseek-harness/vendor')]) {
    if (existsSync(parent)) visit(parent, 0)
  }
  return rows
}

const exportTarget = (manifest, subpath) => {
  const exports = manifest.exports
  if (typeof exports === 'string') return subpath === '.' ? exports : undefined
  if (exports === undefined || exports === null || typeof exports !== 'object') return undefined
  let target = exports[subpath]
  if (target === undefined && subpath.startsWith('./src/')) target = exports['./src/*']?.replace('*', subpath.slice('./src/'.length))
  if (target !== null && typeof target === 'object') target = target.default ?? target.import ?? target.node
  return typeof target === 'string' ? target : undefined
}

const packageSpecifier = specifier => {
  const match = /^(?:@[^/]+\/)?[^/]+/.exec(specifier)
  if (!match) return undefined
  const name = match[0]
  const rest = specifier.slice(name.length)
  return { name, subpath: rest ? `.${rest}` : '.' }
}

/** Resolve a workspace import to its authoritative package source without loading the Harness workspace. */
export function resolveProductSource(specifier, options = {}) {
  const root = path.resolve(options.root ?? process.cwd())
  const parsed = packageSpecifier(specifier)
  if (!parsed) return undefined
  const entries = options.entries ?? packageEntries(root)
  let entry = entries.get(parsed.name)
  if (parsed.name === '@deepseek-ai/dsh-attachment-local') {
    const overlay = path.join(root, 'overlays/harness/files/packages/attachment/attachment-local')
    if (existsSync(path.join(overlay, 'src/index.ts'))) entry = { directory: overlay, manifest: { exports: { '.': './src/index.ts', './src/*': './src/*' } } }
  }
  if (!entry) return undefined
  const explicitSource = parsed.subpath.startsWith('./src/')
    ? parsed.subpath.slice(2)
    : undefined
  const sourceEntry = parsed.subpath === '.' && existsSync(path.join(entry.directory, 'src/index.ts'))
    ? 'src/index.ts'
    : explicitSource
  const target = exportTarget(entry.manifest, parsed.subpath)
  const sourceTarget = target?.replace(/^\.\/lib\/(?:types\/)?/, './src/').replace(/\.js$/, '.ts')
  const fallback = parsed.subpath === '.' ? entry.manifest.source ?? entry.manifest.module ?? entry.manifest.main : undefined
  const relativeTarget = sourceEntry ?? (sourceTarget && authoritativeFile(path.resolve(entry.directory, sourceTarget), root) ? sourceTarget : undefined) ?? target ?? fallback
  if (relativeTarget === undefined) return undefined
  const absolute = path.resolve(entry.directory, relativeTarget)
  if (!absolute.startsWith(`${path.resolve(entry.directory)}${path.sep}`) && absolute !== path.resolve(entry.directory)) return undefined
  return authoritativeFile(absolute, root)
}

/** esbuild resolver for product source packages and overlaid host plugins. */
export function createProductSourceResolver(options = {}) {
  const root = path.resolve(options.root ?? process.cwd())
  const entries = packageEntries(root)
  return {
    name: 'physicsos-product-source',
    setup(build) {
      build.onResolve({ filter: /^\./ }, args => {
        const target = path.resolve(args.resolveDir, args.path)
        const inHarness = [path.join(root, 'overlays/harness/files'), path.join(root, 'vendor/deepseek-harness')].some(directory => target.startsWith(`${directory}${path.sep}`))
        if (!inHarness) return undefined
        const file = authoritativeFile(target, root)
        return file ? { path: file } : undefined
      })
      build.onResolve({ filter: /^(?:@[^/]+\/)?[^/]+(?:\/.*)?$/ }, args => {
        if (args.path.startsWith('.') || args.path.startsWith('/') || args.path.startsWith('node:')) return undefined
        const resolved = resolveProductSource(args.path, { root, entries })
        return resolved === undefined ? undefined : { path: resolved }
      })
    },
  }
}

/** Enumerate package manifests used by the resolver, for reproducible build-closure reporting. */
export function listProductSourcePackages(options = {}) {
  const root = path.resolve(options.root ?? process.cwd())
  return [...packageEntries(root)].map(([name, entry]) => ({ name, directory: entry.directory }))
    .sort((left, right) => left.name.localeCompare(right.name))
}
