import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const snapshotScript = fileURLToPath(new URL('./product-source-snapshot.py', import.meta.url))

test('product snapshots retain workspace importers without copying excluded platform source', async t => {
  const root = await mkdtemp(join(tmpdir(), 'physicsos-product-snapshot-'))
  const output = join(root, 'snapshot.tar')
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const directory of ['apps/desktop/src', 'apps/api/src', 'tests/acceptance', 'packages/physics-core/src', 'vendor/deepseek-harness/scripts/types/client-build-environment']) await mkdir(join(root, directory), { recursive: true })
  for (const [name, value] of Object.entries({
    'package.json': '{"name":"fixture"}',
    'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n  - packages/*\n  - tests/*\n',
    'tsconfig.base.json': '{}',
    'vendor/deepseek-harness/tsconfig.base.client.json': '{}',
    'vendor/deepseek-harness/scripts/types/client-build-environment/index.d.ts': 'declare const process: { env: Record<string, string | undefined> }',
    'apps/desktop/package.json': '{"name":"@physicsos/desktop"}',
    'apps/desktop/src/main.ts': 'export {}',
    'apps/api/package.json': '{"name":"@physicsos/api"}',
    'apps/api/src/index.ts': 'export {}',
    'tests/acceptance/package.json': '{"name":"@physicsos/acceptance"}',
    'packages/physics-core/package.json': '{"name":"@physicsos/physics-core"}',
    'packages/physics-core/src/index.ts': 'export {}',
  })) {
    await mkdir(join(root, name, '..'), { recursive: true })
    await writeFile(join(root, name), value)
  }
  const generated = spawnSync('python3', [snapshotScript, '--root', root, '--scope', 'product', '--output', output], { encoding: 'utf8' })
  assert.equal(generated.status, 0, generated.stderr)
  const listing = spawnSync('python3', ['-c', 'import sys,tarfile; print("\\n".join(tarfile.open(sys.argv[1]).getnames()))', output], { encoding: 'utf8' })
  assert.equal(listing.status, 0, listing.stderr)
  const files = new Set(listing.stdout.trim().split('\n'))
  assert.ok(files.has('apps/desktop/package.json'))
  assert.ok(files.has('vendor/deepseek-harness/tsconfig.base.client.json'))
  assert.ok(files.has('vendor/deepseek-harness/scripts/types/client-build-environment/index.d.ts'))
  assert.ok(files.has('apps/api/package.json'))
  assert.ok(files.has('tests/acceptance/package.json'))
  assert.equal(files.has('apps/desktop/src/main.ts'), false)
})
