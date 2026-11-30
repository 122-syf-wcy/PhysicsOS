import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

const entry = process.env.PHYSICSOS_COMPUTE_TEST_SOURCE === '1' ? '../src/server.ts' : '../dist/server.mjs'
const { createPhysicsServer } = await import(entry)

test('a private regular token file is required before a server is created', async t => {
  const directory = await mkdtemp(new URL('.tmp_token-', import.meta.url))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const dummyToken = randomBytes(32).toString('hex')
  const privateFile = join(directory, 'private')
  const publicFile = join(directory, 'public')
  const smallFile = join(directory, 'short')
  const malformedFile = join(directory, 'malformed')
  const link = join(directory, 'link')
  await writeFile(privateFile, `${dummyToken}\r\n`, { mode: 0o400 })
  await writeFile(publicFile, dummyToken)
  await chmod(publicFile, 0o644)
  await writeFile(smallFile, 'short', { mode: 0o400 })
  await writeFile(malformedFile, `${dummyToken}\n\n`, { mode: 0o400 })
  await symlink(privateFile, link)

  for (const badFile of [undefined, 'relative', directory, join(directory, 'missing'), publicFile, smallFile, malformedFile, link]) {
    await assert.rejects(createPhysicsServer(badFile), {
      message: /^PHYSICSOS_PHYSICS_TOKEN_FILE must name an absolute private regular file/,
    })
  }
  const server = await createPhysicsServer(privateFile)
  assert.equal(server.listening, false)
})
