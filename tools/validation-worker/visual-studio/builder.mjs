import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isAbsolute, posix } from 'node:path'
import { pathToFileURL } from 'node:url'

export const TOOLCHAIN = 'visual-code-esbuild-0.25.12-three-0.180.0-v1'
const ENTRY = 'src/scene.ts'
const MAX_FILES = 12
const MAX_SOURCE_BYTES = 64 * 1024
const MAX_BUNDLE_BYTES = 900_000
const MAX_DIAGNOSTICS = 8
// Six JSON bytes per ASCII byte in the most escaped representation, plus keys and framing.
const MAX_REQUEST_BYTES = 6 * (MAX_SOURCE_BYTES + MAX_FILES * 170) + 4096
const segment = '[A-Za-z0-9][A-Za-z0-9_-]{0,39}'
const sourcePath = new RegExp(`^src/(?:${segment}/){0,3}${segment}\\.ts$`)
const relativeImport = new RegExp(`^(?:\\.\\.?/)+(?:${segment}/)*${segment}(?:\\.ts)?$`)
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

class ContentError extends Error {
  constructor(diagnostics) {
    super('Visual source did not compile.')
    this.diagnostics = diagnostics
  }
}

const position = (n) => Number.isSafeInteger(n) && n > 0 ? Math.min(n, 65_537) : 1
const diagnostic = (message, file = ENTRY, line = 1, column = 1) => ({
  file, line: position(line), column: position(column), message,
})
const reject = (message) => { throw new ContentError([diagnostic(message)]) }

function readSnapshot(payload) {
  if (!record(payload) || Object.keys(payload).length !== 2 ||
      !Object.hasOwn(payload, 'schemaVersion') || payload.schemaVersion !== 1 ||
      !Object.hasOwn(payload, 'files') || !record(payload.files)) {
    reject('Expected a version 1 visual source tree.')
  }
  const paths = Object.keys(payload.files).sort()
  if (!paths.length || paths.length > MAX_FILES || !Object.hasOwn(payload.files, ENTRY)) {
    reject('Expected src/scene.ts and at most 12 TypeScript files.')
  }
  const files = new Map()
  let bytes = 0
  for (const path of paths) {
    if (!sourcePath.test(path)) reject('Source paths must be TypeScript files under src/.')
    const content = payload.files[path]
    if (typeof content !== 'string' || !content.isWellFormed()) reject('Expected UTF-8 source text.')
    bytes += Buffer.byteLength(content, 'utf8')
    if (bytes > MAX_SOURCE_BYTES) reject('Total source exceeds 64 KiB.')
    files.set(path, content)
  }
  return files
}

function sourceImport(specifier, importer) {
  if (specifier === 'three') return { path: 'three.module.js', namespace: 'studio-three' }
  if (specifier.length > 170 || !relativeImport.test(specifier)) return null
  const relative = posix.join(posix.dirname(importer), specifier)
  const path = relative.endsWith('.ts') ? relative : relative + '.ts'
  return sourcePath.test(path) ? { path, namespace: 'studio-source' } : null
}

