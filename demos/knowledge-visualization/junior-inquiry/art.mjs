import { buoyancyPlot, buoyancyX, buoyancyY, circuitAt, depths, heatPlot, heatSamples, heatingAt, heatX, heatY, immersionAt, lensRaysAt, water, waterDrawing } from './model.mjs'

const h = (value, places = 1) => Number(value).toFixed(places)
let svgId = 0
const nextSvgId = prefix => `${prefix}-${++svgId}`

function diagram(viewBox, title, body) {
  return `<svg class="physics-svg" viewBox="${viewBox}" role="img" aria-label="${title}"><title>${title}</title>${body}</svg>`
}

export function thermalArt(seconds = 418) {
  const state = heatingAt(seconds), waterY = 245 - state.melted * 100, ice = Math.cbrt(1 - state.melted)
  const insideLeft = y => 115 + (y - 77) * .14
  const insideRight = y => 339 - (y - 77) * .14
  return diagram('0 0 460 330', `烧杯与温度计：${state.phase}，${state.temperature.toFixed(1)} 摄氏度。`, `
    <path d="M115 77h224l-22 157q-3 16-20 16H157q-17 0-20-16z" class="glass"/>
    ${state.melted > 0 ? `<path d="M ${insideLeft(waterY)} ${waterY} H ${insideRight(waterY)} L 315 245 H 139z" class="water"/>` : ''}
    ${ice > .02 ? [175,216,261].map((x,i) => `<rect x="-14" y="-13" width="28" height="26" rx="3" transform="translate(${x},${Math.min(226,waterY)-7+i*4}) rotate(${-18+i*13}) scale(${ice})" fill="var(--panel)" stroke="var(--blue)" stroke-width="2"/>`).join('') : ''}
    <rect x="103" y="251" width="245" height="24" rx="4" fill="var(--ink)"/><path d="M129 251h192" class="heat"/>
    <path d="M296 52v153a10 10 0 1 1-12 0V52a6 6 0 0 1 12 0z" fill="var(--panel)" stroke="var(--ink)" stroke-width="2"/>
    <path d="M290 210V ${159-(state.temperature+20)*2.6}" stroke="var(--orange)" stroke-width="4" stroke-linecap="round"/>
    <path d="M309 60h12m-12 20h12m-12 20h12m-12 20h12m-12 20h12" class="axis"/>
    <text x="336" y="102" class="svg-strong">温度计</text><text x="120" y="54" class="svg-accent">${state.phase}</text><text x="120" y="303">恒功率 50 W · 理想加热</text>`)
}

export function lensArt(u = 30, screen = 15) {
  const { image, tip, imageTip, paths, extensions } = lensRaysAt(u,screen)
  const x = cm => 268 + cm * 5.6, y = cm => 136 - cm * 5.6
  const path = points => points.map(([dx,dy],i) => `${i?'L':'M'}${x(dx)} ${y(dy)}`).join(' ')
  function arrow([dx,dy],cls) {
    const end=y(dy), wing=dy>0?8:-8, xx=x(dx)
    return `<path d="M ${xx} ${y(0)} V ${end} m-7 ${wing} l7 ${-wing} l7 ${wing}" class="${cls}"/>`
  }
  return diagram('0 0 590 300', `凸透镜：物距 ${u} 厘米、屏距 ${screen} 厘米，${image.label}。`, `
    <path d="M50 136H555" class="axis"/><path d="M268 56q-29 80 0 160 29-80 0-160Z" class="glass"/>
    ${[-20,-10,10,20].map(k => `<path d="M ${x(k)} 131v10" class="axis"/><text x="${x(k)}" y="160" text-anchor="middle">${Math.abs(k)===10?'F':'2F'}</text>`).join('')}
    <path d="M ${x(screen)} 71V216" stroke="${image.sharp?'var(--teal)':'var(--muted)'}" stroke-width="4"/><text x="${x(screen)}" y="235" text-anchor="middle">光屏</text>
    ${paths.map((p,i) => `<path class="${i?'ray-alt':'ray'}" d="${path(p)}"/>`).join('')}
    ${extensions.map(p => `<path class="extension" d="${path(p)}"/>`).join('')}
    ${arrow(tip,'solid-physics')}<text x="${x(tip[0])}" y="${y(tip[1])-15}" text-anchor="middle" class="svg-strong">物体</text>
    ${imageTip ? `${arrow(imageTip,image.kind==='virtual'?'extension':'solid-physics')}<text x="${x(imageTip[0])}" y="${y(imageTip[1])+(imageTip[1]>0?-12:21)}" text-anchor="middle" class="svg-accent">${image.kind==='virtual'?'虚像':'实像'}</text>` : ''}
    <text x="268" y="41" text-anchor="middle" class="svg-strong">透镜</text><text x="52" y="284">f = 10 cm　·　u = ${u} cm　·　${image.label}</text>`)
}

