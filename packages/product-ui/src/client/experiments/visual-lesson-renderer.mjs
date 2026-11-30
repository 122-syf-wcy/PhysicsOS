import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { prepareVisualLesson, evaluateVisualFrame } from './visual-lesson-state.mjs'
import { measureLesson, lessonFrustum, buildObjects, releaseTree } from './visual-lesson-scene.mjs'

export const RENDERER_BUILD_ID = 'physicsos-visual-lesson:1'
const sky = ['#f1f5f3', '#f8faf9', '#f5f7f6']

function background(ctx, w, h) {
  const ramp = ctx.createLinearGradient(0, 0, 0, h)
  ramp.addColorStop(0, sky[0]); ramp.addColorStop(.65, sky[1]); ramp.addColorStop(1, sky[2])
  ctx.fillStyle = ramp; ctx.fillRect(0, 0, w, h)
}

// CPU orthographic projection of the SAME world transforms, mesh faces and sample paths. No placeholder image.
function drawProjection(ctx, scene, camera, w, h, light) {
  background(ctx, w, h); scene.updateMatrixWorld(true); camera.updateMatrixWorld(true)
  const work = [], labels = [], tri = new T.Triangle(), normal = new T.Vector3()
  const pixelsPerUnit = h * camera.zoom / (camera.top - camera.bottom)
  function project(p) { const q = p.clone().project(camera); return [(q.x+1)*w/2, (1-q.y)*h/2, q.z] }
  function line(a,b,color,opacity,weight=1,order=0,dash=null) {
    work.push({ pts:[a,b], color, opacity, weight, order, dash, z:(a[2]+b[2])/2 })
  }
  scene.traverseVisible((n) => {
    if (n.isSprite) { labels.push(n); return }
    if (!n.geometry || !n.material || n.material.isShadowMaterial) return
    const m=n.material, geo=n.geometry, attr=geo.attributes.position, opacity=m.opacity ?? 1
    if (n.userData.projectedTrail) {
      const { projectedTrail: points, trailEnd: end, trailRadius } = n.userData
      const color = m.color.getStyle(), weight = Math.max(2, 2 * trailRadius * pixelsPerUnit)
      let a = project(points[0])
      for (let i = 1; i <= end; i++) { const b = project(points[i]); line(a, b, color, 1, weight); a = b }
      return
    }
    if (!attr) return
    const verts=Array.from({length:attr.count},(_,i)=>new T.Vector3().fromBufferAttribute(attr,i).applyMatrix4(n.matrixWorld)), pts=verts.map(project)
    const idx=geo.index, count=idx?.count ?? pts.length, at=(i)=>idx ? idx.getX(i):i, base=m.color?.getStyle() ?? '#697d76'
    if (n.isLine) {
      const distances = m.isLineDashedMaterial && geo.attributes.lineDistance
      for (let i=1;i<count;i+=n.isLineSegments?2:1) {
        const j = at(i-1), k = at(i), a = pts[j], b = pts[k]
        let dash = null
        if (distances) {
          const start = distances.getX(j), length = distances.getX(k) - start
          if (length <= 0) continue
          const ratio = Math.hypot(b[0]-a[0], b[1]-a[1]) / length
          if (!ratio) continue
          // Preserve the guide's world-distance phase across the sampled polyline, including foreshortened segments.
          dash = [m.dashSize * ratio, m.gapSize * ratio, -(start % (m.dashSize + m.gapSize)) * ratio]
        }
        line(a,b,base,opacity,1,n.userData.floorGrid ? -1 : n.renderOrder,dash)
      }
    } else if (n.isMesh) for (let i=0;i+2<count;i+=3) {
      const ia=at(i),ib=at(i+1),ic=at(i+2),a=pts[ia],b=pts[ib],c=pts[ic]
      if (m.side !== T.DoubleSide && (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]) >= 0) continue
      tri.set(verts[ia],verts[ib],verts[ic]).getNormal(normal)
      const color=m.isMeshBasicMaterial ? base : m.color.clone().multiplyScalar(.69+.40*Math.max(0,normal.dot(light))).getStyle()
      work.push({pts:[a,b,c],color,opacity,order:n.renderOrder,z:(a[2]+b[2]+c[2])/3})
    }
  })
  work.sort((a,b)=>a.order-b.order || b.z-a.z)
  ctx.lineJoin='round'
  for (const shape of work) {
    const [a,b,c]=shape.pts; ctx.globalAlpha=shape.opacity; ctx.beginPath(); ctx.moveTo(a[0],a[1]); ctx.lineTo(b[0],b[1])
    if (c) { ctx.lineTo(c[0],c[1]); ctx.closePath(); ctx.fillStyle=shape.color; ctx.fill() }
    else {
      const dash = shape.dash
      ctx.setLineDash(dash ? dash.slice(0, 2) : []); ctx.lineDashOffset = dash?.[2] ?? 0
      ctx.lineCap = dash ? 'butt' : 'round'; ctx.lineWidth=shape.weight; ctx.strokeStyle=shape.color; ctx.stroke()
    }
  }
  ctx.globalAlpha=1; ctx.setLineDash([])
  for (const label of labels) {
    const { x, y, w, h } = label.userData.pixelRect
    ctx.drawImage(label.material.map.image, x, y, w, h)
  }
}

