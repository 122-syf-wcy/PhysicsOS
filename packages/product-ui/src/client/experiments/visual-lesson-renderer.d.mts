export const RENDERER_BUILD_ID: 'physicsos-visual-lesson:1'
export interface LessonParameter { id: string; label: string; unit?: string; default: number; values: number[] }
export interface LessonMetadata { title: string; durationSeconds: number; steps: { title: string; text: string; at: number }[]; parameters: LessonParameter[] }
export interface LessonReadout { id: string; label: string; symbol: string; unit: string; value: number; formula?: string }
export interface LessonSnapshot {
  mode: 'webgl' | '2d'; fallbackReason: string; time: number; sampleTime: number; stepIndex: number; frameIndex: number; variantId: string;
  parameters: Record<string, number>; objects: { id: string; label: string; kind: string; color: string; position: number[]; vector?: number[] }[];
  readouts: LessonReadout[]; camera: { position: number[]; target: number[]; zoom: number }
}
export interface LessonRenderer {
  readonly canvas: HTMLCanvasElement; metadata: LessonMetadata; snapshot(): LessonSnapshot; render(t: number, variantId?: string): LessonSnapshot;
  seek(t: number): LessonSnapshot; setStep(i: number): LessonSnapshot; setParameter(id: string, value: number): LessonSnapshot;
  orbit(yaw: number, pitch?: number): LessonSnapshot; resetView(): LessonSnapshot; reset(): LessonSnapshot; setMode(mode: LessonSnapshot['mode']): LessonSnapshot; resize(w?: number, h?: number): void; dispose(): void
}
interface Options { force2D?: boolean; onModeChange?(mode: LessonSnapshot['mode'], reason: string): void; onError?(message: string): void }
export function createLessonRenderer(host: HTMLElement, lesson: unknown, options?: Options): LessonRenderer
export function createVisualLessonRenderer(canvas: HTMLCanvasElement, lesson: unknown, options?: Options): LessonRenderer
