import { createHash } from 'node:crypto'
import { posix } from 'node:path'

const HARNESS = 'vendor/deepseek-harness'
const OVERLAY = 'overlays/harness/files/'
const canonical = name => name.startsWith(OVERLAY) ? HARNESS + '/' + name.slice(OVERLAY.length) : name
const isTestInput = name => /(?:^|\/)(?:tests|__tests__|fixtures|__fixtures__|__snapshots__)(?:\/|$)|\.(?:spec|test)\.[cm]?[jt]sx?$/.test(name)
const isModule = name => /\.[cm]?[jt]sx?$|\.css$/.test(name) && !isTestInput(name)
const packageName = specifier => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/')
const under = (name, root) => name.startsWith(root + '/')
const sourceInput = (name, root) => under(name, root + '/src') || name === root + '/package.json' || /^(?:assets|resources|public|prompts)\//.test(name.slice(root.length + 1)) && under(name, root)
const workspaceDependencies = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc']
const workerAssembler = 'scripts/deploy/build-validation-workspace.mjs'
const workerDockerfile = 'scripts/deploy/validation-worker.Dockerfile'
const workerSeccomp = 'scripts/deploy/validation-seccomp.json'
const visualStudioRoot = 'tools/validation-worker/visual-studio'
const sharedVisualFrames = [visualStudioRoot + '/frames.mjs', visualStudioRoot + '/frames.d.mts']
const productClient = 'packages/product-ui/src/client'
const legacyClient = HARNESS + '/packages/client/ui-physicsos/src/client'
const signedModules = HARNESS + '/packages/physicsos/plugin-center/plugins'

function importsOf(source) {
  const imports = [...source.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"]([^'"\r\n]+)['"]/g)].map(match => match[1])
  imports.push(...[...source.matchAll(/@import\s+['"]([^'"\r\n]+)['"]/g)].map(match => match[1]))
  return imports
}

function transitiveRoots(roots, dependencies) {
  const result = new Set(), pending = [...roots]
  while (pending.length) {
    const root = pending.pop()
    if (result.has(root)) continue
    result.add(root)
    pending.push(...dependencies.get(root) ?? [])
  }
  return [...result].sort()
}

