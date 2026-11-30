/**
 * Deterministic parser for one-dimensional collisions.
 *
 * A collision question names two bodies, their masses and their velocities,
 * and asks for what carries over afterwards — the common velocity when they
 * stick, the speed one leaves with, or the mechanical energy the impact cost.
 * The collision engine already solves exactly that scene; this parser is what
 * lets the question reach it.
 *
 * The restitution is read from how the stem describes the outcome: 粘在一起 /
 * 共同运动 is perfectly inelastic (0), 弹性碰撞 / 动能守恒 is elastic (1), and
 * incomplete or contradictory conditions are not sent to the engine.
 */

import { PhysicsOSError } from '@physicsos/shared'
import type { QuestionDocument } from './question-document.ts'
import { normalizeStemText } from './latex-text.ts'
import type { QuestionParserProvider, QuestionParseCandidate } from './question-parser.ts'
import type {
  KnownValue, PhysicsSemanticIR, QuestionParseIssue, SemanticTarget,
} from './semantic-ir.ts'

/** Words that mark a stem as a collision question rather than general mechanics. */
export const COLLISION_SIGNAL =
  /碰撞|正碰|相碰|[粘黏]在一起|共同速度|动量守恒|完全非弹性/

interface BodyReading {
  readonly mass: number
  readonly velocity: number
}

function makeKnown(
  key: string, label: string, symbol: string, value: number, unit: string, dimension: string,
): KnownValue {
  return { key, label, symbol, value, unit, dimension, displayValue: `${String(value)} ${unit}` }
}

export function stripMath(text: string): string {
  return normalizeStemText(text.replace(/[−－﹣]/g, '-').replace(/[＋﹢]/g, '+'))
    .replace(/\\[()[\]]/g, '')
    .replace(/\\cdot\b/g, '·')
    .replace(/\(\s*m\s*\)\s*\/\s*\(\s*s\s*\)/gi, 'm/s')
}

type BodySlot = 'a' | 'b'
type BodyFacts = Record<keyof BodyReading, Set<number>>
const slotOf = (label: string): BodySlot => /[A1₁]/i.test(label) ? 'a' : 'b'

const DECIMAL = String.raw`[+-]?\s*(?:\d+(?:\.\d*)?|\.\d+)`
const KG = String.raw`kg(?![\w²³⁻]|\s*[\/^])`
const MPS = String.raw`m\s*(?:\/\s*s|[·⋅]?\s*s\s*(?:\^\s*-\s*1|⁻¹))(?![\w²³⁻]|\s*[\/^])`
const HEADING = String.raw`(?:水平)?向([左右])`
const AFTER_VELOCITY = String.raw`(?:\s*(?:的速度\s*)?${HEADING})?`
const SYMBOL_FACT = new RegExp(String.raw`(?<!\w)([mv])\s*_?\s*([AB12₁₂])(?![\w₀-₉])\s*(?:=|为|是)?\s*(${DECIMAL})\s*(${KG}|${MPS})${AFTER_VELOCITY}`, 'gi')
const MASS_PHRASE = new RegExp(String.raw`质量\s*(?:为|是|=)?\s*(${DECIMAL})\s*${KG}`, 'gi')
const VELOCITY_PHRASE = new RegExp(String.raw`(?:${HEADING}\s*)?(?:初始速度|初速度|速度|以)\s*(?:为|是|=)?\s*(${DECIMAL})\s*${MPS}${AFTER_VELOCITY}`, 'gi')
const BODY_LABEL = String.raw`(?<!\w)([AB])(?!\w)\s*(?:小球|滑块|小车|物块|物体|刚体|球|车)?`
const NAMED_BODY = new RegExp(BODY_LABEL, 'gi')
const RELATIVE_POSITION = new RegExp(String.raw`${BODY_LABEL}\s*(?:位于|处于|在)\s*${BODY_LABEL}\s*的?\s*([左右])(?:侧|边|方)`, 'gi')
const REST = /(?:^|[，,])\s*(?:(?:初始|起初|起先|原先|原来|最初|碰撞前|碰前)\s*)?(?:(?:是|处于)\s*)?静止(?:状态)?(?=\s*(?:$|[，,]|的|发生|相碰|正碰))/
const ASK = /(?:^|[，,：:])\s*(?:试求|求|计算|试问|问[:：]|则|下列说法)/
const AFTER_IMPACT = /(?:碰撞|正碰|相碰|碰|撞)(?:之)?后/
const END_OF_INITIAL_FACTS = new RegExp(`${ASK.source}|${AFTER_IMPACT.source}`)
const numeric = (value: string): number => Number(value.replace(/\s/g, ''))

