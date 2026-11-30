// node apps/web/tests/visualization-player.browser.mjs [--serve | --formula-only | --quality-only | --export-html <new-file>]
// VISUAL_PLAYER_SHOTS=/tmp/teacher-player saves the actual browser screenshots. No account, API, CDN, or production service.
// VISUAL_PLAYER_WORK=/abs/work.json checks work.json.sha256 and work.lesson.{json,sha256}, then replays GET /works/{id}.
// --unattested-work exercises a single JSON capture without attesting its origin; never use that mode for the cross-module gate.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium, expect as baseExpect } from '@playwright/test'
import { formatReading } from '../src/visualizations/visual-time.ts'

const expect = process.env.VISUAL_PLAYER_ASSERTION_TIMEOUT
  ? baseExpect.configure({ timeout: Number(process.env.VISUAL_PLAYER_ASSERTION_TIMEOUT) })
  : baseExpect

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..'), root = resolve(web, '../..')
const product = resolve(root, 'packages/product-ui/src/client'), api = resolve(root, 'services/api')
async function fixtures() {
  if (process.env.VISUAL_PLAYER_LESSONS) return JSON.parse(await readFile(process.env.VISUAL_PLAYER_LESSONS, 'utf8'))
  // Run only the fixture compiler on three declarative test inputs; installation or a running Python backend is not required.
  const python = process.env.VISUAL_PYTHON || (existsSync(resolve(api, '.venv/bin/python')) ? resolve(api, '.venv/bin/python') : 'python3')
  const result = spawnSync(python, ['-c', `import json, sys
from physicsos_api.generation.visual_contract_validation import parse_author
from physicsos_api.generation.visual_physics_validation import compile_lesson
print(json.dumps({k:compile_lesson(parse_author(v),'visual-fixture-'+k,1)[0] for k,v in json.load(sys.stdin).items()}))`],
  { input: await readFile(resolve(api, 'tests/fixtures/visual-lessons.json')), env: { ...process.env, PYTHONPATH: resolve(api,'src'), PYTHONDONTWRITEBYTECODE:'1' }, maxBuffer: 8000000, encoding: 'utf8' })
  if (result.status !== 0) throw Error(`${result.error || result.stderr}\nUse VISUAL_PLAYER_LESSONS for an existing compiled fixture map.`)
  return JSON.parse(result.stdout)
}
const exportAt = process.argv.indexOf('--export-html'), offline = exportAt !== -1
const capturePath = process.env.VISUAL_PLAYER_WORK
const attested=!!capturePath && !process.argv.includes('--unattested-work')
const formulaOnly=process.argv.includes('--formula-only')
const qualityOnly=process.argv.includes('--quality-only')
if((formulaOnly||qualityOnly) && (capturePath||offline||process.argv.includes('--serve')))throw Error('Focused player checks use synthetic lesson fixtures only.')
if (capturePath && (offline || process.argv.includes('--serve') || process.env.VISUAL_PLAYER_LESSONS)) throw Error('Private work replay is a single, temporary browser test; it cannot be served or exported.')
if (offline && (!process.argv[exportAt + 1]?.endsWith('.html') || process.env.VISUAL_PLAYER_LESSONS)) {
  throw Error('Offline export requires a new .html path and only accepts the three repository fixtures.')
}
const lessons = capturePath ? {} : await fixtures()
if (offline) {
  const brand = await readFile(resolve(web, 'public/physicsos/brand/physicsos-mark-32.png'))
  const { outputFiles } = await build({ absWorkingDir: web, bundle: true, minify: true, write: false,
    format: 'iife', platform: 'browser', target: 'es2022', jsx: 'automatic', outdir: 'out',
    alias: { '@product': product, '@physicsos/ui-kit': resolve(root, 'packages/ui-kit/src/index.ts') },
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl' },
    nodePaths: [resolve(web, 'node_modules')], logLevel: 'silent',
    stdin: { sourcefile: 'offline.tsx', resolveDir: web, loader: 'tsx', contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';
      import {VisualizationPlayer} from './src/visualizations/VisualizationPlayer.tsx';
      const lessons=JSON.parse(document.getElementById('fixtures').textContent);
      const root=createRoot(document.getElementById('player')),menu=document.getElementById('lesson');
      const show=()=>root.render(<VisualizationPlayer key={menu.value} lesson={lessons[menu.value]} versionId={menu.value}/>);
      menu.addEventListener('change',show);show();` } })
  const js = outputFiles.find(f => f.path.endsWith('.js')).text.replaceAll('/physicsos/brand/physicsos-mark-32.png', `data:image/png;base64,${brand.toString('base64')}`)
  const css = outputFiles.find(f => f.path.endsWith('.css')).text
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'"><title>PhysicsOS · 离线课堂演示</title><style>${css}</style><style>*{box-sizing:border-box}body{margin:0;display:grid;grid-template-rows:auto minmax(0,1fr);height:100dvh;font:14px system-ui}header.sample{display:flex;align-items:center;gap:16px;padding:8px 14px;background:#fff;border-bottom:1px solid #dce5e1}select{font:inherit;border:1px solid #ccdcd3;background:#fff;padding:5px}#player{min-height:0}</style><header class="sample"><strong>PhysicsOS</strong><label>课堂样例 <select id="lesson"><option value="incline">斜面受力</option><option value="helix">磁场螺旋</option><option value="composition">双物体组合</option></select></label></header><main id="player"></main><script type="application/json" id="fixtures">${JSON.stringify(lessons).replaceAll('<','\\u003c')}</script><script>${js.replace(/<\/script/gi,'<\\/script')}</script></html>`
  const path = resolve(process.argv[exportAt + 1]); await writeFile(path, html, {flag: 'wx', mode: 0o600})
  console.log(`Offline classroom fixtures: ${path}`); process.exit(0)
}
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const workPath=id=>`/physicsos/v1/visualizations/works/${encodeURIComponent(id)}`
const works=new Map()
async function checkSidecar(path, bytes) {
  assert.equal(digest(bytes),(await readFile(path,'utf8')).trim().split(/\s+/)[0],`SHA-256 mismatch: ${basename(path)}`)
}
let workBytes, work, definitionSha256
if (capturePath) {
  workBytes=await readFile(capturePath); work=JSON.parse(workBytes).work
  assert.ok(work?.versionId && work?.lesson,'Expected a GET /works/{versionId} JSON envelope')
  if (attested) {
    await checkSidecar(capturePath+'.sha256',workBytes)
    const stem=capturePath.replace(/\.json$/, '')+'.lesson', bytes=await readFile(stem+'.json'); await checkSidecar(stem+'.sha256',bytes)
    assert.deepEqual(JSON.parse(bytes),work.lesson); definitionSha256=digest(bytes)
  }
} else {
  work={versionId:'work-bound',jobId:'job-bound',revision:11,title:lessons.incline.title,lesson:lessons.incline,canShare:true,isOriginal:true,superseded:false,
    problemRef:{problemId:'problem-incline',revision:2,digest:'b'.repeat(64)},originalFacts:[
      {kind:'quantity',key:'mass',value:2,unit:'kg'},{kind:'quantity',key:'incline_angle',value:30,unit:'deg'},
      {kind:'quantity',key:'gravity',value:10,unit:'m/s^2'},{kind:'quantity',key:'friction_coefficient',value:.1,unit:'1'}]}
  workBytes=Buffer.from(JSON.stringify({work}))
  works.set(workPath('work-history'),JSON.stringify({work:{...work,versionId:'work-history',superseded:true,canShare:false}}))
  const {problemRef,originalFacts,...shared}=work
  works.set(workPath('work-shared'),JSON.stringify({work:{...shared,versionId:'work-shared',superseded:true,canShare:false}}))
}
works.set(workPath(work.versionId),workBytes)
const output = await build({ absWorkingDir:web, bundle:true, format:'esm', splitting:true, write:false, outdir:'out', target:'es2022',
  jsx:'automatic', platform:'browser', treeShaking:true, logLevel:'silent', loader:{'.woff2':'file','.woff':'file','.ttf':'file'},nodePaths:[resolve(web,'node_modules')],
  alias:{'@product':product},
  tsconfigRaw:{compilerOptions:{jsx:'react-jsx',useDefineForClassFields:true}}, define:{'process.env.NODE_ENV':'"production"'},
  stdin:{sourcefile:'teacher-player.tsx',loader:'tsx',resolveDir:web,contents:`
    import React from 'react';import {createRoot} from 'react-dom/client';import {VisualizationPlayer} from './src/visualizations/VisualizationPlayer.tsx';
    import {VisualizationWorkView} from './src/views/VisualizationWorkView.tsx';import {createPythonLearningApi} from './src/api/python-learning.ts';
    const params=new URLSearchParams(location.search),main=createRoot(document.getElementById('mount')),close=()=>main.render(<p>已关闭作品</p>);
    if(params.has('solo')||params.has('work'))document.getElementById('surround').hidden=true;
    if(params.has('work'))main.render(<VisualizationWorkView api={createPythonLearningApi()} versionId={params.get('work')} projection onClose={close}/>);
    else {const data=await (await fetch('/lessons')).json();window.lessons=data;
      window.show=(name)=>main.render(<VisualizationPlayer lesson={data[name]??{}} versionId={name} onClose={close}/>);
      window.loadProbe=()=>import('@product/experiments/visual-lesson-renderer.mjs');
      window.loadLayout=()=>Promise.all([import('three'),import('@product/experiments/visual-lesson-scene.mjs'),import('@product/experiments/visual-lesson-state.mjs')]);
      window.show(params.get('scene')||'incline');}`}})
const files = new Map(output.outputFiles.map(f=>['/'+basename(f.path),f.contents]))
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/stdin.css"><title>PhysicsOS · 教师作品播放器</title>
<style>*{box-sizing:border-box}body{margin:0;background:#fbfcfa}#desk{height:100dvh;display:flex}#surround{flex:0 0 min(27%,330px);display:flex;flex-direction:column;padding:18px;gap:14px;background:#f4f6f3;border-right:1px solid #dae3dc;font:14px system-ui}#surround a{color:#225738}#surround[hidden]{display:none}#mount{height:100%;min-width:0;flex:1;transform:translateZ(0)}@media(max-width:640px){#surround{display:none}}</style>
<div id="desk"><nav id="surround" aria-label="验收场景"><strong>物理作品</strong>${Object.keys(lessons).map(k=>`<a href="/?scene=${encodeURIComponent(k)}">${({incline:'斜面受力',helix:'磁场螺旋',composition:'多物体组合'})[k]??'作品'}</a>`).join('')}</nav><div id="mount"></div></div><script type="module" src="/stdin.js"></script></html>`
files.set('/physicsos/brand/physicsos-mark-32.png',await readFile(resolve(web,'public/physicsos/brand/physicsos-mark-32.png')))
files.set('/lessons',JSON.stringify(lessons)); files.set('/',html)
const server=createServer((req,res)=>{const path=new URL(req.url,'http://localhost').pathname
  if(works.has(path) && req.method==='GET'){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'private, no-store'});res.end(works.get(path));return}
  const body=files.get(path);if(body===undefined){res.writeHead(404);res.end();return}
  res.writeHead(200,{'Content-Type':path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':path.endsWith('.png')?'image/png':path.endsWith('.woff2')?'font/woff2':path.endsWith('.woff')?'font/woff':path.endsWith('.ttf')?'font/ttf':path==='/lessons'?'application/json':'text/html; charset=utf-8'});res.end(body)})
await new Promise((ok,fail)=>server.once('error',fail).listen(Number(process.env.VISUAL_PLAYER_PORT || 0),'127.0.0.1',ok))
const url=`http://127.0.0.1:${server.address().port}`
if(process.argv.includes('--serve')) console.log(`Teacher player preview: ${url}`)
else {
  let browser
  try {
    browser=await chromium.launch({chromiumSandbox:process.env.VISUAL_PLAYER_SANDBOX==='1',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})})
    const errors=[], shots=process.env.VISUAL_PLAYER_SHOTS
    if(shots) await mkdir(shots,{recursive:true})
    const shot=async(p,name)=>{
      if(!shots)return
      const session=await p.context().newCDPSession(p)
      try {
        const {data}=await session.send('Page.captureScreenshot',{format:'png',fromSurface:true})
        await writeFile(resolve(shots,`${name}.png`),Buffer.from(data,'base64'))
      } finally { await session.detach() }
    }
    async function page(size={width:1280,height:760}) {const p=await browser.newPage({viewport:size});p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});return p}
    async function chooseStep(player,index) {
      const picker=player.getByRole('combobox',{name:'选择教学步骤'})
      if(await picker.isVisible()) await picker.selectOption(String(index))
      else await player.getByRole('navigation',{name:'教学步骤',exact:true}).getByRole('button').nth(index).click()
    }
    async function checkFormula() {
      const lesson=lessons.incline, [param]=lesson.parameters, [binding]=lesson.frameBindings.filter(b=>b.quantity==='position')
      const reading=variant=>{
        const sample=variant.frames[0].bodies[binding.bodyId], mass=variant.bodyFacts[binding.bodyId].mass
        return `${formatReading(Math.hypot(...sample.netForce)/mass)} m/s²`
      }
      const base=lesson.engine.variants.find(v=>v.id==='default'), useFirst=param.values[0]!==param.default
      const next=lesson.engine.variants.find(v=>v.values[param.id]===(useFirst?param.values[0]:param.values.at(-1)))
      assert.notEqual(reading(base),reading(next))
      for(const viewport of [{width:1280,height:760},{width:360,height:680}]){
        const p=await page(viewport)
        // Exercise the same projection layout as a browser that denies native fullscreen.
        await p.addInitScript(()=>Object.defineProperty(Element.prototype,'requestFullscreen',{value:undefined,configurable:true}))
        await p.goto(url)
        const player=p.getByRole('region',{name:'物理作品播放器'}), caption=player.locator('.vl-caption')
        await expect(caption.locator('.katex-html .mfrac')).toBeVisible()
        await expect(caption.locator('.katex-mathml mfrac')).toHaveCount(1)
        await expect(caption.locator('.vl-reading')).toHaveText(reading(base))
        await player.getByRole('slider',{name:param.label,exact:true}).press(useFirst?'Home':'End')
        await expect(caption.locator('.vl-reading')).toHaveText(reading(next))
        await player.getByRole('button',{name:'全屏演示',exact:true}).click()
        const projected=player.getByRole('region',{name:'当前教学步骤'})
        await expect(projected.locator('.katex-html .mfrac')).toBeVisible()
        await expect(projected.locator('.vl-reading')).toHaveText(reading(next))
        assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
        await p.close()
      }
      assert.deepEqual(errors,[])
      console.log('PASS formula: caption and projection fractions, live frame readings, desktop and phone')
    }
    async function checkQuality() {
      const cases=[{width:1280,height:760},{width:390,height:740},{width:320,height:568}]
      const lesson=lessons.incline, [param]=lesson.parameters, stepIndex=lesson.steps.length-1
      const results=[]
      for(const viewport of cases){
        const p=await page(viewport)
        await p.addInitScript(()=>Object.defineProperty(Element.prototype,'requestFullscreen',{value:undefined,configurable:true}))
        await p.goto(`${url}/?solo=1`)
        const player=p.getByRole('region',{name:'物理作品播放器'}), canvas=player.locator('canvas')
        const time=player.getByRole('slider',{name:'演示时间'}), speed=player.getByLabel('播放速度')
        const caption=player.getByRole('region',{name:'当前教学步骤'})
        const angle=player.getByRole('slider',{name:param.label,exact:true})
        const reset=player.getByRole('button',{name:'恢复默认',exact:true})
        await expect(player).toHaveAttribute('data-mode','webgl')
        await expect(speed).toHaveValue('teaching')
        await expect(time).toHaveValue('0')
        const size=await canvas.evaluate(el=>[el.clientWidth,el.clientHeight])
        assert(size[0]>=viewport.width-20 && size[1]>=196,JSON.stringify({viewport,size}))
        const geometry=await p.evaluate(async ([w,h])=>{
          const [T,{measureLesson,lessonFrustum,buildObjects},{prepareVisualLesson,evaluateVisualFrame}]=await window.loadLayout()
          const model=prepareVisualLesson(window.lessons.incline), metric=measureLesson(model), screen=lessonFrustum(metric,w,h)
          const camera=new T.OrthographicCamera(screen.left,screen.right,screen.top,screen.bottom,metric.span*.001,metric.span*32)
          camera.position.copy(metric.viewCenter).addScaledVector(metric.eye,metric.span*5)
          camera.lookAt(metric.viewCenter);camera.updateMatrixWorld(true)
          const world=new T.Scene(), overlaps=(a,b)=>a.x<b.x+b.w && b.x<a.x+a.w && a.y<b.y+b.h && b.y<a.y+a.h
          const hits=({a,b,pad},r)=>{
            const x=r.x-pad-1,y=r.y-pad-1,right=r.x+r.w+pad+1,bottom=r.y+r.h+pad+1
            const inside=p=>p.x>=x&&p.x<=right&&p.y>=y&&p.y<=bottom
            if(inside(a)||inside(b))return true
            const points=[{x,y},{x:right,y},{x:right,y:bottom},{x,y:bottom}]
            const cross=(p,q,r)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x)
            return points.some((p,i)=>{
              const q=points[(i+1)%points.length]
              return cross(a,b,p)*cross(a,b,q)<0 && cross(p,q,a)*cross(p,q,b)<0
            })
          }
          let frames=0, labels=0
          for(const variant of model.byVariant.values()){
            const start=evaluateVisualFrame(model,0,variant.id), layer=buildObjects(world,model,start,metric)
            try {
              for(const {t} of variant.frames){
                const frame=evaluateVisualFrame(model,t,variant.id)
                layer.update(frame)
                const placed=layer.arrangeLabels(camera,w,h)
                for(const [i,rect] of placed.labels.entries()){
                  if(rect.x<4||rect.y<4||rect.x+rect.w>w-4||rect.y+rect.h>h-4)throw Error('Label clipped')
                  if(placed.labels.slice(i+1).some(other=>overlaps(rect,other)))throw Error('Overlapping labels')
                  if(placed.glyphs.some(mark=>hits(mark.shaft,rect)||hits(mark.head,rect)))throw Error('Label occludes a glyph')
                }
                const idSet=new Set(placed.labels.map(label=>label.id))
                for(const object of frame.objects.filter(o=>o.kind==='arrow')){
                  if((Math.hypot(...object.vector)>0)!==idSet.has(object.id))throw Error('Unexpected vector label visibility')
                }
                for(const mark of placed.glyphs){
                  const r=mark.rect
                  if(r.x<0||r.y<0||r.x+r.w>w||r.y+r.h>h)throw Error('Vector clipped')
                }
                frames++;labels+=placed.labels.length
              }
            } finally { layer.dispose() }
          }
          const [x,y]=metric.projected
          const occupancy=[(x[1]-x[0])/(screen.right-screen.left),(y[1]-y[0])/(screen.top-screen.bottom)]
          const {createLessonRenderer}=await window.loadProbe(), host=document.createElement('div')
          host.style.cssText='position:fixed;left:-10000px;width:'+w+'px;height:'+h+'px'
          document.body.append(host)
          const renderer=createLessonRenderer(host,window.lessons.incline)
          try {
            const moved=renderer.orbit(.20,.12), switched=renderer.setMode('2d')
            if(JSON.stringify(moved.camera)!==JSON.stringify(switched.camera))throw Error('Camera lost in 2D')
            renderer.resize(w,h)
            if(JSON.stringify(moved.camera)!==JSON.stringify(renderer.snapshot().camera))throw Error('Camera lost on resize')
          } finally { renderer.dispose();host.remove() }
          return {frames,labels,occupancy}
        },size)
        assert(geometry.frames>100 && geometry.labels>geometry.frames && Math.max(...geometry.occupancy)>=.75,JSON.stringify(geometry))
        await chooseStep(player,stepIndex)
        await expect(time).toHaveValue(String(lesson.steps[stepIndex].at))
        await expect(caption.getByRole('heading')).toHaveText(lesson.steps[stepIndex].title)
        if(lesson.steps[stepIndex].text) await expect(caption.locator('p')).toHaveText(lesson.steps[stepIndex].text)
        assert.deepEqual(await canvas.evaluate(el=>[el.clientWidth,el.clientHeight]),size)
        const onScreen=await player.getByRole('button',{name:'播放',exact:true}).boundingBox()
        const scrub=await time.boundingBox()
        if(viewport.width<=390) assert(onScreen.width>=44 && onScreen.height>=44 && scrub.width>=180 && scrub.height>=44)
        const binding=lesson.frameBindings.find(b=>b.quantity==='position')
        const readings=[]
        const clockAt=String(lesson.steps[stepIndex].at)
        await angle.press('Home')
        for(const [i,setting] of param.values.entries()){
          if(i>0) await angle.press('ArrowRight')
          const variant=lesson.engine.variants.find(v=>v.values[param.id]===setting)
          const sampled=variant.frames.findLast(f=>f.t<=Number(clockAt))
          const reading=`${formatReading(Math.hypot(...sampled.bodies[binding.bodyId].netForce)/variant.bodyFacts[binding.bodyId].mass)} m/s²`
          await expect(caption.locator('.vl-reading')).toHaveText(reading)
          await expect(time).toHaveValue(clockAt)
          readings.push(reading)
        }
        await angle.press('Home')
        await player.evaluate(el=>{el.scrollTop=0})
        await shot(p,`incline-${viewport.width}`)
        const full=player.getByRole('button',{name:'全屏演示',exact:true})
        await full.click();await expect(p.locator('#desk')).toHaveAttribute('inert','')
        await expect(caption.locator('.katex-html .mfrac')).toBeVisible()
        await expect(time).toHaveValue(clockAt)
        await expect(caption.locator('.vl-reading')).toHaveText(readings[0])
        await p.keyboard.press('Escape');await expect(full).toBeFocused()
        await expect(p.locator('#desk')).not.toHaveAttribute('inert','')
        await expect(time).toHaveValue(clockAt)
        await speed.selectOption('1')
        await reset.click();await expect(speed).toHaveValue('teaching');await expect(time).toHaveValue('0')
        const original=readings[param.values.indexOf(param.default)]
        await expect(caption.locator('.vl-reading')).toHaveText(original)
        await player.getByRole('button',{name:'播放',exact:true}).click()
        await expect.poll(async()=>Number(await time.inputValue())).toBeGreaterThan(0)
        await reset.click()
        await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
        await expect(time).toHaveValue('0');await expect(player).toHaveAttribute('data-playing','false')
        assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
        results.push({viewport,canvas:size,readings,stageStable:true,geometry})
        await p.close()
      }
      assert.deepEqual(errors,[])
      console.log(JSON.stringify({passed:true,results},null,2))
    }
    async function readWork(size, label, data, bytes) {
      const p=await page(size), calls=[], path=workPath(data.versionId), apiUrl=url+path
      p.on('request', req=>{const u=new URL(req.url());if(u.pathname.startsWith('/physicsos/v1/'))calls.push([req.method(),u.pathname])})
      const load=async (go)=>{const [res]=await Promise.all([p.waitForResponse(r=>r.url()===apiUrl),go()]);assert.equal(res.status(),200);assert.equal(digest(await res.body()),digest(bytes))}
      await load(()=>p.goto(`${url}/?work=${encodeURIComponent(data.versionId)}`))
      const player=p.getByRole('region',{name:'物理作品播放器'}), canvas=player.locator('canvas'), time=player.getByRole('slider',{name:'演示时间'})
      const facts=player.getByLabel('本版原题条件'), reset=player.getByRole('button',{name:data.problemRef&&data.isOriginal?'恢复原题':'恢复默认',exact:true})
      const inspect=player.getByRole('button',{name:'参数与读数',exact:true}), closeInspector=player.getByRole('button',{name:'关闭参数与读数'}), inspector=player.getByLabel('物理参数与读数')
      const lesson=data.lesson, base=lesson.engine.variants.find(v=>v.id==='default'), param=lesson.parameters.find(v=>v.values.length>1)
      const authority=async()=>{
        if(data.problemRef){await expect(player.getByText(`第 ${data.problemRef.revision} 版`,{exact:true})).toBeVisible();await expect(facts.locator('dt')).toHaveCount(data.originalFacts.length)
          const labels={mass:'质量',gravity:'重力加速度',incline_angle:'斜面倾角',initial_velocity:'初速度',surface_geometry:'接触面',frictionless_surface:'无摩擦'}
          for(const [i,fact] of data.originalFacts.entries()){
            if(Object.hasOwn(labels,fact.key))await expect(facts.locator('dt').nth(i)).toHaveText(labels[fact.key])
            const unit=({deg:'°',Ohm:' Ω','1':'','':''})[fact.unit]??` ${fact.unit.replace('^2','²')}`
            if(fact.kind==='quantity')await expect(facts.locator('dd').nth(i)).toHaveText(`${fact.value}${unit}`)
            else if(typeof fact.value==='boolean')await expect(facts.locator('dd').nth(i)).toHaveText(fact.value?'是':'否')
          }
        }
        else {await expect(player.getByRole('region',{name:'原题条件'})).toHaveCount(0);await expect(facts).toHaveCount(0)}
        await expect(player.getByText('原题已更正，该版待重算',{exact:true})).toHaveCount(data.problemRef && data.superseded?1:0)
        await expect(player.getByText('按原题演示',{exact:true})).toHaveCount(data.problemRef && data.isOriginal && !data.superseded?1:0)
      }
      const snapshot=async()=>({formula:await player.locator('.vl-caption b').textContent(),metric:await inspector.getByLabel('显示读数').inputValue(),
        table:await inspector.getByRole('table').innerText(),values:await inspector.getByRole('slider').evaluateAll(es=>es.map(e=>e.getAttribute('aria-valuetext')))})
      // This oracle reads the captured server samples, not a second renderer or a recompiled fixture.
      const acceleration=async(variant,t)=>{
        const binding=lesson.frameBindings.find(b=>b.quantity==='position' && variant.bodyFacts?.[b.bodyId]?.mass>0)
        if(!binding)return null
        const {id,label}=lesson.objects.find(o=>o.id===binding.objectId), sample=variant.frames.findLast(f=>f.t<=t)
        const expected=formatReading(Math.hypot(...sample.bodies[binding.bodyId].netForce)/variant.bodyFacts[binding.bodyId].mass)+' m/s²'
        await expect(inspector.getByRole('row').filter({has:p.getByRole('rowheader',{name:`${label} · 加速度`,exact:true})}).getByRole('cell')).toHaveText(expected)
        if((await inspector.getByLabel('显示读数').inputValue())===`${id}.acceleration`){
          await expect(player.locator('.vl-caption .katex-html .mfrac')).toBeVisible()
          await expect(player.locator('.vl-caption .vl-reading')).toHaveText(expected)
        }
        return expected
      }
      await expect(player).toHaveAttribute('data-mode','webgl'); await expect(player).toHaveAttribute('data-version-id',data.versionId)
      await expect(canvas).toBeVisible();await expect(time).toHaveValue('0');await authority()
      // Element screenshots also capture the stage toolbar. Compare like-for-like, with no hovered camera button.
      const stageImage=async()=>{await p.mouse.move(0,0);return canvas.screenshot()}
      const frozen=await facts.allTextContents(), firstPixels=await stageImage()
      const ink=await p.evaluate(async png=>{
        const img=await createImageBitmap(new Blob([Uint8Array.from(atob(png),c=>c.charCodeAt(0))],{type:'image/png'}))
        const ctx=new OffscreenCanvas(200,120).getContext('2d');ctx.drawImage(img,0,0,200,120);img.close()
        const px=ctx.getImageData(20,18,160,78).data;let n=0
        for(let i=0;i<px.length;i+=4){const min=Math.min(px[i],px[i+1],px[i+2]);if(min<176&&Math.max(px[i],px[i+1],px[i+2])-min>16)n++}return n
      },firstPixels.toString('base64'));assert.ok(ink>5,`场景主体没有可见像素：${ink}`)
      await inspect.click();const original=await snapshot(), originalAcceleration=await acceleration(base,0);await closeInspector.click()
      if(lesson.steps.length>1)await chooseStep(player,1)
      else {const bar=await time.boundingBox();await p.mouse.click(bar.x+bar.width/2,bar.y+bar.height/2)}
      const t=await time.inputValue();assert.ok(Number(t)>0);await expect(player).toHaveAttribute('data-variant','default')
      await player.getByLabel('播放速度').selectOption('2');await inspect.click()
      let edited=base,exploredAcceleration=null
      if(param){const slider=inspector.getByRole('slider').nth(lesson.parameters.indexOf(param)), first=param.values[0]!==param.default, alt=first?param.values[0]:param.values.at(-1)
        edited=lesson.engine.variants.find(v=>lesson.parameters.every(other=>v.values[other.id]===(other===param?alt:other.default)))
        await slider.press(first?'Home':'End');await expect(player).toHaveAttribute('data-variant',edited.id);await expect(time).toHaveValue(t)
        await expect(player.getByText(/正在探索/)).toBeVisible();assert.deepEqual(await facts.allTextContents(),frozen)
        exploredAcceleration=await acceleration(edited,Number(t));await closeInspector.click();await shot(p,`${label}-exploring`);await inspect.click()
      }
      const metric=inspector.getByLabel('显示读数');if(await metric.locator('option').count()>1)await metric.selectOption({index:1})
      await reset.click();await expect(time).toHaveValue('0');await expect(player).toHaveAttribute('data-variant','default');await expect(player).toHaveAttribute('data-playing','false')
      await expect(player.getByLabel('播放速度')).toHaveValue('teaching');assert.deepEqual(await snapshot(),original)
      const restoredAcceleration=await acceleration(base,0);assert.deepEqual(await facts.allTextContents(),frozen);await authority();await closeInspector.click()
      const restoredPixels=await stageImage()
      if(shots && digest(restoredPixels)!==digest(firstPixels)){
        await writeFile(resolve(shots,`${label}-initial-stage.png`),firstPixels);await writeFile(resolve(shots,`${label}-restored-stage.png`),restoredPixels)
      }
      assert.equal(digest(restoredPixels),digest(firstPixels),'恢复后应重现默认画面');await shot(p,`${label}-reset`)
      await player.getByRole('button',{name:'播放',exact:true}).click();await expect.poll(async()=>Number(await time.inputValue())).toBeGreaterThan(0)
      await reset.click();await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
      await expect(time).toHaveValue('0');await expect(player).toHaveAttribute('data-playing','false')
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(calls,[['GET',path]])
      await load(()=>p.reload());await expect(time).toHaveValue('0');await expect(player).toHaveAttribute('data-variant','default');await authority()
      assert.deepEqual(calls,[['GET',path],['GET',path]]);await p.close()
      return {mode:'webgl',ink,originalAcceleration,explorationTime:Number(t),exploredAcceleration,restoredAcceleration,finalTime:0,workGets:calls.length}
    }
    if(formulaOnly) await checkFormula()
    else if(qualityOnly) await checkQuality()
    else {
    const desktop={width:1280,height:760}, phone={width:360,height:680}
    const workChecks={desktop:await readWork(desktop,'desktop-work',work,workBytes),phone:await readWork(phone,'mobile-work',work,workBytes)}
    if(capturePath){assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,attested,versionId:work.versionId,revision:work.problemRef?.revision,
      responseSha256:digest(workBytes),definitionSha256,workChecks,shots:shots||null},null,2))}
    else {
    for(const id of ['work-history','work-shared']){const bytes=works.get(workPath(id));await readWork(phone,id,JSON.parse(bytes).work,bytes)}
    const p=await page();await p.goto(url);const player=p.getByRole('region',{name:'物理作品播放器'}), canvas=player.locator('canvas')
    await expect(player).toHaveAttribute('data-mode','webgl');await expect(canvas).toBeVisible()
    const measurements=await p.evaluate(async()=>{
      const {createLessonRenderer}=await window.loadProbe(), results={}
      for(const [name, lesson] of Object.entries(window.lessons)) {
        const host=document.createElement('div');host.style.cssText='position:fixed;width:760px;height:480px;top:0;left:0';document.body.append(host)
        const r=createLessonRenderer(host,lesson), gl=r.canvas.getContext('webgl2'), width=gl.drawingBufferWidth,height=gl.drawingBufferHeight
        if(!gl||r.snapshot().mode!=='webgl')throw Error('Expected an actual WebGL2 drawing surface')
        const pixels=()=>{const bytes=new Uint8Array(width*height*4);gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,bytes);return bytes}
        const delta=(a,b)=>{let n=0;for(let i=0;i<a.length;i+=4)if(Math.max(...[0,1,2].map(k=>Math.abs(a[i+k]-b[i+k])))>=12)n++;return n}
        const base=lesson.engine.variants[0], frame=base.frames[Math.floor((base.frames.length-1)/4)], [param]=lesson.parameters
        r.seek(0); const start=pixels(),st=r.seek(frame.t), mid=pixels(), beforeCamera=st.camera
        for (const bind of lesson.frameBindings) {const o=st.objects.find(x=>x.id===bind.objectId),b=frame.bodies[bind.bodyId];if(JSON.stringify(o.position)!==JSON.stringify(b.position))throw Error('world position mismatch')}
        const changed=r.setParameter(param.id,param.values.find(x=>x!==param.default)), alt=pixels();r.orbit(.45,.12);const turned=pixels()
        if(changed.time!==frame.t||changed.variantId==='default'||JSON.stringify(changed.camera)!==JSON.stringify(beforeCamera))throw Error('edit lost cursor or camera')
        let ink=0;for(let i=0;i<mid.length;i+=4){const a=mid[i],b=mid[i+1],c=mid[i+2];if(Math.min(a,b,c)<176&&Math.max(a,b,c)-Math.min(a,b,c)>16)ink++}
        r.reset();r.seek(frame.t);const repeat=pixels();const s=r.snapshot()
        results[name]={ink,motion:delta(start,mid),parameter:delta(mid,alt),orbit:delta(alt,turned),replay:delta(mid,repeat),sample:s.sampleTime,
          position:s.objects.find(o=>o.quantity==='position').position,acceleration:s.readouts.find(q=>q.id.endsWith('.acceleration')).value}
        r.dispose();r.dispose();if(host.querySelector('canvas'))throw Error('canvas leaked');host.remove()
      }return results
    })
    for(const [name,m] of Object.entries(measurements)){assert.ok(m.ink>100&&m.motion>30&&m.parameter>30&&m.orbit>100,`${name}: ${JSON.stringify(m)}`);assert.equal(m.replay,0)}
    assert.ok(Math.abs(measurements.incline.acceleration - (5 - Math.sqrt(3)/2))<1e-8)
    assert.ok(Math.abs(measurements.helix.position[0]-1)<1e-8 && Math.abs(measurements.helix.position[1]+1)<1e-8 && Math.abs(measurements.helix.position[2]-Math.PI/4)<1e-8)
    const scrub=p.getByRole('slider',{name:'演示时间'}),angle=p.getByRole('slider',{name:'倾角'})
    await p.getByRole('button',{name:'02 改变斜角'}).click();await expect(scrub).toHaveValue('1');const before=await canvas.screenshot()
    await angle.focus();await angle.press('ArrowRight');await expect(angle).toHaveAttribute('aria-valuetext','40°');await expect(scrub).toHaveValue('1');assert.notDeepEqual(before,await canvas.screenshot())
    await p.getByRole('button',{name:'参数与读数',exact:true}).click();await expect(p.getByRole('table')).toContainText('加速度')
    await p.getByRole('button',{name:'二维投影',exact:true}).click();await expect(player).toHaveAttribute('data-mode','2d');await expect(scrub).toHaveValue('1');await expect(p.getByRole('status')).toContainText('手动选择')
    await p.getByRole('button',{name:'三维场景',exact:true}).click();await expect(player).toHaveAttribute('data-mode','webgl');await expect(scrub).toHaveValue('1');await p.getByRole('button',{name:'关闭参数与读数'}).click()
    await p.getByLabel('播放速度').selectOption('0.25');await p.getByRole('button',{name:'播放',exact:true}).click()
    await expect.poll(async()=>Number(await scrub.inputValue()),{intervals:[20,40,80]}).toBeGreaterThan(1.02);await p.getByRole('button',{name:'暂停',exact:true}).click()
    const when=await scrub.inputValue();await p.getByRole('button',{name:'全屏演示',exact:true}).click();await expect(p.locator('#desk')).toHaveAttribute('inert','');await expect(scrub).toHaveValue(when)
    await expect(player.locator('.vl-caption .katex-html .mfrac')).toBeVisible();await shot(p,'incline-projection')
    await p.getByRole('button',{name:'退出全屏演示'}).click();await expect(p.locator('#desk')).not.toHaveAttribute('inert','');await expect(scrub).toHaveValue(when)
    const bounds=await scrub.boundingBox();await p.mouse.click(bounds.x+bounds.width*.45,bounds.y+bounds.height*.5);assert.ok(Number(await scrub.inputValue())>.6&&Number(await scrub.inputValue())<1.2)
    await p.getByRole('button',{name:'恢复默认'}).click();await expect(scrub).toHaveValue('0');await expect(angle).toHaveAttribute('aria-valuetext','30°');await shot(p,'incline-embedded')
    for(const name of ['helix','composition']){await p.evaluate(k=>window.show(k),name);await expect(player).toHaveAttribute('data-version-id',name);await p.getByRole('navigation',{name:'教学步骤'}).getByRole('button').nth(1).click();await shot(p,name)}
    await canvas.evaluate(c=>c.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());await expect(p.getByRole('status')).toContainText('WebGL 上下文已中断');await expect(player).toHaveAttribute('data-mode','2d');await expect(scrub).toHaveValue('1');await expect(canvas).toHaveCount(1)
    await p.evaluate(()=>window.show('invalid'));await expect(p.getByRole('alert')).toContainText('作品无法播放');await expect(canvas).toHaveCount(0);await p.close()

    const phone3d=await page({width:390,height:740});await phone3d.goto(`${url}/?solo=1`);await expect(phone3d.locator('.vl-player')).toHaveAttribute('data-mode','webgl');await chooseStep(phone3d.locator('.vl-player'),1);await shot(phone3d,'mobile-webgl');await phone3d.close()
    const mobile=await page({width:390,height:740});await mobile.addInitScript(()=>{
      const original=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,...args){return type==='webgl2'?null:original.call(this,type,...args)}
      Object.defineProperty(Element.prototype,'requestFullscreen',{value:undefined,configurable:true})
    });await mobile.goto(url);await expect(mobile.getByRole('status')).toContainText('二维投影');await mobile.getByRole('button',{name:'全屏演示',exact:true}).click();await expect(mobile.locator('#desk')).toHaveAttribute('inert','')
    const mc=mobile.locator('.vl-canvas canvas'), flat=await mc.screenshot();await mobile.getByRole('button',{name:'向右旋转视角'}).click();assert.notDeepEqual(flat,await mc.screenshot());await shot(mobile,'mobile-2d')
    assert.equal(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await mobile.keyboard.press('Escape');await expect(mobile.locator('#desk')).not.toHaveAttribute('inert','')
    await mobile.getByRole('button',{name:'关闭作品'}).click();await expect(mobile.getByText('已关闭作品')).toBeVisible();await expect(mobile.locator('canvas')).toHaveCount(0)
    assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,workChecks,measurements,shots:shots||null},null,2))
    }
    }
  } finally { await browser?.close();await new Promise(done=>server.close(done)) }
}
