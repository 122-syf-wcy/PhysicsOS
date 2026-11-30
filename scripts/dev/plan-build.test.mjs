import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { planWorkingTree } from './plan-build.mjs'
import { planProductBuilds } from './product-build-plan.mjs'

test('working-tree planning reads canonical overlay sources without applying them to vendor', async t => {
  const root = await mkdtemp(join(tmpdir(), 'physicsos-working-plan-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const overlay = 'overlays/harness/files/packages/client/ui-physicsos'
  const inputs = {
    'packages/physics-whiteboard/package.json': JSON.stringify({ name: '@physicsos/physics-whiteboard' }),
    'packages/physics-whiteboard/src/index.ts': 'export const edit = () => {}',
    [overlay + '/package.json']: JSON.stringify({ name: '@deepseek-ai/dsh-client-ui-physicsos', dsh: { client: './lib/client.js' }, devDependencies: { '@physicsos/physics-whiteboard': 'workspace:*' } }),
    [overlay + '/tsconfig.json']: '{}',
    [overlay + '/tsdown.config.ts']: 'export default clientBundle({})',
    [overlay + '/src/client/controller.ts']: "import { edit } from '@physicsos/physics-whiteboard'",
    'vendor/deepseek-harness/apps/cli/package.json': JSON.stringify({ name: '@deepseek-ai/dsh', dependencies: { '@deepseek-ai/dsh-client-ui-physicsos': 'workspace:*' } }),
    'vendor/deepseek-harness/apps/cli/src/index.ts': 'export {}',
    'vendor/deepseek-harness/apps/cli/tsconfig.json': '{}',
  }
  for (const [name, contents] of Object.entries(inputs)) { await mkdir(join(root, name, '..'), { recursive: true }); await writeFile(join(root, name), contents) }
  for (const cwd of [root, join(root, 'vendor/deepseek-harness')]) {
    for (const args of [['init', '-q'], ['add', '.']]) {
      const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
    }
  }
  const plan = await planWorkingTree({ root, changed: ['packages/physics-whiteboard/src/index.ts'] })
  assert.equal(plan.dryRun, true)
  assert.equal(plan.summary.bundles, 1)
  assert.equal(plan.summary.vite, false)
  assert.deepEqual(plan.packageScopes.map(pkg => pkg.name), ['@deepseek-ai/dsh-client-ui-physicsos'])
  const direct = await planWorkingTree({ root, changed: [overlay + '/src/client/controller.ts'] })
  assert.equal(direct.summary.compilePackages, 1)
  await assert.rejects(readFile(join(root, 'vendor/deepseek-harness/packages/client/ui-physicsos/package.json')), /ENOENT/)
  await assert.rejects(planWorkingTree({ root, changed: ['../outside'] }), /repository-relative/)
  const stale = join(root, 'vendor/deepseek-harness/packages/client/ui-physicsos')
  await mkdir(stale, { recursive: true })
  await writeFile(join(stale, 'package.json'), inputs[overlay + '/package.json'])
  await rm(join(root, overlay, 'package.json'))
  assert.equal((await planWorkingTree({ root, changed: [overlay + '/package.json'] })).fullBuild, true)
  await writeFile(join(root, 'overlays/harness/upstream-changes.patch'), 'diff --git a/tsdown.config.ts b/tsdown.config.ts\n')
  assert.equal((await planWorkingTree({ root, changed: ['overlays/harness/upstream-changes.patch'] })).fullBuild, true)
})

test('default planning includes untracked vendor sources and invalidates the builder when the upstream pin differs from base', async t => {
  const base = await mkdtemp(join(tmpdir(), 'physicsos-plan-pin-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const upstream = join(base, 'upstream'), root = join(base, 'root')
  await mkdir(join(upstream, 'packages/core/session/src'), { recursive: true }); await mkdir(root)
  await writeFile(join(upstream, 'packages/core/session/package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-session' }))
  await writeFile(join(upstream, 'packages/core/session/tsconfig.json'), '{}')
  await writeFile(join(upstream, 'packages/core/session/src/index.ts'), 'export {}')
  const git = (cwd, ...args) => { const result = spawnSync('git', ['-C', cwd, '-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', ...args], { encoding: 'utf8' }); assert.equal(result.status, 0, result.stderr); return result.stdout.trim() }
  git(upstream, 'init', '-q'); git(upstream, 'add', '.'); git(upstream, 'commit', '-qm', 'base')
  git(root, 'init', '-q'); git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', upstream, 'vendor/deepseek-harness'); git(root, 'add', '.'); git(root, 'commit', '-qm', 'base')
  const checkout = join(root, 'vendor/deepseek-harness')
  await writeFile(join(checkout, 'packages/core/session/src/new.ts'), 'export const added = true')
  const untracked = await planWorkingTree({ root })
  assert.deepEqual(untracked.packageScopes.map(pkg => pkg.name), ['@deepseek-ai/dsh-session'])
  await rm(join(checkout, 'packages/core/session/src/new.ts'))
  await writeFile(join(checkout, 'packages/core/session/src/index.ts'), 'export const next = true')
  git(checkout, 'add', '.'); git(checkout, 'commit', '-qm', 'next')
  const changedPin = await planWorkingTree({ root, base: 'HEAD' })
  assert.equal(changedPin.fullBuild, true)
  assert.equal(changedPin.requiresBuilderPreparation, true)
})

test('default planning excludes untracked non-runtime nested repositories before validating file paths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'physicsos-plan-nested-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const vendor = join(root, 'vendor/deepseek-harness')
  const reference = join(root, 'design-refs/skills/frontend-slides')
  for (const cwd of [root, vendor, reference]) {
    await mkdir(cwd, { recursive: true })
    for (const args of [['init', '-q'], ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', 'commit', '--allow-empty', '-qm', 'base']]) {
      const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
    }
  }
  const trackedVendor = spawnSync('git', ['-C', root, 'add', 'vendor/deepseek-harness'], { encoding: 'utf8' })
  assert.equal(trackedVendor.status, 0, trackedVendor.stderr)
  const untracked = spawnSync('git', ['-C', root, 'ls-files', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' })
  assert.equal(untracked.status, 0, untracked.stderr)
  assert.ok(untracked.stdout.split('\0').includes('design-refs/skills/frontend-slides/'))
  const plan = await planWorkingTree({ root })
  assert.equal(plan.summary.changedInputs, 0)
  assert.deepEqual(plan.commands, [])
  assert.equal((await planWorkingTree({ root, changed: ['design-refs/skills/frontend-slides/'] })).summary.changedInputs, 0)
  for (const name of ['packages/runtime/', '../outside/', '/absolute/', 'design-refs/../outside/']) {
    await assert.rejects(planWorkingTree({ root, changed: [name] }), /repository-relative/, name)
  }
})

test('product plans isolate web styles, shared physics, API code, and dependency refreshes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'physicsos-product-plan-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const files = {
    'package.json': JSON.stringify({ name: 'physicsos', packageManager: 'pnpm@11.9.0' }),
    'pnpm-lock.yaml': 'lockfileVersion: \'9.0\'\n',
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    'apps/web/package.json': JSON.stringify({ name: '@physicsos/web', scripts: { build: 'vite build' }, dependencies: { react: '18.3.1' } }),
    'apps/web/vite.config.ts': 'export default {}',
    'apps/web/tsconfig.json': '{}',
    'apps/web/index.html': '<div id="root"></div>',
    'apps/web/src/main.tsx': "import '@physicsos/ui/styles.css'; import '@physicsos/physics-core'; import '@product/surface.ts'",
    'tools/validation-worker/package.json': JSON.stringify({ name: '@physicsos/validation-worker', scripts: { build: 'tsc -p tsconfig.build.json' } }),
    'tools/validation-worker/tsconfig.worker.json': JSON.stringify({ include: ['packages/physics-core/src/index.ts'] }),
    'tools/validation-worker/src/server.ts': "import '@physicsos/physics-core'",
    'scripts/deploy/build-validation-workspace.mjs': "const PACKAGES = ['physics-core']",
    'scripts/deploy/validation-worker.Dockerfile': 'FROM node:24',
    'scripts/deploy/validation-seccomp.json': '{"defaultAction":"SCMP_ACT_ERRNO"}',
    'packages/physics-core/package.json': JSON.stringify({ name: '@physicsos/physics-core' }),
    'packages/physics-core/src/index.ts': 'export const field = 1',
    'packages/ui/package.json': JSON.stringify({ name: '@physicsos/ui' }),
    'packages/ui/src/styles.css': 'body { color: black }',
    'packages/product-ui/package.json': JSON.stringify({ name: '@physicsos/product-ui' }),
    'packages/product-ui/src/client/surface.ts': 'export const surface = true',
  }
  for (const [name, contents] of Object.entries(files)) {
    await mkdir(join(root, name, '..'), { recursive: true })
    await writeFile(join(root, name), contents)
  }
  const inventory = new Map(Object.keys(files).map(name => [name, join(root, name)]))
  const packages = Object.keys(files).filter(name => /^packages\/[^/]+\/package\.json$/.test(name)).map(name => ({ name: JSON.parse(files[name]).name, path: name.slice(0, -'/package.json'.length), dependencies: [] }))
  const plan = changed => planProductBuilds({ files: inventory, packages, changed, readSource: name => readFile(join(root, name), 'utf8') })
  const webStyle = await plan(['packages/ui/src/styles.css'])
  assert.deepEqual(webStyle.productSummary.affectedUnits, ['web'])
  assert.deepEqual(webStyle.productCommands.map(command => command.unit), ['web'])
  assert.deepEqual(webStyle.productUnits.find(unit => unit.id === 'validation-worker').commands, [])

  const physics = await plan(['packages/physics-core/src/index.ts'])
  assert.deepEqual(physics.productSummary.affectedUnits, ['web', 'validation-worker'])
  assert.equal(physics.productUnits.find(unit => unit.id === 'validation-worker').requiresDependencyRefresh, false)

  assert.deepEqual((await plan(['pnpm-lock.yaml'])).productSummary.dependencyRefreshUnits, ['web', 'validation-worker'])
  assert.deepEqual((await plan(['apps/web/src/main.tsx'])).productUnits.find(unit => unit.id === 'web').sourcePackages.sort(), ['packages/physics-core', 'packages/product-ui', 'packages/ui'])
  assert.deepEqual((await plan(['scripts/deploy/validation-seccomp.json'])).productSummary.affectedUnits, ['validation-worker'])
})

test('legacy client rebuild compiles and bundles once without invoking a package manager', async t => {
  const root = await mkdtemp(join(tmpdir(), 'physicsos-rebuild-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const directory of ['scripts/dev', 'scripts/overlay', 'vendor/deepseek-harness/packages/client/ui-physicsos', 'vendor/deepseek-harness/node_modules/typescript/bin', 'vendor/deepseek-harness/node_modules/.bin']) await mkdir(join(root, directory), { recursive: true })
  await cp(new URL('./rebuild-package.sh', import.meta.url), join(root, 'scripts/dev/rebuild-package.sh'))
  const trace = join(root, 'calls')
  const record = name => `require('fs').appendFileSync(${JSON.stringify(trace)}, ${JSON.stringify(name + '\n')})`
  await writeFile(join(root, 'scripts/overlay/harness-overlay.mjs'), `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(trace)}, 'overlay\\n'.replace('\\\\n', '\\n'))`)
  await writeFile(join(root, 'vendor/deepseek-harness/node_modules/typescript/bin/tsc'), record('tsc'))
  await writeFile(join(root, 'vendor/deepseek-harness/node_modules/.bin/tsdown'), '#!/usr/bin/env node\n' + record('tsdown'), { mode: 0o755 })
  const result = spawnSync('bash', [join(root, 'scripts/dev/rebuild-package.sh'), 'packages/client/ui-physicsos', '--client'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal((await readFile(trace, 'utf8')).match(/tsc/g)?.length, 1)
  assert.equal((await readFile(trace, 'utf8')).match(/tsdown/g)?.length, 1)
})
