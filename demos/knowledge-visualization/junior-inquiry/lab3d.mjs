import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { focalLength, heatEnd, objectDistances, water } from './model.mjs'

const palette = { slate:0x334e5f, steel:0x93a8af, blue:0x2466bc, teal:0x168e87, amber:0xca602c, gold:0xffce69 }
const v3 = ([x,y,z]) => new T.Vector3(x,y,z)
const mat = (color, extra = {}) => new T.MeshStandardMaterial({ color, roughness:.52, ...extra })
const light = (color, extra = {}) => new T.MeshBasicMaterial({ color, ...extra })
function mesh(parent, geometry, material, at = [0,0,0]) {
  const object = new T.Mesh(geometry, material)
  object.position.set(...at); parent.add(object); return object
}
const box = (parent, dimensions, material, at) => mesh(parent, new T.BoxGeometry(...dimensions), material, at)
const cylinder = (parent, radius, height, material, at, segments = 40) => mesh(parent, new T.CylinderGeometry(radius,radius,height,segments), material, at)
const sphere = (parent, radius, material, at) => mesh(parent, new T.SphereGeometry(radius,16,12), material, at)
function ring(parent, radius, thickness, material, at, rotation = [Math.PI/2,0,0]) {
  const object = mesh(parent, new T.TorusGeometry(radius,thickness,10,52),material,at)
  object.rotation.set(...rotation); return object
}
const yAxis = new T.Vector3(0,1,0)
function segment(object, from, to) {
  const delta = v3(to).sub(v3(from))
  object.position.copy(v3(from).addScaledVector(delta,.5))
  object.quaternion.setFromUnitVectors(yAxis,delta.clone().normalize())
  object.scale.y = delta.length()
}
function rod(parent, from, to, radius, material) {
  const object = cylinder(parent,radius,1,material,from,10)
  segment(object,from,to); return object
}
function marking(parent, text, at, width=.72, color='#243c4b') {
  const canvas = document.createElement('canvas'); canvas.width=384; canvas.height=96
  const ctx = canvas.getContext('2d')
  ctx.font='700 62px InquirySans, sans-serif'; ctx.fillStyle=color; ctx.textAlign='center';ctx.textBaseline='middle'; ctx.fillText(text,192,51)
  const map=new T.CanvasTexture(canvas);map.colorSpace=T.SRGBColorSpace
  const sprite=new T.Sprite(new T.SpriteMaterial({map,depthWrite:false})); sprite.position.set(...at);sprite.scale.set(width,width*.25,1);parent.add(sprite)
  return sprite
}
function plinth(parent,w,d,y=-1.34) {
  box(parent,[w,.14,d],mat(0xc5d3d6),[0,y,0])
  box(parent,[w-.06,.045,d-.06],mat(0xe9eef0),[0,y+.09,0])
  const grid=new T.GridHelper(9,24,0xc6d3d6,0xd5dfe1)
  grid.position.y=y-.075;parent.add(grid)
}
function makeWorld() {
  const scene=new T.Scene()
  scene.add(new T.HemisphereLight(0xf6fcff,0x9cafb8,1.86))
  const key=new T.DirectionalLight(0xfff7e7,2.45);key.position.set(-4,7,5);scene.add(key)
  const rim=new T.DirectionalLight(0xbfe7ff,1.12);rim.position.set(3,5,-4);scene.add(rim)
  return scene
}
function arrow(parent, height, material) {
  const a=new T.Group(); parent.add(a)
  cylinder(a,.034,height*.7,material,[0,height*.35,0],16)
  mesh(a,new T.ConeGeometry(.105,height*.30,16),material,[0,height*.85,0])
  return a
}