/** Do not read a question, answer option or final state as an initial condition. */
function factClauses(text: string, beforeImpact: boolean): string[] {
  const clauses: string[] = []
  let reading = true
  for (const clause of text.split(/[。；;！？!?\r\n]+/)) {
    if (/^\s*(?:已知|碰撞前[:：]|碰前[:：])/.test(clause)) reading = true
    if (!reading) continue
    const end = clause.search(beforeImpact ? END_OF_INITIAL_FACTS : ASK)
    reading = end === -1
    clauses.push(reading ? clause : clause.slice(0, end))
  }
  return clauses
}

/** Read only facts whose notation or a local subject identifies their body. */
export function readCollisionBodies(raw: string): { a: BodyReading; b: BodyReading } | undefined {
  return bodyFactsOf(stripMath(raw))
}

function bodyFactsOf(text: string): { a: BodyReading; b: BodyReading } | undefined {
  const facts: Record<BodySlot, BodyFacts> = {
    a: { mass: new Set(), velocity: new Set() }, b: { mass: new Set(), velocity: new Set() },
  }
  let invalid = false
  const addVelocity = (body: BodySlot, written: string, before?: string, after?: string): void => {
    let value = numeric(written)
    const direction = before ?? after
    if (before !== undefined && after !== undefined && before !== after) invalid = true
    if (direction !== undefined && value !== 0) {
      const sign = direction === '左' ? -1 : 1
      if (/^[+-]/.test(written) && Math.sign(value) !== sign) invalid = true
      value = sign * Math.abs(value)
    }
    facts[body].velocity.add(value)
  }
  const addProse = (body: BodySlot, phrase: string): void => {
    if (/^\s*(?:两球|两小球|两物体|二者)/.test(phrase)) return
    for (const match of phrase.matchAll(MASS_PHRASE)) facts[body].mass.add(numeric(match[1]!))
    for (const match of phrase.matchAll(VELOCITY_PHRASE)) addVelocity(body, match[2]!, match[1], match[3])
    if (REST.test(phrase)) facts[body].velocity.add(0)
  }

  for (const clause of factClauses(text, true)) {
    for (const match of clause.matchAll(SYMBOL_FACT)) {
      const mass = match[1]!.toLowerCase() === 'm'
      if (mass !== (match[4]!.toLowerCase() === 'kg')) return undefined
      const body = slotOf(match[2]!)
      if (mass) facts[body].mass.add(numeric(match[3]!))
      else addVelocity(body, match[3]!, match[5])
    }

    const phrases = clause.split(/[与和]/)
    for (const phrase of phrases) {
      const labels = [...phrase.matchAll(NAMED_BODY)]
      for (let i = 0; i < labels.length; i++) {
        const label = labels[i]!
        const body = slotOf(label[1]!)
        addProse(body, phrase.slice(label.index + label[0].length, labels[i + 1]?.index))
        const prefix = phrase.slice(0, label.index)
        if (i === 0 && REST.test(prefix) && /静止(?:状态)?\s*的\s*$/.test(prefix)) {
          facts[body].velocity.add(0)
        }
      }
    }

    // Legacy narrative: “质量…的球以…与静止的质量…的球正碰”. Each half
    // must describe its own body. A bare list of masses or velocities is not a pair.
    const [left, right] = phrases
    if (phrases.length === 2 && left !== undefined && right !== undefined && /碰撞|正碰|相碰/.test(right)) {
      const pair = [left, right].map(phrase => {
        const masses = [...phrase.matchAll(SYMBOL_FACT)].filter(match => match[1]!.toLowerCase() === 'm')
        const labels = new Set([
          ...masses.map(match => slotOf(match[2]!)),
          ...Array.from(phrase.matchAll(NAMED_BODY), match => slotOf(match[1]!)),
        ])
        return {
          named: [...labels][0], ambiguous: labels.size > 1,
          massStated: masses.length > 0 || Array.from(phrase.matchAll(MASS_PHRASE)).length > 0,
        }
      })
      const [first, second] = pair
      if (first?.massStated && second?.massStated && !first.ambiguous && !second.ambiguous) {
        const a = first.named ?? (second.named === 'a' ? 'b' : 'a')
        const b = second.named ?? (a === 'a' ? 'b' : 'a')
        if (a === b) return undefined
        addProse(a, left)
        addProse(b, right)
      }
    }
  }

  const complete = ({ mass, velocity }: BodyFacts): BodyReading | undefined => {
    const [m] = mass
    const [v] = velocity
    if (mass.size !== 1 || m === undefined || !Number.isFinite(m) || m <= 0 ||
        velocity.size !== 1 || v === undefined || !Number.isFinite(v)) return undefined
    return { mass: m, velocity: v }
  }
  const a = complete(facts.a)
  const b = complete(facts.b)
  return invalid || a === undefined || b === undefined ? undefined : { a, b }
}

