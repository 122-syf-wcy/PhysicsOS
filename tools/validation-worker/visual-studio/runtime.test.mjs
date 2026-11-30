import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { chromium } from 'playwright-core'
import { makeVisualCodeFrame } from './frames.mjs'
import { createPlaybackResponder, createVisualCodeRunner, MAX_BUNDLE_BYTES, readVisualCodeRunnerConfig } from './runner.mjs'
import { validateVisualCode, visualCodeFailure } from './validate.mjs'

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const hostSuffix = 'studio.example.net', parentOrigin = 'https://app.example.com'
const host = `${'a'.repeat(32)}.${hostSuffix}`
const ticket = 'synthetic-ticket-example'
const root = `/v1/${ticket}/`
const artifact = (bytes) => ({ bundleBase64: Buffer.from(bytes).toString('base64'), bundleSha256: sha(bytes) })

function makeLesson(sampleCount = 3) {
  const object = (id, kind, role) => ({ id, kind, role, label: 'display only', color: '#aabbcc', position: [0, 0, 0], rotation: [0, 0, 0], size: [1, 1, 1] })
  const variant = (id, rate) => ({
    id, values: { rate },
    apparatus: { 'ramp:surface': { rotation: [0, 0, -0.1 * rate], size: [3, 0.2, 0.7] } },
    frames: Array.from({ length: sampleCount }, (_, i) => {
      const t = i / (sampleCount - 1)
      return { t, bodies: { block: { position: [0.2 + rate * t, -t, 0], velocity: [rate, -1, 0], netForce: [rate, 0, 0], forces: { 'ramp:normal': [1, 2, 0] } } } }
    }),
  })
  return {
    schemaVersion: 1, durationSeconds: 1, title: 'never serialized to Worker',
    steps: [{ at: 0, title: 'introduction', text: 'private lesson text' }],
    parameters: [{ id: 'rate', label: 'private parameter', default: 1, values: [1, 2] }],
    objects: [object('block', 'box', 'body'), object('block:trajectory', 'trajectory', 'trajectory'),
      object('block:force:ramp:normal', 'arrow', 'force'), object('ramp:surface', 'plane', 'apparatus')],
    frameBindings: [
      { objectId: 'block', bodyId: 'block', quantity: 'position' },
      { objectId: 'block:trajectory', bodyId: 'block', quantity: 'trajectory' },
      { objectId: 'block:force:ramp:normal', bodyId: 'block', quantity: 'force', forceId: 'ramp:normal' },
    ],
    engine: { buildId: 'physicsos-visual-composition:1', variants: [variant('default', 1), variant('v1', 2)] },
  }
}

const fixture = ({ skipWidth = 0, skipSequence = 0, delayed = true } = {}) => `
let canvas, gl;
self.onmessage=({data})=>{
  if(data.type==='init'){
    canvas=data.canvas;
    gl=canvas.getContext('webgl2',{alpha:false});
    if(!gl)throw Error('WebGL2 unavailable');
    self.postMessage({type:'ready'});
  }else if(data.type==='render'){
    const paint=()=>{
      const {width,height,panels}=data.frame;
      canvas.width=width;canvas.height=height;
      gl.disable(gl.SCISSOR_TEST);gl.clearColor(.93,.93,.91,1);gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.SCISSOR_TEST);
      const stacked=width<500, w=stacked?width:Math.floor(width/panels.length), h=stacked?Math.floor(height/panels.length):height;
      const draw=(x,y,w,h,r,g,b)=>{gl.scissor(x,y,w,h);gl.clearColor(r,g,b,1);gl.clear(gl.COLOR_BUFFER_BIT);};
      for(let i=0;i<panels.length;i++){
        const body=panels[i].objects.find(o=>o.role==='body');
        const x=stacked?0:i*w,y=stacked?i*h:0;
        draw(x+w*.09,y+h*.22,w*(width<360?.35:stacked?.55:.82),h*.075,.20,.25,.32);
        draw(x+w*(.15+body.position[0]*.24),y+h*.31,w*.17,h*.20,.10,.42,.68);
      }
      gl.finish();
    };
    // Delay the wide first paint, the parameter baseline, and a compact paint.
    if(data.frame.width!==${skipWidth} && data.seq!==${skipSequence}){
      if(${delayed} && data.seq===1 && data.frame.width>=500) setTimeout(paint,1100);
      else if(${delayed} && (data.seq===4 || data.frame.width===390)) setTimeout(paint,450);
      else paint();
    }
    self.postMessage({type:'painted',seq:data.seq});
  }
};`
const fixtureWorker = fixture()
const ackOnlyWorker = `self.onmessage=({data})=>self.postMessage(data.type==='init' ? {type:'ready'} : {type:'painted',seq:data.seq});`
const stalledWorker = `self.onmessage=({data})=>{if(data.type==='init')self.postMessage({type:'ready'});};`
const flatColorWorker = `
let canvas, gl;
self.onmessage=({data})=>{
  if(data.type==='init'){
    canvas=data.canvas;gl=canvas.getContext('webgl2',{alpha:false});self.postMessage({type:'ready'});
  }else{
    canvas.width=data.frame.width;canvas.height=data.frame.height;
    gl.clearColor(.6,.1,.1,1);gl.clear(gl.COLOR_BUFFER_BIT);gl.finish();
    self.postMessage({type:'painted',seq:data.seq});
  }
};`

