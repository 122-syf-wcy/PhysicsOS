/**
 * Experiment Edition Store (`gpt-v1` vs `gemini-v2`).
 *
 * PhysicsOS offers two complete experiment presentations over the same shared
 * {@link WorkspaceRuntime} and {@link ExperimentSession}:
 * - `gpt-v1`: 第一版 · GPT 制作 — the classic precision 2D schematic & package workbench.
 * - `gemini-v2`: 第二版 · Gemini 3D — interactive Three.js PBR 3D studio with
 *   guided inquiry, real-time telemetry, and PhysicsOS native glass chrome.
 */

import { useSyncExternalStore } from 'react'

export type ExperimentEdition = 'gpt-v1' | 'gemini-v2'

export const EDITION_STORAGE_KEY = 'physicsos.experimentEdition'

export interface ExperimentEditionMeta {
  readonly id: ExperimentEdition
  readonly badge: string
  readonly title: string
  readonly shortLabel: string
  readonly authorTag: string
  readonly tagline: string
}

export const EXPERIMENT_EDITIONS: Readonly<Record<ExperimentEdition, ExperimentEditionMeta>> = {
  'gpt-v1': {
    id: 'gpt-v1',
    badge: '第一版',
    title: '第一版 · GPT 制作',
    shortLabel: '第一版 GPT',
    authorTag: 'GPT 制作',
    tagline: '经典 2D 物理图谱与精密测量工作台，适合快速读图与电路搭建。',
  },
  'gemini-v2': {
    id: 'gemini-v2',
    badge: '第二版',
    title: '第二版 · Gemini 3D',
    shortLabel: '第二版 Gemini 3D',
    authorTag: 'Gemini 制作',
    tagline: 'Three.js 3D 交互实验台、真实方程求解、多机位视角与控制变量法探究。',
  },
}

function parseEditionParam(raw: string | null | undefined): ExperimentEdition | undefined {
  if (raw === null || raw === undefined) return undefined
  const v = raw.trim().toLowerCase()
  if (v === 'v1' || v === 'gpt' || v === 'gpt-v1' || v === '1') return 'gpt-v1'
  if (v === 'v2' || v === 'gemini' || v === 'gemini-v2' || v === '3d' || v === '2') return 'gemini-v2'
  return undefined
}

function readInitialEdition(): ExperimentEdition {
  try {
    const loc = globalThis.location
    if (loc !== undefined) {
      const searchMatch = parseEditionParam(new URLSearchParams(loc.search).get('edition'))
      if (searchMatch !== undefined) return searchMatch
      const hashQueryIdx = loc.hash.indexOf('?')
      if (hashQueryIdx >= 0) {
        const hashMatch = parseEditionParam(new URLSearchParams(loc.hash.slice(hashQueryIdx + 1)).get('edition'))
        if (hashMatch !== undefined) return hashMatch
      }
    }
  } catch {
    /* ignore in SSR / non-browser tests */
  }
  try {
    const saved = parseEditionParam(globalThis.localStorage?.getItem(EDITION_STORAGE_KEY))
    if (saved !== undefined) return saved
  } catch {
    /* private mode / restricted storage */
  }
  return 'gemini-v2'
}

let currentEdition: ExperimentEdition = readInitialEdition()
const listeners = new Set<() => void>()

export function getExperimentEdition(): ExperimentEdition {
  return currentEdition
}

export function setExperimentEdition(next: ExperimentEdition): void {
  if (currentEdition === next) return
  currentEdition = next
  try {
    globalThis.localStorage?.setItem(EDITION_STORAGE_KEY, next)
  } catch {
    /* ignore storage errors */
  }
  for (const listener of listeners) listener()
}

export function subscribeExperimentEdition(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useExperimentEdition(): readonly [ExperimentEdition, (next: ExperimentEdition) => void] {
  const edition = useSyncExternalStore(
    subscribeExperimentEdition,
    getExperimentEdition,
    () => 'gemini-v2' as ExperimentEdition,
  )
  return [edition, setExperimentEdition] as const
}
