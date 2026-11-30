import { describe, expect, it } from 'vitest'
import { computeChatContext, estimateTextTokens, formatTokenCount } from '../src/views/chat-context.ts'

describe('chat-context estimator', () => {
  it('estimates mixed Chinese and English/LaTeX tokens cleanly', () => {
    expect(estimateTextTokens('')).toBe(0)
    expect(estimateTextTokens('你是谁')).toBeGreaterThanOrEqual(2)
    expect(estimateTextTokens('Newton second law F=ma')).toBeGreaterThanOrEqual(5)
  })

  it('formats local estimates without reporting a request limit', () => {
    expect(formatTokenCount(420)).toBe('420')
    expect(formatTokenCount(2_450)).toBe('2.5k')
    expect(formatTokenCount(128_000)).toBe('128k')
    expect(formatTokenCount(1_000_000)).toBe('1.0M')
  })

  it('estimates visible turns, draft tokens, and live streaming content', () => {
    const empty = computeChatContext({})
    expect(empty.estimatedTokens).toBe(0)

    const active = computeChatContext({
      messages: [
        { id: 'm1', role: 'user', content: '单摆的周期公式是什么？', createdAt: '2026-11-25T00:00:00Z' },
        { id: 'm2', role: 'assistant', content: '小摆角下周期公式为 $T = 2\\pi\\sqrt{L/g}$。', createdAt: '2026-11-25T00:00:02Z' },
      ],
      live: {
        runId: 'r2',
        revision: 3,
        content: '正在继续推导能量守恒关系……',
        reasoning: '',
        startedAt: Date.now(),
        stage: 'writing',
        steps: [],
        tools: [],
      },
      draft: '如果摆角增大到 60 度呢？',
      draftAttachmentCount: 1,
      contextScope: 'auto',
      contextItems: [{ kind: 'experiment', id: 'simple-pendulum', title: '单摆周期与摆长关系', summary: '单摆实验' }],
    })

    expect(active.turns).toBe(1)
    expect(active.totalMessages).toBe(2)
    expect(active.attachmentCount).toBe(1)
    expect(active.draftTokens).toBeGreaterThan(0)
    expect(active.estimatedTokens).toBeGreaterThan(750)

    const singleTurn = computeChatContext({
      messages: [
        { id: 'm1', role: 'user', content: '很长的历史消息'.repeat(30), createdAt: '2026-11-25T00:00:00Z' },
        { id: 'm2', role: 'assistant', content: '很长的历史回答'.repeat(30), createdAt: '2026-11-25T00:00:02Z' },
      ],
      draft: '新问题',
      contextScope: 'single',
    })
    expect(singleTurn.turns).toBe(0)
    expect(singleTurn.totalMessages).toBe(0)
    expect(singleTurn.estimatedTokens).toBeLessThan(320)
  })
})
