/**
 * One-dimensional collisions. The collision engine already solved this scene;
 * what was missing was the parser that names it, the scene builder that feeds
 * it, and a capability entry so the engine is actually reached. Before those,
 * every 碰撞 question parsed to nothing (PARSE_FAILED) — and once a naive
 * registration existed, the single-body mechanics engine claimed every
 * mechanics question and the collision engine was never consulted.
 */

import { describe, expect, it } from 'vitest'
import { readCollisionBodies, readRestitution } from '../src/deterministic-collision-parser.ts'

describe('collision stem reading', () => {
  it.each(['-', '−', '－'])('binds signed quantities by body, even in B-first order (%s)', (minus) => {
    const bodies = readCollisionBodies(`光滑水平面上两小球碰撞：mB = 4 kg，vB = ${minus}3 m/s，vA = +6 m/s，mA = 2 kg。`)
    expect(bodies).toEqual({ a: { mass: 2, velocity: 6 }, b: { mass: 4, velocity: -3 } })
  })

  it('binds prose quantities and an explicit rest condition to the named body', () => {
    const bodies = readCollisionBodies('B 球质量为 4 kg，初速度为 −3 m/s；A 球质量为 2 kg，起初静止。两球碰撞。')
    expect(bodies).toEqual({ a: { mass: 2, velocity: 0 }, b: { mass: 4, velocity: -3 } })
  })

  it('preserves an explicitly stated direction in a local prose velocity', () => {
    const bodies = readCollisionBodies('A 球的质量为 2 kg，以 6 m/s 向右运动；B 球的质量为 4 kg，向左以 3 m/s 运动。')
    expect(bodies).toEqual({ a: { mass: 2, velocity: 6 }, b: { mass: 4, velocity: -3 } })
  })

  it('deduplicates equal values across letter, number and Unicode subscripts', () => {
    const bodies = readCollisionBodies('mA = 2 kg，m₁ = 2.0 kg，v1 = +6 m/s，v_A = 6 m/s；mB = 4 kg，m₂ = 4 kg，v₂ = −3 m/s，v_B = -3.0 m/s。')
    expect(bodies).toEqual({ a: { mass: 2, velocity: 6 }, b: { mass: 4, velocity: -3 } })
  })

  it.each([
    'mA = 2 kg，mA = 2 kg，vA = 6 m/s，vB = 0 m/s',
    'mA = 2 kg，m1 = 3 kg，mB = 4 kg，vA = 6 m/s，vB = -3 m/s',
    'mA = 2 kg，mB = 4 kg，vA = 6 m/s，vB = -3 m/s，v2 = 3 m/s',
    'mA = 2 kg，mB = 4 kg，vA = 6 m/s，v1 = 6 m/s',
    'mA = 2 kg，mB = 4 kg，vA = 0 m/s',
    'mA = 2 kg，mB = 4 kg，B 球初始静止',
    'mA = 2 kg，mB = 4 kg，vA = 6 m/s，B 球不静止',
    'mA = 2 kg，mB = 4 kg，vA = 6 m/s，vB = -3 m/s，B 球初始静止',
    'mA = 2 kg，mB = 4 kg，vA = 6 m/s，碰后 B 球静止',
    'mA = 2 kg，mB = 4 kg，vA = 6 m/s，碰后 vB = 2 m/s',
    'mA = 2 kg，mB = 4 kg，vA = 6 m/s，vB = +3 m/s 向左',
  ])('refuses missing, contradictory or non-initial facts: %s', (stem) => {
    expect(readCollisionBodies(stem)).toBeUndefined()
  })

  it('reads both masses and both velocities, keeping a stated zero', () => {
    /* "v2 = 0 m/s" is a stated fact. Dropping it made the second body inherit
       the first body's speed, which silently changed the question. */
    const bodies = readCollisionBodies(
      '质量 m1 = 2 kg 的小球以速度 v1 = 6 m/s 与静止的质量 m2 = 4 kg 的小球发生碰撞，'
      + '碰后两球粘在一起共同运动。已知：m1 = 2 kg，v1 = 6 m/s，m2 = 4 kg，v2 = 0 m/s',
    )
    expect(bodies).toBeDefined()
    expect(bodies!.a.mass).toBe(2)
    expect(bodies!.a.velocity).toBe(6)
    expect(bodies!.b.mass).toBe(4)
    expect(bodies!.b.velocity).toBe(0)
  })

  it('treats a stationary second body with no stated speed as at rest', () => {
    const bodies = readCollisionBodies('质量 1 kg 的小球以 5 m/s 与静止的质量 3 kg 的小球正碰')
    expect(bodies).toEqual({ a: { mass: 1, velocity: 5 }, b: { mass: 3, velocity: 0 } })
  })

  it('is undefined when the stem does not name two masses', () => {
    expect(readCollisionBodies('一个质量 2 kg 的物块沿斜面下滑')).toBeUndefined()
  })
})

describe('restitution from how the stem describes the outcome', () => {
  it('reads 粘在一起 as perfectly inelastic', () => {
    expect(readRestitution('碰后两球粘在一起共同运动')).toBe(0)
  })

  it('reads 弹性碰撞 as elastic', () => {
    expect(readRestitution('两球发生弹性碰撞')).toBe(1)
  })

  it('does not turn a negated or contradictory outcome into restitution', () => {
    expect(readRestitution('两球发生非弹性碰撞')).toBeUndefined()
    expect(readRestitution('碰后两球没有粘在一起')).toBeUndefined()
    expect(readRestitution('碰后两球粘在一起，恢复系数 e = 0.5')).toBeUndefined()
  })
})

describe('LaTeX stems', () => {
  it('reads braced subscripts, signed decimals and inverse seconds', () => {
    const tex = String.raw`已知 \(m_{B}=4\,\mathrm{kg}\)，\(v_{B}=−3.0\,\mathrm{m\cdot s^{-1}}\)，\(m_{A}=2\,\mathrm{kg}\)，\(v_{A}=+6.0\,\mathrm{m/s}\)。`
    expect(readCollisionBodies(tex)).toEqual({ a: { mass: 2, velocity: 6 }, b: { mass: 4, velocity: -3 } })
  })

  it('reads a stem whose units are written as \\mathrm', () => {
    /* Drafted papers write "$m_1 = 2\\ \\mathrm{kg}$". The hand-written tests
       above passed while the real paper's Q6 still failed, because no pattern
       matched the LaTeX form. */
    const tex = String.raw`质量 $m_1 = 2\ \mathrm{kg}$ 的小球以速度 $v_1 = 6\ \mathrm{m/s}$ 与静止的质量 $m_2 = 4\ \mathrm{kg}$ 的小球发生碰撞`
    const bodies = readCollisionBodies(tex)
    expect(bodies!.a).toEqual({ mass: 2, velocity: 6 })
    expect(bodies!.b).toEqual({ mass: 4, velocity: 0 })
  })
})