function payload(worker = fixtureWorker, lesson = makeLesson()) {
  // Source canonical numbers can use spellings that JS reserialization changes.
  const engine = JSON.stringify(lesson.engine).replace('"t":0,', '"t":0.0,')
  const definition = JSON.stringify(lesson).replace(JSON.stringify(lesson.engine), engine)
  const { bundleBase64, bundleSha256 } = artifact(worker)
  return { binding: {
    schemaVersion: 1, jobId: 'synthetic-job', attemptId: 'synthetic-job:1:1', leaseEpoch: 1,
    nonce: '1'.repeat(32), sourceSha256: '2'.repeat(64), bundleSha256,
    definitionSha256: sha(definition), framesSha256: sha(engine),
  }, bundleBase64, definitionBase64: Buffer.from(definition).toString('base64') }
}

async function listen(server, t) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  return server.address().port
}

function fetchRunner(port, path, destination, hostname = host, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, method, path, headers: {
      host: hostname, ...(destination === undefined ? {} : { 'sec-fetch-dest': destination }),
      'accept': '*/*', 'cookie': 'synthetic=not-forwarded', 'x-forwarded-host': 'not-the-browser.invalid',
    } }, async (res) => {
      try {
        const chunks = []
        for await (const chunk of res) chunks.push(chunk)
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })
      } catch (error) { reject(error) }
    })
    req.once('error', reject)
    req.end()
  })
}

test('runner configuration requires exact, separate HTTPS parent and fixed API origins', () => {
  const env = { VISUAL_CODE_HOST_SUFFIX: hostSuffix, VISUAL_CODE_PARENT_ORIGIN: parentOrigin, VISUAL_CODE_ARTIFACT_API: 'http://artifact-service:8000' }
  assert.deepEqual(readVisualCodeRunnerConfig(env), { hostSuffix, parentOrigin, artifactApi: env.VISUAL_CODE_ARTIFACT_API, port: 8102 })
  for (const [key, value] of [
    ['VISUAL_CODE_HOST_SUFFIX', 'play.example.com'], ['VISUAL_CODE_HOST_SUFFIX', '*.example.net'],
    ['VISUAL_CODE_PARENT_ORIGIN', `${parentOrigin}/`], ['VISUAL_CODE_PARENT_ORIGIN', 'http://app.example.com'],
    ['VISUAL_CODE_ARTIFACT_API', 'http://artifact-service:8000/internal'], ['VISUAL_CODE_PORT', '0'],
  ]) assert.throws(() => readVisualCodeRunnerConfig({ ...env, [key]: value }))
})