function inspectSnapshot(files, ts) {
  const diagnostics = []
  for (const [file, content] of files) {
    if (diagnostics.length >= MAX_DIAGNOSTICS) break
    let ast
    try {
      // createSourceFile only parses these bytes. Do not create a TS Program or a compiler host.
      ast = ts.createSourceFile(file, content, ts.ScriptTarget.ES2022, false, ts.ScriptKind.TS)
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
      diagnostics.push(diagnostic('TypeScript source is too deeply nested.', file))
      continue
    }
    const at = (offset, message) => {
      if (diagnostics.length >= MAX_DIAGNOSTICS) return
      const { line, character } = ast.getLineAndCharacterOfPosition(offset)
      diagnostics.push(diagnostic(message, file, line + 1, character + 1))
    }
    for (const error of ast.parseDiagnostics) at(error.start ?? 0, 'Invalid TypeScript syntax.')
    if (ast.parseDiagnostics.length) continue

    // TypeScript 6 does not expose every legacy directive on the parsed tree.
    for (const comment of ts.getLeadingCommentRanges(content, 0) ?? []) {
      if (/^\/\/\/[ \t]*<reference(?=[\s/>])/.test(content.slice(comment.pos, comment.end))) {
        at(comment.pos, 'TypeScript reference directives are not allowed.')
      }
    }

    if (file === ENTRY && !ast.statements.some((node) => ts.isFunctionDeclaration(node) &&
        node.name?.text === 'createScene' && node.body && !node.asteriskToken &&
        node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) &&
        !node.modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword ||
          modifier.kind === ts.SyntaxKind.AsyncKeyword))) {
      at(0, 'Export a synchronous createScene function from src/scene.ts.')
    }

    function checkImport(node, specifier) {
      const resolved = specifier && ts.isStringLiteral(specifier) && sourceImport(specifier.text, file)
      if (!resolved || node.attributes || node.assertClause) {
        at(node.getStart(ast), 'Use a relative TypeScript import or the bare three import.')
      } else if (resolved.namespace === 'studio-source' && !files.has(resolved.path)) {
        at(specifier.getStart(ast), 'The relative TypeScript module is missing from this snapshot.')
      }
    }

    function visit(node, depth) {
      if (diagnostics.length >= MAX_DIAGNOSTICS) return
      if (depth > 512) {
        at(node.pos, 'TypeScript source is too deeply nested.')
        return
      }
      if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)) {
        checkImport(node, node.moduleSpecifier)
      } else if (ts.isImportTypeNode(node)) {
        checkImport(node, ts.isLiteralTypeNode(node.argument) && node.argument.literal)
      } else if (
        (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) ||
        (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) ||
        (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) ||
        (ts.isIdentifier(node) && node.text === 'require')
      ) {
        at(node.getStart(ast), 'Dynamic imports, import.meta, and require are not allowed.')
      }
      ts.forEachChild(node, (child) => { visit(child, depth + 1) })
    }
    visit(ast, 0)
  }
  if (diagnostics.length) throw new ContentError(diagnostics)
}

const THREE_ASSETS = {
  'three.module.js': 'c8211c69345d2e9949dc7a8ac969380497aa0600a5a8ac6a459c8cd02dd9cb8a',
  'three.core.js': 'eb077d2417f61d3e6d9264c317cabc4ea35769ed6b0ab533067292a550784c20',
  '../LICENSE': 'bfe119ea4fd413f5f7ca3fcd63adb0c4a073ed39daa2fe7d3e6b769e21272601',
}

let toolchain
const loadToolchain = () => (toolchain ??= (async () => {
  const [esbuild, { default: ts }] = await Promise.all([import('esbuild'), import('typescript')])
  if (esbuild.version !== '0.25.12' || ts.version !== '6.0.3') throw new Error('Toolchain mismatch.')
  const threeEntry = new URL(import.meta.resolve('three'))
  const assets = new Map(await Promise.all(Object.entries(THREE_ASSETS).map(async ([name, expected]) => {
    const bytes = await readFile(new URL(name, threeEntry))
    if (sha(bytes) !== expected) throw new Error('Three.js asset mismatch.')
    return [name, utf8.decode(bytes)]
  })))
  const pkg = JSON.parse(await readFile(new URL('../package.json', threeEntry), 'utf8'))
  if (pkg.name !== 'three' || pkg.version !== '0.180.0') throw new Error('Three.js version mismatch.')
  const license = assets.get('../LICENSE').trim()
  assets.delete('../LICENSE')
  // Check the preinstalled native executable before the socket becomes healthy.
  await esbuild.transform('export const ready = true', { logLevel: 'silent' })
  return { esbuild, ts, assets, license }
})())

