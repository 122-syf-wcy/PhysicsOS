/**
 * 动效工作台（video-shotcraft 的 workbench）读的清单：把 v5《一束光》拆成几条轨。
 *   镜头轨   15 段画面，按分镜表的镜头切（src/v5/cues.ts 的 SCENE + S6Product 的各页起点）
 *   字幕轨   26 条旁白字幕（cues.ts 的 SUBS），文案 / 字号 / 颜色可改
 *   叠加层   纸纹，强度可调
 *   声音     旁白、音效、配乐三条整轨（Sound.tsx 的 STEMS）
 * 时间全部来自成片自己的时间表，这里不另抄一份；原样导入、什么都不改，渲出来就是成片（original = Film）。
 * 画面是一条连续的时间线，八处转场都跨在段与段的接缝上——所以单独挪动、删掉某一段，会把它两头的转场切开。
 */
import { FPS, SCENE, SUBS, TOTAL_FRAMES } from './v5/cues'
import { BAND_T, Film } from './v5/Film'
import { GRAIN_OPACITY, SUBTITLE } from './v5/lib'
import { PRODUCT_PAGES } from './v5/S6Product'
import { STEMS } from './v5/Sound'
import { T } from './v5/theme'
import { GrainUnit, segment, SubtitleUnit } from './v5/units'

/** 第一个满足 帧/FPS ≥ sec 的帧，和最后一个满足 帧/FPS ≤ sec 的帧——用的就是成片里那两个比较。 */
const firstFrame = (sec: number) => {
  let f = Math.ceil(sec * FPS)
  while ((f - 1) / FPS >= sec) f--
  while (f / FPS < sec) f++
  return f
}
const lastFrame = (sec: number) => {
  let f = Math.floor(sec * FPS)
  while ((f + 1) / FPS <= sec) f++
  while (f / FPS > sec) f--
  return f
}

const PAGE_LABEL: Record<string, string> = {
  incline: '6b 伽利略的斜面 → 斜面运动',
  pinhole: '6c 牛顿的光 → 小孔成像',
  transformer: '6d 法拉第的线圈 → 变压器',
  centre: '6e 实验中心',
  wall: '6f 76 张卡片的墙',
  chat: '6g AI 解题',
}

/** 镜头起点（秒），编号与 STORYBOARD-v5.md 的分镜表一致。 */
const SHOTS: { id: string; label: string; from: number }[] = [
  { id: 'galileo', label: '1 伽利略的斜面 · 1604', from: SCENE.galileo.from },
  { id: 'newton', label: '2 牛顿的光 · 1666', from: SCENE.newton.from },
  { id: 'faraday', label: '3 法拉第的线圈 · 1831', from: SCENE.faraday.from },
  { id: 'years', label: '4a 四百多年', from: SCENE.triptych.from },
  { id: 'classroom', label: '4b 没有实验室的教室', from: SCENE.classroom.from },
  { id: 'screen', label: '5 一块屏幕亮了起来', from: SCENE.screen.from },
  { id: 'home', label: '6a 首页', from: SCENE.product.from },
  ...PRODUCT_PAGES.map((p) => ({ id: p.id, label: PAGE_LABEL[p.id] ?? p.id, from: p.from })),
  { id: 'valley', label: '7 如果物理是一束光', from: SCENE.valley.from },
  { id: 'lockup', label: '8 现在，轮到你了', from: SCENE.lockup.from },
]
const CUTS = [...SHOTS.map((s) => Math.round(s.from * FPS)), TOTAL_FRAMES]

export const WORKBENCH = {
  name: 'PhysicsOS ·《一束光》',
  fps: FPS,
  width: 1920,
  height: 1080,
  total: TOTAL_FRAMES,
  background: T.paper,
  shots: SHOTS.map((s, i) => ({ id: s.id, label: s.label, from: CUTS[i], duration: CUTS[i + 1] - CUTS[i], component: segment(CUTS[i]) })),
  // 成片在落版前收掉字幕带，最后一句「现在，轮到你了」是落版的标题，不走字幕
  captions: SUBS.filter((s) => s.from < BAND_T.end).map((s, i) => {
    const at = firstFrame(s.from)
    const frames = lastFrame(s.to) - at + 1
    return {
      id: `sub-${String(i + 1).padStart(2, '0')}`,
      label: s.text,
      from: at,
      duration: frames,
      component: SubtitleUnit,
      props: { text: s.text, at, from: s.from, to: s.to, frames },
      schema: [
        { type: 'text', key: 'text', label: '文案', default: '' },
        { type: 'number', key: 'size', label: '字号', default: SUBTITLE.size, min: 30, max: 96, step: 2, unit: 'px' },
        { type: 'color', key: 'color', label: '颜色', default: SUBTITLE.color },
      ],
      durationProp: 'dur',
      cardId: 'subtitle',
      cardName: '旁白字幕',
    }
  }),
  overlays: [
    {
      id: 'grain',
      label: '纸纹',
      from: 0,
      duration: TOTAL_FRAMES,
      component: GrainUnit,
      props: { opacity: GRAIN_OPACITY },
      schema: [{ type: 'slider', key: 'opacity', label: '纸纹强度', default: GRAIN_OPACITY, min: 0, max: 1, step: 0.05 }],
    },
  ],
  // 三条都是离线预混好的整轨（scripts/v5-score.py），每条和成片一样长
  sfx: [
    { from: 0, duration: TOTAL_FRAMES, src: STEMS.vo, volume: 1, label: '旁白' },
    { from: 0, duration: TOTAL_FRAMES, src: STEMS.sfx, volume: 1, label: '音效' },
  ],
  bgm: [{ from: 0, duration: TOTAL_FRAMES, src: STEMS.bgm, volume: 1, label: '配乐' }],
  // 自上而下：纸纹压在字幕上，字幕压在画面上（与 Film.tsx 的叠放顺序一致）
  order: ['overlays', 'captions'],
  original: Film,
}
