/**
 * S7 · 如果物理是一束光（69.3 – 77.8 s）
 * 底板是同一幅山谷调成的清晨薄雾色；阳光从左上的太阳出发，沿着那道光一路走到山里的学校——
 * 光走到哪里，哪里才换成定稿画板的暖色（遮罩揭开，两层逐像素对齐）。
 * 「照到」那一拍光落在学校上，然后向整个山谷铺开；镜头跟着光下来，再拉开。
 */
import React from 'react'
import { AbsoluteFill } from 'remotion'
import { CUE } from './cues'
import { camAt, clamp01, ease, inOut, lerp, linear, outCubic, rnd, type CamKey } from './lib'
import { Plate, type OverlayDraw } from './Plate'

const SUN = { x: 698, y: 270 }
const SCHOOL = { x: 2531, y: 1170 }
const DIR = Math.atan2(SCHOOL.y - SUN.y, SCHOOL.x - SUN.x)
const DIST = Math.hypot(SCHOOL.x - SUN.x, SCHOOL.y - SUN.y)
const HALF = 0.19 // 光束半张角（弧度）
export const VALLEY_T = { beam: CUE.beam, reach: CUE.reach }

/** 光束前沿走到太阳—学校连线的几分之几 */
const front = (t: number) => ease(t, VALLEY_T.beam, VALLEY_T.reach - VALLEY_T.beam, (u) => u * u * (3 - 2 * u))

const MOTES = Array.from({ length: 54 }, (_, i) => ({ s: 0.08 + rnd(i, 1) * 0.9, a: (rnd(i, 2) - 0.5) * 2 * HALF * 0.86, r: 5 + rnd(i, 3) * 9, ph: rnd(i, 4) * 6.28, sp: 0.3 + rnd(i, 5) * 0.6 }))