test('HTTP runner matches only ticket assets, uses the exact Host, and verifies bounded upstream bytes', async (t) => {
  const calls = []
  const bundle = '/* synthetic immutable bundle */'
  let response = (res) => {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(artifact(bundle)))
  }
  const upstream = createServer((req, res) => {
    calls.push({ method: req.method, path: req.url, host: req.headers['x-visual-playback-host'], cookie: req.headers.cookie })
    response(res)
  })
  const port = await listen(upstream, t)
  const runner = await listen(createVisualCodeRunner({ hostSuffix, parentOrigin, artifactApi: `http://127.0.0.1:${port}` }), t)
  const doc = await fetchRunner(runner, root, 'iframe')
  const shell = await fetchRunner(runner, `${root}shell.js`, 'script')
  assert.equal(doc.status, 200)
  assert.equal(shell.status, 200)
  assert.match(doc.body, /name="visual-code-parent-origin" content="https:\/\/app\.example\.com"/)
  assert.match(doc.body, /src="\.\/shell\.js"/)
  assert.ok(!doc.body.includes(ticket))
  assert.ok(!doc.body.includes(bundle))
  assert.match(doc.headers['content-security-policy'], /frame-ancestors https:\/\/app\.example\.com/)
  assert.match(doc.headers['content-security-policy'], /script-src 'self'; worker-src 'self'; connect-src 'none'/)
  assert.ok(doc.headers['content-security-policy'].includes(`https://${host}${root}work.js`))
  assert.match(shell.headers['content-security-policy'], /frame-ancestors 'none'/)
  assert.equal(calls.length, 0)

  for (const [path, dest, hostname, method] of [
    [`${root}work.js`, 'script'], [`${root}shell.js`, 'worker'], [root, 'empty'], [`${root}work.js?x=1`, 'worker'],
    [`${root}extra.js`, 'script'], ['/v1/tooshort/work.js', 'worker'], [`${root}work.js`, 'worker', `${host}:443`],
    [`${root}work.js`, 'worker', `prefix.${host}`], [`${root}work.js`, 'worker', host, 'POST'],
  ]) assert.equal((await fetchRunner(runner, path, dest, hostname, method)).status, 404)
  assert.equal(calls.length, 0)

  const work = await fetchRunner(runner, `${root}work.js`, 'worker')
  assert.equal(work.status, 200)
  assert.equal(work.body, bundle)
  for (const reply of [doc, shell, work]) {
    assert.match(reply.headers['cache-control'], /no-store/)
    assert.equal(reply.headers['referrer-policy'], 'no-referrer')
    assert.equal(reply.headers['x-content-type-options'], 'nosniff')
    assert.equal(reply.headers['set-cookie'], undefined)
  }
  assert.match(work.headers['content-security-policy'], /script-src 'none'; worker-src 'none'; connect-src 'none'; frame-ancestors 'none'/)
  assert.deepEqual(calls[0], { method: 'GET', path: `/physicsos/v1/visualizations/runtime/${ticket}`, host, cookie: undefined })

  for (const [type, body] of [
    ['application/json', JSON.stringify({ ...artifact(bundle), bundleSha256: '0'.repeat(64) })],
    ['application/json', JSON.stringify(artifact(Buffer.alloc(MAX_BUNDLE_BYTES + 1)))],
    ['text/plain', JSON.stringify(artifact(bundle))],
    ['application/json', JSON.stringify({ ...artifact(bundle), bundleBase64: 'eB==' })],
  ]) {
    response = (res) => { res.writeHead(200, { 'content-type': type }); res.end(body) }
    assert.equal((await fetchRunner(runner, `${root}work.js`, 'worker')).status, 503)
  }
  const count = calls.length
  response = (res) => { res.writeHead(302, { location: '/never-followed' }); res.end() }
  assert.equal((await fetchRunner(runner, `${root}work.js`, 'worker')).status, 503)
  assert.equal(calls.length, count + 1)
  response = (res) => { res.writeHead(403); res.end() }
  assert.equal((await fetchRunner(runner, `${root}work.js`, 'worker')).status, 404)
})

test('responds to the maximum allowed ticket and rejects all undocumented routes', async () => {
  const respond = createPlaybackResponder({ hostSuffix, parentOrigin }, async () => null)
  const req = { method: 'GET', host, path: `/v1/${'z'.repeat(2048)}/shell.js`, destination: 'script' }
  assert.equal((await respond(req)).status, 200)
  assert.equal((await respond({ ...req, path: `/v1/${'z'.repeat(2049)}/shell.js` })).status, 404)
  assert.equal((await respond({ ...req, path: `${root}shell.js\n` })).status, 404)
  assert.equal((await respond({ ...req, path: `/v1/${'z'.repeat(20)}%2F/shell.js` })).status, 404)
})