/**
 * Restitution from the stem's description of what happened.
 *
 * Returns `undefined` when the stem does not say. Defaulting an unstated
 * collision to perfectly inelastic is inventing a condition: "两球发生碰撞"
 * says nothing about whether they stick, and the answer for e = 0 and e = 1
 * differ in both the speeds and the energy loss. A caller that receives
 * undefined must refuse rather than pick one.
 *
 * @param text - the question stem, before or after {@link stripMath}.
 * @returns the coefficient, or undefined when the stem states none.
 */
export function readRestitution(text: string): number | undefined {
  return restitutionFromNormalized(stripMath(text))
}

function restitutionFromNormalized(text: string): number | undefined {
  const facts = factClauses(text, false).join('。')
  const values = new Set<number>()
  let notSticking = false
  for (const match of facts.matchAll(/(?:(不会|不能|不再|没有|未能|并未|不|未)\s*)?(?:[粘黏]在一起|共同运动)/g)) {
    if (match[1] === undefined) values.add(0)
    else notSticking = true
  }
  if (/不再分开|(?<![不未非])完全非弹性/.test(facts)) values.add(0)
  if (/(?<![非不未])弹性(?:碰撞|正碰)|(?<![不未])(?:动能|机械能)守恒/.test(facts)) values.add(1)
  for (const match of facts.matchAll(new RegExp(String.raw`(?:恢复系数(?:\s*e)?|(?<!\w)e)\s*(?:=|为|是)?\s*(${DECIMAL})(?![\d.eE])`, 'gi'))) {
    const value = numeric(match[1]!)
    if (value < 0 || value > 1) return undefined
    values.add(value)
  }
  return values.size === 1 && !(notSticking && values.has(0)) ? [...values][0] : undefined
}

function readTargets(text: string): SemanticTarget[] {
  const targets: SemanticTarget[] = []
  /* Look in the asking clause first, like the mechanics parser: the givens
     mention 速度 constantly and only the ask says which one matters. */
  const intentMatch = /(?:求|则|下列说法|问)[^。]{0,80}/.exec(text)
  const asked = intentMatch?.[0] ?? text
  if (/共同速度|一起运动的速度|碰后.*速度/.test(asked)) targets.push('common_velocity')
  if (/损失|动能损失|机械能损失/.test(asked)) targets.push('energy_loss')
  if (/碰后.*速度|速度.*多少/.test(asked)) targets.push('final_velocity')
  if (/动量/.test(asked)) targets.push('momentum')
  if (targets.length === 0) targets.push('final_velocity')
  return targets
}