function thermal(scene) {
  plinth(scene,3.25,2.75)
  const base = -.95, rimY = .8
  const body=mat(palette.slate,{roughness:.34}), steel=mat(palette.steel,{metalness:.24})
  const glass=mat(0x7bbbd1,{transparent:true,opacity:.22,side:T.DoubleSide,depthWrite:false,roughness:.18})
  box(scene,[2.08,.2,1.85],body,[0,-1.13,0]); cylinder(scene,.93,.115,steel,[0,-.99,0])
  const heating=light(0xe66d36); ring(scene,.83,.023,heating,[0,-.925,0]);ring(scene,.68,.013,heating,[0,-.919,0])
  sphere(scene,.055,light(0xffa54d),[.69,-1.09,.935]);marking(scene,'50 W',[.39,-1.08,.98],.44,'#ffffff')
  mesh(scene,new T.CylinderGeometry(.94,.84,rimY-base,56,1,true),glass,[0,(rimY+base)/2,0])
  cylinder(scene,.845,.065,mat(0xb1d4df,{transparent:true,opacity:.58}),[0,base+.02,0])
  ring(scene,.94,.033,mat(0x83bdce),[0,rimY,0]);ring(scene,.84,.021,steel,[0,base+.06,0])
  const waterPaint=mat(0x49b3dd,{transparent:true,opacity:.47,depthWrite:false,roughness:.24})
  const waterBody=mesh(scene,new T.CylinderGeometry(.845,.806,1,56),waterPaint)
  const waterLip=ring(scene,.845,.012,mat(0x63c5e4,{transparent:true,opacity:.82}),[0,base,0])
  const icePaint=mat(0xc7edfa,{metalness:.06,roughness:.23})
  const cubes=[[-.37,-.31],[.22,-.30],[-.29,.27],[.37,.23]].map(([x,z],i)=>{
    const item=box(scene,[.43,.37,.41],icePaint,[x,0,z]);item.rotation.y=i*.31
    const edges=new T.LineSegments(new T.EdgesGeometry(item.geometry),new T.LineBasicMaterial({color:0x87beda}));item.add(edges)
    return item
  })
  // The red column starts at its bulb, which stays inside the sample.
  const probeX=.41, probeZ=-.04, bulbY=-.79
  cylinder(scene,.047,1.94,mat(0xf4f9f8,{transparent:true,opacity:.48,depthWrite:false}),[probeX,.156,probeZ])
  const mercury=light(0xe74c38);sphere(scene,.075,mercury,[probeX,bulbY,probeZ]);const column=rod(scene,[probeX,bulbY,probeZ],[probeX,.26,probeZ],.025,mercury)
  box(scene,[.19,.87,.038],mat(0xf5faf8),[probeX+.15,.89,probeZ-.04])
  for(let i=0;i<7;i++)box(scene,[i%2===0?.11:.07,.012,.012],body,[probeX+.151,.52+i*.12,probeZ-.016])
  rod(scene,[1.17,-1.25,-.61],[1.17,1.65,-.61],.04,steel)
  rod(scene,[1.17,1.24,-.61],[probeX,1.24,probeZ],.033,steel)
  return {
    update(state) {
      const height=.94*state.melted, waterY=base+.055+height
      waterBody.visible=waterLip.visible=height>.003;waterBody.scale.y=Math.max(.003,height);waterBody.position.y=base+.055+height/2;waterLip.position.y=waterY
      const remain=Math.cbrt(1-state.melted)
      for(const cube of cubes){cube.visible=remain>.018;cube.scale.setScalar(Math.max(.018,remain));cube.position.y=Math.max(base+.055+.19*remain,waterY-.14*remain)}
      segment(column,[probeX,bulbY,probeZ],[probeX,.34+((state.temperature+20)/30)*.68,probeZ])
      heating.color.setHex(state.time>=heatEnd?0x697e86:0xe8753e)
    },
    animate(t, state){if(state.playing)heating.color.setHSL(.053,.77,.51+.09*Math.sin(t*6));return state.playing},
  }
}

