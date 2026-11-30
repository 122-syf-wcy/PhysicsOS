import type { ChatMessage, LiveReply, SceneCard } from '../agent/python-model.ts'
import type { ContextItemInput, ContextScope } from '../api/python-learning.ts'

const SYSTEM_PROMPT_BASE_TOKENS = 280
const TOKENS_PER_ATTACHMENT = 350
const TOKENS_PER_SCENE = 260
const TOKENS_PER_CONTEXT_ITEM = 180

export const CONTEXT_SCOPE_OPTIONS: readonly {
  readonly id: ContextScope
  readonly label: string
  readonly shortLabel: string
  readonly desc: string
}[] = [
  { id: 'auto', label: '自动上下文', shortLabel: '自动', desc: '按对话和模型预算自动整理历史' },
  { id: 'full', label: '完整上下文', shortLabel: '完整', desc: '在预算内尽量保留完整历史' },
  { id: 'single', label: '单轮纯净', shortLabel: '单轮', desc: '仅聚焦当前提问，不携带历史对话干扰' },
]

export const BUILTIN_TOPIC_CONTEXTS: readonly ContextItemInput[] = [
  {
    kind: 'topic',
    id: 'topic-guizhou-gaokao',
    title: '贵州新高考物理大题',
    summary: '贵州新高考（3+1+2）物理卷计算题高频模型：板块/传送带力学综合、电磁感应单双棒、带电粒子在组合/复合场中的运动，注重受力分析、临界条件与规范踩分步骤。',
  },
  {
    kind: 'topic',
    id: 'topic-dynamic-equilibrium',
    title: '力的合成分解与共点力动态平衡',
    summary: '平行四边形定则、正交分解、矢量三角形图解法、晾衣绳活结模型、光滑半球相似三角形法与拉密定理辅助圆法。',
  },
  {
    kind: 'topic',
    id: 'topic-mechanics-momentum',
    title: '力学综合与动量能量',
    summary: '动量守恒、动能定理、功能关系、多过程碰撞与板块模型。',
  },
  {
    kind: 'topic',
    id: 'topic-em-particles',
    title: '带电粒子在电磁场中的运动',
    summary: '洛伦兹力圆周运动、偏转电场类平抛、速度选择器、质谱仪与回旋加速器几何临界分析。',
  },
  {
    kind: 'topic',
    id: 'topic-induction-bars',
    title: '电磁感应单双棒模型',
    summary: '法拉第电磁感应定律、安培力动力学、双棒动量守恒与焦耳热能量分配。',
  },
  {
    kind: 'topic',
    id: 'topic-electric-lab',
    title: '电学实验与误差分析',
    summary: '伏安法测电阻内外接、分压限流电路选择、测电源电动势与内阻系统误差。',
  },
]

export const BUILTIN_EXPERIMENT_CONTEXTS: readonly ContextItemInput[] = [
  { kind: 'experiment', id: 'simple-pendulum', title: '单摆周期与摆长关系', summary: '探究摆长、摆角与重力加速度对周期的影响' },
  { kind: 'experiment', id: 'dynamic-eq-baffle', title: '动态平衡：斜面与挡板转动', summary: '图解法：N₁ 单调减小，N₂ 在 β=90° 取最小值 mg·sinθ' },
  { kind: 'experiment', id: 'dynamic-eq-rope-rotate', title: '动态平衡：轻绳拉球转动', summary: '一恒一定一变：F ⊥ T_A 时取得最小拉力' },
  { kind: 'experiment', id: 'dynamic-eq-live-knot', title: '动态平衡：晾衣绳活结模型', summary: '光滑挂钩两侧等张力：移右端高度 T 不变，增杆距 T 剧增' },
  { kind: 'experiment', id: 'dynamic-eq-similar-triangle', title: '动态平衡：半球相似三角形', summary: '△OAB ~ 力三角形：支持力 N 恒定，拉力 T 单调减小' },
  { kind: 'experiment', id: 'dynamic-eq-aux-circle', title: '动态平衡：恒角双绳辅助圆', summary: '拉密定理与外接辅助圆：钝角恒角过 90° 直径达极大值' },
  { kind: 'experiment', id: 'projectile-horizontal', title: '平抛运动规律', summary: '水平匀速与竖直自由落体合成轨迹' },
  { kind: 'experiment', id: 'uniform-acceleration', title: '匀变速直线运动', summary: 'x-t 与 v-t 图像、位移与加速度关系' },
  { kind: 'experiment', id: 'incline', title: '斜面受力与加速下滑', summary: '重力分解、支持力与滑动摩擦力动力学' },
  { kind: 'experiment', id: 'collision-elastic', title: '弹性碰撞与动量守恒', summary: '双球碰撞前后动量与机械能校验' },
  { kind: 'experiment', id: 'spring-oscillator', title: '弹簧振子简谐运动', summary: '回复力、相位与能量周期转化' },
  { kind: 'experiment', id: 'magnetic-circular', title: '带电粒子在匀强磁场中的圆周运动', summary: '半径 r=mv/qB 与周期 T=2πm/qB' },
  { kind: 'experiment', id: 'composite-eb', title: '带电粒子在复合电磁场中的运动', summary: '电场力与洛伦兹力耦合轨迹' },
  { kind: 'experiment', id: 'induction-double-bar-momentum', title: '电磁感应双棒动量守恒模型', summary: '双导体棒切割磁感线与收尾共速' },
  { kind: 'experiment', id: 'convex-lens', title: '凸透镜成像规律', summary: '物距、焦距、像距与放大率动态光路' },
  { kind: 'experiment', id: 'wave-interference', title: '机械波的干涉与叠加', summary: '波程差与加强/减弱干涉条纹' },
  { kind: 'experiment', id: 'photoelectric-effect', title: '光电效应与遏止电压', summary: '截止频率、逸出功与光电流饱和特性' },
]

