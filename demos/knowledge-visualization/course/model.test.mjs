import test from 'node:test'
import assert from 'node:assert/strict'
import { lesson, slides } from './lesson.mjs'
import { WINDOW_MS, harmonicCoefficients, waveValue, cyclesInWindow, frequencyFromCount, hearingCategory, normalizedExperiment, plotCoordinates, plotGeometry, curvePath, graphSVG } from './model.mjs'

const near = (actual, expected, tolerance = 1e-10) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`)

test('31 coherent pages contain exactly 44 minutes, excluding the reference page', () => {
  assert.equal(slides.length, 31)
  assert.equal(new Set(slides.map(slide => slide.id)).size, 31)
  assert.equal(slides.reduce((total, slide) => total + slide.seconds, 0), 2640)
  assert.equal(lesson.minutes, 44)
  assert.equal(slides.at(-1).seconds, 0)
  assert.ok(slides.every(slide => slide.notes && slide.source && slide.title))
})

test('frequency uses seconds, while graph input uses milliseconds', () => {
  assert.equal(frequencyFromCount(800, 2), 400)
  assert.equal(cyclesInWindow(400, WINDOW_MS), 4)
  assert.equal(cyclesInWindow(250, WINDOW_MS), 2.5)
  assert.equal(cyclesInWindow(800, WINDOW_MS), 8)
  assert.throws(() => frequencyFromCount(800, 0), RangeError)
})

test('sine amplitude and period are independent controls', () => {
  for (const frequency of [200, 400, 800]) {
    for (const amplitude of [0.2, 0.5, 0.8]) {
      const model = { frequency, amplitude, kind: 'pure' }
      near(waveValue(1000 / frequency / 4, model), amplitude)
      near(waveValue(1000 / frequency / 2, model), 0)
      near(waveValue(1000 / frequency * 3 / 4, model), -amplitude)
    }
  }
})

test('the timbre model and audio coefficients have equal model RMS and no DC offset', () => {
  for (const kind of ['pure', 'compound']) {
    const coefficients = harmonicCoefficients(kind)
    near(coefficients.reduce((sum, coefficient) => sum + coefficient ** 2, 0), 1)
    assert.equal(coefficients[0], 0)
    const values = Array.from({ length: 10000 }, (_, i) => waveValue(i / 10000 * 2.5, { frequency: 400, amplitude: 0.62, kind }))
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length
    const rms = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length)
    near(mean, 0)
    near(rms, 0.62 / Math.SQRT2)
    assert.ok(Math.max(...values.map(Math.abs)) < 1)
  }
})

test('hearing classifications respect the stated approximate textbook boundaries', () => {
  assert.equal(hearingCategory(10), 'infra')
  assert.equal(hearingCategory(20), 'audible')
  assert.equal(hearingCategory(400), 'audible')
  assert.equal(hearingCategory(20000), 'audible')
  assert.equal(hearingCategory(30000), 'ultra')
  assert.equal(hearingCategory(0), 'none')
  assert.equal(hearingCategory(NaN), 'none')
})

test('control values are clamped without coupling frequency and amplitude', () => {
  assert.equal(normalizedExperiment('pitch', 2000), 800)
  assert.equal(normalizedExperiment('pitch', 249), 250)
  assert.equal(normalizedExperiment('amplitude', 1.2), 0.8)
  assert.equal(normalizedExperiment('amplitude', 0.09), 0.2)
  assert.equal(normalizedExperiment('pitch', 'invalid'), null)
})

test('standard and compact graphs share correct numeric coordinates', () => {
  for (const compact of [false, true]) {
    const spec = { compact, series: [{ frequency: 800, amplitude: 0.7, kind: 'pure', label: 'A' }] }
    const g = plotGeometry(spec)
    const path = curvePath(spec.series[0], g)
    const points = [...path.matchAll(/[ML]([\d.-]+),([\d.-]+)/g)].map(match => [Number(match[1]), Number(match[2])])
    assert.equal(points.length, 801)
    near(points[0][0], g.left)
    near(points.at(-1)[0], g.right)
    const quarterPeriod = plotCoordinates(0.3125, 0.7, g)
    near(points[25][0], quarterPeriod.x, 0.001)
    near(points[25][1], quarterPeriod.y, 0.001)
    assert.ok(points.every(([x, y]) => x >= g.left && x <= g.right && y >= g.top && y <= g.bottom))
    const markup = graphSVG(spec)
    assert.ok(markup.includes(`viewBox="0 0 ${g.width} ${g.height}"`))
    assert.ok(!markup.includes('NaN'))
  }
})
