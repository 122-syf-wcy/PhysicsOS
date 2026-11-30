/**
 * S3 · 1831，法拉第的线圈（27.6 – 35.6 s）
 * 底板是「磁铁还没推进去」；旁白说完「推进线圈」的那个停顿里，手把磁铁推进去（换成定稿画板的姿势），
 * 一道亮光沿导线跑到检流计，指针应声摆动——感应电流只在磁通量变化的那一瞬出现，所以指针是「一摆、再荡回零」。
 */
import React from 'react'
import { AbsoluteFill } from 'remotion'
import { camAt, clamp01, inOut, outCubic, type CamKey } from './lib'
import { Plate, type OverlayDraw } from './Plate'

export const T_PUSH = 32.9
/** 「四张小画」里指针再摆一次的时刻 */
export const T_AGAIN = 39.43 // = S4Years.sweepAt(2)：光带扫到第三张小画
const HUB = { x: 3281, y: 1341 }
const COIL = { x: 1090, y: 1610 }

/** 指针偏角（度，顺时针为正）：一次冲击后的阻尼摆动。 */
export const needleDeg = (t: number) => {
  const tau = t - T_PUSH - 0.07
  if (tau <= 0) return 0
  let deg = 44 * Math.exp(-0.8 * tau) * Math.sin(2 * Math.PI * 0.75 * tau)
  // 小画里的「再来一次」：磁铁抽出来，指针朝反方向摆（感应电流反向）
  const tau2 = t - T_AGAIN
  if (tau2 > 0) deg -= 30 * Math.exp(-1.5 * tau2) * Math.sin(2 * Math.PI * 0.9 * tau2)
  return deg
}

const WIRES: [number, number][][] = [
  [[1440, 1545], [1600, 1580], [1750, 1680], [1900, 1745], [2100, 1775], [2300, 1780], [2500, 1760], [2700, 1710], [2850, 1670], [2990, 1640]],
  [[1440, 1680], [1600, 1700], [1700, 1750], [1900, 1795], [2200, 1818], [2500, 1815], [2700, 1790], [2850, 1755], [2990, 1718]],
]
const lengths = WIRES.map((w) => {
  const acc = [0]
  for (let i = 1; i < w.length; i++) acc.push(acc[i - 1] + Math.hypot(w[i][0] - w[i - 1][0], w[i][1] - w[i - 1][1]))
  return acc
})
const pointAt = (wi: number, s: number) => {
  const w = WIRES[wi]
  const acc = lengths[wi]
  const d = clamp01(s) * acc[acc.length - 1]
  let i = 1
  while (i < acc.length - 1 && acc[i] < d) i++
  const u = (d - acc[i - 1]) / (acc[i] - acc[i - 1])
  return [w[i - 1][0] + (w[i][0] - w[i - 1][0]) * u, w[i - 1][1] + (w[i][1] - w[i - 1][1]) * u] as const
}

const CAM: CamKey[] = [
  { t: 27.6, cx: 950, cy: 600, zoom: 1.03 },
  { t: T_PUSH, cx: 985, cy: 622, zoom: 1.1, ease: (u) => u },
  { t: T_PUSH + 0.12, cx: 987, cy: 623, zoom: 1.108, ease: (u) => u },
  { t: 34.3, cx: 1368, cy: 700, zoom: 1.75, ease: inOut },
  { t: 36.4, cx: 1366, cy: 699, zoom: 1.82, ease: (u) => u },
]
const REF = { cx: 985, cy: 622, zoom: 1.1 }

