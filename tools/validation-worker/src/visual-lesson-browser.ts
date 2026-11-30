import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { Browser } from 'playwright-core'
import {
  ENGINE,
  parseVisualLesson,
  rejected,
  RENDERER,
  sha,
  verifyVisualFrames,
  type Frame,
  type Lesson,
} from './visual-lesson-physics.ts'

const WIDTH = 760,
  HEIGHT = 480
const origin = 'https://physicsos-validation.invalid'
const moduleFiles = [
  'visual-lesson-renderer.mjs',
  'visual-lesson-state.mjs',
  'visual-lesson-scene.mjs',
] as const
type Assets = { files: Map<string, Buffer>; digest: string }
let loaded: Promise<Assets> | undefined
const assets = (): Promise<Assets> =>
  (loaded ??= (async () => {
    const require = createRequire(import.meta.url)
    // In Docker three is next to the worker; a source checkout can reuse the web app's locked copy.
    let entry: string
    try {
      entry = require.resolve('three')
    } catch {
      entry = createRequire(new URL('../../../apps/web/package.json', import.meta.url)).resolve(
        'three',
      )
    }
    const build = dirname(entry),
      pkg = JSON.parse(await readFile(join(build, '../package.json'), 'utf8')) as {
        version: string
      }
    if (pkg.version !== '0.180.0') throw rejected(503)
    const files = new Map<string, Buffer>()
    for (const name of moduleFiles)
      files.set(
        '/' + name,
        await readFile(
          new URL('../../../packages/product-ui/src/client/experiments/' + name, import.meta.url),
        ),
      )
    for (const name of ['three.module.js', 'three.core.js'])
      files.set('/' + name, await readFile(join(build, name)))
    files.set(
      '/OrbitControls.js',
      await readFile(join(build, '../examples/jsm/controls/OrbitControls.js')),
    )
    if (
      sha(files.get('/three.module.js')!) !==
        'c8211c69345d2e9949dc7a8ac969380497aa0600a5a8ac6a459c8cd02dd9cb8a' ||
      sha(files.get('/three.core.js')!) !==
        'eb077d2417f61d3e6d9264c317cabc4ea35769ed6b0ab533067292a550784c20'
    )
      throw rejected(503)
    const hash = createHash('sha256')
    for (const [name, bytes] of files) hash.update(name).update(sha(bytes))
    return { files, digest: hash.digest('hex') }
  })().catch(() => {
    loaded = undefined
    throw rejected(503)
  }))

/** Release tooling fingerprints the exact manifest the isolated browser serves. */
export async function visualRendererAssetsSha256(): Promise<string> {
  return (await assets()).digest
}

interface Selection {
  index: number
  variantId: string
  id?: string
  from?: number
  to?: number
}
const delta = (a: number[], b: number[]) => Math.hypot(...a.map((n, i) => n - b[i]!))
function physicalChange(
  a: Frame,
  b: Frame,
  dimensions: Map<string, number>,
  positionsOnly: boolean,
): number {
  let best = 0
  for (const [id, left] of Object.entries(a.bodies)) {
    const right = b.bodies[id]!,
      size = dimensions.get(id)!
    best = Math.max(best, delta(left.position, right.position) / size)
    if (positionsOnly) continue
    const pairs: [number[], number[]][] = [
      [left.velocity, right.velocity],
      [left.netForce, right.netForce],
    ]
    for (const key of Object.keys(left.forces)) pairs.push([left.forces[key]!, right.forces[key]!])
    for (const [u, v] of pairs) {
      best = Math.max(best, delta(u, v) / Math.max(Math.hypot(...u), Math.hypot(...v), 1e-35))
    }
  }
  return best
}