function create(canvas, raw, options, ownsCanvas) {
  const model=prepareVisualLesson(raw), metrics=measureLesson(model), scene=new T.Scene(), {span,center,box,eye,tilted,viewCenter}=metrics
  const camera = new T.OrthographicCamera(-1,1,1,-1,span*.001,span*32)
  const back = document.createElement('canvas'); back.width=2; back.height=128
  const bgContext=back.getContext('2d'); let texture
  if (bgContext) { background(bgContext,2,128); texture=new T.CanvasTexture(back); texture.colorSpace=T.SRGBColorSpace; scene.background=texture }
  else scene.background=new T.Color(sky[1])
  scene.add(new T.HemisphereLight(0xf9fcff,0xc3c0af,1.62))
  const light = new T.Vector3(-.55,1.4,tilted?-.85:.85).normalize()
  const sun=new T.DirectionalLight(0xfffaf4,2.32); sun.position.copy(center).addScaledVector(light,span*4.5); sun.target.position.copy(center)
  sun.castShadow=true; sun.shadow.mapSize.set(512,512); Object.assign(sun.shadow.camera,{left:-span,right:span,top:span,bottom:-span,near:span*.01,far:span*10}); sun.shadow.camera.updateProjectionMatrix(); sun.shadow.normalBias=span*.0005
  scene.add(sun,sun.target)
  const grid=new T.GridHelper(metrics.gridStep*24,24,0xffffff,0xffffff)
  grid.position.set(center.x,box.min.y-span*.007,center.z); grid.material.color.set('#afbbb5')
  grid.material.transparent=true; grid.material.opacity=.25; grid.material.depthWrite=false
  grid.userData.floorGrid=true; scene.add(grid); scene.fog=new T.Fog(sky[1],span*4,span*11)
  const ground=new T.Mesh(new T.PlaneGeometry(span*38,span*38),new T.ShadowMaterial({opacity:.085})); ground.rotation.x=-Math.PI/2; ground.receiveShadow=true; scene.add(ground)

  let gpu=null, ctx=null, controls, observer, width=1, height=1, dpr=1, mode, fallbackReason='', disposed=false, layer
  let state=evaluateVisualFrame(model,0,'default')
  const previousTouch=canvas.style.touchAction
  function draw() {
    if (disposed) return
    camera.updateMatrixWorld(true); layer?.arrangeLabels(camera,width,height)
    if (gpu) gpu.render(scene,camera)
    else if (ctx) { ctx.setTransform(dpr,0,0,dpr,0,0); drawProjection(ctx,scene,camera,width,height,light) }
  }
  function size(w,h) {
    if (disposed) return
    const bounds=canvas.getBoundingClientRect()
    width=Math.max(1,Math.round(w || bounds.width || 300)); height=Math.max(1,Math.round(h || bounds.height || 150))
    dpr=Math.min(2, Math.max(1,window.devicePixelRatio || 1), 2560/Math.max(width,height))
    if (gpu) { gpu.setPixelRatio(dpr); gpu.setSize(width,height,false) }
    else { canvas.width=Math.round(width*dpr); canvas.height=Math.round(height*dpr) }
    Object.assign(camera, lessonFrustum(metrics,width,height)); camera.updateProjectionMatrix(); draw()
  }
  function restoreView() {
    camera.position.copy(viewCenter).addScaledVector(eye,span*5); camera.up.set(0,1,0); camera.zoom=1; camera.lookAt(viewCenter); camera.updateProjectionMatrix()
    controls?.target.copy(viewCenter)
  }
  function connect(target=viewCenter) {
    const position = camera.position.clone(), rotation = camera.quaternion.clone()
    controls=new OrbitControls(camera,canvas); controls.target.copy(target); controls.enableDamping=false; controls.enablePan=false
    controls.minZoom=.35; controls.maxZoom=7; controls.minPolarAngle=.06; controls.maxPolarAngle=Math.PI-.06
    controls.rotateSpeed=.72; controls.zoomSpeed=.85
    // The constructor runs an update with the origin as target. Reconnect without a pose round trip.
    camera.position.copy(position); controls.update()
    controls.target.copy(target); camera.position.copy(position); camera.quaternion.copy(rotation)
    controls.addEventListener('change',draw)
  }
  function observerOn() { if (typeof ResizeObserver!=='undefined') { observer=new ResizeObserver(()=>size()); observer.observe(canvas) } else window.addEventListener('resize',onWindowResize) }
  function onWindowResize() { size() }
  function floorFor(frame) {
    const y=metrics.floors.get(frame.variantId) ?? box.min.y
    grid.position.y=y-span*.002; ground.position.set(center.x,y-span*.003,center.z)
  }
  function replaceCanvas() { const next=canvas.cloneNode(false); canvas.replaceWith(next); canvas=next }
  function installSurface(preferWebgl, reason) {
    if (preferWebgl) {
      let gl=null
      try { gl=canvas.getContext('webgl2',{antialias:true,alpha:false,powerPreference:'low-power'}); if (gl) gpu=new T.WebGLRenderer({canvas,context:gl,antialias:true,alpha:false}) }
      catch { if (gl) { gl.getExtension('WEBGL_lose_context')?.loseContext(); replaceCanvas() } }
    }
    mode=gpu?'webgl':'2d'; fallbackReason=gpu?'':reason
    if (!gpu) { ctx=canvas.getContext('2d'); if (!ctx) throw new Error('该浏览器无法绘制 WebGL 或二维画布') }
    else { gpu.shadowMap.enabled=true; gpu.shadowMap.type=T.PCFShadowMap; canvas.addEventListener('webglcontextlost',lost) }
    canvas.dataset.rendererMode=mode
  }
  function switchSurface(next,reason) {
    // Context types cannot be changed on a canvas. Replace only that surface, never the camera, frame or parameter branch.
    const target=controls.target.clone()
    controls.dispose(); observer?.disconnect(); canvas.removeEventListener('webglcontextlost',lost)
    if (gpu) { const old=gpu; gpu=null; old.dispose(); if (!old.getContext().isContextLost()) old.forceContextLoss() }
    ctx=null; replaceCanvas(); installSurface(next==='webgl',reason); connect(target); size(width,height); observerOn(); options.onModeChange?.(mode,fallbackReason)
  }
  function lost(e) {
    e.preventDefault(); if (disposed || !gpu) return
    try { switchSurface('2d','WebGL 上下文已中断') } catch { options.onError?.('二维投影也不可用') }
  }
  function close() {
    if (disposed) return
    disposed=true; observer?.disconnect(); window.removeEventListener('resize',onWindowResize); controls?.dispose()
    canvas.removeEventListener('webglcontextlost',lost); canvas.style.touchAction=previousTouch
    layer?.dispose(); sun.shadow.dispose(); releaseTree(scene); texture?.dispose(); gpu?.dispose(); gpu?.forceContextLoss()
    if (ownsCanvas) canvas.remove()
  }
  try {
    installSurface(!options.force2D,options.force2D?'手动选择':'此设备不支持 WebGL 2')
    floorFor(state); layer=buildObjects(scene,model,state,metrics); restoreView(); connect(); size(); observerOn()
  } catch (error) { close(); throw error }

  const ensure=()=>{ if (disposed) throw new Error('播放器已释放') }
  function snapshot() {
    ensure()
    return { mode, fallbackReason, buildId:RENDERER_BUILD_ID, ...state, parameters:{...state.parameters},
      objects:state.objects.map((o)=>({...o,position:[...o.position],rotation:[...o.rotation],size:[...o.size],...(o.vector?{vector:[...o.vector]}:{})})),
      readouts:state.readouts.map((r)=>({...r})), camera:{position:camera.position.toArray(),target:controls.target.toArray(),zoom:camera.zoom} }
  }
  function render(seconds,variantId='default') {
    ensure(); const changed=variantId!==state.variantId, next=evaluateVisualFrame(model,seconds,variantId)
    if (changed) { layer.dispose(); layer=buildObjects(scene,model,next,metrics); floorFor(next) } else layer.update(next)
    state=next; draw(); return snapshot()
  }
  return { get canvas(){return canvas}, metadata:{ title:raw.title, durationSeconds:model.duration, steps:model.steps, parameters:model.parameters },
    snapshot, render, seek:(seconds)=>render(seconds,state.variantId), setStep(i){ if (!Number.isInteger(i)||!model.steps[i]) throw new RangeError('教学步骤不存在'); return render(model.steps[i].at,state.variantId) },
    setParameter(id,value){
      if (!model.byParameter.get(id)?.values.includes(value)) throw new RangeError('参数值不在已求解档位内')
      const variant=model.combinations.get(model.combinationKey({...state.parameters,[id]:value})); return render(state.time,variant)
    },
    orbit(yaw,pitch=0){ ensure(); if (!Number.isFinite(yaw)||!Number.isFinite(pitch)) throw new RangeError('无效的旋转角')
      const s=new T.Spherical().setFromVector3(camera.position.clone().sub(controls.target)); s.theta+=yaw; s.phi=T.MathUtils.clamp(s.phi+pitch,.06,Math.PI-.06)
      camera.position.copy(controls.target).add(new T.Vector3().setFromSpherical(s)); controls.update(); draw(); return snapshot() },
    resetView(){ ensure(); restoreView(); draw(); return snapshot() }, reset(){ ensure(); restoreView(); return render(0,'default') },
    setMode(next){ ensure(); if (next!=='webgl' && next!=='2d') throw new RangeError('不支持的画面模式'); if(next!==mode) switchSurface(next,next==='2d'?'手动选择':'此设备不支持 WebGL 2'); return snapshot() },
    resize(w,h){ ensure(); size(w,h) }, dispose:close }
}

/** Both the teacher player and the isolated browser verifier call this synchronous entry on local source. */
export function createLessonRenderer(host, lesson, options={}) {
  const canvas=document.createElement('canvas'); canvas.style.cssText='display:block;width:100%;height:100%;touch-action:none;'
  canvas.setAttribute('aria-label','物理作品画布'); canvas.setAttribute('role','img'); host.appendChild(canvas)
  try { return create(canvas,lesson,options,true) } catch (error) { canvas.remove(); throw error }
}
export function createVisualLessonRenderer(canvas, lesson, options={}) { return create(canvas,lesson,options,false) }