export function waterArt(depth = 0) {
  const { surface,units } = waterDrawing, state = immersionAt(depth), blockY = surface+(depth-water.heightCm)*units
  const labelY = depth > 0 ? surface+depth*units*.5+4 : surface-6
  return diagram('0 0 440 350', `底面深度 ${h(depth)} 厘米，测力计读数 ${h(state.scale,3)} 牛。`, `
    <path d="M60 95V314h265V95" class="solid-physics"/><path d="M62 ${surface}h261v${312-surface}H62z" class="water"/>
    <rect x="156" y="20" width="58" height="75" rx="9" class="screen-shape"/><path d="M184 97v${Math.max(0,blockY-97)}" class="solid-physics"/>
    <text x="224" y="58" class="svg-strong">${h(state.scale,3)} N</text>
    <rect x="148" y="${blockY}" width="74" height="40" rx="5" fill="var(--soft-amber)" stroke="var(--amber)" stroke-width="2"/>
    ${depth>0?`<path d="M150 ${Math.max(surface,blockY+2)}h70V ${Math.max(surface,blockY+38)}h-70z" fill="var(--blue)" opacity=".28"/>`:''}
    <text x="184" y="${blockY+25}" text-anchor="middle" class="svg-strong">铝块</text><path d="M53 ${surface}h281" class="ray"/><text x="281" y="${surface-9}" class="svg-accent">水面</text>
    <path d="M347 ${surface}v${depth*units}" class="ray-alt"/><text x="355" y="${labelY}">${h(depth)} cm</text>
    <text x="64" y="337">V排 = ${h(state.volume*1e6,0)} cm³</text>`)
}

export function circuitArt(mode = 'series', meter = 'total') {
  const parallel = mode === 'parallel', y = parallel ? 145 : 83
  const r = (x,cy,name) => `<rect x="${x-36}" y="${cy-14}" width="72" height="28" rx="4" class="screen-shape"/><text x="${x}" y="${cy+5}" text-anchor="middle" class="svg-strong">${name}</text>`
  const locations = parallel ? {total:[119,145],first:[176,83],second:[176,203]} : {total:[80,143],first:[152,83],second:[393,83]}
  const [mx,my] = locations[meter]
  return diagram('0 0 500 282', `6 V 电源和 R1、R2 的${parallel?'并联':'串联'}电路。`, `
    <path d="M80 193V ${y} H ${parallel?157:429} M ${parallel?343:429} ${y} H429V230H80v-22" class="solid-physics"/>
    <path d="M61 193h38 M70 208h20" class="ray-alt"/><text x="50" y="187">+</text><text x="42" y="229">6 V</text>
    ${parallel ? `<path d="M157 145V83H343V145v58H157V145" class="solid-physics"/>${r(250,83,'R₁')}${r(250,203,'R₂')}<circle cx="157" cy="145" r="5" fill="var(--teal)"/><circle cx="343" cy="145" r="5" fill="var(--teal)"/>` : `${r(215,83,'R₁')}${r(330,83,'R₂')}`}
    <path d="M92 ${y}h15m-6-5 6 5-6 5" fill="none" stroke="var(--blue)" stroke-width="2.5"/>
    <circle cx="${mx}" cy="${my}" r="12" fill="var(--panel)" stroke="var(--amber)" stroke-width="2"/><text x="${mx}" y="${my+5}" text-anchor="middle" class="svg-strong">A</text><text x="250" y="266" text-anchor="middle" class="svg-accent">${parallel?'两条支路，共用两个节点':'两个电阻，一条闭合通路'}</text>`)
}

