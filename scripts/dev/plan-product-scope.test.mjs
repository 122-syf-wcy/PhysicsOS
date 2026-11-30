import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { planProductScope } from './plan-product-scope.mjs'

const migration = 'services/api/migrations/versions/0001_first.py'
const generation = 'services/api/src/physicsos_api/generation/new_channel.py'
const web = 'apps/web/src/old.tsx'
const worker = 'tools/validation-worker/src/new validator.ts'
const nodeUnits = ['web', 'validation-worker', 'physics-compute']

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'physicsos-native-scope-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['--no-optional-locks', '-C', root, '-c', 'core.hooksPath=/dev/null',
    '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })
  const put = async (name, content) => {
    await mkdir(dirname(join(root, name)), { recursive: true })
    await writeFile(join(root, name), typeof content === 'string' ? content : JSON.stringify(content))
  }
  const manifest = name => ({ name, scripts: { build: 'exit 99' } }) // Must never run.
  for (const [name, content] of Object.entries({
    '.gitignore': 'ignored.ts\n',
    'package.json': { name: 'fixture' },
    'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    'apps/web/package.json': manifest('@physicsos/web'),
    [web]: "import '@physicsos/bridge'",
    'packages/core/package.json': { name: '@physicsos/core' },
    'packages/core/src/index.ts': 'export const core = 1',
    'packages/bridge/package.json': { name: '@physicsos/bridge', dependencies: { '@physicsos/core': 'workspace:*' } },
    'packages/bridge/src/index.ts': 'export const bridge = 1',
    'tools/validation-worker/package.json': manifest('@physicsos/validation-worker'),
    'tools/validation-worker/tsconfig.worker.json': { include: ['packages/core/src/index.ts'] },
    'tools/validation-worker/src/server.ts': 'export {}',
    'tools/physics-compute/package.json': manifest('@physicsos/physics-compute'),
    'tools/physics-compute/src/server.ts': "import '@physicsos/core'",
    'services/api/pyproject.toml': '[project]\nname = "fixture"\n',
    'services/api/uv.lock': 'version = 1\n',
    [migration]: 'revision = "0001"\n',
  })) await put(name, content)
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'fixture')
  return { root, git, put, plan: changed => planProductScope({ root, changed }) }
}

test('reports native generation, migrations, web and worker as independent source changes', async t => {
  const { plan } = await fixture(t)
  const result = await plan([generation, web, worker, migration, generation])
  assert.equal(result.dryRun, true)
  assert.deepEqual(result.productSummary, { affectedUnits: ['web', 'validation-worker', 'python-api'], dependencyRefreshUnits: [] })
  const inputs = Object.fromEntries(result.productUnits.map(unit => [unit.id, unit.inputs]))
  assert.deepEqual(inputs, { web: [web], 'validation-worker': [worker], 'physics-compute': [],
    'python-api': [migration, generation], 'pi-agent': [] })
})

test('preserves the shared package graph and keeps pnpm and Python lock refreshes separate', async t => {
  const { plan } = await fixture(t)
  assert.deepEqual((await plan(['packages/bridge/src/index.ts'])).productSummary.affectedUnits, ['web'])
  assert.deepEqual((await plan(['packages/core/src/index.ts'])).productSummary, { affectedUnits: nodeUnits, dependencyRefreshUnits: [] })
  assert.deepEqual((await plan(['pnpm-lock.yaml'])).productSummary, { affectedUnits: nodeUnits, dependencyRefreshUnits: nodeUnits })
  assert.deepEqual((await plan(['services/api/uv.lock', 'services/api/pyproject.toml'])).productSummary,
    { affectedUnits: ['python-api'], dependencyRefreshUnits: ['python-api'] })
})