function optics(scene) {
  const cm=.064, axis=.45, endZ=0
  const rail=mat(palette.slate), steel=mat(palette.steel,{metalness:.25}), cream=mat(0xfaf9f0)
  plinth(scene,6,2.25)
  for(const z of [-.34,.34])box(scene,[5.9,.065,.092],steel,[0,-1.17,z])
  for(let u=-30;u<=45;u+=5){
    box(scene,[.015,.013,u%10===0?.17:.10],rail,[u*cm,-1.12,.48])
    if(u%10===0)marking(scene,String(Math.abs(u)),[u*cm,-1.00,.58],.20)
  }
  function carriage(parent,material) {
    box(parent,[.33,.105,.83],material,[0,-1.085,0]);box(parent,[.16,.14,.27],rail,[0,-.98,0])
  }
  const mount = new T.Group();scene.add(mount);carriage(mount,steel)
  rod(mount,[0,-.92,0],[0,axis-.69,0],.055,steel)
  ring(mount,.68,.047,rail,[0,axis,0],[0,Math.PI/2,0]);ring(mount,.625,.012,steel,[-.075,axis,0],[0,Math.PI/2,0])
  const lens=mesh(mount,new T.SphereGeometry(1,48,28),mat(0x7ed1d6,{transparent:true,opacity:.38,side:T.DoubleSide,depthWrite:false,roughness:.17}),[0,axis,0]);lens.scale.set(.135,.628,.628)
  rod(scene,[-2.17,axis,0],[2.95,axis,0],.009,light(0x79939e,{transparent:true,opacity:.48}))
  for(const x of [-2,-1,1,2].map(n=>n*focalLength*cm)){
    sphere(scene,.028,light(0xad721f),[x,axis,.005]);marking(scene,Math.abs(x)>cm*focalLength*1.1?'2F':'F',[x,axis-.19,.075],.29)
  }
  const object=new T.Group(),screen=new T.Group();scene.add(object,screen);carriage(object,mat(0xde9a53));carriage(screen,steel)
  rod(object,[0,-.93,0],[0,axis,0],.043,rail)
  const emitter=arrow(object,5*cm,light(palette.amber));emitter.position.y=axis
  const objectHit=box(object,[.26,.65,.24],light(0x000000,{visible:false}),[0,axis+.16,0]);objectHit.userData.handle='object'
  rod(screen,[0,-.92,0],[0,axis-.82,0],.04,steel)
  const frame=box(screen,[.105,1.66,1.06],rail,[0,axis-.12,0]);frame.userData.handle='screen'
  box(screen,[.115,1.55,.95],cream,[0,axis-.12,0]).userData.handle='screen'
  const projected=arrow(screen,5*cm,light(0x165b49));projected.position.set(-.064,axis,0)
  const virtual=arrow(scene,5*cm,light(0xba782c,{transparent:true,opacity:.58,depthWrite:false}));virtual.visible=false
  const rayColors=[palette.blue,palette.amber]
  const raySegments=rayColors.map(color=>[0,1].map(()=>cylinder(scene,.012,1,light(color),[0,0,0],10)))
  const dashed=rayColors.map(()=>Array.from({length:12},()=>cylinder(scene,.010,1,light(0xa46b30,{transparent:true,opacity:.66}),[0,0,0],8)))
  const particles=rayColors.map(color=>[0,1,2].map(()=>sphere(scene,.032,light(color),[0,0,0])))
  const world=([x,y])=>[x*cm,axis+y*cm,endZ+.012]
  let traces=[]
  return {
    hits:[objectHit, ...screen.children.filter(item=>item.userData.handle)],
    labels:[{key:'object',text:'物体',at:()=>[object.position.x,axis+.42,0],drag:true},{key:'screen',text:'光屏',at:()=>[screen.position.x,axis+.83,0],drag:true}],
    dragAxis(key,state){return key==='object'?{start:state.u, axis:[-cm,0,0]}:{start:state.screen,axis:[cm,0,0]}},
    change(key,value){return key==='object'?{u:objectDistances.reduce((best,u)=>Math.abs(u-value)<Math.abs(best-value)?u:best)}:{screen:T.MathUtils.clamp(Math.round(value),10,45)}},
    update({ optics: model }) {
      const { image, imageTip, paths, extensions }=model
      object.position.x=-image.u*cm;screen.position.x=image.screen*cm
      projected.visible=image.sharp;projected.scale.y=image.magnification??1
      virtual.visible=image.kind==='virtual'; if(virtual.visible){virtual.position.set(imageTip[0]*cm,axis+.002,0);virtual.scale.y=image.magnification}
      traces=paths.map(path=>path.map(world))
      traces.forEach((points,i)=>points.slice(1).forEach((p,k)=>segment(raySegments[i][k],points[k],p)))
      dashed.forEach((pieces,i)=>{
        const ext=extensions[i]
        pieces.forEach((piece,j)=>{
          piece.visible=Boolean(ext)
          if(ext){const a=v3(world(ext[0])),b=v3(world(ext[1]));segment(piece,a.clone().lerp(b,j/12).toArray(),a.lerp(b,(j+.51)/12).toArray())}
        })
      })
    },
    animate(t){
      traces.forEach((points,i)=>{
        const [a,b,c]=points.map(v3), inLength=a.distanceTo(b), outLength=b.distanceTo(c), total=inLength+outLength
        for(let k=0;k<3;k++){
          const length=((t*.57+k/3+i*.1)%1)*total
          particles[i][k].position.copy(length<inLength?a.clone().lerp(b,length/inLength):b.clone().lerp(c,(length-inLength)/outLength))
        }
      });return true
    },
  }
}

