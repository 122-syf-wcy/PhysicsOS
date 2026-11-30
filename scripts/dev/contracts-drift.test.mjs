import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const python = join(root, 'services/api/.venv/bin/python')
const exporter = join(root, 'services/api/scripts/export_openapi.py')
const openapiTs = join(root, 'node_modules/.bin/openapi-typescript')
const checkedSpec = join(root, 'packages/product-contracts/openapi/physicsos-v1.json')
const checkedTypes = join(root, 'packages/product-contracts/src/generated/physicsos-v1.ts')

test('generated OpenAPI spec and TypeScript contracts match Python FastAPI app without drift', async t => {
  assert.equal(existsSync(python), true, `missing ${python}`)
  assert.equal(existsSync(openapiTs), true, `missing ${openapiTs}`)

  const scratch = await mkdtemp(join(tmpdir(), 'physicsos-contracts-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const freshSpecPath = join(scratch, 'physicsos-v1.json')
  const freshTypesPath = join(scratch, 'physicsos-v1.ts')

  const exported = spawnSync(python, [exporter, freshSpecPath], { cwd: root, encoding: 'utf8' })
  assert.equal(exported.status, 0, exported.stderr)

  const generated = spawnSync(openapiTs, [freshSpecPath, '-o', freshTypesPath], { cwd: root, encoding: 'utf8' })
  assert.equal(generated.status, 0, generated.stderr)

  const [expectedSpec, actualSpec] = await Promise.all([
    readFile(freshSpecPath, 'utf8'),
    readFile(checkedSpec, 'utf8'),
  ])
  assert.equal(actualSpec, expectedSpec, 'OpenAPI JSON drifted; run `pnpm run contracts:generate`')

  const [expectedTypes, actualTypes] = await Promise.all([
    readFile(freshTypesPath, 'utf8'),
    readFile(checkedTypes, 'utf8'),
  ])
  assert.equal(actualTypes, expectedTypes, 'Generated TS types drifted; run `pnpm run contracts:generate`')
})