test('frame adapter copies only preceding approved samples and capped history', () => {
  const lesson = makeLesson()
  const settings = { width: 760, height: 480, orbit: [0.3, 0.2], view: 'forces' }
  const frame = makeVisualCodeFrame(lesson, 0.74, ['default', 'v1'], settings)
  assert.deepEqual(Object.keys(frame), ['width', 'height', 'time', 'duration', 'view', 'orbit', 'panels'])
  assert.equal(frame.time, 0.5)
  assert.deepEqual(frame.panels[0].objects[0].position, [0.7, -0.5, 0])
  assert.deepEqual(frame.panels[1].objects[2].vector, [1, 2, 0])
  assert.deepEqual(frame.panels[1].objects[3].rotation, [0, 0, -0.2])
  assert.deepEqual(frame.panels[0].trail, [[0.2, -0, 0], [0.7, -0.5, 0]])
  assert.deepEqual(Object.keys(frame.panels[0].objects[0]), ['id', 'kind', 'role', 'position', 'rotation', 'size'])
  assert.doesNotMatch(JSON.stringify(frame), /(?:label|title|color|readout|private|parameter)/)
  frame.panels[0].objects[0].position[0] = 900
  assert.equal(lesson.engine.variants[0].frames[1].bodies.block.position[0], 0.7)
  const many = makeLesson(193)
  const end = makeVisualCodeFrame(many, 2, ['default'], settings)
  assert.equal(end.time, 1)
  assert.equal(end.panels[0].trail.length, 64)
  assert.deepEqual(end.panels[0].trail.at(-1), end.panels[0].objects[0].position)
  assert.throws(() => makeVisualCodeFrame(lesson, 0, ['missing'], settings))
  assert.throws(() => makeVisualCodeFrame(lesson, 0, ['default'], { ...settings, width: 1601 }))
})

test('shell accepts only the actual parent and filters the dedicated render channel', async () => {
  const respond = createPlaybackResponder({ hostSuffix, parentOrigin }, async () => null)
  const shell = await respond({ method: 'GET', host, path: `${root}shell.js`, destination: 'script' })
  const result = runInNewContext(`
    let worker; const deadlines = [];
    const window = { parent: {}, addEventListener(type, handler) { this[type] = handler } };
    const document = { querySelector: () => ({content: appOrigin}), body: {append() {}},
      createElement: () => ({addEventListener() {}, transferControlToOffscreen: () => ({})}), addEventListener() {} };
    const performance = {now: () => 0};
    const setTimeout = (_, timeout) => deadlines.push(timeout), clearTimeout = () => {};
    class Worker {
      sent = [];
      constructor(url, options) { this.url = url.href; this.type = options.type; worker = this }
      postMessage(message) { this.sent.push(message) }
      terminate() { this.terminated = true }
    }
    ${shell.body.toString('utf8')}
    const createPort = () => ({ sent: [], postMessage(message) { this.sent.push(message) }, close() { this.closed = true } });
    const connect = (origin, source, ports) => window.message({origin, source, ports, data: {type:'visual-code-connect'}});
    const wrongOrigin = createPort(), wrongSource = createPort(), extraOne = createPort(), extraTwo = createPort();
    connect('https://other.invalid', window.parent, [wrongOrigin]);
    connect(appOrigin, {}, [wrongSource]);
    connect(appOrigin, window.parent, [extraOne, extraTwo]);
    const refused = !worker && [wrongOrigin,wrongSource,extraOne,extraTwo].every(port => port.closed);
    const port = createPort();
    connect(appOrigin, window.parent, [port]);
    worker.onmessage({ports:[], data:{type:'ready'}});
    const frame = JSON.parse(fixture);
    port.onmessage({ports:[], data:{type:'render', seq:1, frame}});
    worker.onmessage({ports:[], data:{type:'painted', seq:1}});
    port.onmessage({ports:[], data:{type:'render', seq:2, frame}});
    worker.onmessage({ports:[], data:{type:'painted', seq:2}});
    frame.panels[0].objects[0].label = 'presentation metadata';
    port.onmessage({ports:[], data:{type:'render', seq:3, frame}});
    JSON.stringify({refused, url:worker.url, type:worker.type, sent:worker.sent, port:port.sent, deadlines, terminated:worker.terminated});
  `, {
    URL, location: { href: `https://${host}${root}` }, appOrigin: parentOrigin,
    fixture: JSON.stringify(makeVisualCodeFrame(makeLesson(), 0.5, ['default'], { width: 760, height: 480 })),
  })
  const probe = JSON.parse(result)
  assert.equal(probe.refused, true)
  assert.equal(probe.url, `https://${host}${root}work.js`)
  assert.equal(probe.type, 'classic')
  assert.equal(probe.sent.length, 3)
  assert.equal(probe.sent[0].type, 'init')
  assert.equal(probe.sent[1].type, 'render')
  assert.equal(probe.sent[1].frame.panels[0].objects[0].label, undefined)
  assert.deepEqual(probe.port, [{ type: 'ready' }, { type: 'painted', seq: 1 }, { type: 'painted', seq: 2 }, { type: 'unavailable' }])
  assert.deepEqual(probe.deadlines, [8_000, 5_000, 1_800])
  assert.equal(probe.terminated, true)
})

