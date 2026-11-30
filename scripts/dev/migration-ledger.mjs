#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const baselinePath = resolve(root, 'docs/reports/2026-11-20-product-capability-baseline.json')
const data = JSON.parse(readFileSync(baselinePath, 'utf8'))

const TARGET_KINDS = [
  'rest',
  'session_rpc',
  'page',
  'background_task',
  'data_table',
  'data_store',
  'android_api',
  'android_page',
  'desktop_api',
]
const TARGET_KIND_SET = new Set(TARGET_KINDS)

const SECTIONS = [
  'P1 底座',
  'P2 会话与助教',
  'P3 实验与生成',
  'P4 教学工具',
  'P5 出卷题库',
  'P6 平台运营',
  'P7 身份',
  '保留在 TypeScript（不迁）',
  '前端保留（不迁）',
  '裁撤（Harness 通用 Agent 平台能力，新架构不提供）',
  '砍掉（数据保留不迁）',
  '随 Node 试点删除（不迁）',
  '待核实',
]

function primaryFile(item) {
  return item.evidence?.[0]?.file ?? item.consumers?.[0]?.evidence?.file ?? ''
}

function classifyPage(item) {
  const id = (item.id ?? '').toLowerCase()
  const key = `${id} ${item.name ?? ''} ${item.entry?.path ?? ''} ${item.entry?.value ?? ''} ${item.entry?.surface ?? ''}`.toLowerCase()
  const path = primaryFile(item).toLowerCase()
  if (/^page:(?:wip-web\.)?(?:admin|platform-notice|notice|official-site)/.test(id)
      || /(school-ranking|user-activity|visual-materials|generation-channels|website|model-pool)/.test(key)
      || /(admin|website|notice)/.test(path)) {
    return 'P6 平台运营'
  }
  if (/(auth|avatar)/.test(id)) {
    return 'P7 身份'
  }
  if (/(paper|library)/.test(id)) {
    return 'P5 出卷题库'
  }
  if (/(canvas|whiteboard|courseware|projects|record|attempt-store)/.test(id)) {
    return 'P4 教学工具'
  }
  if (/(lab|experiment|contribute|scene-card|turn-card|chat-preview)/.test(id)) {
    return 'P3 实验与生成'
  }
  if (/(home|root|profile|recent|workspace-picker)/.test(id)) {
    return 'P2 会话与助教'
  }
  return '待核实'
}

function classify(item) {
  const kind = item.kind
  const file = primaryFile(item)

  if (
    kind === 'android_api' ||
    kind === 'android_page' ||
    kind === 'desktop_api' ||
    /(?:^|\/)(?:apps\/android|apps\/desktop|class-host|plugin-center|update-host)(?:\/|$)/.test(file)
  ) {
    return '砍掉（数据保留不迁）'
  }
  if (/(?:^|\/)(?:apps\/api|packages\/product-agent)(?:\/|$)/.test(file)) {
    return '随 Node 试点删除（不迁）'
  }
  if (/(?:^|\/)(?:packages\/physics-runtime|tools\/validation-worker)(?:\/|$)/.test(file)) {
    return '保留在 TypeScript（不迁）'
  }
  if (kind === 'background_task' && (file.includes('sync-retry.ts') || /(?:^|\/)(?:ui-physicsos|apps\/web)(?:\/|$)/.test(file))) {
    return '前端保留（不迁）'
  }
  if (file.includes('shared-state-host')) {
    return 'P1 底座'
  }
  if (file.includes('auth-host')) {
    return 'P7 身份'
  }
  if (
    kind === 'session_rpc' &&
    (file.includes('session-controller/src/index.ts') ||
      file.includes('file-upload') ||
      file.includes('message-feedback') ||
      file.includes('session-reference') ||
      file.includes('llm/llm') ||
      file.includes('agent-preset-registry') ||
      file.includes('office-to-pdf'))
  ) {
    return 'P2 会话与助教'
  }
  if (kind === 'session_rpc') {
    return '裁撤（Harness 通用 Agent 平台能力，新架构不提供）'
  }
  if (
    file.includes('session-persistence-jsonl') ||
    file.includes('attachment-local') ||
    file.includes('workspace/workspace') ||
    file.includes('web-research') ||
    (file.includes('tool-physicsos') && /research|search/i.test(`${item.id ?? ''} ${item.name ?? ''}`))
  ) {
    return 'P2 会话与助教'
  }
  if (file.includes('experiment-host') || file.includes('agent-jobs') || file.includes('tool-physicsos')) {
    return 'P3 实验与生成'
  }
  if (file.includes('learning-host')) {
    return 'P4 教学工具'
  }
  if (file.includes('paper-host')) {
    return 'P5 出卷题库'
  }
  if (
    file.includes('model-pool-host') ||
    file.includes('notice-host') ||
    file.includes('ops-host') ||
    file.includes('health-host') ||
    file.includes('model-usage-outbox')
  ) {
    return 'P6 平台运营'
  }
  if (kind === 'page' && /(?:ui-physicsos|apps\/web|website)/.test(file)) {
    return classifyPage(item)
  }
  if (kind === 'rest' && file.includes('apps/web')) {
    return 'P2 会话与助教'
  }
  return '待核实'
}

