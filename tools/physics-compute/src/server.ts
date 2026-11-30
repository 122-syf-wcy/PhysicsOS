import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import {
  CAPABILITIES_PATH, POST_OPERATIONS, RequestError, capabilities, compute, computeError, limits, type Operation,
} from './compute.ts'
import { authorizationMatches, readTokenDigest } from './token.ts'

const MAX_CONCURRENT_COMPUTATIONS = 2
const DEFAULT_PORT = 8098

interface Reply {
  status: number
  json: string
}

const jsonReply = (status: number, body: object): Reply => ({ status, json: JSON.stringify(body) })
const problem = ({ status, code, message, details }: RequestError): Reply => jsonReply(status, { error: { code, message, details } })
const unavailable = (code: string, message: string): Reply => problem(new RequestError(503, code, message))

function send(response: ServerResponse, reply: Reply, headers: Record<string, string> = {}): void {
  if (response.destroyed) return
  response.writeHead(reply.status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(reply.json),
    'cache-control': 'no-store',
    ...(reply.status >= 400 ? { connection: 'close' } : {}),
    ...headers,
  })
  response.end(reply.json)
}

const tooLarge = () => new RequestError(413, 'BODY_TOO_LARGE', 'The JSON body exceeds the request size limit.')
const invalidJson = () => new RequestError(400, 'INVALID_JSON', 'The body must be valid UTF-8 JSON.')

async function readBody(request: IncomingMessage, response: ServerResponse, expectContinue: boolean): Promise<string> {
  const contentType = request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase()
  const encoding = request.headers['content-encoding']?.trim().toLowerCase()
  if (contentType !== 'application/json' || (encoding !== undefined && encoding !== 'identity')) {
    throw new RequestError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send an uncompressed application/json body.')
  }
  if (Number(request.headers['content-length']) > limits.maxBodyBytes) throw tooLarge()
  if (expectContinue) response.writeContinue()

  const chunks: Buffer[] = []
  let bytes = 0
  // Leave the connection writable long enough to return 413 on an oversized chunked request.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > limits.maxBodyBytes) throw tooLarge()
    chunks.push(chunk)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes))
  } catch {
    throw invalidJson()
  }
}

function computeReply(operation: Operation, body: string): Reply {
  try {
    let input: unknown
    try { input = JSON.parse(body) } catch { throw invalidJson() }
    const result = jsonReply(200, compute(operation, input))
    if (Buffer.byteLength(result.json) > limits.maxResponseBytes) {
      throw new RequestError(422, 'RESULT_LIMIT_EXCEEDED', 'The physics result exceeds the response size limit.')
    }
    return result
  } catch (error) {
    return problem(computeError(error))
  }
}

/** Canonical engines are synchronous. A disposable worker keeps the HTTP deadline enforceable. */
function computeInWorker(operation: Operation, body: string): Promise<Reply> {
  return new Promise(resolve => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { operation, body },
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    })
    let finished = false
    const deadline = setTimeout(() => finish(unavailable('COMPUTE_TIMEOUT', 'Physics computation exceeded its deadline.')), limits.computeTimeoutMs)
    function finish(reply: Reply): void {
      if (finished) return
      finished = true
      clearTimeout(deadline)
      const complete = () => resolve(reply)
      void worker.terminate().then(complete, complete)
    }
    const fail = () => finish(unavailable('COMPUTE_UNAVAILABLE', 'Physics computation is unavailable.'))
    worker.once('message', finish)
    worker.on('error', fail)
    worker.once('exit', fail)
  })
}

export async function createPhysicsServer(tokenFile: string | undefined) {
  const expectedTokenDigest = await readTokenDigest(tokenFile)
  let running = 0
  const capabilityReply = jsonReply(200, capabilities)
  async function handle(request: IncomingMessage, response: ServerResponse, expectContinue = false): Promise<void> {
    if (!authorizationMatches(request.headersDistinct.authorization, expectedTokenDigest)) {
      send(response, problem(new RequestError(401, 'UNAUTHORIZED', 'A valid bearer token is required.')), { 'www-authenticate': 'Bearer' })
      return
    }

    const isCapabilities = request.url === CAPABILITIES_PATH
    const operation = POST_OPERATIONS.get(request.url ?? '')
    if (!isCapabilities && operation === undefined) {
      send(response, problem(new RequestError(404, 'NOT_FOUND', 'No such physics endpoint.')))
      return
    }
    const method = isCapabilities ? 'GET' : 'POST'
    if (request.method !== method) {
      send(response, problem(new RequestError(405, 'METHOD_NOT_ALLOWED', 'This HTTP method is not supported.')), { allow: method })
      return
    }
    if (operation === undefined) {
      send(response, capabilityReply)
      return
    }

    try {
      const body = await readBody(request, response, expectContinue)
      if (response.destroyed) return
      if (running >= MAX_CONCURRENT_COMPUTATIONS) {
        send(response, unavailable('COMPUTE_BUSY', 'All physics compute slots are in use.'))
        return
      }
      running++
      try {
        send(response, await computeInWorker(operation, body))
      } finally {
        running--
      }
    } catch (error) {
      send(response, problem(computeError(error)))
    }
  }

  const server = createServer({
    maxHeaderSize: 8 * 1024,
    headersTimeout: 5_000,
    requestTimeout: 10_000,
    connectionsCheckingInterval: 1_000,
  }, (req, res) => { void handle(req, res) })
  server.on('checkContinue', (req, res) => { void handle(req, res, true) })
  server.maxConnections = 64
  return server
}

async function main(): Promise<void> {
  let server: Awaited<ReturnType<typeof createPhysicsServer>>
  try {
    server = await createPhysicsServer(process.env.PHYSICSOS_PHYSICS_TOKEN_FILE)
  } catch (error) {
    console.error((error as Error).message)
    process.exitCode = 1
    return
  }
  const port = Number(process.env.PHYSICSOS_PHYSICS_PORT ?? DEFAULT_PORT)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('PHYSICSOS_PHYSICS_PORT must be an integer from 1 to 65535')
    process.exitCode = 1
    return
  }
  try {
    server.listen(port, process.env.PHYSICSOS_PHYSICS_HOST || '127.0.0.1')
    await once(server, 'listening')
  } catch {
    console.error('Physics compute could not open its listener')
    process.exitCode = 1
    return
  }
  console.log(`Physics compute listening on port ${port}`)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close())
}

if (import.meta.main) {
  if (isMainThread) await main()
  else {
    const { operation, body } = workerData as { operation: Operation; body: string }
    parentPort?.postMessage(computeReply(operation, body))
  }
}