function buoyancy(scene) {
  const top=.14, bottom=-1.56, cm=.142, height=water.heightCm*cm, w=2.05, d=1.41
  plinth(scene,3.55,2.56,-1.71)
  const steel=mat(palette.steel,{metalness:.26}), rail=mat(palette.slate), glass=mat(0x79c3dc,{transparent:true,opacity:.32,depthWrite:false})
  const waterColor=mat(0x36a8d4,{transparent:true,opacity:.34,depthWrite:false,roughness:.24})
  box(scene,[w,.08,d],steel,[0,bottom,0]);box(scene,[w,.022,d],waterColor,[0,top,0]);box(scene,[w-.065,top-bottom,d-.065],waterColor,[0,(top+bottom)/2-.02,0])
  box(scene,[w,top-bottom+.21,.035],glass,[0,(top+bottom)/2+.09,-d/2]);box(scene,[.035,top-bottom+.21,d],glass,[-w/2,(top+bottom)/2+.09,0]);box(scene,[.035,top-bottom+.21,d],glass,[w/2,(top+bottom)/2+.09,0])
  for(const x of [-w/2,w/2])for(const z of [-d/2,d/2])rod(scene,[x,bottom,z],[x,top+.25,z],.029,steel)
  rod(scene,[-w/2,top,d/2],[w/2,top,d/2],.014,light(0x1376a2))
  box(scene,[.36,.10,.42],rail,[1.23,-1.58,-.63]);rod(scene,[1.23,-1.53,-.63],[1.23,1.96,-.63],.051,steel);rod(scene,[1.23,1.96,-.63],[0,1.96,0],.047,steel)
  const gauge=box(scene,[.37,.80,.23],mat(0xfaf8eb),[0,1.51,0]);gauge.renderOrder=1
  box(scene,[.073,.62,.09],rail,[0,1.51,.10]);const mark=box(scene,[.22,.023,.036],light(0xe14e33),[0,1.51,.167])
  for(let i=0;i<7;i++)box(scene,[i%2===0?.072:.05,.011,.025],rail,[.115,1.24+i*.09,.123])
  const rope=rod(scene,[0,1.09,0],[0,.85,0],.016,rail)
  const block=box(scene,[.55,height,.53],mat(0xa7bfc9,{roughness:.33,metalness:.22}),[0,top+height/2,0]);block.userData.handle='block'
  const dipped=box(scene,[.556,1,.536],mat(0x187fae,{transparent:true,opacity:.7,depthWrite:false}));dipped.renderOrder=3
  rod(scene,[1.12,top,.73],[1.12,top-10*cm,.73],.013,rail)
  const depthMark=box(scene,[.13,.02,.048],light(0xdb713a),[1.12,top,.74]);for(let spot=0;spot<=10;spot+=2.5)box(scene,[.065,.012,.018],rail,[1.12,top-spot*cm,.73])
  return {
    hits:[block],labels:[{key:'block',text:'铝块',drag:true,at:()=>[block.position.x,block.position.y,.3]},{key:'scale',text:'测力计',at:()=>[-.28,1.73,.11]}],
    dragAxis(_key,state){return {start:state.depth,axis:[0,-cm,0]}},
    change(_key,depth){return {depth:Math.round(T.MathUtils.clamp(depth,0,10)*10)/10}},
    update(state){
      const bottomOfBlock=top-state.depth*cm, submerged=Math.min(height,state.depth*cm)
      block.position.y=bottomOfBlock+height/2;dipped.visible=submerged>0;dipped.scale.y=Math.max(.002,submerged);dipped.position.y=bottomOfBlock+submerged/2
      segment(rope,[0,1.09,0],[0,bottomOfBlock+height,0]);mark.position.y=1.24+T.MathUtils.clamp(state.scale/3,0,1)*.54;depthMark.position.y=bottomOfBlock
    },
  }
}