/** Extends the existing canonical source/package inventory with the three real product consumers. */
export async function planProductBuilds({ files, packages, changed, readSource }) {
  const paths = [...files.keys()].filter(name => !name.startsWith(OVERLAY))
  const available = new Set(paths), resolutionPaths = new Set([...paths, ...changed])
  const sources = new Map()
  const read = name => {
    if (!sources.has(name)) sources.set(name, readSource(name))
    return sources.get(name)
  }
  const json = async name => available.has(name) ? JSON.parse(await read(name)) : undefined
  const byName = new Map(packages.map(pkg => [pkg.name, pkg.path]))
  // A deleted manifest must still invalidate consumers importing that workspace.
  for (const name of changed) {
    const match = /^packages\/([^/]+)\//.exec(name)
    if (match && !byName.has('@physicsos/' + match[1])) byName.set('@physicsos/' + match[1], 'packages/' + match[1])
  }
  const roots = [...new Set(byName.values())].sort((a, b) => b.length - a.length)
  const ownerOf = name => roots.find(root => under(name, root))
  const resolveFile = (importer, specifier) => {
    const base = canonical(posix.normalize(posix.join(posix.dirname(importer), specifier.split('?')[0])))
    const candidates = [base, base.replace(/\.([cm]?)js$/, '.$1ts'), base.replace(/\.jsx$/, '.tsx'), ...['.ts', '.tsx', '.js', '.mjs', '.css', '.json', '/index.ts', '/index.tsx', '/index.js'].map(suffix => base + suffix)]
    return candidates.find(name => resolutionPaths.has(name))
  }
  const dependencyOf = specifier => {
    if (specifier.startsWith('@product/')) return byName.get('@physicsos/product-ui')
    if (specifier.startsWith('@theme/')) return byName.get('@deepseek-ai/dsh-client-ui-theme')
    return byName.get(packageName(specifier))
  }
  const targetsOf = async file => (importsOf(await read(file))).map(specifier => specifier.startsWith('.') ? resolveFile(file, specifier) : dependencyOf(specifier)).filter(Boolean)
  const dependencies = new Map(roots.map(root => [root, new Set()]))
  // Retain the release graph's workspace edges; add relative cross-package imports and CSS aliases.
  for (const pkg of packages) for (const name of pkg.dependencies) {
    const dependency = byName.get(name)
    if (dependency) dependencies.get(pkg.path).add(dependency)
  }
  for (const file of paths.filter(name => name.includes('/src/') && isModule(name))) {
    const owner = ownerOf(file)
    if (!owner) continue
    for (const target of await targetsOf(file)) {
      const dependency = dependencies.has(target) ? target : ownerOf(target)
      if (dependency && dependency !== owner) dependencies.get(owner).add(dependency)
    }
  }
  const directRoots = async root => {
    const result = new Set()
    for (const file of paths.filter(name => under(name, root + '/src') && isModule(name))) {
      for (const target of await targetsOf(file)) {
        const dependency = dependencies.has(target) ? target : ownerOf(target)
        if (dependency) result.add(dependency)
      }
    }
    return result
  }
  const webRoots = transitiveRoots(await directRoots('apps/web'), dependencies)
  const computeRoots = transitiveRoots(await directRoots('tools/physics-compute'), dependencies)
  const workerRoots = await directRoots('tools/validation-worker')
  const workerFiles = new Set()
  const workerConfigPath = 'tools/validation-worker/tsconfig.worker.json'
  const workerConfig = await json(workerConfigPath)
  for (const entry of workerConfig?.include ?? []) {
    const root = /^(packages\/[^/]+)\//.exec(entry)?.[1]
    if (root) workerRoots.add(root)
    if (entry.startsWith('viewport/')) {
      const suffix = entry.slice('viewport/'.length)
      const shared = productClient + '/' + suffix, legacy = legacyClient + '/' + suffix
      workerFiles.add(available.has(shared) ? shared : legacy)
    }
  }
  // Viewport imports are loaded by URL at runtime; the worker's compiler list is their explicit consumer.
  const pending = [...workerFiles]
  while (pending.length) {
    const file = pending.pop()
    if (!available.has(file) || !isModule(file)) continue
    for (const target of await targetsOf(file)) {
      const owner = dependencies.has(target) ? target : ownerOf(target)
      if (owner && owner !== 'packages/product-ui' && owner !== HARNESS + '/packages/client/ui-physicsos') workerRoots.add(owner)
      else if (available.has(target) && !workerFiles.has(target)) { workerFiles.add(target); pending.push(target) }
    }
  }
  const workerSourceRoots = transitiveRoots(workerRoots, dependencies)
  const specs = [
    {
      id: 'web', path: 'apps/web', roots: webRoots,
      configs: ['apps/web/vite.config.ts', 'apps/web/tsconfig.json', 'tsconfig.base.json'],
      // The web player and browser validator consume the same frame adapter.
      extraInputs: ['apps/web/index.html', ...sharedVisualFrames], prefixes: ['apps/web/public'],
      artifacts: ['apps/web/dist/index.html'],
    },
    {
      id: 'validation-worker', path: 'tools/validation-worker', roots: workerSourceRoots,
      configs: ['tools/validation-worker/tsconfig.build.json', workerConfigPath, workerAssembler, workerDockerfile, workerSeccomp],
      extraInputs: [...workerFiles], prefixes: [visualStudioRoot],
      artifacts: ['tools/validation-worker/dist/tools/validation-worker/src/server.js'],
    },
    {
      id: 'physics-compute', path: 'tools/physics-compute', roots: computeRoots,
      configs: ['tools/physics-compute/build.mjs', 'tools/physics-compute/tsconfig.json', 'tsconfig.base.json'],
      extraInputs: [], prefixes: [],
      command: { tool: 'node', args: ['build.mjs'] },
      artifacts: ['tools/physics-compute/dist/server.mjs'],
    },
    {
      id: 'python-api', path: 'services/api', roots: [],
      configs: ['services/api/Dockerfile', 'services/api/.dockerignore', 'services/api/alembic.ini'],
      extraInputs: [], prefixes: ['services/api/migrations'],
      manifest: 'services/api/pyproject.toml', dependencyFiles: ['services/api/pyproject.toml', 'services/api/uv.lock'],
      command: { tool: 'docker', args: ['build', '--target', 'runtime', '-t', 'physicsos-python-api:local', '.'] },
      artifacts: ['physicsos-python-api:local'],
    },
    {
      id: 'pi-agent', path: 'services/pi-agent', roots: [],
      configs: ['services/pi-agent/Dockerfile', 'services/pi-agent/.dockerignore'],
      extraInputs: [], prefixes: [],
      dependencyFiles: ['services/pi-agent/package.json', 'services/pi-agent/package-lock.json'],
      command: { tool: 'docker', args: ['build', '-t', 'physicsos-candidate-pi-agent:local', '.'] },
      artifacts: ['physicsos-candidate-pi-agent:local'],
    },
  ]
  const units = []
  for (const spec of specs) {
    const manifestPath = spec.manifest ?? spec.path + '/package.json'
    const meta = spec.manifest ? undefined : await json(manifestPath)
    const dependencyFiles = spec.dependencyFiles ?? [...new Set([...workspaceDependencies, manifestPath, ...spec.roots.filter(root => root.startsWith('packages/')).map(root => root + '/package.json'), ...paths.filter(name => under(name, spec.path) && /\/(?:pnpm-lock\.yaml|package-lock\.json|\.npmrc)$/.test(name))])].sort()
    const dependencyInputs = changed.filter(name => dependencyFiles.includes(name) || (!spec.manifest && name.startsWith('patches/'))).sort()
    const configInputs = changed.filter(name => spec.configs.includes(name)).sort()
    const inputs = changed.filter(name => !isTestInput(name) && (sourceInput(name, spec.path) || spec.roots.some(root => sourceInput(name, root)) || spec.configs.includes(name) || spec.extraInputs.includes(name) || spec.prefixes.some(prefix => under(name, prefix)) || dependencyInputs.includes(name))).sort()
    const hasManifest = available.has(manifestPath)
    const affected = inputs.length > 0 && (hasManifest || changed.some(name => under(name, spec.path)))
    const command = hasManifest ? spec.command ?? (typeof meta?.scripts?.build === 'string'
      ? { tool: 'pnpm', args: ['run', 'build'] } : undefined) : undefined
    const fingerprint = createHash('sha256')
    for (const name of dependencyFiles) fingerprint.update(JSON.stringify([name, available.has(name) ? await read(name) : null]))
    units.push({
      id: spec.id, path: spec.path, available: command !== undefined, affected,
      inputs, sourcePackages: spec.roots, sharedSourceFiles: spec.id === 'validation-worker' ? [...workerFiles].sort() : [],
      configInputs, dependencyFiles, dependencyInputs, dependencyFingerprint: fingerprint.digest('hex'),
      requiresDependencyRefresh: affected && dependencyInputs.length > 0,
      buildScript: spec.command ? [spec.command.tool, ...spec.command.args].join(' ') : meta?.scripts?.build ?? null,
      commands: affected && command ? [{ unit: spec.id, cwd: spec.path, ...command }] : [],
      requiredArtifacts: spec.artifacts,
    })
  }
  return {
    productUnits: units,
    productCommands: units.flatMap(unit => unit.commands),
    productSummary: {
      affectedUnits: units.filter(unit => unit.affected).map(unit => unit.id),
      dependencyRefreshUnits: units.filter(unit => unit.requiresDependencyRefresh).map(unit => unit.id),
    },
  }
}
