/**
 * HTTP worker: accepts one frozen candidate plus engine snapshots, runs the
 * isolated browser acceptance, and returns evidence.
 *
 * Trust boundary: this process never holds an account cookie, a session, a
 * model key or a storage credential. It receives only public candidate
 * assets and plain engine snapshots, and answers with observations. The app
 * remains the only writer of job state and re-checks identity, revision,
 * digest and lease before publishing anything.
 *
 * Authentication is a shared bearer token from a private secret file or the
 * environment, compared in constant time. Invalid configuration refuses startup.
 */
import { timingSafeEqual, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { constants, type BigIntStats } from 'node:fs'
import fsPromises, { lstat, mkdtemp, readFile, rm, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { validateCandidate, type CandidateAssets } from './driver.ts'
import { evaluateObservation } from './verdict.ts'
import type { HostFrame } from './page.ts'
import type { BrowserResult } from './types.ts'
import { MECHANICS_VALIDATION_PROFILE, UNSUPPORTED_VALIDATION_PROFILE, isQuestionCodeValidationProfile, requiredValidationChecks, validationProfileKey, type QuestionCodeValidationProfile } from '../../../packages/shared/src/validation-profile.ts'
import { PlannerError } from './planner.ts'
import { evaluateDeclarativeValidation, launchDeclarativeBrowser, loadTrustedThreeAssets, parseDeclarativePayload } from './declarative-webgl.ts'
import { evaluateVisualLesson } from './visual-lesson-browser.ts'

const MAX_BODY = 512 * 1024
const MAX_VISUAL_CODE_BODY = 4 * 1024 * 1024
const MAX_TOKEN_FILE_BYTES = 4096
const VISUAL_CODE_COUNTS = ['motionPixels', 'parameterPixels', 'wideInkPixels', 'compactInkPixels']
const VISUAL_CODE_INCLINE_COUNTS = ['inclineAnchorsExpected', 'inclineAnchorsMatched', 'inclineAnchorInkPixels']
const VISUAL_CODE_CONTENT_REJECTIONS = new Set([
  'VISUAL_CODE_START_FAILED',
  'VISUAL_CODE_RENDER_FAILED',
  'VISUAL_CODE_PAINT_REJECTED',
])

const sameTokenFile = (left: BigIntStats, right: BigIntStats): boolean =>
  (['dev', 'ino', 'mode', 'uid', 'gid', 'nlink', 'size', 'mtimeNs', 'ctimeNs'] as const)
    .every(key => left[key] === right[key])

/** Load exactly one authentication source before launching Chromium or listening. */
export async function readValidationToken(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const token = env.PHYSICSOS_VALIDATION_TOKEN
  const filename = env.PHYSICSOS_VALIDATION_TOKEN_FILE
  if (token !== undefined && filename !== undefined) {
    throw new Error('configure only one of PHYSICSOS_VALIDATION_TOKEN and PHYSICSOS_VALIDATION_TOKEN_FILE')
  }
  if (filename === undefined) {
    if (token === undefined || token === '') throw new Error('PHYSICSOS_VALIDATION_TOKEN or PHYSICSOS_VALIDATION_TOKEN_FILE is required')
    if (token.length < 24) throw new Error('validation worker token must be at least 24 characters')
    return token
  }

  const handles: FileHandle[] = []
  try {
    if (!isAbsolute(filename) || resolve(filename) !== filename || /[\0\r\n]/.test(filename)
      || filename.length > 4096 || filename === '/' || process.geteuid === undefined || process.getegid === undefined
      || constants.O_NOFOLLOW === undefined || constants.O_DIRECTORY === undefined) throw new Error()
    const components = filename.slice(1).split('/')
    const directories: { path: string; stat: BigIntStats; handle: FileHandle }[] = []
    let parent: FileHandle | undefined
    let prefix = ''
    // Linux anchors each component to its open parent: renames cannot redirect
    // traversal through a symlink between lstat and open. Development hosts also
    // check every named component before opening and recheck its identity below.
    for (const component of ['/', ...components]) {
      const last = component !== '/' && directories.length === components.length
      const path = parent !== undefined && process.platform === 'linux'
        ? `/proc/self/fd/${parent.fd}/${component}`
        : component === '/' ? '/' : `${prefix}/${component}`
      const named = await lstat(path, { bigint: true })
      if (last ? !named.isFile() : !named.isDirectory()) throw new Error()
      const handle = await fsPromises.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (last ? 0 : constants.O_DIRECTORY))
      handles.push(handle)
      const info = await handle.stat({ bigint: true })
      if (!sameTokenFile(named, info)) throw new Error()
      if (last) {
        if (!info.isFile() || info.uid !== BigInt(process.geteuid()) || info.gid !== BigInt(process.getegid())
          || (info.mode & 0o7777n) !== 0o400n || info.nlink !== 1n || info.size < 1n || info.size > BigInt(MAX_TOKEN_FILE_BYTES)) throw new Error()
        // Read only this descriptor, including one extra byte to detect growth.
        const bytes = Buffer.alloc(Number(info.size) + 1)
        let length = 0
        while (length < bytes.length) {
          const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
          if (bytesRead === 0) break
          length += bytesRead
        }
        if (length !== Number(info.size) || !sameTokenFile(info, await handle.stat({ bigint: true }))
          || !sameTokenFile(info, await lstat(path, { bigint: true }))) throw new Error()
        for (const directory of directories) {
          const current = await lstat(directory.path, { bigint: true })
          if (!current.isDirectory() || (['dev', 'ino', 'mode', 'uid', 'gid'] as const)
            .some(key => current[key] !== directory.stat[key])) throw new Error()
        }
        if (!sameTokenFile(info, await handle.stat({ bigint: true }))) throw new Error()
        // A secret provisioned by a CLI may end with a single LF or CRLF.
        const value = bytes.subarray(0, length).toString('utf8').replace(/\r?\n$/, '')
        if (!/^[\x21-\x7e]{24,4096}$/.test(value)) throw new Error()
        return value
      }
      directories.push({ path, stat: info, handle })
      parent = handle
      if (component !== '/') prefix += `/${component}`
    }
    throw new Error()
  } catch {
    // Filesystem errors can contain operator-supplied paths. Never log them or
    // attach a cause that could disclose the secret or its contents.
    throw new Error('PHYSICSOS_VALIDATION_TOKEN_FILE requires a stable worker-owned 0400 regular file, 24–4096 bytes, without symlinks or hard links')
  } finally {
    await Promise.all(handles.map(handle => handle.close()))
  }
}

export interface ValidationRequest {
  /**
   * Absolute wrapper URL (opaque iframe → frozen candidate). The host page is
   * generated here per request, because it holds the engine frames that only
   * this worker planned.
   */
  readonly wrapperUrl: string
  readonly entryUrl?: string
  /** Retained for callers that serve their own host page. */
  readonly hostUrl?: string
  readonly token: string
  /**
   * Engine frames. When absent, the worker plans them from `scene` with the
   * same viewport builder the Lab uses; `frames` stays supported so a caller
   * can pin exact frames (and for deployments without the domain runtimes).
   */
  readonly frames?: readonly { readonly frameId: string; readonly snapshot: Record<string, unknown> }[]
  readonly changedFrame?: { readonly frameId: string; readonly snapshot: Record<string, unknown> }
  /** Frozen question scene, used to plan frames when `frames` is absent. */
  readonly scene?: Record<string, unknown>
  readonly experimentId?: string
  /** Expected server policy only; the runtime planner independently binds it. */
  readonly validationProfile?: QuestionCodeValidationProfile
  /** Opaque digest of app-owned identity/lease facts; no account or session data. */
  readonly identitySha256?: string
  readonly expected: {
    readonly candidateSha256: string
    readonly sceneSha256: string
    readonly sceneRevision: number
  }
}

/** Injected planner; undefined when this build has no domain viewport runtime. */
export type FramePlanner = (scene: Record<string, unknown>, experimentId: string) => {
  readonly validationProfile?: QuestionCodeValidationProfile
  readonly frames: readonly { readonly frameId: string; readonly snapshot: Record<string, unknown> }[]
  readonly changedFrame?: { readonly frameId: string; readonly snapshot: Record<string, unknown> }
  readonly parameter?: { readonly id: string; readonly from: number; readonly to: number }
  readonly notes: readonly string[]
}

export interface ValidationResponse {
  readonly validationProfile: QuestionCodeValidationProfile
  readonly identitySha256?: string
  readonly result: BrowserResult
  readonly checks: readonly { readonly name: string; readonly passed: boolean; readonly detail?: string }[]
  readonly passed: boolean
  readonly screenshot: string | null
  readonly durationMs: number
}

const constantTimeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a), right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

