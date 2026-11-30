import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { decks, stages } from './decks.mjs'

const here = fileURLToPath(new URL('.',import.meta.url))
const release = resolve(here,'release'), screens = resolve(here,'screens')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const manifest = JSON.parse(await readFile(resolve(release,'lesson-manifest.json'),'utf8'))
await mkdir(screens,{recursive:true})
const browser = await chromium.launch({headless:true})
const violations = [], rendered = [], captures = []
const selectedDeck = process.env.PHYSICSOS_QA_DECK
const desktop = {width:1360,height:900}
const phone = {width:390,height:844}
const assetHash = id => manifest.assets.find(asset=>asset.id===id).sha256
const pathFor = (name,hash='') => pathToFileURL(resolve(release,`${name}.html`)).href + hash
const assetsIn = async (page, selector) => {
  const images = await page.locator(selector).evaluateAll(nodes=>nodes.map(n=>({good:n.complete&&n.naturalWidth>0,src:n.getAttribute('src')})))
  assert.ok(images.length,`${page.url()}: missing ${selector}`)
  return images.map(image=>{assert.ok(image.good&&image.src.startsWith('data:image/png;base64,'),`${page.url()}: broken ${selector}`);return digest(Buffer.from(image.src.split(',')[1],'base64'))})
}
async function open(name,{viewport=desktop,reducedMotion='reduce',js=true,webgl=true,hasTouch=false,hash=''}={}) {
  const page = await browser.newPage({viewport,deviceScaleFactor:1,reducedMotion,javaScriptEnabled:js,hasTouch})
  if(js)await page.addInitScript(webglAllowed=>{
    const original=HTMLCanvasElement.prototype.getContext
    window.webglContexts=0
    HTMLCanvasElement.prototype.getContext=function(type,...args){
      if(type==='webgl2'&&!webglAllowed)return null
      const result=original.call(this,type,...args)
      if(type==='webgl2'&&result instanceof WebGL2RenderingContext)window.webglContexts++
      return result
    }
  },webgl)
  page.on('request',request=>{ if(/^https?:|^wss?:/.test(request.url()))violations.push(`${name}: external request ${request.url()}`) })
  page.on('pageerror',error=>violations.push(`${name}: ${error.message}`))
  page.on('console',message=>{if(message.type()==='error')violations.push(`${name}: ${message.text().slice(0,220)}`)})
  await page.goto(pathFor(name,hash));await page.evaluate(()=>document.fonts.ready)
  return page
}
const active = page => page.locator('.slide.active')
const host = page => page.locator('[data-lab-scene]')
const canvas = page => page.locator('[data-lab-scene] canvas')
const action = (page,key) => page.locator(`[data-action=${key}]`)
const frame = async page => Number(await host(page).getAttribute('data-frames'))
const afterPaint = (page,from) => expect.poll(()=>frame(page)).toBeGreaterThan(from)
async function changeAndDraw(page,change){const old=await frame(page);await change();await afterPaint(page,old)}
async function go(page,id,stage){
  await page.evaluate(hash=>{location.hash=hash},`${id}-${stage}`)
  await expect(active(page)).toHaveAttribute('data-stage',stage)
}
async function shot(page,name,locator=page.locator('.stage-frame')) {
  const path=resolve(screens,`${name}.png`)
  const bytes=await locator.screenshot({path,animations:'disabled'})
  captures.push({file:`screens/${name}.png`,sha256:digest(bytes)})
  return bytes
}
async function layout(page, label) {
  const problems = await page.evaluate(()=>{
    const slide=document.querySelector('.slide.active'), screen=document.documentElement
    const bad=[]
    if(screen.scrollWidth>innerWidth+1)bad.push(`horizontal page overflow ${screen.scrollWidth}/${innerWidth}`)
    if(!slide)return bad
    const s=slide.getBoundingClientRect(),content=slide.querySelector('.slide-content').getBoundingClientRect(),footer=slide.querySelector('.slide-meta').getBoundingClientRect()
    if(content.bottom>footer.top+3)bad.push(`content intersects slide footer by ${Math.round(content.bottom-footer.top)} px`)
    const items=slide.querySelectorAll('h1,h2,h3,h4,.question-text,.slide-lead,.lab-status,.scene-legend,.readout-value,.formula,.answer-text,.transfer-answer,.checklist,.limit-note,.reference-card,.prompt-hint,figcaption,.option,.guide-lead,select,button,.lab-viewport')
    for(const item of items){
      if(!item.getClientRects().length||getComputedStyle(item).visibility==='hidden')continue
      const r=item.getBoundingClientRect()
      if(r.left<s.left-2||r.right>s.right+2||r.bottom>footer.top+5)bad.push(`${item.tagName}.${item.className}: out of slide (${Math.round(r.bottom)} / ${Math.round(footer.top)})`)
      if(item.clientWidth>0&&item.scrollWidth-item.clientWidth>3)bad.push(`${item.tagName}.${item.className}: text overflows ${item.scrollWidth}/${item.clientWidth}`)
    }
    return bad
  })
  assert.deepEqual(problems,[],label)
}
async function pixels(page,one,two=one) {
  const results=await page.evaluate(async encoded=>{
    async function decode(str){
      const bytes=Uint8Array.from(atob(str),c=>c.charCodeAt(0))
      const image=await createImageBitmap(new Blob([bytes],{type:'image/png'}))
      const c=document.createElement('canvas');c.width=100;c.height=60
      const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0,100,60);image.close()
      return ctx.getImageData(0,0,100,60).data
    }
    const [a,b]=await Promise.all(encoded.map(decode));const diff=(arr,i,base,j)=>[0,1,2].reduce((n,k)=>n+Math.abs(arr[i+k]-base[j+k]),0)
    let different=0;const regions=new Set();const foreground=[0,0]
    for(let i=0;i<a.length;i+=4){
      if(diff(a,i,b,i)>24)different++
      for(const [j,arr] of [a,b].entries())if(diff(arr,i,arr,0)>32){foreground[j]++;if(j===0)regions.add(Math.floor(i/4%100/20)+5*Math.floor(i/400/12))}
    }
    return {foreground:foreground.map(n=>n/6000),changed:different/6000,regions:regions.size}
  },[one.toString('base64'),two.toString('base64')])
  for(const portion of results.foreground)assert.ok(portion>.07&&portion<.91,`Expected nonblank and framed WebGL output, got ${JSON.stringify(results)}`)
  assert.ok(results.regions>=6,`Apparatus filled too few areas: ${JSON.stringify(results)}`)
  return results
}
async function real3d(page,id) {
  await expect(host(page)).toHaveAttribute('data-lab-scene',id)
  await expect(host(page)).toHaveAttribute('data-webgl','ready')
  assert.equal(await page.evaluate(()=>window.webglContexts),1,`${id}: one actual WebGL2 context`)
  assert.equal(await canvas(page).count(),1)
  const calls=Number(await host(page).getAttribute('data-render-calls'))
  assert.ok(calls>20,`${id}: expected actual draw calls, got ${calls}`)
  return calls
}
async function setRange(page,id,value){await page.locator(`#${id}`).fill(String(value))}
async function mouseDrag(page,locator,dx,dy) {
  await locator.scrollIntoViewIfNeeded()
  const box=await locator.boundingBox();assert.ok(box,'Drag handle not visible')
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down()
  await page.mouse.move(box.x+box.width/2+dx,box.y+box.height/2+dy,{steps:10});await page.mouse.up()
}
async function touchDrag(page,locator,dx,dy) {
  await locator.scrollIntoViewIfNeeded()
  const {x,y,width,height}=await locator.boundingBox()
  const at={x:Math.round(x+width/2),y:Math.round(y+height/2)}
  const cdp=await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[at]})
  for(let i=1;i<=6;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:at.x+dx*i/6,y:at.y+dy*i/6}]})
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach()
}
async function exerciseModel(page,id) {
  if(id==='crystal-melting'){
    await expect(page.locator('#thermal-energy')).toHaveText('20.9 kJ')
    const y=await active(page).locator('[data-chart-cursor]').getAttribute('cy')
    await page.locator('[data-thermal-sample="84"]').click()
    await expect(page.locator('#thermal-fraction')).toHaveText('0 %')
    await expect(page.locator('#thermal-temp')).toHaveText('0.0 °C')
    const before=await canvas(page).screenshot()
    const x=await active(page).locator('[data-chart-cursor]').getAttribute('cx')
    await changeAndDraw(page,()=>page.locator('[data-thermal-sample="752"]').click())
    await expect(page.locator('#thermal-fraction')).toHaveText('100 %')
    await expect(page.locator('#thermal-energy')).toHaveText('37.6 kJ')
    await expect(active(page).locator('[data-chart-cursor]')).toHaveAttribute('cy',y)
    assert.notEqual(await active(page).locator('[data-chart-cursor]').getAttribute('cx'),x)
    assert.ok((await pixels(page,before,await canvas(page).screenshot())).changed>.012,'Ice and water pixels must change across the plateau')
    const sample=active(page).locator('[data-model-sample="418"]')
    await sample.focus();await expect(page.locator('[data-tooltip-box]')).toContainText('50%');await page.keyboard.press('Enter')
    await expect(page.locator('#thermal-fraction')).toHaveText('50 %')
    await page.locator('#thermal-time').focus();await page.keyboard.press('ArrowRight');await expect(active(page)).toHaveAttribute('data-stage','lab')
    await expect(page.locator('#thermal-time')).toHaveValue('419')
  } else if(id==='convex-lens'){
    await page.locator('[data-lens-sample="15"]').click();await setRange(page,'lens-screen',30)
    await expect(page.locator('#lens-image-distance')).toHaveText('30.0 cm');await expect(page.locator('#lens-screen-sharp')).toHaveText('清晰')
    await page.locator('[data-lens-sample="10"]').click();await expect(page.locator('#lens-note')).toContainText('出射光平行')
    await page.locator('[data-lens-sample="5"]').click();await expect(page.locator('#lens-image-distance')).toHaveText('−10.0 cm');await expect(page.locator('#lens-note')).toContainText('虚像')
    await shot(page,`${id}-virtual`)
    await page.locator('[data-lens-sample="30"]').click();await setRange(page,'lens-screen',15)
    await changeAndDraw(page,()=>action(page,'scene-drag').click())
    await mouseDrag(page,page.locator('[data-drag-handle=screen]'),65,0)
    const position=Number(await page.locator('#lens-screen').inputValue());assert.ok(position>=25&&position<=37,`Screen should move right on the optical rail: ${position}`)
    await expect(page.locator('#lens-screen-sharp')).toHaveText('无清晰像')
    await mouseDrag(page,page.locator('[data-drag-handle=object]'),55,0)
    assert.ok(Number(await page.locator('#lens-distance').inputValue())<30,'Expected direct drag to change object distance')
    await page.keyboard.press('Escape');await expect(action(page,'scene-drag')).toHaveAttribute('aria-pressed','false')
  } else if(id==='buoyancy'){
    await page.locator('[data-depth-sample="5"]').click();await expect(page.locator('#buoyancy-scale')).toHaveText('1.666 N')
    const before=await canvas(page).screenshot(),x=await active(page).locator('[data-chart-cursor]').getAttribute('cx'),y=await active(page).locator('[data-chart-cursor]').getAttribute('cy')
    await changeAndDraw(page,()=>page.locator('[data-depth-sample="10"]').click())
    await expect(page.locator('#buoyancy-force')).toHaveText('0.980 N');await expect(page.locator('#buoyancy-volume')).toHaveText('100 cm³');await expect(page.locator('#buoyancy-scale')).toHaveText('1.666 N')
    await expect(active(page).locator('[data-chart-cursor]')).toHaveAttribute('cy',y);assert.notEqual(await active(page).locator('[data-chart-cursor]').getAttribute('cx'),x)
    assert.ok((await pixels(page,before,await canvas(page).screenshot())).changed>.008,'The block should move while the buoyancy is unchanged')
    await page.locator('[data-depth-sample="0"]').click();await changeAndDraw(page,()=>action(page,'scene-drag').click())
    await mouseDrag(page,page.locator('[data-drag-handle=block]'),0,62)
    assert.ok(Number(await page.locator('#buoyancy-depth').inputValue())>2,'Expected the block to descend under direct manipulation')
    await page.keyboard.press('Escape')
  } else {
    const before=await canvas(page).screenshot();await changeAndDraw(page,()=>page.locator('[data-circuit-mode=parallel]').click())
    await expect(page.locator('#circuit-current')).toHaveText('0.90 A')
    await page.getByRole('button',{name:'R₁ 测点'}).click();await expect(page.locator('#circuit-current')).toHaveText('0.60 A')
    await page.getByRole('button',{name:'R₂ 测点'}).press('Enter');await expect(page.locator('#circuit-current')).toHaveText('0.30 A')
    await expect(page.locator('#circuit-equation')).toHaveText('0.90 A = 0.60 A + 0.30 A')
    assert.ok((await pixels(page,before,await canvas(page).screenshot())).changed>.055,'Expected topology changes in the 3D circuit')
    await shot(page,`${id}-parallel`)
  }
}