function lineChart({ key,title,plot,x,y,axisX,ticksX,ticksY,samples,valueLabel,initial }) {
  const id = nextSvgId(`${key}-chart`), {left,right,top,bottom} = plot
  const pointPath = samples.map(([tx,ty],i) => `${i?'L':'M'}${x(tx)} ${y(ty)}`).join(' ')
  const [cx,cy] = [x(initial[0]),y(initial[1])]
  return `<svg class="chart-svg" viewBox="0 0 680 323" role="group" aria-labelledby="${id}" data-line-chart="${key}"><title id="${id}">${title}</title>
    ${ticksY.map(([v,label]) => `<path class="chart-grid" d="M ${left} ${y(v)} H ${right}"/><text x="${left-10}" y="${y(v)+7}" text-anchor="end">${label}</text>`).join('')}
    ${ticksX.map(v => `<path class="chart-grid" d="M ${x(v)} ${bottom} v8"/><text x="${x(v)}" y="${bottom+27}" text-anchor="middle">${v}</text>`).join('')}
    <path class="chart-axis" d="M ${left} ${top} V ${bottom} H ${right}"/><text x="${(left+right)/2}" y="318" text-anchor="middle">${axisX}</text>
    <path class="chart-path" d="${pointPath}"/><path class="chart-crosshair" data-crosshair d="M ${cx} ${top} V ${bottom}"/>
    <rect class="chart-sweep" x="${left}" y="${top}" width="${right-left}" height="${bottom-top}"/>
    ${samples.map(([a,b]) => `<circle class="chart-point-hit" cx="${x(a)}" cy="${y(b)}" r="21" tabindex="0" role="button" aria-label="${valueLabel(a,b)}" data-tooltip="${valueLabel(a,b)}" data-model-sample="${a}"/><circle class="chart-point" cx="${x(a)}" cy="${y(b)}" r="7"/>`).join('')}
    <circle data-chart-cursor class="chart-cursor" cx="${cx}" cy="${cy}" r="11"/></svg>`
}

export function heatingChart() {
  const samples = heatSamples.map(t => [t,heatingAt(t).temperature])
  return lineChart({key:'thermal',title:'温度随时间：84 至 752 秒保持 0 摄氏度',plot:heatPlot,x:heatX,y:heatY,axisX:'模型时间 / s',ticksX:heatSamples,ticksY:[[-20,'−20'],[0,'0 °C'],[10,'10']],samples,valueLabel:(t,temp)=>`${t} s · ${temp} °C · 熔化 ${Math.round(heatingAt(t).melted*100)}%`,initial:[418,0]})
}

export function buoyancyChart() {
  const samples = depths.map(d => [d,immersionAt(d).force])
  return lineChart({key:'buoyancy',title:'浮力随底面深度：5 至 10 厘米保持 0.98 牛',plot:buoyancyPlot,x:buoyancyX,y:buoyancyY,axisX:'底面深度 / cm',ticksX:depths,ticksY:[[0,'0 N'],[.49,'0.49'],[.98,'0.98']],samples,valueLabel:(d,f)=>`${d} cm · ${f.toFixed(3)} N`,initial:[0,0]})
}

export function circuitChart() {
  const titleId = nextSvgId('circuit-chart')
  const labels = ['总路','经过 R₁','经过 R₂']
  const x = 115, start = 51, factor = 385, bottom = 270
  const series = ['series','parallel'].map((mode,i) => {
    const state = circuitAt(mode)
    return [i?'并联':'串联',[state.total,state.first,state.second],i?'chart-bar-two':'chart-bar-one']
  })
  const bars = series.map(([name, values, cls], s) => values.map((value,i) => {
    const y = 64+i*66+s*23, w = value*factor, label = `${value.toFixed(2)} A`
    return `<path class="${cls}" d="M ${x} ${y} h ${w-5} q5 0 5 5 v8 q0 5 -5 5 H ${x} Z"/><rect class="chart-bar-hit" x="${x}" y="${y-2}" width="${w}" height="22" tabindex="0" role="img" aria-label="${name} · ${labels[i]}：${label}" data-tooltip="${name} · ${labels[i]} · ${label}"/>${i===0?`<text x="${x+w+9}" y="${y+14}" class="chart-value">${label}</text>`:''}`
  }).join('')).join('')
  return `<svg class="chart-svg circuit-chart" viewBox="0 0 560 313" role="group" aria-labelledby="${titleId}"><title id="${titleId}">串联与并联电流比较：串联均为 0.20 安；并联依次为 0.90、0.60、0.30 安。</title>
    <defs><pattern id="circuit-fill-blue" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8" fill="var(--blue)"/><path d="M-2 8 8-2M4 10 10 4" stroke="var(--paper)" stroke-width="2"/></pattern><pattern id="circuit-fill-orange" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8" fill="var(--orange)"/><path d="M-2-2 8 8M4-2 10 4" stroke="var(--paper)" stroke-width="2"/></pattern></defs>
    ${[0,.3,.6,.9].map(v=>`<path class="chart-grid" d="M${x+v*factor} ${start}V${bottom}"/><text x="${x+v*factor}" y="37" text-anchor="middle">${v.toFixed(1)}</text>`).join('')}
    <path class="chart-axis" d="M${x} ${start}V${bottom}H514"/>
    ${labels.map((label,i)=>`<text x="${x-11}" y="${91+i*66}" text-anchor="end">${label}</text>`).join('')}
    <text x="315" y="302" text-anchor="middle">电流 I（A）</text>${bars}</svg>`
}