const paintFailure = () => Object.assign(rejected(), { unresolvedPaint: true })
export function planPaint(lesson: Lesson): Selection[] {
  const variants = lesson.engine.variants,
    base = variants.find((v) => v.id === 'default')
  if (!base) throw rejected()
  const sizes = new Map(
    lesson.objects
      .filter((o) => o.role === 'body')
      .map((o) => [o.id as string, Math.max(...(o.size as number[]))]),
  )
  const choose = (variantsToTest: typeof variants, motion: boolean): Selection => {
    let highest = 1e-7,
      match: Selection | undefined
    for (const v of variantsToTest)
      for (let i = motion ? 1 : 0; i < base.frames.length; i++) {
        const strength = physicalChange(base.frames[motion ? 0 : i]!, v.frames[i]!, sizes, motion)
        if (strength > highest) {
          highest = strength
          match = { index: i, variantId: v.id }
        }
      }
    if (!match) throw paintFailure()
    return match
  }
  const motion = choose([base], true)
  const edits = lesson.parameters.map((p) => {
    const choice = choose(
      variants.filter(
        (v) =>
          v.values[p.id] !== p.default &&
          lesson.parameters.every((q) => q.id === p.id || v.values[q.id] === q.default),
      ),
      false,
    )
    return {
      ...choice,
      id: p.id,
      from: p.default,
      to: variants.find((v) => v.id === choice.variantId)!.values[p.id]!,
    }
  })
  return [motion, ...edits]
}

const pageHtml = `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>html,body,#host{width:100%;height:100%;margin:0;overflow:hidden}</style><div id="host"></div>
<script type="importmap" nonce="lesson-worker">{"imports":{"three":"/three.module.js","three/addons/controls/OrbitControls.js":"/OrbitControls.js"}}</script>
<script type="module" src="/probe.mjs"></script>`

// This script belongs to the worker, not to a candidate. Read the actual GPU framebuffer while still
// in the same render task. A hash of player state, a screenshot of the surrounding UI or a 2D canvas is not evidence.
const probe = `import {createLessonRenderer,RENDERER_BUILD_ID} from './visual-lesson-renderer.mjs';
window.runVisualProbe=async function(lesson,selections) {
  if(RENDERER_BUILD_ID!==${JSON.stringify(RENDERER)}) throw Error('build');
  const handle=createLessonRenderer(document.querySelector('#host'),lesson), canvas=handle.canvas;
  const gl=canvas.getContext('webgl2');
  try {
    if(!(gl instanceof WebGL2RenderingContext) || gl.isContextLost() || handle.snapshot().mode!=='webgl') throw Error('webgl');
    const near=(a,b)=>Array.isArray(a)&&a.length===3&&a.every((n,i)=>Number.isFinite(n)&&Math.abs(n-b[i])<=1e-8*Math.max(Math.abs(n),Math.abs(b[i]),1e-35));
    const width=gl.drawingBufferWidth,height=gl.drawingBufferHeight;
    if(width!==${WIDTH}||height!==${HEIGHT}) throw Error('surface size');
    const read=(frame,variantId)=>{
      const state=handle.snapshot();
      if(state.mode!=='webgl'||state.buildId!==RENDERER_BUILD_ID||state.sampleTime!==frame.t||state.variantId!==variantId) throw Error('frame identity');
      for(const binding of lesson.frameBindings){
        const b=frame.bodies[binding.bodyId], o=state.objects.find(o=>o.id===binding.objectId);
        if(!b||!o||!near(o.position,b.position))throw Error('bound position');
        if(binding.quantity==='velocity'||binding.quantity==='netForce'||binding.quantity==='force'){
          const vector=binding.quantity==='force'?b.forces[binding.forceId]:b[binding.quantity]; if(!near(o.vector,vector))throw Error('bound vector');
        }
      }
      gl.finish();const bytes=new Uint8Array(width*height*4);gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
      if(gl.getError()!==gl.NO_ERROR)throw Error('read pixels');
      let ink=0;
      // Exclude the sky gradient and pale grid: require physically drawn coloured/contrasting pixels.
      for(let i=0;i<bytes.length;i+=4){const r=bytes[i],g=bytes[i+1],b=bytes[i+2];if(Math.min(r,g,b)<183 && Math.max(r,g,b)-Math.min(r,g,b)>13)ink++;}
      return {bytes,ink};
    };
    const digest=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
    const compare=async(a,b)=>{
      let changedPixels=0;for(let i=0;i<a.bytes.length;i+=4)if(Math.max(Math.abs(a.bytes[i]-b.bytes[i]),Math.abs(a.bytes[i+1]-b.bytes[i+1]),Math.abs(a.bytes[i+2]-b.bytes[i+2]))>=12)changedPixels++;
      return {beforeSha256:await digest(a.bytes),afterSha256:await digest(b.bytes),changedPixels,paintedPixels:Math.min(a.ink,b.ink)};
    };
    const base=lesson.engine.variants.find(v=>v.id==='default'), result=[];
    for(const sel of selections){
      const variant=lesson.engine.variants.find(v=>v.id===sel.variantId), frame=variant.frames[sel.index];
      handle.reset();handle.seek(sel.id?frame.t:0);const first=read(base.frames[sel.id?sel.index:0],'default');
      if(sel.id){handle.setParameter(sel.id,sel.to);if(handle.snapshot().parameters[sel.id]!==sel.to)throw Error('parameter');}
      else handle.seek(frame.t);
      const second=read(frame,variant.id);
      result.push({...await compare(first,second),variantId:variant.id,time:frame.t,...(sel.id?{id:sel.id,from:sel.from,to:sel.to}:{fromTime:0})});
    }
    return {surface:'webgl2',width,height,motion:result[0],parameters:result.slice(1)};
  } finally {handle.dispose();}
};`