try {
  assert.equal(manifest.files.length,4)
  for(const item of [...manifest.files,...manifest.documents]){
    const bytes=await readFile(resolve(here,item.file));assert.equal(bytes.length,item.bytes);assert.equal(digest(bytes),item.sha256)
    assert.ok(bytes.length<16*1024*1024,`${item.file}: decoded HTML exceeds import limit`)
    new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  }
  for(const {id,prediction} of decks.filter(deck=>!selectedDeck||deck.id===selectedDeck)){
    const page=await open(id)
    assert.equal(await page.evaluate(()=>window.webglContexts),0,`${id}: no renderer on title page`)
    assert.deepEqual(await page.locator('.slide').evaluateAll(items=>items.map(x=>x.dataset.slideId)),manifest.slideIds[id])
    assert.deepEqual(await page.locator('[id]').evaluateAll(nodes=>nodes.filter((node,i)=>nodes.findIndex(x=>x.id===node.id)!==i).map(n=>n.id)),[])
    assert.deepEqual(await page.locator('[aria-labelledby]').evaluateAll(nodes=>nodes.flatMap(n=>n.getAttribute('aria-labelledby').split(/\s/).filter(id=>!document.getElementById(id)))),[])
    const logos=await assetsIn(page,'img.brand-mark,.slide-brand img');assert.ok(logos.length===10&&logos.every(sha=>sha===assetHash('logo')))
    const character=await assetsIn(page,'.cover-character-image,.mentor-inline')
    assert.deepEqual(character,['wave','think','explain','complete'].map(assetHash))
    for(const [index,[key]] of stages.entries()){
      const title=key==='cover'?'h1':'h2'
      await expect(active(page).locator(title)).toBeVisible()
      await expect(active(page)).toHaveAttribute('data-slide-id',`${id}-${key}`)
      await layout(page,`${id}: desktop ${key}`)
      if(['cover','lab','evidence'].includes(key))await shot(page,`${id}-${key}`)
      if(key==='predict'){
        await page.locator('[data-quiz-option]').nth(prediction.correct).click();await action(page,'quiz-reveal').click()
        await expect(page.locator('[data-quiz-feedback]')).toBeVisible();await layout(page,`${id}: revealed prediction`)
      }
      if(key==='transfer'){
        await action(page,'transfer-reveal').click();await expect(page.locator('[data-transfer-answer]')).toBeVisible();await layout(page,`${id}: revealed transfer`)
      }
      if(index<stages.length-1)await action(page,'next').click()
    }
    await expect(action(page,'next')).toBeDisabled();await page.keyboard.press('Home');await expect(active(page)).toHaveAttribute('data-stage','cover')
    await action(page,'notes').click();await expect(page.locator('#teacher-notes')).toBeVisible();await page.keyboard.press('Escape')
    await action(page,'directory').click();await page.locator(`[data-goto="${id}-lab"]`).click();await expect(active(page)).toHaveAttribute('data-stage','lab')
    const drawCalls=await real3d(page,id)
    const first=await shot(page,`${id}-canvas`,canvas(page)), camera=await host(page).getAttribute('data-camera')
    await changeAndDraw(page,()=>page.locator('[data-scene-view=side]').click())
    assert.notEqual(await host(page).getAttribute('data-camera'),camera)
    const compare=await pixels(page,first,await canvas(page).screenshot());assert.ok(compare.changed>.04,`${id}: selecting a view should change the pixels`)
    await changeAndDraw(page,()=>page.locator('[data-scene-view=reset]').click());await expect(host(page)).toHaveAttribute('data-camera',camera)
    await exerciseModel(page,id)
    await changeAndDraw(page,()=>action(page,'theme').click());await expect(page.locator('html')).toHaveAttribute('data-theme','dark')
    await layout(page,`${id}: dark lab`)
    const paused=await host(page).getAttribute('data-animation-time');await page.waitForTimeout(145);await expect(host(page)).toHaveAttribute('data-animation-time',paused)
    if(id==='crystal-melting')await expect(action(page,'thermal-play')).toBeDisabled()
    await page.emulateMedia({media:'print'});await expect(page.locator('.slide:visible')).toHaveCount(9);await expect(canvas(page)).toBeHidden()
    if(id==='crystal-melting'){
      const pdf=await page.pdf({preferCSSPageSize:true,printBackground:true})
      assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)??[]).length,9,'Nine slides print to nine pages')
    }
    await page.close()

    const mobile=await open(id,{viewport:phone,hasTouch:true})
    for(const [key] of stages){await go(mobile,id,key);await layout(mobile,`${id}: phone ${key}`)}
    await go(mobile,id,'lab');await real3d(mobile,id)
    const mobileCanvas=await canvas(mobile).screenshot();const mobilePixels=await pixels(mobile,mobileCanvas)
    if(id==='buoyancy'){
      await changeAndDraw(mobile,()=>action(mobile,'scene-drag').tap())
      await touchDrag(mobile,mobile.locator('[data-drag-handle=block]'),0,40)
      assert.ok(Number(await mobile.locator('#buoyancy-depth').inputValue())>2,'Touch drag must move the submerged block')
    }
    await shot(mobile,`${id}-mobile`,active(mobile))
    await mobile.setViewportSize({width:320,height:740});await expect.poll(()=>mobile.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);await layout(mobile,`${id}: 320 px lab`)
    await pixels(mobile,await canvas(mobile).screenshot());await mobile.close()
    rendered.push({id,desktopDrawCalls:drawCalls,viewChange:compare.changed,mobileForeground:mobilePixels.foreground[0]})
    console.log(`PASS ${id}: 9 slides, desktop and touch viewports, real WebGL2, readouts, fallback print`)
  }

  if (selectedDeck) { assert.ok(rendered.length,`Unknown course ${selectedDeck}`);assert.deepEqual(violations,[]);process.exitCode=0 }
  if (!selectedDeck) {
  const thermal=await open('crystal-melting',{hash:'#crystal-melting-lab',reducedMotion:'no-preference'})
  await action(thermal,'thermal-restart').click();await action(thermal,'thermal-play').click()
  await expect.poll(async()=>Number(await thermal.locator('#thermal-time').inputValue())).toBeGreaterThan(15)
  await action(thermal,'thermal-play').click();const t=await thermal.locator('#thermal-time').inputValue()
  await thermal.waitForTimeout(160);await expect(thermal.locator('#thermal-time')).toHaveValue(t)
  await action(thermal,'thermal-play').click();await action(thermal,'next').click();const exited=await thermal.locator('#thermal-time').inputValue()
  await thermal.waitForTimeout(180);await expect(thermal.locator('#thermal-time')).toHaveValue(exited)
  await thermal.close()

  const lowering=await open('buoyancy',{hash:'#buoyancy-lab',reducedMotion:'no-preference'})
  await lowering.locator('[data-depth-sample="10"]').click()
  const observed=await lowering.locator('#buoyancy-depth').evaluate(node=>Number(node.value))
  assert.ok(observed<10,'The depth preset should animate rather than jump')
  await expect(lowering.locator('#buoyancy-depth')).toHaveValue('10')
  await expect(lowering.locator('#buoyancy-scale')).toHaveText('1.666 N')
  await lowering.close()

  const current=await open('series-parallel',{hash:'#series-parallel-lab',reducedMotion:'no-preference'})
  await current.locator('[data-circuit-mode=parallel]').click()
  const before=await host(current).getAttribute('data-animation-time');await expect.poll(()=>host(current).getAttribute('data-animation-time')).not.toBe(before)
  assert.ok((await pixels(current,await canvas(current).screenshot(),await current.waitForTimeout(330).then(()=>canvas(current).screenshot()))).changed>.004,'Current trace markers should move on the actual canvas')
  await action(current,'motion').click();await current.waitForTimeout(120);const quiet=await frame(current)
  await current.waitForTimeout(190);assert.equal(await frame(current),quiet,'Motion off must stop the frame loop')
  await action(current,'motion').click();await afterPaint(current,quiet)
  await action(current,'next').click();const after=await frame(current);await current.waitForTimeout(200);assert.equal(await frame(current),after,'Off-slide renderer must stop')
  await action(current,'prev').click();await real3d(current,'series-parallel')
  await canvas(current).evaluate(node=>node.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext())
  await expect(host(current)).toHaveAttribute('data-webgl','lost');await expect(host(current).locator('.scene-fallback')).toBeVisible()
  await current.getByRole('combobox',{name:'电流表位置'}).selectOption('first');await expect(current.locator('#circuit-current')).toHaveText('0.60 A');await current.close()

  for(const {id} of decks){
    const fallback=await open(id,{webgl:false,hash:`#${id}-lab`})
    await expect(host(fallback)).toHaveAttribute('data-webgl','fallback');await expect(host(fallback).locator('.scene-fallback svg')).toBeVisible()
    await expect(canvas(fallback)).toHaveCount(0)
    if(id==='convex-lens'){await fallback.locator('[data-lens-sample="5"]').click();await expect(fallback.locator('#lens-image-badge')).toHaveText('正立虚像')}
    await fallback.close()
    const noScript=await open(id,{js:false});await expect(noScript.locator('.slide:visible')).toHaveCount(9);await expect(noScript.locator('.slide-notes-fallback')).toHaveCount(9);await noScript.close()
  }
  for(const name of ['index','teacher-guide']){
    const page=await open(name);assert.deepEqual(await assetsIn(page,'img.brand-mark'),[assetHash('logo')]);assert.equal(await page.evaluate(()=>window.webglContexts),0)
    await page.setViewportSize({width:320,height:740});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);await layout(page,name)
    if(name==='index'){
      await expect(page.locator('.deck-card')).toHaveCount(4)
      for(const {id} of decks){await page.locator(`a.deck-card[href="${id}.html"]`).click();await expect(active(page)).toHaveAttribute('data-slide-id',`${id}-cover`);await page.goBack()}
    }else await expect(page.locator('.guide-slide')).toHaveCount(36)
    await page.setViewportSize(desktop);await shot(page,name,page.locator('main'));await page.close()
  }
  assert.deepEqual(violations,[], 'Unexpected external network requests or browser errors')
  await writeFile(resolve(here,'verification.json'),JSON.stringify({status:'passed',browser:`Chromium ${browser.version()}`,scope:'Local HTML, no deployment or upload',slides:36,desktop,mobileWidths:[390,320],modelAndKeyboard:true,reducedMotion:true,webglDisabled:true,contextLoss:true,javaScriptDisabled:true,print:true,assets:manifest.assets,decks:manifest.files,documents:manifest.documents,rendered,captures},null,2)+'\n')
  console.log('PASS: 36 slides, 4 WebGL2 labs, browser gestures, paused and hidden rendering, print, fallback, official artwork and offline packaging.')
  }
} finally {
  await browser.close()
}
