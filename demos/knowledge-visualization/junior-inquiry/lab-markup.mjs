import { buoyancyChart, circuitArt, heatingChart, lensArt, thermalArt, waterArt } from './art.mjs'
import { circuitAt, defaultScreen, depths, heatEnd, heatSamples, heatingAt, immersionAt, immersionNames, imagingAt, objectDistances } from './model.mjs'

export const escapeHtml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
export const dataRows = (headers, rows) => `<div class="data-table-wrap"><table class="data-table"><caption class="visually-hidden">模型数值表</caption><thead><tr>${headers.map(h => `<th scope="col">${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
export const thermalRows = () => heatSamples.map(time => {
  const state = heatingAt(time)
  return [`${time} s`, `${state.temperature.toFixed(0)} °C`, `${Math.round(state.melted * 100)}%`, `${(state.energy / 1000).toFixed(1)} kJ`]
})
export const buoyancyRows = () => depths.map((depth, index) => {
  const state = immersionAt(depth)
  return [immersionNames[index], `${depth} cm`, `${Math.round(state.volume * 1e6)} cm³`, `${state.force.toFixed(3)} N`, `${state.scale.toFixed(3)} N`]
})
export const lensRows = () => objectDistances.map(u => {
  const state = imagingAt(u)
  return [`${u}`, state.v === null ? '无有限像' : `${state.v < 0 ? '−' : ''}${Math.abs(state.v)} cm`, state.kind === 'parallel' ? '平行出射' : state.label, state.size, state.kind === 'real' ? `可，屏距 ${state.v} cm` : '不可']
})
export const circuitRows = () => [['total', '总路'], ['first', '经过 R₁'], ['second', '经过 R₂']].map(([key, name]) => [name, ...['series','parallel'].map(mode => `${circuitAt(mode)[key].toFixed(2)} A`)])

const readout = (id, label, value, unit = '') => `<div class="readout"><span class="readout-label">${label}</span><output class="readout-value" id="${id}">${value}${unit ? `<small> ${unit}</small>` : ''}</output></div>`
const slider = (id, label, value, min, max, step, unit) => `<div class="lab-range"><label for="${id}">${label}</label><span><input id="${id}" class="slider" type="range" min="${min}" max="${max}" step="${step}" value="${value}"><output id="${id}-label" for="${id}">${value} ${unit}</output></span></div>`
const presets = (label, key, items, initial) => `<div class="lab-segment" role="group" aria-label="${label}">${items.map(([value, name]) => `<button type="button" data-${key}="${value}" aria-pressed="${value === initial}">${name}</button>`).join('')}</div>`
const collapsedTable = (headers, rows) => `<details class="lab-data"><summary>读数表</summary>${dataRows(headers, rows)}</details>`

function bench(id, title, fallback, legend) {
  const drag = id === 'convex-lens' || id === 'buoyancy'
  const side = id === 'series-parallel' ? '接线图' : '正视'
  return `<div class="lab-workbench" data-bench>
    <div class="scene-toolbar" role="group" aria-label="实验视角">
      <span class="scene-tag" data-scene-status>二维示意</span>
      <div class="lab-segment scene-views"><button type="button" data-scene-view="orbit" aria-pressed="true">透视</button><button type="button" data-scene-view="side" aria-pressed="false">${side}</button><button type="button" data-scene-view="top" aria-pressed="false">俯视</button></div>
      ${drag ? '<button type="button" class="scene-btn" data-action="scene-drag" aria-pressed="false">拖动装置</button>' : ''}
      <button type="button" class="scene-btn scene-reset" data-scene-view="reset" title="重置视角" aria-label="重置视角">↺</button>
    </div>
    <figure class="lab-viewport" data-lab-scene="${id}" aria-label="${title}">
      <div class="scene-canvas-host" data-canvas-host></div><div class="scene-fallback">${fallback}</div>
      <div class="scene-hotspots" data-hotspots></div>
    </figure>
    <p class="scene-legend">${legend}</p>
  </div>`
}

const status = (id, text) => `<p class="lab-status" id="${id}" role="status">${text}</p>`
const shell = (id, graphic, controls) => `<div class="lab-layout lab-${id}">${graphic}<aside class="lab-console" aria-label="实验控制与读数">${controls}</aside></div>`

function thermalLab() {
  return shell('thermal', bench('crystal-melting', '冰、水和温度计', thermalArt(418), '冰块体积随剩余冰的质量变化；水量随熔化比例增加。'), `
    <div class="lab-console-head"><h3>加热过程</h3><p>100 g 冰 · −20 °C 起始 · 50 W</p></div>
    <div class="lab-segment" role="group" aria-label="模型播放"><button type="button" data-action="thermal-play" aria-pressed="false">播放</button><button type="button" data-action="thermal-step">＋42 s</button><button type="button" data-action="thermal-restart">从头开始</button><span class="lab-rate">80 倍速</span></div>
    ${slider('thermal-time', '模型时间', 418, 0, heatEnd, 1, 's')}
    ${presets('熔化取样时间','thermal-sample',heatSamples.map(t => [t, `${t}`]),418)}
    <div class="readout-grid">${readout('thermal-temp','温度','0.0','°C')}${readout('thermal-fraction','已熔化',50,'%')}${readout('thermal-energy','吸收热量','20.9','kJ')}</div>
    <div class="lab-chart"><div class="lab-chart-head"><h4>温度—时间</h4>${collapsedTable(['时间','温度','已熔化','吸收热量'],thermalRows())}</div>${heatingChart()}</div>
    ${status('thermal-state','冰水共存 · 0 °C；冰继续熔化。')}`)
}

function lensLab() {
  return shell('lens', bench('convex-lens', '凸透镜、主光线和光屏', lensArt(30,defaultScreen), '<span class="ray-key">入射时平行于主轴</span><span class="ray-key ray-center">经过光心</span><span class="ray-key ray-dashed">虚像反向延长线</span>'), `
    <div class="lab-console-head"><h3>成像条件</h3><p>理想薄透镜 · 焦距 f = 10 cm</p></div>
    <label class="lab-label" for="lens-distance">物距 u（cm）</label>
    <select class="visually-hidden" tabindex="-1" id="lens-distance">${objectDistances.map(u => `<option value="${u}">${u} cm</option>`).join('')}</select>
    ${presets('物距（cm）','lens-sample',objectDistances.map(u => [u, `${u}`]),30)}
    ${slider('lens-screen', '光屏距透镜', defaultScreen, 10, 45, 1, 'cm')}
    <div class="readout-grid">${readout('lens-image-distance','像距 v','15.0','cm')}${readout('lens-image-size','大小与方向','缩小·倒立')}${readout('lens-screen-sharp','光屏','清晰')}</div>
    ${status('lens-note',escapeHtml(imagingAt(30,defaultScreen).screenNote))}
    <div class="lab-optics-note"><strong id="lens-image-badge">倒立实像</strong><p>先判断光线是否真的会聚，再判断光屏是否在会聚的位置。</p>${collapsedTable(['物距 u','像距 v','光线与像','大小','光屏'],lensRows())}</div>`)
}

function buoyancyLab() {
  return shell('buoyancy', bench('buoyancy', '盛水容器、铝块和弹簧测力计', waterArt(0), '蓝色部分表示浸入水中的体积；h 从水面量到铝块底面。'), `
    <div class="lab-console-head"><h3>称重法</h3><p>270 g · 100 cm³ · 同一缸水</p></div>
    ${slider('buoyancy-depth', '铝块底面深度 h', 0, 0, 10, 0.1, 'cm')}
    ${presets('选取深度（cm）','depth-sample',depths.map(h => [h, `${h} cm`]),0)}
    <div class="readout-grid">${readout('buoyancy-volume','排水体积',0,'cm³')}${readout('buoyancy-force','浮力','0.000','N')}${readout('buoyancy-scale','测力计','2.646','N')}</div>
    <div class="lab-chart"><div class="lab-chart-head"><h4>深度—浮力</h4>${collapsedTable(['状态','深度','排水体积','浮力','拉力'],buoyancyRows())}</div>${buoyancyChart()}</div>
    ${status('buoyancy-state','物块底面刚到水面，排水体积为 0。')}`)
}

function circuitLab() {
  return shell('circuit', bench('series-parallel', '6 V 电源和两个电阻的电路', circuitArt('series'), '亮点示意常规电流方向，不代表电子的真实速度。'), `
    <div class="lab-console-head"><h3>电流测点</h3><p>6 V · R₁ = 10 Ω · R₂ = 20 Ω</p></div>
    ${presets('电路连接方式','circuit-mode',[['series','串联'],['parallel','并联']],'series')}
    <label class="lab-label" for="circuit-meter">电流表位置</label>
    <select class="lab-select" id="circuit-meter"><option value="total">总路</option><option value="first">经过 R₁</option><option value="second">经过 R₂</option></select>
    <div class="readout-grid circuit-readouts">${readout('circuit-current','所选位置电流','0.20','A')}${readout('circuit-voltage','电压关系','U₁ + U₂ = 6.0 V')}</div>
    ${status('circuit-context','单一闭合通路，各处电流相等。')}
    <div class="lab-optics-note"><strong id="circuit-mode-label">串联</strong><p id="circuit-equation">I总 = I₁ = I₂ = 0.20 A</p>${collapsedTable(['测点','串联','并联'],circuitRows())}</div>`)
}

const labs = { 'crystal-melting': thermalLab, 'convex-lens': lensLab, buoyancy: buoyancyLab, 'series-parallel': circuitLab }
export const labMarkup = id => labs[id]()
