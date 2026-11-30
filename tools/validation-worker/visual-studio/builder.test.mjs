import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { Script } from 'node:vm'
import { startBuilder } from './builder.mjs'

const ENTRY = 'src/scene.ts'
const TOOLCHAIN = 'visual-code-esbuild-0.25.12-three-0.180.0-v1'
const simple =
  'export function createScene(canvas: OffscreenCanvas) { return { render() {}, dispose() {} } }'
const sourceTree = (files = {}) => ({ schemaVersion: 1, files: { [ENTRY]: simple, ...files } })
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
let directory, socketPath, server

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'vs-'))
  socketPath = join(directory, 'b.sock')
  server = await startBuilder(socketPath)
})

after(async () => {
  if (server) {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
    await assert.rejects(stat(socketPath), { code: 'ENOENT' })
  }
  if (directory) await rm(directory, { recursive: true })
})

function issue(method, path, headers = {}) {
  let req
  const received = new Promise((resolve, reject) => {
    req = request({ socketPath, method, path, headers }, (res) => {
      const parts = []
      res.on('data', (chunk) => parts.push(chunk))
      res.once('error', reject)
      res.once('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(parts)) })
        } catch (error) {
          reject(error)
        }
      })
    })
    req.once('error', reject)
  })
  return { req, received }
}

function post(payload, headers = {}) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload))
  const { req, received } = issue('POST', '/build', {
    'content-type': 'application/json',
    'content-length': body.length,
    ...headers,
  })
  req.end(body)
  return received
}

function contentError(result, admitted = [ENTRY]) {
  assert.equal(result.status, 422)
  assert.deepEqual(Object.keys(result.body).sort(), ['diagnostics', 'schemaVersion'])
  assert.equal(result.body.schemaVersion, 1)
  const diagnostics = result.body.diagnostics
  assert.ok(diagnostics.length > 0 && diagnostics.length <= 8)
  for (const item of diagnostics) {
    assert.deepEqual(Object.keys(item).sort(), ['column', 'file', 'line', 'message'])
    assert.ok(admitted.includes(item.file))
    for (const n of [item.line, item.column])
      assert.ok(Number.isInteger(n) && n >= 1 && n <= 65_537)
    assert.ok(typeof item.message === 'string' && item.message.length <= 120)
  }
  return diagnostics
}

test('opens only a group-accessible Unix socket with a readiness route', async () => {
  const socket = await stat(socketPath)
  assert.ok(socket.isSocket())
  assert.equal(socket.mode & 0o777, 0o660)
  assert.equal(server.address(), socketPath)
  await assert.rejects(startBuilder(socketPath), { code: 'EADDRINUSE' })
  const { req, received } = issue('GET', '/healthz')
  req.end()
  assert.deepEqual(await received, {
    status: 200,
    body: { schemaVersion: 1, toolchain: TOOLCHAIN },
  })
})

test('hashes sorted UTF-8 files and emits a deterministic classic worker without running code', async () => {
  const payload = sourceTree({
    [ENTRY]: `import { label } from './parts/label.ts';
import type { Frame } from './types';
throw new Error('Authors never run in the compiler.');
export function createScene(canvas: OffscreenCanvas) {
  return { render(frame: Frame) { canvas.width = label.length + frame.width }, dispose() {} };
}`,
    'src/parts/label.ts': "export { label } from '../label'",
    'src/types.ts': 'export type Frame = { width: number }',
    'src/label.ts': 'export const label = "斜面\u{1f4d0}"',
  })
  const first = await post(payload)
  const second = await post({
    schemaVersion: 1,
    files: Object.fromEntries(Object.entries(payload.files).reverse()),
  })
  assert.equal(first.status, 200)
  assert.deepEqual(first, second)
  assert.deepEqual(Object.keys(first.body).sort(), [
    'bundleBase64',
    'bundleSha256',
    'schemaVersion',
    'sourceSha256',
    'toolchain',
  ])
  const input = Object.entries(payload.files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  assert.equal(
    first.body.sourceSha256,
    sha(
      Buffer.from(
        input.map(([path, text]) => `${path}:${sha(Buffer.from(text, 'utf8'))}\n`).join(''),
        'ascii',
      ),
    ),
  )
  assert.equal(first.body.schemaVersion, 1)
  assert.equal(first.body.toolchain, TOOLCHAIN)
  const bundle = Buffer.from(first.body.bundleBase64, 'base64')
  assert.equal(first.body.bundleSha256, sha(bundle))
  assert.ok(bundle.length > 0 && bundle.length <= 900_000)
  // Script parses as classic JS without evaluating the authored throw or any other code.
  assert.doesNotThrow(() => new Script(bundle.toString('utf8')))
})

test('bundles the pinned Three.js incline as a single bounded worker', async () => {
  const text = await readFile(new URL('./examples/incline/src/scene.ts', import.meta.url), 'utf8')
  const result = await post(sourceTree({ [ENTRY]: text }))
  assert.equal(result.status, 200)
  const script = Buffer.from(result.body.bundleBase64, 'base64').toString('utf8')
  assert.match(script, /Permission is hereby granted/)
  assert.match(script, /WebGL2 is not available/)
  assert.doesNotThrow(() => new Script(script))
})

test('validates the exact snapshot envelope, canonical paths, and file/byte budgets', async () => {
  for (const invalid of [
    null,
    [],
    { ...sourceTree(), unexpected: 1 },
    { schemaVersion: 2, files: {} },
    { schemaVersion: 1, files: { 'src/not-scene.ts': simple } },
    sourceTree({ [ENTRY]: { target: './elsewhere' } }),
    sourceTree({ [ENTRY]: '\ud800' }),
  ])
    contentError(await post(invalid))

  for (const path of [
    '../not-in-source.ts',
    'src/out/../other.ts',
    'src/has.dots.ts',
    'src/_hidden.ts',
    'src/a/b/c/d/helper.ts',
    `src/${'a'.repeat(41)}.ts`,
    'src/helper.ts\n',
    'src/helper.js',
    'src\\helper.ts',
  ]) {
    const result = await post(sourceTree({ [path]: '' }))
    contentError(result)
    assert.ok(!JSON.stringify(result.body).includes(JSON.stringify(path)))
  }
  const extras = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`src/part-${i}.ts`, '']))
  assert.equal((await post(sourceTree(extras))).status, 200)
  contentError(await post(sourceTree({ ...extras, 'src/overflow.ts': '' })))

  const bytesLeft = 65_536 - Buffer.byteLength(simple) - 4
  const padding = '斜'.repeat(Math.floor(bytesLeft / 3)) + ' '.repeat(bytesLeft % 3)
  const atCap = simple + '/*' + padding + '*/'
  assert.equal(Buffer.byteLength(atCap), 65_536)
  assert.equal((await post(sourceTree({ [ENTRY]: atCap }))).status, 200)
  contentError(await post(sourceTree({ [ENTRY]: atCap, 'src/unused.ts': ' ' })))
})

