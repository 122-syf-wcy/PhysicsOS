import { buoyancyPlot, buoyancyX, buoyancyY, circuit, circuitAt, heatEnd, heatPlot, heatingAt, heatX, heatY, immersionAt, lensRaysAt } from './model.mjs'
import { circuitArt, lensArt, thermalArt, waterArt } from './art.mjs'
import { mountLabScene } from './lab3d.mjs'
import { connectHostedPlayer, stageSize } from './hosted-player.mjs'

const app = document.querySelector('.presentation')
if (app) initPlayer(app)

function initPlayer(app) {
  const stage = app.querySelector('.stage-frame')
  const $ = selector => app.querySelector(selector)
  const slides = [...app.querySelectorAll('.slide[data-slide-id]')]
  const manifest = JSON.parse((__INQUIRY_HOSTED__ ? $('#course-data').content : $('#course-data')).textContent)
  const deckId = manifest.id
  const pageById = new Map(slides.map((slide,i) => [slide.dataset.slideId,i]))
  if (slides.length !== 9 || slides.some((slide,i) => slide.dataset.slideId !== manifest.slideIds[i])) return

  const media = window.matchMedia('(prefers-reduced-motion: reduce)')
  const motionButton = $('[data-action=motion]'), progress = $('[role=progressbar]'), pageNumber = $('[data-page-status]')
  const notes = $('#teacher-notes'), directory = $('#slide-directory'), tooltip = $('[data-tooltip-box]')
  const host = $('[data-lab-scene]'), toolbar = $('[data-bench] .scene-toolbar'), fallback = host.querySelector('.scene-fallback'), dragButton = $('[data-action=scene-drag]')
  const chart = $('[data-line-chart]'), chartCursor = chart?.querySelector('[data-chart-cursor]'), crosshair = chart?.querySelector('[data-crosshair]')
  const timeInput = $('#thermal-time'), depthInput = $('#buoyancy-depth'), distanceInput = $('#lens-distance'), screenInput = $('#lens-screen'), meterInput = $('#circuit-meter')
  let current = -1, enabledMotion = true, pattern = false, mode = 'series'
  let scene, attempted = false, is3d = false, dragging = false, printing = false
  let snapshot, playing = false, timeFrame = 0, lastTick = 0, clockTime = 418, depthFrame = 0
  let hostedChanged

  const canAnimate = () => enabledMotion && !media.matches
  const slideTitles = __INQUIRY_HOSTED__ ? manifest.slides.map(({ id, title }) => ({ id, title })) : null
  const openReadout = () => slides[current]?.querySelector('.lab-data[open],.chart-data[open]')
  const labActive = () => slides[current]?.dataset.stage === 'lab' && notes.hidden && directory.hidden && !printing && !document.hidden && (!__INQUIRY_HOSTED__ || !openReadout())
  const set = (name, text) => { const element = $(`#${name}`); if (element && element.textContent !== String(text)) element.textContent = text }
  function measurement(id, amount, unit = '') {
    const output = $(`#${id}`)
    if (output.textContent === String(amount) + (unit ? ` ${unit}` : '')) return
    output.textContent = amount
    if (unit) { const marker = document.createElement('small'); marker.textContent = ` ${unit}`; output.append(marker) }
  }
  function markSelected(attr, value) {
    app.querySelectorAll(`[data-${attr}]`).forEach(button => button.setAttribute('aria-pressed', String(button.getAttribute(`data-${attr}`) === String(value))))
  }
  function plotAt(x,y,plot) {
    chartCursor?.setAttribute('cx',x); chartCursor?.setAttribute('cy',y)
    crosshair?.setAttribute('d',`M ${x} ${plot.top} V ${plot.bottom}`)
  }
  function drawFallback() {
    if (!snapshot) return
    if (timeInput) fallback.innerHTML = thermalArt(snapshot.time)
    if (distanceInput) fallback.innerHTML = lensArt(snapshot.u,snapshot.screen)
    if (depthInput) fallback.innerHTML = waterArt(snapshot.depth)
    if (meterInput) fallback.innerHTML = circuitArt(snapshot.mode,snapshot.meter)
  }
  function readModel() {
    if (timeInput) {
      const state = heatingAt(timeInput.valueAsNumber)
      snapshot = { ...state, playing }
      set('thermal-time-label',`${state.time} s`)
      measurement('thermal-temp',state.temperature.toFixed(1),'°C')
      measurement('thermal-fraction',Math.round(state.melted*100),'%')
      measurement('thermal-energy',(state.energy/1000).toFixed(1),'kJ')
      set('thermal-state',`${state.phase} · ${state.time >= heatEnd ? '已结束加热。' : state.phase === '冰水共存' ? '温度保持 0 °C，仍在吸热。' : '模型持续供热。'}`)
      markSelected('thermal-sample',state.time)
      plotAt(heatX(state.time),heatY(state.temperature),heatPlot)
    } else if (distanceInput) {
      const optics = lensRaysAt(Number(distanceInput.value),screenInput.valueAsNumber), {image} = optics
      snapshot = { ...image, optics }
      set('lens-screen-label',`${image.screen} cm`)
      measurement('lens-image-distance', image.v === null ? '—' : `${image.v < 0 ? '−' : ''}${Math.abs(image.v).toFixed(1)}`, image.v === null ? '' : 'cm')
      measurement('lens-image-size',image.kind==='parallel'?'—':`${image.size}·${image.kind==='real'?'倒立':'正立'}`)
      measurement('lens-screen-sharp',image.sharp?'清晰':'无清晰像')
      set('lens-image-badge',image.label); set('lens-note',image.screenNote)
      markSelected('lens-sample',image.u)
    } else if (depthInput) {
      const state = immersionAt(depthInput.valueAsNumber)
      snapshot = state
      set('buoyancy-depth-label',`${state.depth.toFixed(1)} cm`)
      measurement('buoyancy-volume',(state.volume*1e6).toFixed(1).replace(/\.0$/,''),'cm³')
      measurement('buoyancy-force',state.force.toFixed(3),'N')
      measurement('buoyancy-scale',state.scale.toFixed(3),'N')
      set('buoyancy-state',state.depth===0?'铝块底面刚到水面，排水体积为 0。':state.depth<5?'铝块继续入水，排水体积增大，测力计示数减小。':'铝块全浸没；继续下放，浮力与测力计示数不变。')
      markSelected('depth-sample',state.depth)
      plotAt(buoyancyX(state.depth),buoyancyY(state.force),buoyancyPlot)
    } else {
      const state = circuitAt(mode)
      snapshot = { ...state, mode, meter:meterInput.value }
      measurement('circuit-current',state[meterInput.value].toFixed(2),'A')
      measurement('circuit-voltage',mode==='series'?`U₁ + U₂ = ${circuit.source.toFixed(1)} V`:`U₁ = U₂ = ${circuit.source.toFixed(1)} V`)
      set('circuit-mode-label',mode==='series'?'串联':'并联')
      set('circuit-context',mode==='series'?'单一闭合通路，各处电流相等。':'两条支路共用两个节点，电流在节点处分流后再汇合。')
      set('circuit-equation',mode==='series'?`I总 = I₁ = I₂ = ${state.total.toFixed(2)} A`:`${state.total.toFixed(2)} A = ${state.first.toFixed(2)} A + ${state.second.toFixed(2)} A`)
      markSelected('circuit-mode',mode)
    }
    if (is3d && !printing) scene?.update(snapshot)
    else drawFallback()
  }
  function sceneStatus(status) {
    is3d = status === 'ready'; host.dataset.webgl = status
    const word = is3d ? '互动 3D' : status === 'lost' ? '3D 已中断，切换二维' : '二维示意'
    toolbar.querySelector('[data-scene-status]').textContent = word
    toolbar.querySelectorAll('button').forEach(button => { button.disabled = !is3d })
    if (!is3d) { setDrag(false); drawFallback() }
  }
  function change(setting) {
    if (setting.u !== undefined) distanceInput.value = setting.u
    if (setting.screen !== undefined) screenInput.value = setting.screen
    if (setting.depth !== undefined) { stopDepthMove(); depthInput.value = setting.depth }
    if (setting.meter !== undefined) meterInput.value = setting.meter
    readModel()
  }
  function syncLab() {
    const active = labActive()
    if (!active) { play(false); stopDepthMove(); setDrag(false) }
    if (active && !attempted) {
      attempted = true
      scene = mountLabScene(host,snapshot,{onChange:change,onStatus:sceneStatus,motion:canAnimate(),theme:document.documentElement.dataset.theme})
    }
    scene?.setActive(active)
  }
  function selectView(view) {
    if (view !== 'side') setDrag(false)
    markSelected('scene-view',view === 'reset' ? 'orbit' : view)
    scene?.setView(view)
  }
  function setDrag(next) {
    if (next === dragging) return
    dragging = next
    if(next)stopDepthMove()
    dragButton?.setAttribute('aria-pressed',String(next))
    scene?.setDirectMode(next)
    if (next) markSelected('scene-view','side')
  }
  function play(next) {
    const wanted = Boolean(next && timeInput && canAnimate() && labActive())
    if (playing === wanted) return
    playing = wanted
    const button = $('[data-action=thermal-play]')
    button.setAttribute('aria-pressed',String(playing)); button.textContent = playing ? '暂停' : '播放'
    if (timeFrame) cancelAnimationFrame(timeFrame)
    timeFrame = lastTick = 0
    if (playing && timeInput.valueAsNumber >= heatEnd) timeInput.value=0
    clockTime=timeInput.valueAsNumber; readModel()
    if (playing) timeFrame=requestAnimationFrame(tick)
  }
  function tick(now) {
    timeFrame = 0
    if (!playing || !labActive()) { play(false); return }
    if (lastTick) clockTime += Math.min(80,now-lastTick)*.08
    timeInput.value = Math.min(heatEnd, Math.floor(clockTime))
    readModel(); lastTick=now
    if (clockTime >= heatEnd) play(false)
    else timeFrame=requestAnimationFrame(tick)
  }
  function stopDepthMove() { if(depthFrame)cancelAnimationFrame(depthFrame);depthFrame=0 }
  function moveDepth(value) {
    stopDepthMove()
    if(!canAnimate()||!labActive()){change({depth:value});return}
    const from=depthInput.valueAsNumber, start=performance.now()
    if(value===from)return
    const duration=400+40*Math.abs(value-from)
    function step(now){
      const blend=Math.min(1,(now-start)/duration), next=Math.round((from+(value-from)*(1-(1-blend)**2))*10)/10
      depthInput.value=next;readModel()
      depthFrame=blend<1?requestAnimationFrame(step):0
    }
    depthFrame=requestAnimationFrame(step)
  }
  function sample(value) {
    if (timeInput) { play(false); timeInput.value=value; readModel() }
    else if (depthInput) change({depth:value})
  }
  function clearTip() { tooltip.dataset.visible='false';tooltip.textContent='' }
  function showTip(label,x,y) {
    tooltip.textContent=label;tooltip.dataset.visible='true'
    const {width,height}=tooltip.getBoundingClientRect()
    tooltip.style.left=`${Math.max(8,Math.min(innerWidth-width-8,x+12))}px`
    tooltip.style.top=`${Math.max(8,Math.min(innerHeight-height-8,y+12))}px`
  }
  function graphValue(event) {
    const inverse=chart?.getScreenCTM()?.inverse()
    if(!inverse)return null
    const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(inverse)
    const plot=timeInput?heatPlot:buoyancyPlot
    if(p.x<plot.left||p.x>plot.right||p.y<plot.top-8||p.y>plot.bottom+8)return null
    const part=(p.x-plot.left)/(plot.right-plot.left)
    return timeInput?Math.round(part*heatEnd):Math.round(part*100)/10
  }
  chart?.addEventListener('pointermove',event=>{
    const n=graphValue(event);if(n===null||event.pointerType==='touch')return
    const p=timeInput?heatPlot:buoyancyPlot,x=timeInput?heatX(n):buoyancyX(n)
    crosshair.setAttribute('d',`M ${x} ${p.top} V ${p.bottom}`)
    const msg=timeInput?`${n} s · ${heatingAt(n).temperature.toFixed(1)} °C`:`${n.toFixed(1)} cm · ${immersionAt(n).force.toFixed(3)} N`
    showTip(msg,event.clientX,event.clientY)
  })
  chart?.addEventListener('pointerleave',()=>{ const x=chartCursor.getAttribute('cx'),p=timeInput?heatPlot:buoyancyPlot;crosshair.setAttribute('d',`M ${x} ${p.top} V ${p.bottom}`);clearTip() })
  chart?.addEventListener('click',event=>{const n=event.target.dataset.modelSample??graphValue(event);if(n!==null)sample(Number(n))})
  chart?.addEventListener('keydown',event=>{if(event.target.dataset.modelSample!==undefined&&['Enter',' '].includes(event.key)){event.preventDefault();sample(Number(event.target.dataset.modelSample))}})
  document.addEventListener('pointermove',event=>{if(event.target.closest('[data-line-chart]'))return;const t=event.target.closest('[data-tooltip]');if(t&&event.pointerType!=='touch')showTip(t.dataset.tooltip,event.clientX,event.clientY);else clearTip()},{passive:true})
  document.addEventListener('focusin',event=>{const t=event.target.closest('[data-tooltip]');if(t){const r=t.getBoundingClientRect();showTip(t.dataset.tooltip,r.left+r.width/2,r.bottom)}})
  document.addEventListener('focusout',event=>{if(event.target.closest('[data-tooltip]'))clearTip()})

  function fitHostedStage() {
    const { x, y, width, height } = stage.getBoundingClientRect()
    const scale = width / stageSize.width
    if (height < .1 || scale < .0001) return
    stage.style.setProperty('--stage-scale', String(scale))
    return { ...stageSize, rect: { x, y, width, height }, scale }
  }
  function resize() {
    if (__INQUIRY_HOSTED__) {
      fitHostedStage()
      // A CSS transform changes screen pixels without resizing the logical WebGL host.
      scene?.resize()
      hostedChanged?.()
    } else if (stage.clientWidth) stage.style.setProperty('--stage-scale',String(stage.clientWidth/1280))
  }
  function hostedState() {
    const fit = fitHostedStage()
    if (!fit) return
    return { slideId: manifest.slideIds[current], index: current, total: slides.length,
      slides: slideTitles, stage: fit, interactive: notes.hidden && directory.hidden && !openReadout() }
  }
  function hostedCommand(command, slideId) {
    switch (command) {
      case 'next': show(current + 1, false); break
      case 'prev': show(current - 1, false); break
      case 'goto':
        if (!pageById.has(slideId)) return false
        show(pageById.get(slideId), false); break
      case 'state': resize(); break
      case 'outline': openPanel(directory, 'directory'); break
      case 'notes': openPanel(notes, 'notes'); break
      case 'motion': if (!media.matches) { enabledMotion = !enabledMotion; applyMotion() } break
      case 'stop-audio': break // These decks contain no audio.
      default: return false
    }
    return true
  }
  function show(index, focus = true) {
    const next=Math.min(slides.length-1,Math.max(0,index))
    if (next===current) return
    current=next
    slides.forEach((slide,i)=>{slide.classList.toggle('active',i===next);slide.inert=i!==next})
    if (!__INQUIRY_HOSTED__) {
      pageNumber.textContent=`${String(next+1).padStart(2,'0')} / 09`
      progress.setAttribute('aria-valuenow',String(next+1));progress.firstElementChild.style.width=`${((next+1)/slides.length)*100}%`
      $('[data-action=prev]').disabled=next===0; $('[data-action=next]').disabled=next===slides.length-1
    }
    const page = manifest.slides[next], entry = document.createElement('li'); entry.textContent=page.notes
    $('[data-notes-list]').replaceChildren(entry)
    directory.querySelectorAll('[data-goto]').forEach(a=>{if(a.dataset.goto===page.id)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')})
    if (focus) slides[next].querySelector('h1,h2')?.focus({preventScroll:true})
    if (!__INQUIRY_HOSTED__ && window.matchMedia('(max-width: 760px)').matches && focus) window.scrollTo(0,0)
    clearTip();syncLab()
    if (__INQUIRY_HOSTED__) hostedChanged?.()
  }
  function toggle(panel,action,open=!panel.hidden){
    panel.hidden=!open
    if (__INQUIRY_HOSTED__) {
      stage.inert = !notes.hidden || !directory.hidden
      if (open) panel.querySelector('button').focus({preventScroll:true})
      else slides[current].querySelector('h1,h2').focus({preventScroll:true})
      clearTip()
      hostedChanged?.()
    } else {
      const button=$(`[data-action=${action}]`);button.setAttribute('aria-expanded',String(open))
      if(open)panel.querySelector('button').focus();else button.focus()
    }
    syncLab()
  }
  function openPanel(panel,action) {
    const open=panel.hidden, other=panel===notes?directory:notes
    if(open&&!other.hidden)toggle(other,other===notes?'notes':'directory',false)
    toggle(panel,action,open)
  }
  function applyMotion() {
    const active=canAnimate();document.body.classList.toggle('motion-off',!active)
    if (!__INQUIRY_HOSTED__) {
      motionButton.setAttribute('aria-pressed',String(!active));motionButton.textContent=active?'动画':'动画关闭'
      motionButton.disabled=media.matches
    }
    if(timeInput)$('[data-action=thermal-play]').disabled=!active
    if(!active){play(false);stopDepthMove()}
    scene?.setMotion(active)
  }
  function fullscreen() { if(document.fullscreenElement)void document.exitFullscreen?.();else document.documentElement.requestFullscreen?.().catch(()=>{}) }

  app.addEventListener('click',event=>{
    const button=event.target.closest('button,a');if(!button)return
    const {action,goto,sceneView,thermalSample,depthSample,lensSample,circuitMode}=button.dataset
    if(goto){event.preventDefault();toggle(directory,'directory',false);show(pageById.get(goto)??0);return}
    if(sceneView){selectView(sceneView);return}
    if(thermalSample!==undefined){sample(Number(thermalSample));return}
    if(depthSample!==undefined){moveDepth(Number(depthSample));return}
    if(lensSample!==undefined){change({u:lensSample});return}
    if(circuitMode){mode=circuitMode;readModel();return}
    if(button.hasAttribute('data-quiz-option')){
      markSelected('value',button.dataset.value);$('[data-quiz-status]').textContent=`已选 ${String.fromCharCode(65+Number(button.dataset.value))}。`;return
    }
    switch(action){
      case 'prev':show(current-1);break
      case 'next':show(current+1);break
      case 'directory':openPanel(directory,action);break
      case 'notes':openPanel(notes,action);break
      case 'notes-close':toggle(notes,'notes',false);break
      case 'directory-close':toggle(directory,'directory',false);break
      case 'theme':{const dark=document.documentElement.dataset.theme!=='dark';document.documentElement.dataset.theme=dark?'dark':'light';button.setAttribute('aria-pressed',String(dark));button.textContent=dark?'浅色':'深色';scene?.setTheme(dark?'dark':'light');break}
      case 'patterns':pattern=!pattern;app.classList.toggle('pattern-on',pattern);button.setAttribute('aria-pressed',String(pattern));break
      case 'motion':enabledMotion=!enabledMotion;applyMotion();break
      case 'fullscreen':fullscreen();break
      case 'scene-drag':setDrag(!dragging);break
      case 'thermal-play':play(!playing);break
      case 'thermal-step':sample(Math.min(heatEnd,timeInput.valueAsNumber+42));break
      case 'thermal-restart':sample(0);break
      case 'quiz-reveal':{
        const choice=$('[data-quiz-option][aria-pressed=true]'), status=$('[data-quiz-status]')
        if(!choice){status.textContent='先选择一个答案。';break}
        status.textContent=choice.dataset.value===$('[data-quiz-answer]').dataset.quizAnswer?'判断与模型一致。':'比较预测与证据。';$('[data-quiz-feedback]').hidden=false;break
      }
      case 'transfer-reveal':{const answer=$('[data-transfer-answer]');answer.hidden=!answer.hidden;button.setAttribute('aria-expanded',String(!answer.hidden));button.textContent=answer.hidden?'揭晓推理':'收起答案';break}
    }
  })
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented)return
    if(event.key==='Escape'){
      if(!directory.hidden)toggle(directory,'directory',false)
      else if(!notes.hidden)toggle(notes,'notes',false)
      else if(__INQUIRY_HOSTED__ && openReadout()){
        const readout = openReadout()
        readout.open = false
        readout.querySelector('summary').focus({preventScroll:true})
      }
      else setDrag(false)
      return
    }
    if(event.target.closest('input,select,textarea,summary,[contenteditable=true],[data-model-sample]')||!notes.hidden||!directory.hidden||event.ctrlKey||event.metaKey||event.altKey)return
    if(event.key==='ArrowRight'||event.key==='PageDown'){event.preventDefault();show(current+1)}
    else if(event.key==='ArrowLeft'||event.key==='PageUp'){event.preventDefault();show(current-1)}
    else if(event.key==='Home'){event.preventDefault();show(0)}
    else if(event.key==='End'){event.preventDefault();show(slides.length-1)}
    else if(event.key.toLowerCase()==='o')openPanel(directory,'directory')
    else if(event.key.toLowerCase()==='n')openPanel(notes,'notes')
    else if(!__INQUIRY_HOSTED__ && event.key.toLowerCase()==='f')fullscreen()
    else if(event.key.toLowerCase()==='m'&&!media.matches){enabledMotion=!enabledMotion;applyMotion()}
  })
  for (const control of [depthInput,screenInput,timeInput]) control?.addEventListener('input',()=>{if(control===timeInput)play(false);else if(control===depthInput)stopDepthMove();readModel()})
  distanceInput?.addEventListener('change',readModel);meterInput?.addEventListener('change',readModel)
  document.addEventListener('visibilitychange',syncLab)
  media.addEventListener('change',applyMotion)
  window.addEventListener('beforeprint',()=>{printing=true;syncLab();drawFallback()})
  window.addEventListener('afterprint',()=>{printing=false;syncLab()})
  window.addEventListener('pagehide',event=>{play(false);stopDepthMove();scene?.setActive(false);if(!event.persisted)scene?.dispose()})
  window.addEventListener('pageshow',event=>{if(event.persisted)syncLab()})
  window.addEventListener('hashchange',()=>{const index=pageById.get(location.hash.slice(1));if(index!==undefined)show(index)})
  window.addEventListener('resize',resize,{passive:true})
  slides.forEach(slide=>slide.querySelector('h1,h2').tabIndex=-1)
  app.classList.add('ready');if(!__INQUIRY_HOSTED__)$('[data-script-notice]').hidden=true
  toolbar.querySelectorAll('button').forEach(button=>{button.disabled=true})
  resize();applyMotion();readModel();show(pageById.get(location.hash.slice(1))??0,false)
  if (__INQUIRY_HOSTED__) {
    for (const readout of app.querySelectorAll('.lab-data,.chart-data')) {
      readout.addEventListener('toggle', () => { syncLab(); hostedChanged?.() })
    }
    // Also observe CSS viewport changes (e.g. dynamic browser bars).
    new ResizeObserver(resize).observe(app)
    hostedChanged = connectHostedPlayer({ state: hostedState, command: hostedCommand })
  }
}
