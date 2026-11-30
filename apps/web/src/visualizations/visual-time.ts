const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3, useGrouping: false })
export function formatReading(n: number): string {
  return n && (Math.abs(n) < .001 || Math.abs(n) >= 1e7) ? n.toExponential(2) : number.format(n)
}

export type LessonPlaybackRate = 'teaching' | number

// Teaching speed gives even a very short simulation an observation window; numeric speeds are physical multipliers.
export function playbackTimeScale(duration: number, rate: LessonPlaybackRate = 'teaching'): number {
  return rate === 'teaching' ? Math.min(0.5, duration / 6) : rate
}

export function formatLessonTime(t: number, duration: number): string {
  if (duration > 0 && duration < 1) {
    const units = [[1e-3, 'ms'], [1e-6, 'µs'], [1e-9, 'ns'], [1e-12, 'ps'], [1e-15, 'fs']] as const
    const unit = units.find(([scale]) => duration >= scale)
    return unit ? `${formatReading(t / unit[0])} ${unit[1]}` : `${formatReading(t)} s`
  }
  const tenths = Math.round(t * 10), whole = duration < 10 ? Math.floor(tenths / 10) : Math.floor(t)
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}${duration < 10 ? `.${tenths % 10}` : ''}`
}
