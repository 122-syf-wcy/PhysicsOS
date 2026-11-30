import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, request as requestHttp } from 'node:http'
import { request as requestHttps } from 'node:https'
import { pathToFileURL } from 'node:url'

export const MAX_BUNDLE_BYTES = 900_000
const MAX_UPSTREAM_BYTES = 4 * Math.ceil(MAX_BUNDLE_BYTES / 3) + 1024
const MAX_UPSTREAM_REQUESTS = 24
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const isDigest = (value) => typeof value === 'string' && value.length === 64 && /^[0-9a-f]+$/.test(value)
const ticketPath = /^\/v1\/([A-Za-z0-9_.-]{20,2048})\/(?:(shell\.js|work\.js))?$/
const policyNone = "default-src 'none'; script-src 'none'; worker-src 'none'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"
const style = 'html,body,canvas{width:100%;height:100%;margin:0;display:block;overflow:hidden}'
const styleHash = createHash('sha256').update(style).digest('base64')
const shellScript = await readFile(new URL('./shell.js', import.meta.url))
const headers = Object.freeze({
  'cache-control': 'private, no-store, max-age=0',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), xr-spatial-tracking=()',
})
const assetHeaders = Object.freeze({
  ...headers,
  'content-type': 'text/javascript; charset=utf-8',
  'content-security-policy': policyNone,
  'cross-origin-resource-policy': 'same-origin',
})
const empty = (status) => ({ status, headers: { ...headers, 'content-security-policy': policyNone }, body: '' })

const dns = (host) => typeof host === 'string' && host.length <= 253 && host.includes('.')
  && host.split('.').every((label) => label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
    && !/[^a-z0-9-]/.test(label))
  && /[a-z]/.test(host.split('.').at(-1))
const siteFloor = (host) => host.split('.').slice(-2).join('.')
function exactOrigin(input, schemes) {
  let url
  try { url = new URL(input) } catch { throw new Error('invalid visual code origin configuration') }
  if (!schemes.includes(url.protocol) || url.origin !== input || url.hostname.endsWith('.')) {
    throw new Error('invalid visual code origin configuration')
  }
  return url
}

function checkPublicConfig({ hostSuffix, parentOrigin }) {
  const parent = exactOrigin(parentOrigin, ['https:'])
  // Conservatively refuse suffixes that could share a registrable domain with
  // the app. Deploy with a separately registered execution domain.
  if (!dns(hostSuffix) || hostSuffix.length > 220 || !dns(parent.hostname)
    || siteFloor(hostSuffix) === siteFloor(parent.hostname)) throw new Error('invalid visual code host configuration')
}

export function readVisualCodeRunnerConfig(env = process.env) {
  const hostSuffix = env.VISUAL_CODE_HOST_SUFFIX
  const parentOrigin = env.VISUAL_CODE_PARENT_ORIGIN
  const artifactApi = env.VISUAL_CODE_ARTIFACT_API
  const textPort = env.VISUAL_CODE_PORT ?? '8102'
  const port = Number(textPort)
  checkPublicConfig({ hostSuffix, parentOrigin })
  exactOrigin(artifactApi, ['https:', 'http:'])
  if (!/^\d{1,5}$/.test(textPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('invalid visual code port configuration')
  }
  return { hostSuffix, parentOrigin, artifactApi, port }
}

export function decodeBoundedBase64(value, maxBytes) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0
    || value.length > 4 * Math.ceil(maxBytes / 3) || /[^A-Za-z0-9+/=]/.test(value)) throw new Error('invalid encoded artifact')
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length < 1 || bytes.length > maxBytes || bytes.toString('base64') !== value) {
    throw new Error('invalid encoded artifact')
  }
  return bytes
}

function checkedBundle(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2
    || !Object.hasOwn(value, 'bundleBase64') || !Object.hasOwn(value, 'bundleSha256') || !isDigest(value.bundleSha256)) {
    throw new Error('invalid artifact response')
  }
  const bytes = decodeBoundedBase64(value.bundleBase64, MAX_BUNDLE_BYTES)
  if (sha256(bytes) !== value.bundleSha256) throw new Error('invalid artifact response')
  return bytes
}