test('rejects every non-graph import including erased types, unused files, and TS references', async () => {
  const snippets = [
    "import '/NO_ECHO.ts'",
    "import '../../NO_ECHO'",
    "import 'node:NO_ECHO'",
    "import 'three/addons/NO_ECHO'",
    "import 'https://example.invalid/NO_ECHO'",
    "import './NO_ECHO.ts'",
    "import('./NO_ECHO')",
    "const name = 'NO_ECHO'; import(`./${name}.ts`)",
    'import(name)',
    'import.meta.url',
    "require('NO_ECHO')",
    "import Vendor = require('NO_ECHO')",
    "export * from 'NO_ECHO'",
    "import type { Frame } from 'NO_ECHO'",
    "type Frame = import('NO_ECHO').Frame",
    '/// <reference path="NO_ECHO" />',
    '/// <reference types="NO_ECHO" />',
    '/// <reference lib="NO_ECHO" />',
    '/// <reference no-default-lib="true" />',
  ]
  for (const text of snippets) {
    const file = 'src/helpers/unused.ts'
    const result = await post(sourceTree({ [file]: text }))
    const [first] = contentError(result, [file])
    assert.equal(first.line, 1)
    assert.ok(!JSON.stringify(result.body).includes('NO_ECHO'))
  }
})

test('returns bounded, source-free diagnostics for syntax, export, and compiler errors', async () => {
  const [syntax] = contentError(await post(sourceTree({ [ENTRY]: `${simple}\nconst NO_ECHO = ;` })))
  assert.equal(syntax.line, 2)
  assert.ok(syntax.column > 1)
  assert.ok(!JSON.stringify(syntax).includes('NO_ECHO'))
  contentError(await post(sourceTree({ [ENTRY]: 'export default function createScene() {}' })))
  contentError(await post(sourceTree({ [ENTRY]: 'export async function createScene() {}' })))
  contentError(await post(sourceTree({ [ENTRY]: `${simple}\nawait Promise.resolve()` })))
  const many = Array.from({ length: 30 }, (_, i) => `import 'NO_ECHO_${i}'`).join('\n')
  assert.equal(contentError(await post(sourceTree({ [ENTRY]: `${simple}\n${many}` }))).length, 8)
})

test('rejects an amplified worker that exceeds the output byte cap', async () => {
  const entry = `const enum Long { Text = '${'x'.repeat(1000)}' }
export function createScene(canvas: OffscreenCanvas) {
  return { render() {
    canvas.width = [${Array(1000).fill('Long.Text').join(',')}].indexOf(String(canvas.height));
  }, dispose() {} };
}`
  const [limit] = contentError(await post(sourceTree({ [ENTRY]: entry })))
  assert.equal(limit.message, 'Compiled bundle exceeds 900000 bytes.')
})

test('does not confuse transport or temporary capacity errors with content failures', async () => {
  assert.deepEqual(await post(Buffer.from([0xc0, 0x80])), {
    status: 400,
    body: { error: 'invalid_json' },
  })
  assert.deepEqual(await post(Buffer.alloc(0), { 'content-length': 500_000 }), {
    status: 413,
    body: { error: 'request_too_large' },
  })
  const waiting = once(server, 'request')
  const body = JSON.stringify(sourceTree())
  const { req, received } = issue('POST', '/build', { 'content-length': Buffer.byteLength(body) })
  try {
    req.flushHeaders()
    await waiting
    assert.deepEqual(await post(sourceTree()), {
      status: 503,
      body: { error: 'builder_unavailable' },
    })
  } finally {
    req.end(body)
    assert.equal((await received).status, 200)
  }
})