test('shell sends only fixed private status for deadlines and browser error events', async () => {
  const appOrigin = 'https://viewer.physicsos-validation.invalid'
  const respond = createPlaybackResponder({ hostSuffix, parentOrigin: appOrigin }, async () => null)
  const shell = await respond({ method: 'GET', host, path: `${root}shell.js`, destination: 'script' })
  function simulate(origin, action) {
    return JSON.parse(runInNewContext(`
      let worker, deadline;
      const window = { parent: {}, addEventListener(type, handler) { this[type] = handler } };
      const document = { querySelector: () => ({content: appOrigin}), body: {append() {}},
        createElement: () => ({addEventListener() {}, transferControlToOffscreen: () => ({})}), addEventListener() {} };
      const performance = {now: () => 0};
      const setTimeout = (handler) => { deadline = handler }, clearTimeout = () => {};
      class Worker {
        constructor() { worker = this; }
        postMessage() {}
        terminate() { this.terminated = true; }
      }
      class ErrorEvent {
        preventDefault() { this.prevented = true; }
        get message() { throw Error('must not read browser error details'); }
      }
      ${shell.body.toString('utf8')}
      const port = { sent: [], postMessage(message) { this.sent.push(message) }, close() { this.closed = true; } };
      window.message({origin: appOrigin, source: window.parent, ports: [port], data: {type:'visual-code-connect'}});
      let prevented;
      if(action === 'start-timeout') deadline();
      else if(action === 'render-timeout') {
        worker.onmessage({ports:[], data:{type:'ready'}});
        port.onmessage({ports:[], data:{type:'render', seq:1, frame:JSON.parse(fixture)}});
        deadline();
      } else {
        const event = action === 'script-error' ? new ErrorEvent() : {preventDefault() { this.prevented = true; }};
        worker.onerror(event); prevented = event.prevented;
      }
      JSON.stringify({last:port.sent.at(-1), terminated:worker.terminated, closed:port.closed, prevented});
    `, {
      URL, location: { href: `https://${host}${root}` }, appOrigin: origin, action,
      fixture: JSON.stringify(makeVisualCodeFrame(makeLesson(), 0, ['default'], { width: 760, height: 480 })),
    }))
  }
  for (const [action, reason] of [['start-timeout', 'worker-timeout'], ['render-timeout', 'worker-timeout'],
    ['script-error', 'worker-error'], ['load-error', 'shell-error']]) {
    const probe = simulate(appOrigin, action)
    assert.deepEqual(probe.last, { type: 'unavailable', reason })
    assert.equal(probe.terminated && probe.closed, true)
    if (action.endsWith('-error')) assert.equal(probe.prevented, true)
    assert.deepEqual(simulate(parentOrigin, action).last, { type: 'unavailable' })
  }
})

test('binding rejects modified source evidence before opening a browser context', async () => {
  let calls = 0
  const browser = { newContext: () => { calls++; throw Error('synthetic browser unavailable') }, isConnected: () => false }
  for (const key of ['bundleSha256', 'definitionSha256', 'framesSha256']) {
    const request = payload()
    request.binding[key] = '3'.repeat(64)
    await assert.rejects(validateVisualCode(browser, request), { status: 422, code: 'VISUAL_CODE_INVALID_BINDING' })
  }
  await assert.rejects(validateVisualCode(browser, { ...payload(), extra: true }), { status: 422 })
  assert.equal(calls, 0)
  await assert.rejects(validateVisualCode(browser, payload()), { status: 503 })
  assert.equal(calls, 1)
  assert.equal(visualCodeFailure({ status: 422, code: 'VISUAL_CODE_START_FAILED' }), undefined)
})

async function launchStudioBrowser(t) {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true, args: [
    '--disable-dev-shm-usage', '--disable-http2', '--enable-webgl', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader-webgl',
  ] })
  t.after(() => browser.close())
  return browser
}

