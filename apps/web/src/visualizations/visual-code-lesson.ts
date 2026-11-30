import type { LessonMetadata, LessonSnapshot } from '@product/experiments/visual-lesson-renderer.mjs'
import { evaluateVisualFrame, prepareVisualLesson } from '@product/experiments/visual-lesson-state.mjs'

export type VisualCodeOrbit = readonly [yaw: number, pitch: number]
export type VisualCodeView = 'scene' | 'forces'
export type LessonDisplay = LessonSnapshot['mode'] | 'threejs'

/** Controller for the same solved samples as v1, without mounting a second renderer. */
export function createVisualCodeLesson(lesson: unknown) {
  const model = prepareVisualLesson(lesson)
  const metadata: LessonMetadata = { title: model.input.title, durationSeconds: model.duration, steps: model.steps, parameters: model.parameters }
  let orbit: VisualCodeOrbit = [0, 0]
  let frame = evaluateVisualFrame(model, 0, 'default')
  const snapshot = () => ({ ...frame, mode: 'threejs' as const, orbit })
  const render = (time: number, variantId = frame.variantId) => {
    frame = evaluateVisualFrame(model, time, variantId)
    return snapshot()
  }
  return {
    metadata, snapshot,
    seek: render,
    setStep: (index: number) => model.steps[index] ? render(model.steps[index].at) : snapshot(),
    setParameter(id: string, value: number) {
      if (!model.byParameter.get(id)?.values.includes(value)) throw new RangeError('参数值不在已求解档位内')
      const variant = model.combinations.get(model.combinationKey({ ...frame.parameters, [id]: value }))
      if (!variant) throw new RangeError('参数组合未经求解')
      return render(frame.time, variant)
    },
    orbit: (yaw: number, pitch = 0) => {
      const turn = Math.PI * 2
      const wrapped = ((orbit[0] + yaw + Math.PI) % turn + turn) % turn - Math.PI
      orbit = [wrapped, Math.max(-Math.PI / 2, Math.min(Math.PI / 2, orbit[1] + pitch))]
      return snapshot()
    },
    resetView: () => { orbit = [0, 0]; return snapshot() },
    reset: () => render(frame.time, 'default'),
    variants: [...model.byVariant].map(([id, variant]) => ({ id, values: variant.values })),
    compare: (variantId: string, time: number) => evaluateVisualFrame(model, time, variantId),
  }
}

export type VisualCodeLesson = ReturnType<typeof createVisualCodeLesson>