interface Pair {
  beforeSha256: string
  afterSha256: string
  changedPixels: number
  paintedPixels: number
}
interface Reading {
  surface: string
  width: number
  height: number
  motion: Pair
  parameters: Pair[]
}
async function readBrowser(
  browser: Browser,
  lesson: Lesson,
  selections: Selection[],
  resources: Assets,
): Promise<Reading> {
  const ctx = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
    acceptDownloads: false,
  })
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    const measure = async () => {
      let denied = false
      const policy =
        "default-src 'none'; script-src 'self' 'nonce-lesson-worker'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
      await ctx.route('**/*', async (route) => {
        const request = route.request(),
          url = new URL(request.url())
        if (request.method() === 'GET' && url.origin === origin && !url.search) {
          if (url.pathname === '/') {
            await route.fulfill({
              contentType: 'text/html; charset=utf-8',
              headers: { 'Content-Security-Policy': policy },
              body: pageHtml,
            })
            return
          }
          const data = url.pathname === '/probe.mjs' ? probe : resources.files.get(url.pathname)
          if (data !== undefined) {
            await route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: data })
            return
          }
        }
        denied = true
        await route.abort('blockedbyclient')
      })
      const page = await ctx.newPage()
      page.setDefaultTimeout(8_000)
      page.on('pageerror', () => {
        denied = true
      })
      await page.goto(origin, { waitUntil: 'load' })
      await page.waitForFunction(() => typeof Reflect.get(window, 'runVisualProbe') === 'function')
      const reading = await page.evaluate(
        async ([lesson, selections]) => {
          const run = (
            window as unknown as {
              runVisualProbe: (lesson: unknown, selections: unknown) => Promise<Reading>
            }
          ).runVisualProbe
          return await run(lesson, selections)
        },
        [lesson, selections] as const,
      )
      if (denied) throw rejected()
      for (const r of [reading.motion, ...reading.parameters])
        if (r.changedPixels < 12 || r.paintedPixels < 80 || r.beforeSha256 === r.afterSha256)
          throw paintFailure()
      return reading
    }
    return await Promise.race([
      measure(),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(rejected(503)), 28_000)
      }),
    ])
  } finally {
    if (deadline) clearTimeout(deadline)
    await ctx.close()
  }
}

export async function evaluateVisualLesson(browser: Browser, payload: unknown) {
  const frozen = parseVisualLesson(payload),
    nativeBodyFrames = verifyVisualFrames(frozen)
  const selections = planPaint(frozen.lesson),
    resources = await assets()
  if (resources.digest !== frozen.expected.rendererAssetsSha256) throw rejected(503)
  const reading = await readBrowser(browser, frozen.lesson, selections, resources)
  const evidence = Buffer.from(
    JSON.stringify({
      binding: frozen.expected,
      observation: {
        ...reading,
        nativeBodyFrames,
        rendererAssetsSha256: resources.digest,
        engineBuildId: ENGINE,
      },
    }),
  )
  const evidenceSha256 = sha(evidence)
  return {
    schemaVersion: 1,
    ...frozen.expected,
    passed: true,
    evidenceSha256,
    evidenceBase64: evidence.toString('base64'),
    checks: [
      'resource-binding',
      'engine-frame-agreement',
      'webgl2-paint',
      'motion-paint',
      'parameter-paint',
    ].map((name) => ({ name, passed: true, evidenceSha256 })),
  }
}