test('sandboxed Chromium fulfills real playback and measures actual compared pixels', { timeout: 70_000 }, async (t) => {
  const browser = await launchStudioBrowser(t)
  const request = payload()
  const report = await validateVisualCode(browser, request)
  assert.deepEqual(report.binding, request.binding)
  assert.equal(report.passed, true)
  for (const key of ['motionPixels', 'parameterPixels', 'wideInkPixels', 'compactInkPixels']) {
    assert.ok(Number.isSafeInteger(report.checks[key]) && report.checks[key] > 0, key)
  }
  assert.equal(report.checks.pausedChangedPixels, 0)
  assert.equal(report.checks.seekChangedPixels, 0)
  assert.equal(report.checks.parameterResetChangedPixels, 0)
  // Each narrow layout has a shorter band than a scaled copy of the last size.
  assert.ok(report.checks.compact390InkPixels > 11_000 && report.checks.compact390InkPixels < 13_000)
  assert.ok(report.checks.compact320InkPixels > 6_500 && report.checks.compact320InkPixels < 7_200)
  assert.equal(report.checks.releasedWorkers, 1)
  assert.ok(Object.values(report.checks).every((value) => Number.isSafeInteger(value) && value >= 0))
  assert.equal(browser.contexts().length, 0)

  const incline = makeLesson()
  for (const forceId of ['ramp:friction', 'gravity']) {
    const objectId = `block:force:${forceId}`
    incline.objects.push({ ...incline.objects[2], id: objectId })
    incline.frameBindings.push({ objectId, bodyId: 'block', quantity: 'force', forceId })
    for (const variant of incline.engine.variants) for (const frame of variant.frames) {
      frame.bodies.block.forces[forceId] = forceId === 'gravity' ? [0, -3, 0] : [-1, 0.2, 0]
    }
  }
  const genericIncline = await validateVisualCode(browser, payload(fixtureWorker, incline))
  assert.equal(genericIncline.checks.inclineAnchorsExpected, 8)
  assert.equal(genericIncline.checks.inclineAnchorsMatched, 0)
  assert.equal(genericIncline.checks.inclineAnchorInkPixels, 0)
  assert.equal(browser.contexts().length, 0)
})

test('sandboxed Chromium cannot use painted pixels from an earlier playback canvas', { timeout: 36_000 }, async (t) => {
  const browser = await launchStudioBrowser(t)
  await assert.rejects(validateVisualCode(browser, payload(fixture({ skipWidth: 320, delayed: false }))), (error) => {
    assert.deepEqual(visualCodeFailure(error), { status: 503, code: 'VISUAL_CODE_PAINT_UNOBSERVED', stage: 'compact-320' })
    return true
  })
  assert.equal(browser.contexts().length, 0)
})

test('sandboxed Chromium requires a fresh parameter baseline after seeking', { timeout: 36_000 }, async (t) => {
  const browser = await launchStudioBrowser(t)
  await assert.rejects(validateVisualCode(browser, payload(fixture({ skipSequence: 4, delayed: false }))), (error) => {
    assert.deepEqual(visualCodeFailure(error), { status: 503, code: 'VISUAL_CODE_PAINT_UNOBSERVED', stage: 'parameter-before' })
    return true
  })
  assert.equal(browser.contexts().length, 0)
})

test('sandboxed Chromium distinguishes resumable failures from rejected source', { timeout: 130_000 }, async (t) => {
  const browser = await launchStudioBrowser(t)
  async function rejects(worker, status, code, stage, reason) {
    await assert.rejects(validateVisualCode(browser, payload(worker)), (error) => {
      assert.equal(error.status, status)
      assert.equal(error.code, code)
      assert.deepEqual(visualCodeFailure(error), { status, code, stage, ...(reason ? { reason } : {}) })
      return true
    })
    assert.equal(browser.contexts().length, 0)
  }
  await rejects(ackOnlyWorker, 503, 'VISUAL_CODE_PAINT_UNOBSERVED', 'first-paint')
  await rejects(flatColorWorker, 422, 'VISUAL_CODE_PAINT_REJECTED', 'first-paint')
  await rejects(stalledWorker, 503, 'VISUAL_CODE_WORKER_TIMEOUT', 'first-paint')
  await rejects('self.onmessage = () => {};', 503, 'VISUAL_CODE_WORKER_TIMEOUT', 'candidate-start')
  await rejects('throw Error("synthetic startup failure");', 422, 'VISUAL_CODE_START_FAILED', 'candidate-start', 'worker-error')
  await rejects(`self.onmessage=({data})=>{
    if(data.type==='init') self.postMessage({type:'ready'}); else throw Error('synthetic render failure');
  };`, 422, 'VISUAL_CODE_RENDER_FAILED', 'first-paint', 'worker-error')
  assert.equal(browser.contexts().length, 0)
})