const readBody = async (req: IncomingMessage, limit = MAX_BODY): Promise<unknown> => {
  const tooLarge = () => Object.assign(new Error('too large'), { status: 413 })
  if (Number(req.headers['content-length']) > limit) throw tooLarge()
  const chunks: Buffer[] = []
  let size = 0
  // Leave the socket open to send 413 when iteration of an oversized chunked
  // request ends early.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length
    if (size > limit) throw tooLarge()
    chunks.push(chunk as Buffer)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

const isRequest = (value: unknown): value is ValidationRequest => {
  if (typeof value !== 'object' || value === null) return false
  const body = value as Record<string, unknown>
  const text = (key: string): boolean => typeof body[key] === 'string' && (body[key] as string).length > 0
  const framesOk = Array.isArray(body.frames) && body.frames.length >= 2 && body.frames.length <= 8
    && typeof body.changedFrame === 'object' && body.changedFrame !== null
  const sceneOk = typeof body.scene === 'object' && body.scene !== null && !Array.isArray(body.scene)
    && typeof body.experimentId === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(body.experimentId)
  const identity = body.identitySha256 === undefined || typeof body.identitySha256 === 'string' && /^[a-f0-9]{64}$/.test(body.identitySha256)
  return identity && text('wrapperUrl') && text('entryUrl') && text('token')
    && (body.validationProfile === undefined || isQuestionCodeValidationProfile(body.validationProfile))
    && (framesOk || sceneOk)
    && typeof body.expected === 'object' && body.expected !== null
}

/** Plan engine facts and drive the candidate through a worker-owned loopback host. */
export async function evaluateCandidate(
  browser: Browser,
  request: ValidationRequest,
  screenshotDir?: string,
  planner?: FramePlanner,
): Promise<ValidationResponse> {
  const started = Date.now()
  const requestedProfile = request.validationProfile ?? MECHANICS_VALIDATION_PROFILE
  const rejectedProfile = (profile: QuestionCodeValidationProfile): ValidationResponse => ({
    validationProfile: profile,
    ...(request.identitySha256 === undefined ? {} : { identitySha256: request.identitySha256 }),
    result: { ready: false, firstFrameAcknowledged: false, nativeSurface: false, frames: [] },
    checks: requiredValidationChecks(profile).map(name => ({ name, passed: false,
      ...(name === 'profile-binding' ? { detail: validationProfileKey(profile) } : { detail: '该冻结场景/运行时无法绑定到所要求的原生验收策略。' }) })),
    passed: false, screenshot: null, durationMs: Date.now() - started,
  })
  if (!isQuestionCodeValidationProfile(requestedProfile)) return rejectedProfile(UNSUPPORTED_VALIDATION_PROFILE)
  if (requestedProfile.id === 'unsupported-runtime') return rejectedProfile(requestedProfile)
  let frames = request.frames, changedFrame = request.changedFrame
  let validationProfile = MECHANICS_VALIDATION_PROFILE as QuestionCodeValidationProfile
  let parameter: { readonly id: string; readonly from: number; readonly to: number } | undefined
  // Concrete optics/magnetic policies never accept pinned child frames.
  // Replan independently from the canonical scene through the real runtime.
  if (frames === undefined || changedFrame === undefined || requestedProfile.id === 'optics-thin-lens-real-static'
    || requestedProfile.id === 'magnetic-uniform-circular-native-motion') {
    if (request.scene === undefined || typeof request.experimentId !== 'string'
      || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(request.experimentId)) return rejectedProfile(requestedProfile)
    if (planner === undefined) throw Object.assign(new Error('frame planner unavailable'), { status: 503 })
    let plan: ReturnType<FramePlanner>
    try { plan = planner(request.scene, request.experimentId) } catch (error) {
      if (error instanceof PlannerError && error.code !== 'RUNTIME_UNAVAILABLE') return rejectedProfile(requestedProfile)
      if (error instanceof PlannerError) throw Object.assign(error, { status: 503 })
      throw error
    }
    validationProfile = plan.validationProfile ?? MECHANICS_VALIDATION_PROFILE
    if (!isQuestionCodeValidationProfile(validationProfile) || validationProfileKey(validationProfile) !== validationProfileKey(requestedProfile)) return rejectedProfile(requestedProfile)
    if (plan.changedFrame === undefined) return rejectedProfile(requestedProfile)
    frames = plan.frames
    changedFrame = plan.changedFrame
    parameter = plan.parameter
  }
  if (validationProfileKey(validationProfile) !== validationProfileKey(requestedProfile)) return rejectedProfile(requestedProfile)
  /* The host page carries this run's frames. The worker serves it on a
     loopback origin; the wrapper and candidate stay on the app's origin, so
     the two-layer protocol is exercised exactly as in production. */
  const host = await serveHostPage(request, frames, changedFrame)
  try {
    const assets: CandidateAssets = {
      hostUrl: host.url,
      // Host is loopback, the candidate is the app origin: the wrapper allows
      // the candidate's origin, and the port is a per-run local server.
      wrapperUrl: request.wrapperUrl,
      entryUrl: request.entryUrl ?? '',
    }
    const screenshotPath = screenshotDir === undefined ? undefined : join(screenshotDir, `${randomBytes(8).toString('hex')}.png`)
    const { result } = await validateCandidate({
      browser,
      assets,
      frames,
      changedFrame,
      validationProfile,
      ...(parameter === undefined ? {} : { parameter }),
      ...(screenshotPath === undefined ? {} : { screenshotPath }),
    })
    const verdict = evaluateObservation({
      ...result,
      validationProfile,
      ...(parameter === undefined ? {} : { parameter }),
      candidateSha256: request.expected.candidateSha256,
      expectedSceneSha256: request.expected.sceneSha256,
      candidateSceneSha256: request.expected.sceneSha256,
      expectedSceneRevision: request.expected.sceneRevision,
      candidateSceneRevision: request.expected.sceneRevision,
    })
    let screenshot: string | null = null
    if (screenshotPath !== undefined) {
      try { screenshot = (await readFile(screenshotPath)).toString('base64') } catch { screenshot = null }
    }
    return { validationProfile: verdict.validationProfile, ...(request.identitySha256 === undefined ? {} : { identitySha256: request.identitySha256 }),
      result, checks: verdict.checks, passed: verdict.passed, screenshot, durationMs: Date.now() - started }
  } finally {
    await host.close()
  }
}

/**
 * Serve the driving host page on loopback.
 *
 * The host only *drives* the protocol; it does not paint. Its document is
 * generated here so the host's own origin is the loopback page, which the
 * wrapper accepts as `hostOrigin` for that run.
 */
async function serveHostPage(request: ValidationRequest, frames: readonly { frameId: string; snapshot: Record<string, unknown> }[], changedFrame: { frameId: string; snapshot: Record<string, unknown> }): Promise<{ url: string; close: () => Promise<void> }> {
  const { createServer: create } = await import('node:http')
  const { validationHostPage } = await import('./page.ts')
  const server = create((req, res) => {
    if (req.url === '/host.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(validationHostPage({ token: request.token, wrapperPath: request.wrapperUrl, frames, changedFrame }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  const port = address !== null && typeof address === 'object' ? address.port : 0
  return {
    url: `http://127.0.0.1:${port}/host.html`,
    close: async () => { await new Promise<void>(resolve => { server.close(() => { resolve() }) }) },
  }
}

export interface WorkerOptions {
  readonly token: string
  readonly port?: number
  readonly screenshots?: boolean
  /** Optional domain viewport planner; the deployed image supplies one. */
  readonly planner?: FramePlanner
  /**
   * Resolve the domain runtime factory for a scene domain. The image supplies
   * a loader over its compiled viewport modules; undefined means this build
   * cannot plan frames and callers must pin them.
   */
  readonly runtimeFor?: (scene: Record<string, unknown>) => Promise<((scene: Record<string, unknown>) => import('./frame-plan.ts').FrameSource | null) | null>
}

/** Start the worker. Returns the bound port so the caller can log/health-check it. */
export async function startValidationWorker(options: WorkerOptions): Promise<{ server: Server; port: number; browser: Browser; close(): Promise<void> }> {
  if (options.token.length < 24) throw new Error('validation worker token must be at least 24 characters')
  let declarativeBrowserPromise: Promise<Browser> | undefined
  const declarativeBrowser = (): Promise<Browser> => {
    declarativeBrowserPromise ??= (async () => {
      return await launchDeclarativeBrowser()
    })().catch(error => {
      declarativeBrowserPromise = undefined
      throw error
    })
    return declarativeBrowserPromise
  }
  const browser = await chromium.launch({
    headless: true,
    chromiumSandbox: true,
    // Sandbox stays ON: this process is expected to be a non-root container
    // with a seccomp profile allowing user namespaces. Never add --no-sandbox.
    args: ['--disable-dev-shm-usage', '--disable-gpu', '--disable-http2'],
  })
  const screenshotDir = options.screenshots === false ? undefined : await mkdtemp(join(tmpdir(), 'physicsos-validation-'))
  let visualBusy = false
  let visualCodeBusy = false
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown): void => {
      // Discard unread bytes without buffering so uploads receive a 413, not a reset.
      if (status === 413) req.resume()
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    const authorization = req.headers.authorization ?? ''
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
    if (!constantTimeEqual(token, options.token)) { send(401, { error: 'unauthorized' }); return }
    if (req.method === 'GET' && req.url === '/healthz') { send(200, { ok: true }); return }
    if (req.method === 'POST' && req.url === '/validate/visual-code') {
      if (visualCodeBusy) {
        req.resume()
        send(503, { error: 'validator busy' })
        return
      }
      visualCodeBusy = true
      let stage = 'runtime-load'
      let classifyFailure: ((error: unknown) => { status: number; code: string; stage: string; reason?: string } | undefined) | undefined
      try {
        let body: unknown
        try {
          body = await readBody(req, MAX_VISUAL_CODE_BODY)
        } catch (error) {
          const tooLarge = typeof error === 'object' && error !== null && 'status' in error && error.status === 413
          send(tooLarge ? 413 : 400, { error: tooLarge ? 'request too large' : 'invalid request' })
          return
        }
        // This ESM runtime is copied beside src in the native worker image,
        // independently of the TypeScript compilation.
        const modulePath = '../visual-studio/validate.mjs'
        const { validateVisualCode, visualCodeFailure } = await import(modulePath) as {
          validateVisualCode(browser: Browser, body: unknown): Promise<{
            binding: Record<string, string | number>; passed: boolean; checks: Record<string, unknown>
          }>
          visualCodeFailure: NonNullable<typeof classifyFailure>
        }
        classifyFailure = visualCodeFailure
        stage = 'browser-launch'
        const visualBrowser = await declarativeBrowser()
        stage = 'validate'
        const { binding, passed, checks } = await validateVisualCode(visualBrowser, body)
        stage = 'proof'
        // Incline evidence, when present, must carry the complete set of bounded counts.
        const keys = VISUAL_CODE_INCLINE_COUNTS.some(key => Object.hasOwn(checks, key))
          ? [...VISUAL_CODE_COUNTS, ...VISUAL_CODE_INCLINE_COUNTS] : VISUAL_CODE_COUNTS
        const counts = Object.fromEntries(keys.map(key => [key, checks[key]]))
        if (passed !== true || Object.values(counts).some(n => typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n > 5_000_000)) {
          throw new Error('invalid visual code proof')
        }
        send(200, { binding, passed: true, checks: counts })
      } catch (error) {
        // Only verifier-created, fixed identifiers go to operators. The API
        // gets the existing generic response, with no browser error details.
        const failure = classifyFailure?.(error)
        console.warn(JSON.stringify({ level: 'warn', phase: 'visual-code', stage: failure?.stage ?? stage,
          code: failure?.code ?? 'VISUAL_CODE_VALIDATOR_UNAVAILABLE', reason: failure?.reason }))
        const code = failure?.status === 422 ? failure.code : undefined
        if (code === 'VISUAL_CODE_INVALID_FRAME_PLAN') {
          res.setHeader('x-validation-result', 'frame-plan')
          send(422, { error: 'visual code frame plan unsupported' })
        } else if (typeof code === 'string' && VISUAL_CODE_CONTENT_REJECTIONS.has(code)) {
          send(422, { error: 'visual code rejected' })
        } else {
          send(503, { error: 'visual code validation unavailable' })
        }
      } finally {
        visualCodeBusy = false
      }
      return
    }
    if (req.method === 'POST' && req.url === '/validate/visual-lesson') {
      if (visualBusy) {send(503, {error: 'validator busy'}); return}
      visualBusy = true
      try {
        const payload = await readBody(req, 3_100_000)
        send(200, await evaluateVisualLesson(await declarativeBrowser(), payload))
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'unresolvedPaint' in error && error.unresolvedPaint === true) {
          res.setHeader('x-validation-result', 'unresolved-paint')
        }
        const status = typeof error === 'object' && error !== null && 'status' in error ? Number(error.status)
          : error instanceof SyntaxError ? 400 : 503
        send(status, {error:'visual validation unavailable or rejected'})
      } finally {visualBusy = false}
      return
    }
    if (req.method === 'POST' && req.url === '/validate/declarative') {
      try {
        const body = await readBody(req)
        parseDeclarativePayload(body)
        if (options.planner === undefined && options.runtimeFor === undefined) {
          send(503, { error: 'request rejected' }); return
        }
        await loadTrustedThreeAssets()
        const validationBrowser = await declarativeBrowser()
        send(200, await evaluateDeclarativeValidation(validationBrowser, body, options.runtimeFor, options.planner))
      } catch (error) {
        const status = typeof error === 'object' && error !== null && 'status' in error ? Number((error as { status: number }).status)
          : error instanceof SyntaxError ? 400 : 500
        if (status === 500) console.error(JSON.stringify({ level: 'error', phase: 'declarative-validate', error: error instanceof Error ? error.message.slice(0, 400) : 'unknown' }))
        send(status, { error: status === 500 ? 'validation failed' : 'request rejected' })
      }
      return
    }
    if (req.method !== 'POST' || req.url !== '/validate') { send(404, { error: 'not found' }); return }
    try {
      const body = await readBody(req)
      if (!isRequest(body)) { send(400, { error: 'invalid request' }); return }
      /* A request with a scene but no pinned frames is planned here, through
         the domain runtime the image ships. The planner is built per request
         so a missing domain is a 503 for that request only. */
      let planner = options.planner
      if (planner === undefined && options.runtimeFor !== undefined && typeof body.scene === 'object' && body.scene !== null) {
        /* A persisted scene has no `domain` field: the domain is whatever
           engine accepts it, exactly as the Lab decides. The loader receives
           the whole scene and answers for the engine it selects. */
        const createRuntime = await options.runtimeFor(body.scene as Record<string, unknown>)
        const { planScene: plan } = await import('./planner.ts')
        planner = (scene, experimentId) => plan(scene, createRuntime, experimentId)
      }
      send(200, await evaluateCandidate(browser, body, screenshotDir, planner))
    } catch (error) {
      const status = typeof error === 'object' && error !== null && 'status' in error ? Number((error as { status: number }).status) : 500
      // The caller gets a generic status; the operator needs the cause. Log
      // only the message and stack shape, never request bodies or tokens.
      if (status === 500) console.error(JSON.stringify({ level: 'error', phase: 'validate', error: error instanceof Error ? error.message.slice(0, 400) : 'unknown' }))
      send(status, { error: status === 500 ? 'validation failed' : 'request rejected' })
    }
  })
  await new Promise<void>(resolve => { server.listen(options.port ?? 0, '0.0.0.0', resolve) })
  const address = server.address()
  const port = address !== null && typeof address === 'object' ? address.port : 0
  return {
    server, port, browser,
    close: async () => {
      await new Promise<void>(resolve => { server.close(() => { resolve() }) })
      await browser.close()
      if (declarativeBrowserPromise !== undefined) {
        const extraBrowser = await declarativeBrowserPromise.catch(() => undefined)
        await extraBrowser?.close()
      }
      if (screenshotDir !== undefined) await rm(screenshotDir, { recursive: true, force: true })
    },
  }
}

/* `npm start` runs the standalone emitted entry; Docker uses its preserved
   workspace path. Authentication secrets are never logged. */
/**
 * Loader over the compiled viewport modules the image ships.
 *
 * Modules are imported lazily and cached per domain, so a deployment that only
 * needs mechanics never loads the rest, and a missing module degrades that
 * domain (503 for planning) instead of breaking the worker.
 */
export function workspaceRuntimeLoader(root: string): (scene: Record<string, unknown>) => Promise<((scene: Record<string, unknown>) => import('./frame-plan.ts').FrameSource | null) | null> {
  /* One module per engine family. Persisted scenes carry no domain field, so
     the engine that accepts the scene decides which runtime to use — the same
     decision the Lab makes (physics-runtime `pickEngine`/`domainOfEngine`). */
  const modules: Record<string, { readonly path: string; readonly factory: string }> = {
    mechanics: { path: 'packages/product-ui/src/client/physics/mechanics-workspace-runtime.js', factory: 'createMechanicsWorkspaceRuntime' },
    optics: { path: 'packages/product-ui/src/client/physics/optics-workspace-runtime.js', factory: 'createOpticsWorkspaceRuntime' },
    magnetic: { path: 'packages/product-ui/src/client/physics/magnetic-workspace-runtime.js', factory: 'createMagneticWorkspaceRuntime' },
  }
  const cache = new Map<string, ((scene: Record<string, unknown>) => import('./frame-plan.ts').FrameSource | null) | null>()
  const base = `file://${root.endsWith('/') ? root : root + '/'}`
  return async (scene) => {
    // Resolve the engine first; its id picks the viewport module.
    let domain: string | undefined
    try {
      const runtime = await import(new URL('node_modules/@physicsos/physics-runtime/src/index.js', base).href) as {
        pickEngine?: (value: unknown) => { entry?: { engine: { engineId: string; domain?: string } } }
        domainOfEngine?: (engine: { engineId: string; domain: string }) => string
      }
      const picked = runtime.pickEngine?.(scene)
      const engine = picked?.entry?.engine
      if (engine !== undefined) domain = runtime.domainOfEngine?.(engine as { engineId: string; domain: string }) ?? engine.domain
    } catch (error) {
      console.error(JSON.stringify({ level: 'warn', phase: 'engine-select', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }))
      return null
    }
    if (domain === undefined) return null
    /* Only these concrete native policies have compiled viewport modules.
       An absent module remains a configuration gap, never a static fallback. */
    const moduleEntry = modules[domain]
    if (moduleEntry === undefined) {
      console.error(JSON.stringify({ level: 'warn', phase: 'runtime-loader', domain, error: 'no viewport module for this domain' }))
      return null
    }
    if (cache.has(moduleEntry.path)) return cache.get(moduleEntry.path) ?? null
    try {
      const loaded = await import(new URL(moduleEntry.path, base).href) as Record<string, unknown>
      const factory = loaded[moduleEntry.factory]
      const resolved = typeof factory === 'function' ? (factory as (value: Record<string, unknown>) => import('./frame-plan.ts').FrameSource) : null
      cache.set(moduleEntry.path, resolved)
      return resolved
    } catch (error) {
      console.error(JSON.stringify({ level: 'warn', phase: 'runtime-loader', domain, error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }))
      cache.set(moduleEntry.path, null)
      return null
    }
  }
}

async function main(): Promise<void> {
  const token = await readValidationToken()
  const port = Number(process.env.PHYSICSOS_VALIDATION_PORT ?? 8099)
  const workspace = process.env.PHYSICSOS_FRAME_WORKSPACE
  const worker = await startValidationWorker({
    token, port,
    ...(workspace === undefined || workspace === '' ? {} : { runtimeFor: workspaceRuntimeLoader(workspace) }),
  })
  console.log(JSON.stringify({ type: 'ready', port: worker.port }))
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { void worker.close().then(() => { process.exit(0) }) })
}

const entry = process.argv[1] ?? ''
if (entry.endsWith('server.js') || entry.endsWith('server.ts')) void main()

export type { HostFrame }
