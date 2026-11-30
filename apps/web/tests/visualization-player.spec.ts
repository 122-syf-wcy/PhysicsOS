import { expect, it } from 'vitest'
import { formatLessonTime, formatReading, playbackTimeScale } from '../src/visualizations/visual-time.ts'

it('keeps physical time in seconds while making a microscopic process visible to a class', () => {
  const duration = 12e-9
  expect(3 * playbackTimeScale(duration)).toBeCloseTo(duration / 2, 16)
  expect(formatLessonTime(duration / 2, duration)).toBe('6 ns')
  expect(formatLessonTime(0, duration)).toBe('0 ns')
  expect(formatReading(1.6e-19)).toBe('1.60e-19')
})

it('defaults to a six-second observation window, with a half-speed ceiling', () => {
  expect(6 * playbackTimeScale(1.2)).toBeCloseTo(1.2)
  expect(playbackTimeScale(2)).toBeCloseTo(1 / 3)
  expect(playbackTimeScale(20)).toBe(0.5)
})

it('keeps explicit multipliers literal and rounds crossing a second correctly', () => {
  expect(playbackTimeScale(2, 1)).toBe(1)
  expect(playbackTimeScale(12e-9, 1)).toBe(1)
  expect(playbackTimeScale(2, 0.25)).toBe(0.25)
  expect(formatLessonTime(.99, 2)).toBe('00:01.0')
  expect(formatLessonTime(65, 120)).toBe('01:05')
})