// Capture WebGL and messaging intrinsics before the author module is evaluated in the browser.
// This is the worker lifecycle, not a security boundary or a proof of what was painted.
const BOOTSTRAP = `
const Canvas = OffscreenCanvas;
const GL2 = WebGL2RenderingContext;
const call = Function.call.bind(Function.call);
const getContext = Canvas.prototype.getContext;
const isContextLost = GL2.prototype.isContextLost;
const send = self.postMessage.bind(self);
const safeSeq = Number.isSafeInteger;
export function bind(createScene) {
  let gl, handle, closed = false;
  function close() {
    closed = true;
    const last = handle;
    handle = gl = undefined;
    if (last) last.dispose();
  }
  self.onmessage = ({ data }) => {
    if (closed || !data || typeof data !== 'object') return;
    if (data.type === 'dispose') {
      close();
    } else if (data.type === 'init' && !handle && data.canvas instanceof Canvas) {
      gl = call(getContext, data.canvas, 'webgl2', { alpha: false, antialias: true });
      if (!(gl instanceof GL2) || call(isContextLost, gl)) throw new Error('WebGL2 is not available.');
      const candidate = createScene(data.canvas);
      if (!candidate || typeof candidate.render !== 'function' || typeof candidate.dispose !== 'function') {
        throw new Error('Scene does not implement render and dispose.');
      }
      handle = candidate;
      send({ type: 'ready' });
    } else if (data.type === 'render' && handle && safeSeq(data.seq) && data.seq >= 0) {
      const seq = data.seq;
      try {
        const result = handle.render(data.frame);
        if ((result && typeof result.then === 'function') || call(isContextLost, gl)) {
          throw new Error('Render did not complete synchronously.');
        }
      } catch {
        close();
        throw new Error('Visual scene could not render.');
      }
      send({ type: 'painted', seq });
    }
  };
}
`

const WRAPPER = `import { bind } from './bootstrap.js';
import { createScene } from '${ENTRY}';
bind(createScene);
`

function virtualModules(files, assets) {
  return {
    name: 'closed-visual-module-graph',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point' && args.path === 'worker.js') {
          return { path: args.path, namespace: 'studio-wrapper' }
        }
        if (args.kind === 'import-statement') {
          if (args.namespace === 'studio-wrapper' && args.importer === 'worker.js') {
            if (args.path === './bootstrap.js') return { path: 'bootstrap.js', namespace: 'studio-wrapper' }
            if (args.path === ENTRY) return { path: ENTRY, namespace: 'studio-source' }
          }
          if (args.namespace === 'studio-source') {
            const resolved = sourceImport(args.path, args.importer)
            if (resolved && (files.has(resolved.path) || resolved.namespace === 'studio-three')) return resolved
          }
          if (args.namespace === 'studio-three' && args.importer === 'three.module.js' && args.path === './three.core.js') {
            return { path: 'three.core.js', namespace: 'studio-three' }
          }
        }
        return { errors: [{ text: 'Module is not in the approved virtual graph.' }] }
      })
      build.onLoad({ filter: /.*/, namespace: 'studio-wrapper' }, ({ path }) => ({
        contents: path === 'worker.js' ? WRAPPER : BOOTSTRAP, loader: 'js',
      }))
      build.onLoad({ filter: /.*/, namespace: 'studio-source' }, ({ path }) => ({
        contents: files.get(path), loader: 'ts',
      }))
      build.onLoad({ filter: /.*/, namespace: 'studio-three' }, ({ path }) => ({
        contents: assets.get(path), loader: 'js',
      }))
      // No resolveDir or file namespace: neither esbuild nor TS resolves authored names on disk.
    },
  }
}

