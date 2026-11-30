export type VisualCodeView = 'scene' | 'forces'

export interface VisualCodeFrameSettings {
  readonly width: number
  readonly height: number
  readonly view?: VisualCodeView
  readonly orbit?: readonly [number, number]
}

export function makeVisualCodeFrame(
  lesson: unknown,
  time: number,
  variantIds: readonly string[],
  settings: VisualCodeFrameSettings,
): unknown