const wireY=-.98
const wp=(x,z)=>[x,wireY,z]
function pathOf(points) {
  const path=new T.CurvePath()
  points.slice(1).forEach((point,i)=>path.add(new T.LineCurve3(v3(points[i]),v3(point))))
  return path
}
function circuitBench(scene) {
  plinth(scene,5.3,3.42)
  const blue=mat(palette.slate), steel=mat(palette.steel,{metalness:.32}), brass=mat(0xdca654,{metalness:.25})
  box(scene,[1.02,.36,.56],blue,[0,-.96,1.23]);box(scene,[.94,.055,.5],steel,[0,-.76,1.23]);marking(scene,'6 V',[0,-.75,1.53],.57)
  for(const x of [-.52,.52])cylinder(scene,.093,.11,mat(x<0?palette.amber:palette.slate),[x,-.97,1.22])
  const marker=ring(scene,.158,.021,light(0xa86123),[0,-.69,0]);const meter=marking(scene,'A',[0,-.63,0],.35)
  const layouts={}
  function topology(mode) {
    const group=new T.Group();scene.add(group)
    const plus=wp(-.52,1.22),minus=wp(.52,1.22),left=wp(-2.11,-.82),right=wp(2.11,-.82)
    function trace(points, material, n, hue) {
      points.slice(1).forEach((p,i)=>rod(group,points[i],p,.035,material))
      const curve=pathOf(points.map(([x,y,z])=>[x,y+.12,z]))
      return {curve, dots:Array.from({length:n},()=>sphere(group,.059,light(hue),points[0]))}
    }
    function resistor(name,x,z) {
      const item=cylinder(group,.141,.59,mat(name==='R₁'?0x58958e:0xc7a470),[x,wireY+.02,z]);item.rotation.z=Math.PI/2
      for(const [dx,col] of [[-.18,0x5a4039],[-.076,0x252b34],[.061,0x544039],[.22,0xe3bf65]]){const band=cylinder(group,.147,.052,mat(col),[x+dx,wireY+.02,z]);band.rotation.z=Math.PI/2}
      marking(group,name,[x,wireY+.35,z],.36)
    }
    let flow, anchors
    if(mode==='series'){
      flow=[trace([plus,wp(-2.11,1.22),left,right,wp(2.11,1.22),minus],blue,7,palette.gold)]
      resistor('R₁',-.65,-.82);resistor('R₂',.69,-.82)
      anchors={total:wp(-2.11,.43),first:wp(-1.33,-.82),second:wp(1.43,-.82)}
    }else{
      const a=wp(-1.81,-.13),b=wp(1.81,-.13),first=-1.11,second=.59
      flow=[trace([plus,wp(-1.81,1.22),a],blue,6,palette.gold),
        trace([a,wp(-1.81,first),wp(1.81,first),b],mat(palette.teal),4,0x79ead5),
        trace([a,wp(-1.81,second),wp(1.81,second),b],mat(palette.amber),2,0xffbb71),
        trace([b,wp(1.81,1.22),minus],blue,6,palette.gold)]
      resistor('R₁',0,first);resistor('R₂',0,second);sphere(group,.08,brass,a);sphere(group,.08,brass,b)
      anchors={total:wp(-1.43,1.22),first:wp(-.91,first),second:wp(-.91,second)}
    }
    for(const [key,position] of Object.entries(anchors)){const contact=cylinder(group,.088,.055,steel,position);contact.userData.handle=key}
    return {group,flow,anchors,hits:group.children.filter(item=>item.userData.handle)}
  }
  layouts.series=topology('series');layouts.parallel=topology('parallel')
  let current=layouts.series
  return {
    get hits(){return current.hits},
    labels:[['total','总路'],['first','R₁ 测点'],['second','R₂ 测点']].map(([key,text])=>({key,text,pick:true,at:()=>{const [x,y,z]=current.anchors[key];return [x,y+.27,z]}})),
    change(key){return {meter:key}},
    update(state){
      current=layouts[state.mode];layouts.series.group.visible=state.mode==='series';layouts.parallel.group.visible=state.mode==='parallel'
      const [x,y,z]=current.anchors[state.meter];marker.position.set(x,y+.04,z);meter.position.set(x,y+.49,z)
    },
    animate(t){
      for(const {curve,dots} of current.flow)dots.forEach((dot,i)=>curve.getPoint((t*.32+i/dots.length)%1,dot.position))
      return true
    },
  }
}