test('shares visual studio frame code and declarations without rebuilding Web for worker-only files', async t => {
  const { plan } = await fixture(t)
  const studio = 'tools/validation-worker/visual-studio/'
  for (const file of ['frames.mjs', 'frames.d.mts']) {
    const path = studio + file
    const result = await plan([path])
    assert.deepEqual(result.productSummary, { affectedUnits: ['web', 'validation-worker'], dependencyRefreshUnits: [] })
    assert.deepEqual(result.productUnits.filter(unit => unit.affected).map(unit => unit.inputs), [[path], [path]])
  }
  assert.deepEqual((await plan([studio + 'validate.mjs'])).productSummary.affectedUnits, ['validation-worker'])
  assert.deepEqual((await plan([studio + 'builder.mjs'])).productSummary.affectedUnits, ['validation-worker'])
  assert.deepEqual((await plan([studio + 'runtime.test.mjs'])).productSummary.affectedUnits, [])
})

test('keeps Pi candidate runtime and dependency changes isolated from the existing product builds', async t => {
  const { plan, put } = await fixture(t)
  await put('services/pi-agent/package.json', { name: '@physicsos/pi-agent' })
  await put('services/pi-agent/package-lock.json', {})
  await put('services/pi-agent/src/server.mjs', 'export {}')
  assert.deepEqual((await plan(['services/pi-agent/src/server.mjs'])).productSummary,
    { affectedUnits: ['pi-agent'], dependencyRefreshUnits: [] })
  assert.deepEqual((await plan(['services/pi-agent/package-lock.json'])).productSummary,
    { affectedUnits: ['pi-agent'], dependencyRefreshUnits: ['pi-agent'] })
})

test('default and --base plans see both ends of a staged rename, an unstaged deletion and new sources; leave Git unchanged', async t => {
  const { root, git, put, plan } = await fixture(t)
  git('mv', web, worker)
  await rm(join(root, migration))
  await put(generation, '# new source\n')
  await put('apps/web/src/ignored.ts', 'export {}')
  await put('services/api/src/physicsos_api/generation/__pycache__/main.pyc', 'bytecode')
  const status = () => git('status', '--porcelain=v1', '--untracked-files=all')
  const before = status(), index = await readFile(join(root, '.git/index'))
  const result = await plan()
  assert.deepEqual(result.productUnits.filter(unit => unit.affected).map(unit => unit.inputs), [[web], [worker], [migration, generation]])
  assert.equal(status(), before)
  assert.deepEqual(await readFile(join(root, '.git/index')), index)
  git('add', '-A'); git('commit', '-qm', 'rename and API changes')
  assert.deepEqual((await plan()).productSummary.affectedUnits, [])
  assert.deepEqual(await planProductScope({ root, base: 'HEAD^' }), result)
})

test('tests, notes and caches do not request runtime builds; outside paths are rejected', async t => {
  const { plan } = await fixture(t)
  assert.deepEqual((await plan(['docs/generation.md', 'services/api/tests/test_generation.py', 'apps/web/tests/view.spec.tsx',
    'tools/validation-worker/src/driver.test.ts', 'packages/core/src/__tests__/core.ts',
    'services/api/src/physicsos_api/__pycache__/generation.pyc'])).productSummary.affectedUnits, [])
  for (const name of ['../outside', '/outside', 'services/api/../outside', 'C:\\outside']) {
    await assert.rejects(plan([name]), /repository-relative file path/)
  }
})

test('the source inventory does not follow links to unrelated files', async t => {
  const { root, plan } = await fixture(t)
  await symlink(join(root, 'package.json'), join(root, 'apps/web/src/linked.ts'))
  await assert.rejects(plan([web]), /Not a regular repository input: apps\/web\/src\/linked\.ts/)
})

test('the root script exposes explicit scope from any cwd and rejects incomplete flags', async t => {
  const { root } = await fixture(t)
  const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
  const [node, script] = manifest.scripts['build:plan'].split(' ')
  assert.equal(node, 'node')
  const entry = fileURLToPath(new URL('../../' + script, import.meta.url))
  const cli = (...args) => execFileSync(process.execPath, [entry, ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' })
  assert.deepEqual(JSON.parse(cli('--changed', migration)).productSummary.affectedUnits, ['python-api'])
  for (const args of [['--changed'], ['--base'], ['--changed', web, '--base', 'HEAD']]) {
    assert.throws(() => cli(...args), /Usage: pnpm build:plan/)
  }
})