/** Shared response policy for the public HTTP server and the offline Chromium fixture. */
export function createPlaybackResponder(config, loadArtifact) {
  checkPublicConfig(config)
  const { hostSuffix, parentOrigin } = config
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="visual-code-parent-origin" content="${parentOrigin}"><title>Visualization</title><style>${style}</style><script src="./shell.js" defer></script></head><body></body></html>`
  const documentPolicy = `default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'none'; style-src 'sha256-${styleHash}'; frame-ancestors ${parentOrigin}; base-uri 'none'; form-action 'none'; object-src 'none'`
  return async ({ method, host, path, destination, signal }) => {
    if (method !== 'GET' || typeof host !== 'string' || host.length !== 33 + hostSuffix.length
      || !host.endsWith('.' + hostSuffix) || !/^[0-9a-f]{32}$/.test(host.slice(0, 32))
      || typeof path !== 'string' || path.length > 2061) return empty(404)
    const match = ticketPath.exec(path)
    if (!match || match[0] !== path) return empty(404)
    const [, ticket, asset] = match
    const dest = asset === 'shell.js' ? 'script' : asset === 'work.js' ? 'worker' : 'iframe'
    if (destination !== undefined && destination !== dest) return empty(404)
    if (!asset) {
      const root = `https://${host}/v1/${ticket}/`
      // The second policy intersects the same-origin policy with this exact pair of paths.
      return {
        status: 200,
        headers: {
          ...headers,
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': `${documentPolicy}, script-src ${root}shell.js; worker-src ${root}work.js`,
          'origin-agent-cluster': '?1',
        },
        body: html,
      }
    }
    if (asset === 'shell.js') return { status: 200, headers: assetHeaders, body: shellScript }
    try {
      const response = await loadArtifact({ ticket, host, signal })
      if (response === null) return empty(404)
      return { status: 200, headers: assetHeaders, body: checkedBundle(response) }
    } catch {
      return empty(503)
    }
  }
}

async function readArtifactResponse(response) {
  const type = response.headers['content-type']?.split(';', 1)[0].trim().toLowerCase()
  const length = response.headers['content-length']
  const encoding = response.headers['content-encoding']
  try {
    if ([401, 403, 404, 410].includes(response.statusCode)) return null
    if (response.statusCode !== 200 || type !== 'application/json' || (encoding !== undefined && encoding !== 'identity')
      || (length !== undefined && (!/^\d{1,8}$/.test(length) || Number(length) > MAX_UPSTREAM_BYTES))) {
      throw new Error('artifact unavailable')
    }
    const chunks = []
    let total = 0
    for await (const chunk of response) {
      total += chunk.length
      if (total > MAX_UPSTREAM_BYTES) throw new Error('artifact unavailable')
      chunks.push(chunk)
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total)))
  } finally { response.destroy() }
}

function requestArtifact(url, host, signal) {
  // A private direct request has no ambient proxy, redirects, cookie jar, or
  // inherited browser headers. Do not send the ticket through any other hop.
  const request = url.protocol === 'https:' ? requestHttps : requestHttp
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: 'GET', agent: false, signal, headers: {
        accept: 'application/json', 'accept-encoding': 'identity', 'cache-control': 'no-store', 'x-visual-playback-host': host,
      },
    }, (response) => { resolve(readArtifactResponse(response)) })
    req.once('error', reject)
    req.end()
  })
}

export function createVisualCodeRunner(config) {
  const origin = exactOrigin(config.artifactApi, ['https:', 'http:']).origin
  let active = 0
  const respond = createPlaybackResponder(config, async ({ ticket, host, signal }) => {
    if (active >= MAX_UPSTREAM_REQUESTS) throw new Error('artifact runner at capacity')
    active++
    try {
      const timeout = AbortSignal.timeout(5_000)
      const url = new URL(`/physicsos/v1/visualizations/runtime/${ticket}`, origin)
      return await requestArtifact(url, host, signal ? AbortSignal.any([signal, timeout]) : timeout)
    } finally { active-- }
  })
  return createServer({ maxHeaderSize: 8_192, headersTimeout: 5_000, requestTimeout: 8_000, keepAliveTimeout: 2_000 }, (req, res) => {
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    const distinct = req.headersDistinct
    const host = distinct.host?.length === 1 ? distinct.host[0] : undefined
    const destinations = distinct['sec-fetch-dest']
    const destination = destinations === undefined ? undefined : destinations.join(',')
    void respond({ method: req.method, host, path: req.url, destination, signal: controller.signal })
      .catch(() => empty(503))
      .then(({ status, headers, body }) => {
        if (res.destroyed) return
        res.writeHead(status, headers)
        res.end(body)
      })
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const config = readVisualCodeRunnerConfig()
    const server = createVisualCodeRunner(config)
    server.on('error', () => { console.error('visual code runner unavailable'); process.exitCode = 1 })
    server.listen(config.port, '0.0.0.0')
  } catch {
    console.error('visual code runner configuration invalid')
    process.exitCode = 1
  }
}