const scenes={
  'crystal-melting':{create:thermal, orbit:[-.35,.36,1], target:[.06,.13,0],distance:6.8},
  'convex-lens':{create:optics, orbit:[-.39,.37,1], target:[.18,-.19,0],distance:7.25},
  buoyancy:{create:buoyancy, orbit:[.37,.23,1], target:[.09,.17,0],distance:7.75},
  'series-parallel':{create:circuitBench, orbit:[-.30,.76,1], target:[0,-.87,0],distance:7.25},
}

function releaseScene(scene) {
  const resources=new Set()
  scene.traverse(object=>{
    if(object.geometry)resources.add(object.geometry)
    for(const material of [].concat(object.material??[])){resources.add(material);if(material.map)resources.add(material.map)}
  })
  for(const resource of resources)resource.dispose()
}

export function mountLabScene(host, initial, { onChange, onStatus, motion, theme }) {
  const config=scenes[host.dataset.labScene], viewport=host.querySelector('[data-canvas-host]'), layer=host.querySelector('[data-hotspots]')
  const canvas=document.createElement('canvas')
  let context
  try { context=canvas.getContext('webgl2',{antialias:true,alpha:false,powerPreference:'low-power'}) } catch { /* Keep the two-dimensional apparatus. */ }
  if(!config||!context){onStatus('fallback');return null}
  const scene=makeWorld(), camera=new T.PerspectiveCamera(34,1,.1,55), listeners=new AbortController()
  let renderer,visual,controls,observer,frame=0,active=false,enabled=true,state=initial,dragMode=false,dragging=null,frames=0,clock=0,last=0
  function schedule(){if(enabled&&active&&!frame)frame=requestAnimationFrame(draw)}
  const target=v3(config.target)
  const area=new T.Vector2()
  const raycast=new T.Raycaster()
  const screenPoint=p=>v3(p).project(camera)
  const outside=p=>Math.abs(p.x)>.97||Math.abs(p.y)>.91||p.z<-1||p.z>1
  const labels=[]
  function draw(now){
    frame=0;if(!enabled||!active)return
    // The first RAF timestamp can precede the initial synchronous draw.
    if(motion && last) clock+=T.MathUtils.clamp((now-last)/1000,0,.05)
    last=now
    controls.update()
    const animated=visual.animate?.(clock,state)
    renderer.render(scene,camera)
    host.dataset.renderCalls=String(renderer.info.render.calls);host.dataset.frames=String(++frames)
    host.dataset.camera=camera.position.toArray().map(n=>n.toFixed(3)).join(',')
    host.dataset.animationTime=clock.toFixed(3)
    for(const {spec,button} of labels){
      const point=screenPoint(spec.at()); button.hidden=outside(point)
      button.style.left=`${(point.x+1)*50}%`;button.style.top=`${(1-point.y)*50}%`
      if(spec.pick)button.setAttribute('aria-pressed',String(state.meter===spec.key))
    }
    if(motion&&animated)schedule();else last=0
  }
  function resize() {
    const {width,height}=host.getBoundingClientRect()
    if(!width||!height)return
    // Screen pixels, not the unscaled slide coordinates, keep software and mobile GPUs bounded.
    const ratio=Math.min(1.5,window.devicePixelRatio||1)
    const w=Math.ceil(width*ratio),h=Math.ceil(height*ratio)
    if(canvas.width!==w||canvas.height!==h)renderer.setSize(w,h,false)
    camera.aspect=width/height;camera.fov=Math.max(34,T.MathUtils.radToDeg(2*Math.atan(Math.tan(.48)/camera.aspect)));camera.updateProjectionMatrix();schedule()
  }
  function setView(next){
    const view=next==='reset'?'orbit':next
    const direction=view==='side'? v3(host.dataset.labScene==='series-parallel'?[0,.55,1]:[0,.015,1]) : view==='top'?v3([.001,1,.002]):v3(config.orbit)
    camera.position.copy(target).addScaledVector(direction.normalize(),config.distance);controls.target.copy(target);camera.lookAt(target);controls.update();schedule()
  }
  function beginDrag(event,key,position) {
    if(!dragMode||!visual.dragAxis||dragging||event.button!==0)return
    const spec=visual.dragAxis(key,state), start=screenPoint(position), probe=screenPoint(v3(position).add(v3(spec.axis)).toArray()), rect=canvas.getBoundingClientRect()
    const dx=(probe.x-start.x)*rect.width/2, dy=-(probe.y-start.y)*rect.height/2
    if(dx*dx+dy*dy<1)return
    dragging={key,x:event.clientX,y:event.clientY,dx,dy,start:spec.start,id:event.pointerId,element:event.currentTarget}
    controls.enabled=false;dragging.element.setPointerCapture(event.pointerId);event.preventDefault();event.stopImmediatePropagation()
  }
  function move(event){
    if(!dragging||event.pointerId!==dragging.id)return
    const {x,y,dx,dy,start,key}=dragging;const amount=((event.clientX-x)*dx+(event.clientY-y)*dy)/(dx*dx+dy*dy)
    onChange(visual.change(key,start+amount));event.preventDefault();event.stopImmediatePropagation()
  }
  function end(event){if(!dragging||(event&&event.pointerId!==dragging.id))return;const drag=dragging;dragging=null;if(drag.element.hasPointerCapture(drag.id))drag.element.releasePointerCapture(drag.id);controls.enabled=true}
  function status(status){host.dataset.webgl=status;host.classList.toggle('has-webgl',status==='ready');onStatus(status)}
  function on(element,name,listener,capture=false){element.addEventListener(name,listener,{signal:listeners.signal,capture})}
  try{
    renderer=new T.WebGLRenderer({canvas,context,antialias:true});renderer.outputColorSpace=T.SRGBColorSpace;renderer.toneMapping=T.ACESFilmicToneMapping
    visual=config.create(scene);visual.update(state)
    canvas.className='lab3d-canvas';canvas.setAttribute('aria-hidden','true');viewport.replaceChildren(canvas)
    controls=new OrbitControls(camera,canvas);controls.enablePan=false;controls.enableZoom=false;controls.maxPolarAngle=Math.PI*.54;controls.rotateSpeed=.72
    canvas.style.touchAction='pan-y';controls.addEventListener('change',schedule)
    for(const spec of visual.labels??[]){
      const button=document.createElement(spec.pick||spec.drag?'button':'span');button.className='scene-pin';button.textContent=spec.text
      if(spec.pick){button.type='button';on(button,'click',()=>onChange(visual.change(spec.key)))}
      if(spec.drag){button.type='button';button.tabIndex=-1;button.dataset.dragHandle=spec.key;on(button,'pointerdown',event=>beginDrag(event,spec.key,spec.at()),true);on(button,'pointermove',move);on(button,'pointerup',end);on(button,'pointercancel',end)}
      layer.append(button);labels.push({spec,button})
    }
    on(canvas,'pointerdown',event=>{
      if(event.button!==0||(!visual.hits?.length||(visual.dragAxis&&!dragMode)))return
      const r=canvas.getBoundingClientRect();area.set((event.clientX-r.left)/r.width*2-1,1-(event.clientY-r.top)/r.height*2);raycast.setFromCamera(area,camera)
      const hit=raycast.intersectObjects(visual.hits??[],false)[0]
      if(!hit)return
      if(visual.dragAxis)beginDrag(event,hit.object.userData.handle,hit.point.toArray())
      else if(event.pointerType!=='touch'){onChange(visual.change(hit.object.userData.handle));event.stopImmediatePropagation()}
    },true)
    on(canvas,'pointermove',move,true);on(canvas,'pointerup',end,true);on(canvas,'pointercancel',end,true)
    on(canvas,'webglcontextlost',()=>{enabled=false;cancelAnimationFrame(frame);frame=0;end();status('lost')})
    observer=new ResizeObserver(resize);observer.observe(host)
    active=true;scene.background=new T.Color(theme==='dark'?0x243645:0xeaf0f0);setView('orbit');resize();cancelAnimationFrame(frame);frame=0;draw(performance.now());status('ready')
    return {
      update(next){if(!enabled)return;state=next;visual.update(state);schedule()},
      setActive(next){const value=next&&enabled;if(active===value)return;active=value;if(!active){end();cancelAnimationFrame(frame);frame=last=0}else{resize();schedule()}},
      resize(){if(active&&enabled)resize()},
      setMotion(next){motion=next;last=0;schedule()},
      setTheme(next){if(theme===next)return;theme=next;scene.background.setHex(theme==='dark'?0x243645:0xeaf0f0);schedule()},
      setView,
      setDirectMode(next){dragMode=next;canvas.style.touchAction=next?'none':'pan-y';host.classList.toggle('is-dragging',next);if(next)setView('side');else end()},
      dispose(){enabled=false;cancelAnimationFrame(frame);listeners.abort();observer.disconnect();controls.dispose();releaseScene(scene);renderer.dispose();viewport.replaceChildren();layer.replaceChildren()},
    }
  }catch{
    enabled=false;cancelAnimationFrame(frame);listeners.abort();observer?.disconnect();controls?.dispose();releaseScene(scene);renderer?.dispose();viewport.replaceChildren();layer.replaceChildren();status('fallback');return null
  }
}
