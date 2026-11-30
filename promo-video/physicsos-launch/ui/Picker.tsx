/** The 实验中心 page: the product's own ExperimentPicker, fed fixed stand-ins for the stores it reads. */
import { ExperimentPicker } from '@client/ExperimentPicker.tsx'
import type { PhysicsosKey } from '@client/locales.ts'
import pickerCss from '@client/ExperimentPicker.module.css'

const noop = () => {}

export interface PickerProps {
  readonly t: (key: PhysicsosKey) => string
  /** The newest scene the student opened: powers the 继续上次实验 card. */
  readonly recent: readonly { sceneId: string; title: string; domain: string; kind: 'experiment' | 'question'; updatedAt: number }[]
}

export function Picker({ t, recent }: PickerProps) {
  const useRecentExperiments = (selector: (state: any) => any) => selector({ items: recent })
  const useLearningRecord = (selector: (state: any) => any) => selector({ attempts: [] })
  return (
    <ExperimentPicker t={t} openSurface={noop} useRecentExperiments={useRecentExperiments as any} useLearningRecord={useLearningRecord as any} onFreeBuild={noop} onNewCanvas={noop} onAddTemplate={noop} />
  )
}

export const pickerClasses = pickerCss
