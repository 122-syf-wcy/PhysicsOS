import test from 'node:test'
import assert from 'node:assert/strict'
import { decks, minutes, stages } from './decks.mjs'
import { circuitAt, heatEnd, heatingAt, immersionAt, imagingAt, lensRaysAt, meltEnd, meltStart, objectDistances } from './model.mjs'

test('four lessons share nine stable pages and a 35 minute classroom rhythm', () => {
  assert.equal(decks.length, 4)
  assert.equal(stages.length, 9)
  assert.equal(minutes, 35)
  for (const deck of decks) {
    assert.equal(deck.notes.length, 9, `${deck.id} has a teacher prompt for every page`)
    assert.equal(new Set(stages.map(([key]) => `${deck.id}-${key}`)).size, 9)
    assert.ok(deck.exit.experimentIds.length > 0)
  }
})

test('crystal melting derives the model plateau and heat accounting', () => {
  assert.equal(meltStart, 84)
  assert.equal(meltEnd, 752)
  assert.equal(heatEnd, 836)
  assert.deepEqual([0, 84, 418, 752, 836].map(t => heatingAt(t).temperature), [-20, 0, 0, 0, 10])
  assert.equal(heatingAt(418).melted, 0.5)
  assert.equal(heatingAt(418).energy / 1000, 20.9)
  assert.equal((heatingAt(418).energy - heatingAt(84).energy) / 1000, 16.7)
})

test('convex lens covers real, parallel and virtual image zones', () => {
  assert.deepEqual(objectDistances, [30, 20, 15, 10, 5])
  assert.equal(imagingAt(30).v, 15)
  assert.equal(imagingAt(20).v, 20)
  assert.equal(imagingAt(15).v, 30)
  assert.equal(imagingAt(10).kind, 'parallel')
  assert.equal(imagingAt(5).v, -10)
  assert.equal(imagingAt(5).kind, 'virtual')
  assert.equal(imagingAt(30, 15).sharp, true)
  assert.equal(imagingAt(30, 20).sharp, false)
})

test('the two lens rays converge, stay parallel, or extend backward in the five taught zones', () => {
  for (const u of objectDistances) {
    const { image, imageTip, paths, extensions } = lensRaysAt(u)
    const slopes = paths.map(([, a, b]) => (b[1] - a[1]) / (b[0] - a[0]))
    if (image.kind === 'parallel') {
      assert.equal(imageTip, null)
      assert.ok(Math.abs(slopes[0] - slopes[1]) < 1e-8)
      assert.deepEqual(extensions, [])
    } else {
      paths.forEach(([, atLens, end], i) => {
        const y = atLens[1] + slopes[i] * image.v
        assert.ok(Math.abs(y - imageTip[1]) < 1e-8)
        if (image.kind === 'real') assert.ok(end[0] >= image.v)
      })
      assert.equal(extensions.length, image.kind === 'virtual' ? 2 : 0)
      for (const [, tip] of extensions) assert.deepEqual(tip, imageTip)
    }
  }
})

test('buoyancy plateaus once the model block is submerged', () => {
  const states = [0, 2.5, 5, 10].map(immersionAt)
  assert.deepEqual(states.map(s => Number(s.scale.toFixed(3))), [2.646, 2.156, 1.666, 1.666])
  assert.deepEqual(states.map(s => Number(s.force.toFixed(3))), [0, 0.49, 0.98, 0.98])
  assert.deepEqual(states.map(s => s.volume * 1e6), [0, 50, 100, 100])
})

test('series and parallel use the same 6 V supply and 10/20 ohm loads', () => {
  const series = circuitAt('series')
  const parallel = circuitAt('parallel')
  assert.deepEqual([series.total, series.first, series.second], [0.2, 0.2, 0.2])
  assert.deepEqual([series.voltage1, series.voltage2], [2, 4])
  assert.ok(Math.abs(parallel.total - 0.9) < 1e-12)
  assert.deepEqual([parallel.first, parallel.second], [0.6, 0.3])
  assert.deepEqual([parallel.voltage1, parallel.voltage2], [6, 6])
})