function escapeCell(value) {
  return String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ').trim()
}

function entryLabel(item) {
  const e = item.entry ?? {}
  if (e.method && e.path) return `${e.method} ${e.path}`
  if (e.path) return e.path
  if (e.value) return `${e.kind ?? ''}: ${e.value}`.trim()
  if (e.route) return `route: ${e.route}`
  if (e.command) return `${e.protocol ?? ''} ${e.command}`.trim()
  return item.name || item.id
}

function statusLabel(item) {
  const impl = item.status?.implementation ?? 'unknown'
  const decision = item.preserve?.decision
  return decision ? `${impl} (${decision})` : impl
}

const buckets = new Map(SECTIONS.map(name => [name, []]))
const expectedByKind = new Map(TARGET_KINDS.map(kind => [kind, 0]))
const countedByKind = new Map(TARGET_KINDS.map(kind => [kind, 0]))

for (const item of data.capabilities ?? []) {
  if (!TARGET_KIND_SET.has(item.kind)) continue
  expectedByKind.set(item.kind, (expectedByKind.get(item.kind) ?? 0) + 1)
  const section = classify(item)
  buckets.get(section).push(item)
  countedByKind.set(item.kind, (countedByKind.get(item.kind) ?? 0) + 1)
}

const lines = []
lines.push('# PhysicsOS Python 迁移台账（2026-11-24）')
lines.push('')
lines.push('复采命令：`node scripts/dev/migration-ledger.mjs > docs/reports/2026-11-24-python-migration-ledger.md`')
lines.push('')
lines.push(`来源基线：\`docs/reports/2026-11-20-product-capability-baseline.json\`（快照 \`${data.snapshot?.primary_revision ?? 'unknown'}\`）`)
lines.push('')
lines.push('## 总览')
lines.push('')
lines.push('| 归类 / 阶段 | 条目数 |')
lines.push('| --- | ---: |')
let grandTotal = 0
for (const section of SECTIONS) {
  const count = buckets.get(section).length
  grandTotal += count
  lines.push(`| ${section} | ${count} |`)
}
lines.push(`| **合计** | **${grandTotal}** |`)
lines.push('')

for (const section of SECTIONS) {
  const items = buckets.get(section)
  lines.push(`## ${section}（${items.length}）`)
  lines.push('')
  if (items.length === 0) {
    lines.push('_无条目。_')
    lines.push('')
    continue
  }
  lines.push('| id | kind | 入口 | 数据表(前3个) | 状态 |')
  lines.push('| --- | --- | --- | --- | --- |')
  for (const item of items) {
    const tables = (item.data ?? []).slice(0, 3).join(', ')
    lines.push(
      `| ${escapeCell(item.id)} | ${escapeCell(item.kind)} | ${escapeCell(entryLabel(item))} | ${escapeCell(tables)} | ${escapeCell(statusLabel(item))} |`,
    )
  }
  lines.push('')
  const byKind = new Map()
  for (const item of items) byKind.set(item.kind, (byKind.get(item.kind) ?? 0) + 1)
  const breakdown = [...byKind.entries()].map(([k, v]) => `${k}: ${v}`).join('，')
  lines.push(`小计：**${items.length}**（${breakdown}）`)
  lines.push('')
}

lines.push('## 各 Kind 总数核对表')
lines.push('')
lines.push('| kind | JSON 总数 | 台账归类之和 | 一致 |')
lines.push('| --- | ---: | ---: | --- |')
let allMatch = true
for (const kind of TARGET_KINDS) {
  const expected = expectedByKind.get(kind) ?? 0
  const actual = countedByKind.get(kind) ?? 0
  const match = expected === actual
  if (!match) allMatch = false
  lines.push(`| ${kind} | ${expected} | ${actual} | ${match ? '是' : '否'} |`)
}
lines.push('')
if (!allMatch) {
  console.error('Migration ledger count mismatch!')
  process.exit(1)
}

process.stdout.write(lines.join('\n') + '\n')
