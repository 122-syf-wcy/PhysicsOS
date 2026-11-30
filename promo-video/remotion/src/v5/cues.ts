/**
 * v5《一束光》时间轴（秒）。旁白起点是手排的；句内的词起点来自成品音频的能量包络
 *（ASR 的词级时间戳在数字处会偏 0.5 s，不用它对点）。
 */
import durations from './voiceover-durations.json'

export const FPS = 30
export const TOTAL = 84
export const TOTAL_FRAMES = TOTAL * FPS

/** 场景边界（转场跨在边界两侧）。 */
export const SCENE = {
  galileo: { from: 0, to: 15.3 },
  newton: { from: 15.3, to: 27.6 },
  faraday: { from: 27.6, to: 35.6 },
  triptych: { from: 35.6, to: 41.0 },
  classroom: { from: 41.0, to: 46.3 },
  screen: { from: 46.3, to: 51.6 },
  product: { from: 51.6, to: 69.3 },
  valley: { from: 69.3, to: 77.8 },
  lockup: { from: 77.8, to: TOTAL },
} as const

type Id = keyof typeof durations
const START: Record<Id, number> = {
  v01: 1.5,
  v02: 7.5,
  v03: 16.1,
  v04: 21.1,
  v05: 28.3,
  v06: 36.1,
  v07: 41.8,
  v08: 47.2,
  v09: 51.9,
  v10: 59.3,
  v11: 63.3,
  v12: 70.3,
  v13: 78.6,
}

export const VO = (Object.keys(START) as Id[]).map((id) => ({ id, start: START[id], end: START[id] + durations[id] }))
export const vo = (id: Id) => START[id]

/** 句内词起点（相对该句开头，秒）→ 绝对时间。 */
const at = (id: Id, rel: number) => START[id] + rel

/** 字幕：按停顿拆成短句，每条 ≤ 13 个字，跟着说话的节奏换。 */
export const SUBS: { from: number; to: number; text: string }[] = [
  { from: at('v01', 0.0), to: at('v01', 2.9), text: '1604 年，伽利略松开手' },
  { from: at('v01', 3.0), to: at('v01', 5.4), text: '让一个铜球滚下斜面' },
  { from: at('v02', 0.0), to: at('v02', 3.05), text: '相等的时间里，它走过的路' },
  { from: at('v02', 3.15), to: at('v02', 6.9), text: '是 1、3、5、7' },
  { from: at('v03', 0.0), to: at('v03', 3.3), text: '1666 年，牛顿在窗板上' },
  { from: at('v03', 3.38), to: at('v03', 4.85), text: '钻了一个小孔' },
  { from: at('v04', 0.0), to: at('v04', 2.55), text: '一束阳光穿过棱镜' },
  { from: at('v04', 2.65), to: at('v04', 5.95), text: '白光里，藏着所有的颜色' },
  { from: at('v05', 0.0), to: at('v05', 2.56), text: '1831 年，法拉第' },
  { from: at('v05', 2.64), to: at('v05', 4.6), text: '把磁铁推进线圈' },
  { from: at('v05', 4.85), to: at('v05', 6.75), text: '指针，动了' },
  { from: at('v06', 0.0), to: at('v06', 2.46), text: '四百多年来，物理' },
  { from: at('v06', 2.54), to: at('v06', 4.6), text: '是在实验里被看见的' },
  { from: at('v07', 0.0), to: at('v07', 2.6), text: '可是，很多教室里' },
  { from: at('v07', 2.7), to: at('v07', 4.1), text: '没有实验室' },
  { from: at('v08', 0.0), to: at('v08', 3.4), text: '直到，一块屏幕亮了起来' },
  { from: at('v09', 0.0), to: at('v09', 1.85), text: 'PhysicsOS' },
  { from: at('v09', 2.05), to: at('v09', 3.75), text: '伽利略的斜面' },
  { from: at('v09', 4.0), to: at('v09', 5.4), text: '牛顿的光' },
  { from: at('v09', 5.55), to: at('v09', 7.2), text: '法拉第的线圈' },
  { from: at('v10', 0.0), to: at('v10', 3.5), text: '76 个实验，打开就能做' },
  { from: at('v11', 0.0), to: at('v11', 1.85), text: '想不通，就问' },
  { from: at('v11', 1.95), to: at('v11', 5.1), text: '答案，由物理引擎验算' },
  { from: at('v12', 0.0), to: at('v12', 2.35), text: '如果物理是一束光' },
  { from: at('v12', 2.5), to: at('v12', 3.92), text: '我想让它' },
  { from: at('v12', 4.0), to: at('v12', 6.4), text: '照到没有实验室的地方' },
  { from: at('v13', 0.0), to: at('v13', 2.6), text: '现在，轮到你了' },
]

/** 画面对点用的词起点（绝对秒）。 */
export const CUE = {
  // 伽利略
  release: at('v01', 1.6), // 「伽利略松开手」
  numbers: [at('v02', 4.15), at('v02', 4.77), at('v02', 5.6), at('v02', 6.33)], // 一 三 五 七
  paths: at('v02', 1.88), // 「它走过的路」
  // 牛顿
  drill: at('v03', 3.41), // 「钻了一个小孔」
  sunbeam: at('v04', 0.07), // 「一束阳光」
  prism: at('v04', 1.41), // 「穿过棱镜」
  white: at('v04', 2.8), // 「白光里」
  colours: at('v04', 3.89), // 「藏着所有的颜色」
  // 法拉第
  push: at('v05', 3.5), // 「推进线圈」
  needle: at('v05', 5.0), // 「指针」
  moved: at('v05', 6.07), // 「动了」
  // 四百年
  years: at('v06', 0.08),
  seen: at('v06', 2.56), // 「是在实验里被看见的」
  // 教室
  noLab: at('v07', 2.73),
  // 屏幕
  lit: at('v08', 2.28), // 「亮」
  // 产品
  brand: at('v09', 0.08),
  incline: at('v09', 2.19),
  light: at('v09', 4.16),
  coil: at('v09', 5.69),
  count: at('v10', 0.08),
  open: at('v10', 1.87),
  ask: at('v11', 1.24),
  answer: at('v11', 2.07),
  engine: at('v11', 2.93),
  // 山谷
  beam: at('v12', 0.08),
  reach: at('v12', 4.04), // 「照到」
  // 落版
  now: at('v13', 0.09),
  yourTurn: at('v13', 1.11),
} as const

/** 画面左下的「章节标」：年份（或品牌）+ 小标签。 */
export const TAGS: { from: number; to: number; year?: string; brand?: boolean; label: string }[] = [
  { from: 1.3, to: 15.0, year: '1604', label: '伽利略 · 帕多瓦' },
  { from: 16.0, to: 27.2, year: '1666', label: '牛顿 · 伍尔索普' },
  { from: 28.2, to: 35.5, year: '1831', label: '法拉第 · 伦敦' },
  { from: 41.2, to: 51.0, year: '2026', label: '今天' },
  { from: 51.9, to: 54.0, brand: true, label: '首页' },
  { from: 54.0, to: 55.95, brand: true, label: '斜面运动' },
  { from: 55.95, to: 57.5, brand: true, label: '小孔成像' },
  { from: 57.5, to: 59.2, brand: true, label: '变压器' },
  { from: 59.2, to: 63.1, brand: true, label: '实验中心' },
  { from: 63.1, to: 69.0, brand: true, label: 'AI 解题' },
]
