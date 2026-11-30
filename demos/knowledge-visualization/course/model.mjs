export const WINDOW_MS = 10
export const PLOT_GEOMETRY = { width: 1120, height: 430, left: 90, right: 1080, top: 56, bottom: 324 }

export function harmonicCoefficients(kind = 'pure') {
  const raw = kind === 'compound' ? [0, 1, 0.35, 0.2] : [0, 1]
  const norm = Math.sqrt(raw.reduce((sum, value) => sum + value * value, 0))
  return raw.map(value => value / norm)
}

export function waveValue(timeMs, model) {
  const coefficients = harmonicCoefficients(model.kind)
  const phase = 2 * Math.PI * model.frequency * timeMs / 1000
  return model.amplitude * coefficients.reduce((value, coefficient, harmonic) => value + coefficient * Math.sin(harmonic * phase), 0)
}

export function cyclesInWindow(frequency, milliseconds = WINDOW_MS) {
  return frequency * milliseconds / 1000
}

export function frequencyFromCount(count, seconds) {
  if (!Number.isFinite(count) || !Number.isFinite(seconds) || count < 0 || seconds <= 0) throw new RangeError('Invalid count or duration')
  return count / seconds
}

export function hearingCategory(frequency) {
  if (!Number.isFinite(frequency) || frequency <= 0) return 'none'
  if (frequency < 20) return 'infra'
  if (frequency > 20000) return 'ultra'
  return 'audible'
}

export function normalizedExperiment(id, input) {
  const value = Number(input)
  if (!Number.isFinite(value)) return null
  if (id === 'pitch') return Math.max(200, Math.min(800, Math.round(value / 50) * 50))
  if (id === 'amplitude') return Math.max(0.2, Math.min(0.8, Math.round(value * 10) / 10))
  return null
}

export function signedValue(value) {
  if (Math.abs(value) < 0.0005) return '0.000'
  return `${value < 0 ? '−' : '+'}${Math.abs(value).toFixed(3)}`
}

export function plotCoordinates(time, value, geometry = PLOT_GEOMETRY) {
  return {
    x: geometry.left + (geometry.right - geometry.left) * time / WINDOW_MS,
    y: (geometry.top + geometry.bottom) / 2 - value * (geometry.bottom - geometry.top) / 2,
  }
}

export function curvePath(model, geometry = PLOT_GEOMETRY) {
  let path = ''
  for (let index = 0; index <= 800; index += 1) {
    const time = index / 800 * WINDOW_MS
    const { x, y } = plotCoordinates(time, waveValue(time, model), geometry)
    path += `${index === 0 ? 'M' : 'L'}${x.toFixed(3)},${y.toFixed(3)} `
  }
  return path
}

export function plotGeometry(spec) {
  return spec.compact ? { width: 520, height: 350, left: 68, right: 484, top: 60, bottom: 260 } : PLOT_GEOMETRY
}

// All labels here are fixed model vocabulary; user observation text never enters SVG markup.
export function graphSVG(spec) {
  const g = plotGeometry(spec)
  const x = time => plotCoordinates(time, 0, g).x
  const y = value => plotCoordinates(0, value, g).y
  let drawing = `<svg viewBox="0 0 ${g.width} ${g.height}" role="group" aria-label="相对位移与时间的模型曲线" class="wave-svg">`
  for (const value of [-1, 0, 1]) {
    drawing += `<line class="${value === 0 ? 'axis' : 'grid'}" x1="${g.left}" x2="${g.right}" y1="${y(value)}" y2="${y(value)}"/><text class="axis-label" x="${g.left - 24}" y="${y(value) + 11}" text-anchor="end">${value === -1 ? '−1' : value}</text>`
  }
  for (const time of (spec.compact ? [0, 5, 10] : [0, 2.5, 5, 7.5, 10])) {
    drawing += `<line class="grid" x1="${x(time)}" x2="${x(time)}" y1="${g.top}" y2="${g.bottom}"/><text class="axis-label" x="${x(time)}" y="${g.bottom + 42}" text-anchor="${time === 0 ? 'start' : time === 10 ? 'end' : 'middle'}">${time}</text>`
  }
  drawing += `<text class="axis-label" x="${g.left}" y="29">相对位移</text><text class="axis-label" x="${g.right}" y="${g.height - 11}" text-anchor="end">时间 / ms</text>`
  spec.series.forEach((model, index) => {
    drawing += `<path class="wave wave-${index}" d="${curvePath(model, g)}" ${index ? 'stroke-dasharray="10 5"' : ''}/>`
  })
  if (spec.annotation === 'amplitude') {
    const a = spec.series[0].amplitude
    const firstPeak = 1000 / spec.series[0].frequency / 4
    const ax = x(firstPeak) + 26
    drawing += `<line class="annotation" x1="${ax}" x2="${ax}" y1="${y(0)}" y2="${y(a)}"/><path class="annotation" d="M${ax - 8},${y(a) + 11} L${ax},${y(a)} L${ax + 8},${y(a) + 11} M${ax - 8},${y(0) - 11} L${ax},${y(0)} L${ax + 8},${y(0) - 11}"/><text class="annotation-label" x="${ax + 17}" y="${y(a / 2) + 12}">A</text>`
    drawing += `<text class="axis-label" x="${g.right - 15}" y="${y(0) - 14}" text-anchor="end">平衡位置</text>`
  }
  if (spec.annotation === 'period') {
    const first = 1000 / spec.series[0].frequency / 4
    const next = first + 1000 / spec.series[0].frequency
    drawing += `<path class="annotation" d="M${x(first)},89 V70 H${x(next)} V89"/><text class="annotation-label" x="${(x(first) + x(next)) / 2}" y="52" text-anchor="middle">1个周期</text>`
  }
  drawing += `<g class="plot-cursor" aria-hidden="true"><line class="cursor-line" y1="${g.top}" y2="${g.bottom}" x1="${g.left}" x2="${g.left}"/>${spec.series.map((_, index) => `<circle class="cursor-dot dot-${index}" cx="${g.left}" cy="${y(0)}" r="8"/>`).join('')}</g>`
  drawing += `<rect class="plot-hit" x="${g.left}" y="${g.top}" width="${g.right - g.left}" height="${g.bottom - g.top}" fill="transparent" tabindex="0" role="slider" aria-label="波形取样时间" aria-valuemin="0" aria-valuemax="10" aria-valuenow="0"/></svg>`
  return drawing
}