const needle = (ctx: CanvasRenderingContext2D, deg: number, alpha: number) => {
  ctx.save()
  ctx.translate(HUB.x, HUB.y)
  ctx.rotate((deg * Math.PI) / 180)
  ctx.globalAlpha = alpha
  ctx.fillStyle = '#2b2a2d'
  ctx.beginPath()
  ctx.moveTo(-5, -18)
  ctx.lineTo(-2.6, -212)
  ctx.lineTo(-14, -208)
  ctx.lineTo(0, -266)
  ctx.lineTo(14, -208)
  ctx.lineTo(2.6, -212)
  ctx.lineTo(5, -18)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

const draw =
  (t: number): OverlayDraw =>
  (ctx, img) => {
    const tau = t - T_PUSH

    /* 1 推：换成「磁铁在线圈里」的姿势（只换手臂这一块）。一帧换完，不叠化——两个姿势叠在一起会看到两只手 */
    if (tau > -1e-6) ctx.drawImage(img.post, 120, 500, 1260, 1340, 120, 500, 1260, 1340)

    /* 2 线圈口的几道短线 + 一圈暖光：这一下是「推」 */
    if (tau > 0 && tau < 0.7) {
      const u = tau / 0.7
      const a = (1 - u) ** 1.5
      const g = ctx.createRadialGradient(COIL.x, COIL.y, 60, COIL.x, COIL.y, 430 + 120 * u)
      g.addColorStop(0, `rgba(255,236,190,${0.42 * a})`)
      g.addColorStop(1, 'rgba(255,236,190,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(COIL.x, COIL.y, 560, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = `rgba(36,57,46,${0.75 * a})`
      ctx.lineWidth = 6
      ctx.lineCap = 'round'
      const reach = outCubic(clamp01(u * 2.5))
      for (const [ang, r0, len] of [
        [-2.55, 250, 70],
        [-2.9, 262, 92],
        [3.04, 258, 78],
      ] as const) {
        ctx.beginPath()
        ctx.moveTo(870 + Math.cos(ang) * r0, 1600 + Math.sin(ang) * r0 * 0.9)
        ctx.lineTo(870 + Math.cos(ang) * (r0 + len * reach), 1600 + Math.sin(ang) * (r0 + len * reach) * 0.9)
        ctx.stroke()
      }
    }

    /* 3 沿导线跑过去的一道亮光 */
    if (tau > 0 && tau < 0.75) {
      const head = outCubic(clamp01(tau / 0.45))
      const fade = clamp01((0.75 - tau) / 0.3)
      for (let wi = 0; wi < WIRES.length; wi++) {
        const seg = 26
        for (let i = 0; i < seg; i++) {
          const s0 = head - 0.26 * (i / seg)
          const s1 = head - 0.26 * ((i + 1) / seg)
          if (s0 <= 0) break
          const k = 1 - i / seg
          const [x0, y0] = pointAt(wi, s0)
          const [x1, y1] = pointAt(wi, Math.max(0, s1))
          ctx.strokeStyle = `rgba(255,250,228,${0.95 * k * fade})`
          ctx.lineWidth = 5 + 9 * k
          ctx.lineCap = 'round'
          ctx.beginPath()
          ctx.moveTo(x0, y0)
          ctx.lineTo(x1, y1)
          ctx.stroke()
        }
        const [hx, hy] = pointAt(wi, head)
        const g = ctx.createRadialGradient(hx, hy, 0, hx, hy, 70)
        g.addColorStop(0, `rgba(255,253,240,${0.95 * fade})`)
        g.addColorStop(1, 'rgba(255,246,214,0)')
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.arc(hx, hy, 70, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    /* 4 指针：阻尼摆动；转得快的那几帧按半帧快门叠几份，像真的拍到了运动 */
    const now = needleDeg(t)
    const prev = needleDeg(t - 1 / 60)
    const n = Math.max(1, Math.min(6, Math.ceil(Math.abs(now - prev) / 1.1)))
    const a = n === 1 ? 0.94 : 1 - 0.07 ** (1 / n)
    // 淡淡的投影
    ctx.save()
    ctx.translate(5, 7)
    needle(ctx, now, 0.14)
    ctx.restore()
    for (let i = 0; i < n; i++) needle(ctx, prev + ((now - prev) * (i + 1)) / n, a)
  }

export const S3Faraday: React.FC<{ t: number }> = ({ t }) => {
  const cam = camAt(t, CAM)
  const par = { x: (cam.cx - REF.cx) * 0.04, y: (cam.cy - REF.cy) * 0.04 }
  const dolly = 0.04 * Math.log(cam.zoom / REF.zoom)
  return (
    <AbsoluteFill>
      <Plate name="faraday-pre" depth="faraday" cam={cam} par={par} dolly={dolly} focus={0.62} images={{ post: 'v5/plates/faraday.jpg' }} draw={draw(t)} />
    </AbsoluteFill>
  )
}
