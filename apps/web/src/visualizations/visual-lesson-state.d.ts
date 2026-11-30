declare module '@product/experiments/visual-lesson-state.mjs' {
  import type { LessonMetadata, LessonSnapshot } from '@product/experiments/visual-lesson-renderer.mjs'

  interface LessonState {
    input: { title: string }
    duration: number
    steps: LessonMetadata['steps']
    parameters: LessonMetadata['parameters']
    byVariant: Map<string, { values: Record<string, number> }>
    byParameter: Map<string, LessonMetadata['parameters'][number]>
    combinations: Map<string, string>
    combinationKey: (values: Record<string, number>) => string
  }

  export function prepareVisualLesson(lesson: unknown): LessonState
  export function evaluateVisualFrame(model: LessonState, time: number, variantId: string): Omit<LessonSnapshot, 'mode' | 'fallbackReason' | 'camera'>
}