export async function buildSource(payload) {
  const files = readSnapshot(payload)
  const { esbuild, ts, assets, license } = await loadToolchain()
  inspectSnapshot(files, ts)

  let timer
  let result
  try {
    result = await Promise.race([
      esbuild.build({
        absWorkingDir: '/',
        entryPoints: ['worker.js'],
        plugins: [virtualModules(files, assets)],
        tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
        bundle: true,
        platform: 'browser',
        target: 'es2022',
        format: 'iife',
        minify: true,
        legalComments: 'none',
        banner: { js: `/*\n${license}\n*/` },
        write: false,
        logLevel: 'silent',
      }),
      new Promise((_, rejectTimeout) => {
        timer = setTimeout(() => {
          rejectTimeout(new Error('Visual compilation timed out.'))
          void esbuild.stop()
        }, 6000)
      }),
    ])
  } catch (error) {
    // Never serialize esbuild's messages, notes, snippets, detail, or untrusted path text.
    const diagnostics = []
    for (const issue of error.errors ?? []) {
      const location = issue.location
      const file = location?.file?.replace(/^studio-source:/, '')
      if (!files.has(file)) throw error
      diagnostics.push(diagnostic('TypeScript could not be bundled at this location.', file,
        location.line, location.column + 1))
      if (diagnostics.length === MAX_DIAGNOSTICS) break
    }
    if (diagnostics.length) throw new ContentError(diagnostics)
    throw error
  } finally {
    clearTimeout(timer)
  }

  if (result.outputFiles.length !== 1) throw new Error('Unexpected compiler output.')
  const bundle = Buffer.from(result.outputFiles[0].contents)
  if (bundle.length > MAX_BUNDLE_BYTES) reject('Compiled bundle exceeds 900000 bytes.')
  const source = createHash('sha256')
  for (const [path, content] of files) source.update(`${path}:${sha(content)}\n`, 'ascii')
  return {
    schemaVersion: 1,
    sourceSha256: source.digest('hex'),
    bundleSha256: sha(bundle),
    bundleBase64: bundle.toString('base64'),
    toolchain: TOOLCHAIN,
  }
}

async function requestBytes(request) {
  if (Number(request.headers['content-length']) > MAX_REQUEST_BYTES) return null
  const chunks = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > MAX_REQUEST_BYTES) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, bytes)
}

function send(response, status, payload) {
  if (response.destroyed) return
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    Connection: 'close',
  })
  response.end(body)
}

export async function startBuilder(socketPath) {
  if (typeof socketPath !== 'string' || !isAbsolute(socketPath) || socketPath.includes('\0') ||
      Buffer.byteLength(socketPath) >= 104) throw new Error('An absolute UNIX socket path is required.')
  await loadToolchain()
  let building = false
  const server = createServer({ headersTimeout: 5000, requestTimeout: 8000, maxHeaderSize: 8192 },
    async (request, response) => {
      if (request.method === 'GET' && request.url === '/healthz') {
        return send(response, 200, { schemaVersion: 1, toolchain: TOOLCHAIN })
      }
      if (request.method !== 'POST' || request.url !== '/build') {
        return send(response, 404, { error: 'not_found' })
      }
      if (building) return send(response, 503, { error: 'builder_unavailable' })
      building = true
      try {
        const bytes = await requestBytes(request)
        if (bytes === null) return send(response, 413, { error: 'request_too_large' })
        let payload
        try {
          payload = JSON.parse(utf8.decode(bytes))
        } catch {
          return send(response, 400, { error: 'invalid_json' })
        }
        send(response, 200, await buildSource(payload))
      } catch (error) {
        if (error instanceof ContentError) {
          send(response, 422, { schemaVersion: 1, diagnostics: error.diagnostics })
        } else {
          send(response, 503, { error: 'builder_unavailable' })
        }
      } finally {
        building = false
      }
    })
  server.maxConnections = 16
  server.timeout = 10_000
  // UNIX listen creates the socket as 0660 immediately. Never unlink an existing path on startup.
  const mask = process.umask(0o117)
  try {
    await new Promise((resolve, rejectListen) => {
      server.once('error', rejectListen)
      server.listen({ path: socketPath }, () => {
        server.off('error', rejectListen)
        resolve()
      })
    })
  } finally {
    process.umask(mask)
  }
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const server = await startBuilder(process.env.VISUAL_CODE_BUILDER_SOCKET)
    server.on('error', () => {
      process.stderr.write('Visual compiler socket failed.\n')
      process.exitCode = 1
      server.close()
    })
    function stop() { server.close() }
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
  } catch {
    process.stderr.write('Visual compiler could not start.\n')
    process.exitCode = 1
  }
}
