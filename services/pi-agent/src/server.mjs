import { handlePhysicsGoalsTurn, TURN_V5_PATH } from './physics-goals.mjs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import {
  callbackOrigin, Fault, isAuthorized, isId, matchesMediaType, MAX_DRAFT_FRAME_BYTES, MAX_TURN_BYTES, readJson,
  readServiceTokenDigest, validateTurn, validateTurnV2, validateTurnV3, validateTurnV4,
} from './protocol.mjs'
import { runTurn, runTurnV2, runTurnV3, runTurnV4 } from './turn.mjs'
import { createCliPool } from './cli-agent.mjs'

const TURN_V1_PATH = /^\/internal\/pi\/v1\/runs\/([^/?#]+)\/turn$/
const TURN_V2_PATH = /^\/internal\/pi\/v2\/runs\/([^/?#]+)\/turn$/
const TURN_V3_PATH = /^\/internal\/pi\/v3\/runs\/([^/?#]+)\/turn$/
const TURN_V4_PATH = /^\/internal\/pi\/v4\/runs\/([^/?#]+)\/turn$/
const DEFAULT_PORT = 8100
const MAX_RUN_MS = 600_000
const MAX_ACTIVE_RUNS = 8

function json(response, status, body, headers = {}) {
  if (response.destroyed || response.writableEnded) return
  const data = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store', ...(status >= 400 ? { connection: 'close' } : {}), ...headers,
  })
  response.end(data)
}

export async function createPiServer({ tokenFile, callbackUrl, selectContext, warmSize = 0 }) {
  const origin = callbackOrigin(callbackUrl)
  const expectedToken = await readServiceTokenDigest(tokenFile)
  const activeRuns = new Set()
  const cliPool = createCliPool(warmSize)
  try {
    await cliPool.waitReady()
  } catch {
    await cliPool.close()
    throw new Fault('PI_CLI_STARTUP_FAILED')
  }

  async function handle(request, response, expectContinue = false) {
    try {
      const v5 = TURN_V5_PATH.exec(request.url ?? '')
      if (v5) {
        await handlePhysicsGoalsTurn({ request, response, runId: v5[1], origin, expectedToken, activeRuns,
          maxActiveRuns: MAX_ACTIVE_RUNS, maxRunMs: MAX_RUN_MS, expectContinue })
        return
      }
      if (request.url === '/healthz') {
        if (request.method !== 'GET') throw new Fault('METHOD_NOT_ALLOWED', 405)
        json(response, 200, { status: 'ok' })
        return
      }
      const v2 = request.method === 'POST' && TURN_V2_PATH.exec(request.url ?? '')
      const v3 = TURN_V3_PATH.exec(request.url ?? '')
      const v4 = TURN_V4_PATH.exec(request.url ?? '')
      const route = v4 || v3 || v2 || TURN_V1_PATH.exec(request.url ?? '')
      if (!route) throw new Fault('NOT_FOUND', 404)
      if (request.method !== 'POST') throw new Fault('METHOD_NOT_ALLOWED', 405)
      if (!isAuthorized(request.headersDistinct.authorization, expectedToken)) throw new Fault('UNAUTHORIZED', 401)
      const runId = route[1]
      if (!isId(runId)) throw new Fault('INVALID_TURN', 422)
      if (!matchesMediaType(request, 'application/json')) throw new Fault('UNSUPPORTED_MEDIA_TYPE', 415)
      const oversized = new Fault('BODY_TOO_LARGE', 413)
      if (Number(request.headers['content-length']) > MAX_TURN_BYTES) throw oversized
      if (expectContinue) response.writeContinue()
      const body = await readJson(request, MAX_TURN_BYTES, oversized, new Fault('INVALID_TURN', 422))
      const validate = v4 ? validateTurnV4 : v3 ? validateTurnV3 : v2 ? validateTurnV2 : validateTurn
      const input = validate(body)
      if (response.destroyed) return
      const duration = Math.min(input.deadlineMs - Date.now(), MAX_RUN_MS)
      if (duration <= 0) throw new Fault('RUN_DEADLINE_EXCEEDED', 409)
      if (activeRuns.has(runId)) throw new Fault('RUN_IN_PROGRESS', 409)
      if (activeRuns.size >= MAX_ACTIVE_RUNS) throw new Fault('PI_BUSY', 503)

      activeRuns.add(runId)
      const controller = new AbortController()
      const disconnect = () => {
        if (!response.writableFinished) controller.abort(new Fault('PI_PEER_DISCONNECTED'))
      }
      response.once('close', disconnect)
      const timeout = setTimeout(() => controller.abort(new Fault('RUN_DEADLINE_EXCEEDED')), duration)
      timeout.unref()
      let seq = 0
      function sendFrame(fields, terminal = false) {
        if (response.destroyed || response.writableEnded) return
        const data = JSON.stringify({ seq: seq + 1, ...fields })
        if (Buffer.byteLength(data) > MAX_DRAFT_FRAME_BYTES) throw new Fault('PI_DRAFT_TOO_LARGE')
        seq++
        if (terminal) response.end(data + '\n')
        else response.write(data + '\n')
      }
      try {
        response.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' })
        response.flushHeaders()
        const run = v4 ? runTurnV4 : v3 ? runTurnV3 : v2 ? runTurnV2 : runTurn
        const result = await run({
          origin, runId, input, signal: controller.signal, selectContext, cliPool,
          // The only streamed progress is the dispatch phase, never a model delta or tool result.
          progress(status) {
            sendFrame({ type: 'progress', status })
          },
        })
        controller.signal.throwIfAborted()
        sendFrame({ type: 'draft', ...result }, true)
      } catch (error) {
        sendFrame({ type: 'error', code: error instanceof Fault ? error.code : 'PI_INTERNAL_ERROR' }, true)
      } finally {
        clearTimeout(timeout)
        response.removeListener('close', disconnect)
        activeRuns.delete(runId)
      }
    } catch (error) {
      const { status = 500, code } = error instanceof Fault ? error : { code: 'PI_INTERNAL_ERROR' }
      const headers = status === 401 ? { 'www-authenticate': 'Bearer' }
        : status === 405 ? { allow: request.url === '/healthz' ? 'GET' : 'POST' } : {}
      json(response, status, { error: { code } }, headers)
    }
  }

  const server = createServer({
    maxHeaderSize: 8 * 1024, headersTimeout: 5_000, requestTimeout: 10_000, connectionsCheckingInterval: 1_000,
  }, (request, response) => { void handle(request, response) })
  server.on('checkContinue', (request, response) => { void handle(request, response, true) })
  server.maxConnections = 128
  server.once('close', () => { void cliPool.close() })
  return server
}

async function main() {
  const port = Number(process.env.PHYSICSOS_PI_PORT ?? DEFAULT_PORT)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('PHYSICSOS_PI_PORT must be an integer from 1 to 65535')
    process.exitCode = 1
    return
  }
  let server
  try {
    server = await createPiServer({
      tokenFile: process.env.PHYSICSOS_PI_SERVICE_TOKEN_FILE,
      callbackUrl: process.env.PHYSICSOS_PI_CALLBACK_URL,
      warmSize: 2,
    })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
    return
  }
  try {
    server.listen(port, process.env.PHYSICSOS_PI_HOST || '127.0.0.1')
    await once(server, 'listening')
  } catch {
    console.error('Pi agent could not open its listener')
    process.exitCode = 1
    return
  }
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      server.close()
      server.closeAllConnections()
    })
  }
  console.log(`Pi agent listening on port ${port}`)
}

if (import.meta.main) await main()
