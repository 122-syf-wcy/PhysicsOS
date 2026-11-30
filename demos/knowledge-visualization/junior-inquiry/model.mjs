// Small, deterministic teaching models. Units at this boundary are the units shown on the slides.
export const heat = Object.freeze({ mass: 0.1, power: 50, iceHeat: 2100, waterHeat: 4200, latentHeat: 334000, start: -20, end: 10 })
export const meltStart = heat.mass * heat.iceHeat * -heat.start / heat.power
export const meltEnd = meltStart + heat.mass * heat.latentHeat / heat.power
export const heatEnd = meltEnd + heat.mass * heat.waterHeat * heat.end / heat.power
export const heatSamples = [0, meltStart, (meltStart + meltEnd) / 2, meltEnd, heatEnd]

export function heatingAt(seconds) {
  const time = Math.max(0, Math.min(heatEnd, seconds))
  const temperature = time < meltStart ? heat.start + time * heat.power / (heat.mass * heat.iceHeat)
    : time <= meltEnd ? 0 : (time - meltEnd) * heat.power / (heat.mass * heat.waterHeat)
  const melted = Math.max(0, Math.min(1, (time - meltStart) / (meltEnd - meltStart)))
  const phase = time < meltStart ? '固态冰' : time === meltStart ? '开始熔化' : time < meltEnd ? '冰水共存' : time === meltEnd ? '刚好熔完' : '液态水'
  return { time, temperature, melted, phase, energy: heat.power * time }
}

export const heatPlot = Object.freeze({ left: 64, right: 630, top: 36, bottom: 265, min: -20, max: 12 })
export const heatX = t => heatPlot.left + t / heatEnd * (heatPlot.right - heatPlot.left)
export const heatY = temp => heatPlot.bottom - (temp - heatPlot.min) / (heatPlot.max - heatPlot.min) * (heatPlot.bottom - heatPlot.top)

export const focalLength = 10
export const objectDistances = [30, 20, 15, 10, 5]
export const defaultScreen = 15

export function imagingAt(u, screen = defaultScreen) {
  if (u === focalLength) return { u, screen, v: null, magnification: null, kind: 'parallel', label: '无有限像', size: '—', sharp: false, screenNote: '出射光平行，移动光屏也找不到清晰像。' }
  const v = Math.round(focalLength * u / (u - focalLength) * 1e8) / 1e8
  const magnification = -v / u
  const kind = v > 0 ? 'real' : 'virtual'
  const size = Math.abs(magnification) === 1 ? '等大' : Math.abs(magnification) > 1 ? '放大' : '缩小'
  const sharp = kind === 'real' && Math.abs(screen - v) < 1e-8
  const screenNote = kind === 'virtual' ? '从透镜右侧迎着出射光看能见虚像；光屏接不到。' : sharp ? '光屏位于像面，接到清晰实像。' : '有实像，但光屏不在像面，不能得到清晰像。'
  return { u, screen, v, magnification, kind, label: kind === 'real' ? '倒立实像' : '正立虚像', size, sharp, screenNote }
}

// Thin-lens principal rays in the X/Y plane, in cm. Height is positive up.
export function lensRaysAt(u, screen = defaultScreen) {
  const image = imagingAt(u, screen)
  const height = 5
  const tip = [-u, height]
  const imageTip = image.v === null ? null : [image.v, height * image.magnification]
  const outgoing = [[height, -height / focalLength], [0, -height / u]]
  const paths = outgoing.map(([atLens, slope]) => {
    const endX = Math.min(48, slope < 0 ? (-23 - atLens) / slope : 48)
    return [tip, [0, atLens], [endX, atLens + endX * slope]]
  })
  return { image, tip, imageTip, paths, extensions: image.kind === 'virtual' ? paths.map(([, lens]) => [lens, imageTip]) : [] }
}

export const buoyancyPlot = Object.freeze({ left: 64, right: 615, top: 35, bottom: 257 })
export const buoyancyX = depth => buoyancyPlot.left + depth / 10 * (buoyancyPlot.right - buoyancyPlot.left)
export const buoyancyY = force => buoyancyPlot.bottom - force / 1.1 * (buoyancyPlot.bottom - buoyancyPlot.top)
export const water = Object.freeze({ density: 1000, mass: 0.270, volumeCm3: 100, heightCm: 5, g: 9.8 })
export const depths = [0, 2.5, 5, 10]
export const immersionNames = ['未浸入', '浸一半', '刚浸没', '再下移']
export const waterDrawing = Object.freeze({ surface: 178, units: 8 })

export function immersionAt(depthCm) {
  const volumeCm3 = water.volumeCm3 * Math.min(1, Math.max(0, depthCm / water.heightCm))
  const volume = volumeCm3 / 1e6
  const force = water.density * water.g * volume
  const weight = water.mass * water.g
  return { depth: depthCm, volume, force, weight, scale: weight - force }
}

export const circuit = Object.freeze({ source: 6, r1: 10, r2: 20 })
export const meterPositions = [ ['total', '干路'], ['first', '经过 R₁'], ['second', '经过 R₂'] ]

export function circuitAt(mode) {
  const { source, r1, r2 } = circuit
  if (mode === 'parallel') {
    const first = source / r1
    const second = source / r2
    return { total: first + second, first, second, voltage1: source, voltage2: source }
  }
  const total = source / (r1 + r2)
  return { total, first: total, second: total, voltage1: total * r1, voltage2: total * r2 }
}