export interface ChatContextStats {
  readonly estimatedTokens: number
  readonly historyTokens: number
  readonly draftTokens: number
  readonly attachmentTokens: number
  readonly sceneTokens: number
  readonly systemTokens: number
  readonly userMessages: number
  readonly assistantMessages: number
  readonly totalMessages: number
  readonly turns: number
  readonly attachmentCount: number
  readonly sceneCount: number
  readonly hasInheritedSummary: boolean
}

/**
 * Estimates BPE token count for mixed Chinese/English/LaTeX text.
 * CJK characters average ~0.8 tokens; Latin/ASCII/symbols average ~0.3 tokens.
 */
export function estimateTextTokens(text: string | undefined): number {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x4e00 && code <= 0x9fff)
      || (code >= 0x3400 && code <= 0x4dbf)
      || (code >= 0x3000 && code <= 0x303f)
      || (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1
    } else {
      other += 1
    }
  }
  return Math.ceil(cjk * 0.8 + other * 0.3)
}

const CONTEXT_WINDOW_PRESETS = [8_192, 16_384, 32_768, 65_536, 128_000, 256_000, 512_000, 1_000_000, 2_000_000, 4_000_000] as const

export function isContextWindowSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 8_192 && value <= 4_000_000
}

/** An absent or stale preference leaves the request on the server's automatic budget. */
export function resolveContextWindowPreference(capacity?: number, selected?: number): number | undefined {
  return isContextWindowSize(capacity) && isContextWindowSize(selected) && selected <= capacity ? selected : undefined
}

export function contextWindowChoices(capacity?: number, selected?: number): number[] {
  if (!isContextWindowSize(capacity)) return []
  const choices = new Set<number>([...CONTEXT_WINDOW_PRESETS.filter(tokens => tokens <= capacity), capacity])
  const preferred = resolveContextWindowPreference(capacity, selected)
  if (preferred !== undefined) choices.add(preferred)
  return [...choices].sort((a, b) => a - b)
}

export function formatTokenCount(tokens: number): string {
  if (tokens < 1000) return `${tokens}`
  if (tokens < 100_000) return `${(tokens / 1000).toFixed(1)}k`
  if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`
  return `${(tokens / 1_000_000).toFixed(1)}M`
}

export function computeChatContext(input: {
  readonly messages?: readonly ChatMessage[]
  readonly live?: LiveReply
  readonly pending?: readonly { content: string }[]
  readonly cards?: readonly SceneCard[]
  readonly draft?: string
  readonly draftAttachmentCount?: number
  readonly legacySummary?: string
  readonly contextScope?: ContextScope
  readonly contextItems?: readonly ContextItemInput[]
}): ChatContextStats {
  const scope = input.contextScope ?? 'auto'
  const allMessages = input.messages ?? []
  const messages = scope === 'single' ? [] : allMessages
  let userMessages = 0
  let assistantMessages = 0
  let historyTokens = 0
  let attachmentCount = input.draftAttachmentCount ?? 0
  let hasInheritedSummary = scope !== 'single' && Boolean(input.legacySummary)

  for (const msg of messages) {
    if (msg.role === 'user') userMessages += 1
    else if (msg.role === 'assistant') assistantMessages += 1
    else if (msg.role === 'system' && msg.content.includes('继承上下文摘要')) {
      hasInheritedSummary = true
    }
    historyTokens += estimateTextTokens(msg.content) + 8
    if (msg.reasoning) historyTokens += Math.round(estimateTextTokens(msg.reasoning) * 0.25)
    if (msg.attachments?.length) attachmentCount += msg.attachments.length
  }

  for (const pending of input.pending ?? []) {
    userMessages += 1
    historyTokens += estimateTextTokens(pending.content) + 8
  }

  if (input.live) {
    historyTokens += estimateTextTokens(input.live.content)
  }

  if (scope !== 'single' && input.legacySummary) {
    historyTokens += estimateTextTokens(input.legacySummary)
  }

  const selectedItems = input.contextItems ?? []
  for (const item of selectedItems) {
    historyTokens += TOKENS_PER_CONTEXT_ITEM + estimateTextTokens(item.summary)
  }

  const draftTokens = estimateTextTokens(input.draft?.trim())
  const sceneCount = input.cards?.length ?? 0
  const attachmentTokens = attachmentCount * TOKENS_PER_ATTACHMENT
  const sceneTokens = sceneCount * TOKENS_PER_SCENE
  const totalMessages = userMessages + assistantMessages
  const turns = Math.max(userMessages, assistantMessages)
  const systemTokens = totalMessages > 0 || draftTokens > 0 || hasInheritedSummary || selectedItems.length > 0 ? SYSTEM_PROMPT_BASE_TOKENS : 0
  const estimatedTokens = systemTokens + historyTokens + draftTokens + attachmentTokens + sceneTokens

  return {
    estimatedTokens,
    historyTokens,
    draftTokens,
    attachmentTokens,
    sceneTokens,
    systemTokens,
    userMessages,
    assistantMessages,
    totalMessages,
    turns,
    attachmentCount,
    sceneCount,
    hasInheritedSummary,
  }
}