const draw =
  (t: number): OverlayDraw =>
  (ctx, img) => {
    const f = front(t)
    const spread = ease(t, VALLEY_T.reach - 0.05, 3.4, inOut)

    /* 1 遮罩：太阳周围 + 已经走到的那一段光束 + 从学校铺开的一片 → 揭出暖色的定稿画板 */
    ctx.save()
    ctx.filter = 'blur(64px)'
    ctx.fillStyle = '#000'
    ctx.beginPath()
    ctx.arc(SUN.x, SUN.y, 400 + 220 * ease(t, 69.0, 6, linear), 0, Math.PI * 2)
    ctx.fill()
    if (f > 0) {
      ctx.beginPath()
      ctx.moveTo(SUN.x, SUN.y)
      ctx.arc(SUN.x, SUN.y, f * (DIST + 140), DIR - HALF, DIR + HALF)
      ctx.closePath()
      ctx.fill()
    }
    if (spread > 0) {
      ctx.beginPath()
      ctx.arc(SCHOOL.x, SCHOOL.y, 220 + 3900 * spread, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.filter = 'none'
    ctx.globalCompositeOperation = 'source-in'
    ctx.drawImage(img.on, 0, 0, 3840, 2160)
    ctx.restore()

    /* 2 光束本身：一层很淡的暖白，前沿最亮 */
    if (f > 0) {
      const len = f * (DIST + 140)
      const fade = 1 - 0.55 * spread
      ctx.save()
      ctx.filter = 'blur(26px)'
      const g = ctx.createRadialGradient(SUN.x, SUN.y, 0, SUN.x, SUN.y, len)
      g.addColorStop(0, `rgba(255,246,214,${0.3 * fade})`)
      g.addColorStop(0.75, `rgba(255,246,214,${0.2 * fade})`)
      g.addColorStop(1, 'rgba(255,246,214,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.moveTo(SUN.x, SUN.y)
      ctx.arc(SUN.x, SUN.y, len, DIR - HALF * 0.8, DIR + HALF * 0.8)
      ctx.closePath()
      ctx.fill()
      ctx.restore()
      // 前沿的一团光
      const hx = SUN.x + Math.cos(DIR) * len
      const hy = SUN.y + Math.sin(DIR) * len
      const ha = 0.5 * clamp01(f * 6) * (1 - ease(t, VALLEY_T.reach + 0.1, 1.2, outCubic))
      if (ha > 0) {
        const hg = ctx.createRadialGradient(hx, hy, 0, hx, hy, 330)
        hg.addColorStop(0, `rgba(255,250,228,${ha})`)
        hg.addColorStop(1, 'rgba(255,246,214,0)')
        ctx.fillStyle = hg
        ctx.beginPath()
        ctx.arc(hx, hy, 330, 0, Math.PI * 2)
        ctx.fill()
      }
      // 光里的浮尘
      for (const m of MOTES) {
        if (m.s > f) continue
        const d = m.s * (DIST + 140) + Math.sin(t * m.sp + m.ph) * 14
        const a = DIR + m.a + Math.sin(t * 0.4 + m.ph) * 0.006
        const tw = 0.45 + 0.55 * Math.sin(t * 1.7 * m.sp + m.ph) ** 2
        const born = clamp01((f - m.s) * 9)
        ctx.fillStyle = `rgba(255,248,220,${0.6 * tw * born * (1 - 0.6 * spread)})`
        ctx.beginPath()
        ctx.arc(SUN.x + Math.cos(a) * d, SUN.y + Math.sin(a) * d, m.r * 0.5, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    /* 3 「照到」：学校亮一下 */
    const hit = t - VALLEY_T.reach
    if (hit > -0.05 && hit < 1.8) {
      const a = 0.55 * clamp01((hit + 0.05) / 0.18) * (1 - clamp01((hit - 0.15) / 1.6)) ** 1.6
      const r = 420 + 500 * outCubic(clamp01(hit / 1.4))
      const g = ctx.createRadialGradient(SCHOOL.x, SCHOOL.y - 40, 0, SCHOOL.x, SCHOOL.y - 40, r)
      g.addColorStop(0, `rgba(255,248,222,${a})`)
      g.addColorStop(0.5, `rgba(255,244,208,${a * 0.45})`)
      g.addColorStop(1, 'rgba(255,244,208,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(SCHOOL.x, SCHOOL.y - 40, r, 0, Math.PI * 2)
      ctx.fill()
    }
  }

const AT_SCHOOL = { cx: 1180, cy: 590, zoom: 1.72 }
const CAM: CamKey[] = [
  { t: 68.6, cx: 620, cy: 345, zoom: 1.58 },
  { t: 70.4, cx: 640, cy: 352, zoom: 1.6, ease: linear },
  { t: 74.55, ...AT_SCHOOL, ease: inOut },
  { t: 75.0, cx: 1178, cy: 589, zoom: 1.715, ease: linear },
  { t: 78.2, cx: 965, cy: 560, zoom: 1.04, ease: inOut },
]

export const sunOnScreen = (t: number) => {
  const cam = camAt(t, CAM)
  return { x: 960 + (SUN.x / 2 - cam.cx) * cam.zoom, y: 540 + (SUN.y / 2 - cam.cy) * cam.zoom }
}

export const S7Valley: React.FC<{ t: number }> = ({ t }) => {
  const cam = camAt(t, CAM)
  const par = { x: (cam.cx - AT_SCHOOL.cx) * 0.04, y: (cam.cy - AT_SCHOOL.cy) * 0.04 }
  const dolly = 0.04 * Math.log(cam.zoom / AT_SCHOOL.zoom)
  return (
    <AbsoluteFill>
      <Plate name="valley-pre" depth="valley" cam={cam} par={par} dolly={dolly} focus={0.137} images={{ on: 'v5/plates/valley.jpg' }} draw={draw(t)} lift={lerp(0, 0.03, ease(t, VALLEY_T.reach, 2.5, outCubic))} />
    </AbsoluteFill>
  )
}