export const DeterministicCollisionQuestionParser: QuestionParserProvider = {
  id: 'deterministic-collision-v1',

  parse(document: QuestionDocument): QuestionParseCandidate {
    /* Normalised once here: drafted stems carry LaTeX, and every pattern in
       this file is written against plain text. */
    const text = stripMath(document.content.extractedText || document.content.rawText || '')
    const issues: QuestionParseIssue[] = []
    const knowns: KnownValue[] = []

    if (!COLLISION_SIGNAL.test(text)) {
      issues.push({
        code: 'PARTIAL_PARSE',
        message: '题面未提及碰撞情景',
        severity: 'warning',
      })
    }

    const bodies = bodyFactsOf(text)
    if (bodies === undefined) {
      throw new PhysicsOSError('COLLISION_CONDITIONS_UNCONFIRMED', '请确认 A、B 各自的质量与带符号初速度；若物体初始静止，请明确说明。')
    }
    // The existing text scene puts A to the left of B on a right-positive axis.
    const setup = factClauses(text, true).join('。')
    const reversedOrder = Array.from(setup.matchAll(RELATIVE_POSITION)).some(([, first, second, side]) =>
      first?.toLowerCase() !== second?.toLowerCase() && (first?.toLowerCase() === 'a' ? side === '右' : side === '左'),
    )
    const reversedAxis = /(?:向左|左向)(?:方向)?\s*(?:取为|为|是)\s*正/.test(setup)
    const notHeadOn = /相向运动/.test(setup) && !(bodies.a.velocity > 0 && bodies.b.velocity < 0)
    if (reversedOrder || reversedAxis || notHeadOn || bodies.a.velocity <= bodies.b.velocity) {
      throw new PhysicsOSError('COLLISION_CONDITIONS_UNCONFIRMED', '题面的位置或速度与当前碰撞布置不一致：需要 A 在 B 左侧、向右为正，且两物体能够接近。')
    }

    const restitution = restitutionFromNormalized(text)
    const targets = readTargets(text)

    /* An unstated restitution is a missing condition, not a default. Say so
       here so the reviewer reads a reason instead of an answer computed for a
       collision the stem never described. */
    if (restitution === undefined) {
      issues.push({
        code: 'AMBIGUOUS_COLLISION_TYPE',
        message: '未说明碰撞性质（弹性/完全非弹性/恢复系数），无法确定唯一的碰后速度与能量损失',
        severity: 'error',
      })
    }

    knowns.push(makeKnown('mass_a', 'A 的质量', 'm₁', bodies.a.mass, 'kg', 'mass'))
    knowns.push(makeKnown('mass_b', 'B 的质量', 'm₂', bodies.b.mass, 'kg', 'mass'))
    knowns.push(makeKnown('velocity_a', 'A 的初速度', 'v₁', bodies.a.velocity, 'm/s', 'velocity'))
    knowns.push(makeKnown('velocity_b', 'B 的初速度', 'v₂', bodies.b.velocity, 'm/s', 'velocity'))

    const ir: PhysicsSemanticIR = {
      schemaVersion: 'physics-ir/1.0',
      domain: 'mechanics',
      model: 'one_dimensional_collision',
      entities: ['body', 'ground', 'gravity_field'],
      knowns,
      unknowns: targets.map(target => ({ key: target, label: target, symbol: '' })),
      constraints: [{ type: 'one_dimensional_collision', description: '一维碰撞约束' }],
      relations: ['momentum_conserved'],
      targets,
      assumptions: ['frictionless_surface'],
      chargeSign: 'unknown',
      fieldDirection: 'unknown',
      velocityDirection: 'unknown',
      collisionBodies: [bodies.a, bodies.b],
      ...(restitution === undefined ? {} : { collisionRestitution: restitution }),
    }

    return { ir, issues, confidence: 0.9 }
  },
}
