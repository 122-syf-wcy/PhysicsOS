/**
 * S2 · 1666，牛顿的光（15.3 – 27.6 s）
 * 底板是「光还没进来」的房间；光是逐帧「揭」出来的：窗板上亮起一个小孔 → 一束阳光横穿房间 →
 * 穿过棱镜 → 展开成扇形的颜色 → 落在墙上。揭示的内容来自同一幅定稿画板（有光的那一张），
 * 所以光的形状、颜色和画里的一笔不差。
 */
import React from 'react'
import { AbsoluteFill } from 'remotion'
import { CUE } from './cues'
import { camAt, clamp01, ease, inOut, lerp, outCubic, rnd, type CamKey } from './lib'
import { Plate, type OverlayDraw } from './Plate'

/* 画板像素 */
const HOLE = { x: 217, y: 705 }
const PRISM = { x: 2040, y: 1203 }
const beamY = (x: number) => HOLE.y + ((PRISM.y - HOLE.y) / (PRISM.x - HOLE.x)) * (x - HOLE.x)
const WALL = { x: 3380, y: 1240 }

const T_HOLE = CUE.drill + 0.42 // 小孔亮起
const T_BEAM = T_HOLE + 0.3 // 光束出发
const T_PRISM = CUE.prism - 0.06 // 到达棱镜
const T_FAN = T_PRISM + 1.75 // 扇形铺到墙边
const T_WALL = CUE.colours + 0.9 // 墙上的光谱完全显出来

/** 光的前沿（画板 x）：小孔 → 棱镜 → 墙边 */
const frontX = (t: number) => {
  if (t < T_BEAM) return HOLE.x
  if (t < T_PRISM) return lerp(HOLE.x + 30, PRISM.x, inOut(clamp01((t - T_BEAM) / (T_PRISM - T_BEAM))))
  return lerp(PRISM.x, 3260, outCubic(clamp01((t - T_PRISM - 0.08) / (T_FAN - T_PRISM))))
}

const CAM: CamKey[] = [
  { t: 15.3, cx: 760, cy: 520, zoom: 1.34 },
  { t: 19.4, cx: 478, cy: 432, zoom: 2.02, ease: inOut },
  { t: T_BEAM, cx: 482, cy: 434, zoom: 2.0 },
  { t: T_PRISM + 0.15, cx: 1000, cy: 612, zoom: 1.86, ease: inOut },
  { t: T_WALL + 0.1, cx: 1176, cy: 592, zoom: 1.3, ease: inOut },
  { t: 27.9, cx: 1150, cy: 586, zoom: 1.26 },
]
const REF = { cx: 960, cy: 560, zoom: 1.3 }

const draw =
  (t: number): OverlayDraw =>
  (ctx, img) => {
    /* 1 揭示：先画遮罩（柔边），再把「有光」的画板按遮罩贴进来 */
    const hole = clamp01((t - T_HOLE) / 0.35)
    if (hole > 0) {
      const fx = frontX(t)
      const wall = ease(t, T_FAN - 0.5, T_WALL - T_FAN + 0.5, inOut)
      ctx.save()
      ctx.filter = 'blur(26px)'
      ctx.fillStyle = '#fff'
      ctx.beginPath()
      ctx.arc(HOLE.x, HOLE.y, 40 + 170 * outCubic(hole), 0, Math.PI * 2)
      ctx.fill()
      if (t >= T_BEAM) ctx.fillRect(HOLE.x, 0, fx - HOLE.x, 2160)
      if (wall > 0) {
        ctx.filter = 'blur(90px)'
        ctx.beginPath()
        ctx.ellipse(WALL.x, WALL.y, 120 + wall * 1250, 160 + wall * 1700, 0, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()
      ctx.globalCompositeOperation = 'source-in'
      ctx.drawImage(img.on, 0, 0, 3840, 2160)
      ctx.globalCompositeOperation = 'source-over'
    }

    /* 2 小孔亮起的一瞬：一团白光 + 十字星芒 */
    const burst = (t - T_HOLE) / 0.9
    if (burst > 0 && burst < 1) {
      const a = (1 - burst) ** 1.6
      const r = 60 + 260 * outCubic(burst)
      const g = ctx.createRadialGradient(HOLE.x, HOLE.y, 0, HOLE.x, HOLE.y, r)
      g.addColorStop(0, `rgba(255,253,244,${0.95 * a})`)
      g.addColorStop(0.3, `rgba(255,247,222,${0.6 * a})`)
      g.addColorStop(1, 'rgba(255,247,222,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(HOLE.x, HOLE.y, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = `rgba(255,252,240,${0.9 * a})`
      ctx.lineCap = 'round'
      for (let i = 0; i < 4; i++) {
        const ang = (i * Math.PI) / 2 + 0.35
        const len = (i % 2 ? 150 : 230) * outCubic(clamp01(burst * 2.2))
        ctx.lineWidth = 5 * a + 1
        ctx.beginPath()
        ctx.moveTo(HOLE.x + Math.cos(ang) * 24, HOLE.y + Math.sin(ang) * 24)
        ctx.lineTo(HOLE.x + Math.cos(ang) * len, HOLE.y + Math.sin(ang) * len)
        ctx.stroke()
      }
    }

    /* 3 光束的头：一小团移动的亮光，盖住揭示的前沿 */
    if (t >= T_BEAM && t < T_PRISM + 0.25) {
      const fx = frontX(t)
      const fy = beamY(fx)
      const a = Math.min(1, (t - T_BEAM) / 0.2) * clamp01((T_PRISM + 0.25 - t) / 0.25)
      const g = ctx.createRadialGradient(fx, fy, 0, fx, fy, 150)
      g.addColorStop(0, `rgba(255,254,246,${0.95 * a})`)
      g.addColorStop(0.25, `rgba(255,248,224,${0.55 * a})`)
      g.addColorStop(1, 'rgba(255,248,224,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(fx, fy, 150, 0, Math.PI * 2)
      ctx.fill()
    }

    /* 4 棱镜被点亮的一闪 */
    const hit = (t - T_PRISM) / 0.8
    if (hit > 0 && hit < 1) {
      const a = (1 - hit) ** 1.4
      const r = 90 + 300 * outCubic(hit)
      const g = ctx.createRadialGradient(PRISM.x, PRISM.y, 0, PRISM.x, PRISM.y, r)
      g.addColorStop(0, `rgba(255,255,250,${0.9 * a})`)
      g.addColorStop(0.35, `rgba(255,250,232,${0.45 * a})`)
      g.addColorStop(1, 'rgba(255,250,232,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(PRISM.x, PRISM.y, r, 0, Math.PI * 2)
      ctx.fill()
    }

    /* 5 光束里的微尘：只在已经有光的那一段里飘 */
    if (t >= T_BEAM) {
      const fx = frontX(t)
      for (let i = 0; i < 46; i++) {
        const x0 = HOLE.x + 60 + rnd(i, 1) * (PRISM.x - HOLE.x - 120)
        const x = x0 + Math.sin(t * (0.25 + rnd(i, 2) * 0.3) + i) * 26 + (t - T_BEAM) * (4 + rnd(i, 5) * 8)
        if (x > Math.min(fx, PRISM.x) - 30 || x < HOLE.x + 40) continue
        const y = beamY(x) + (rnd(i, 3) - 0.5) * 34 + Math.cos(t * (0.4 + rnd(i, 4) * 0.5) + i * 2.1) * 7
        const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * (1.2 + rnd(i, 6) * 2.2) + i * 1.7))
        const born = clamp01((fx - x) / 160)
        ctx.fillStyle = `rgba(255,253,240,${0.85 * tw * born})`
        ctx.beginPath()
        ctx.arc(x, y, 2.2 + rnd(i, 7) * 2.6, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  }

export const S2Newton: React.FC<{ t: number }> = ({ t }) => {
  const cam = camAt(t, CAM)
  const par = { x: (cam.cx - REF.cx) * 0.04, y: (cam.cy - REF.cy) * 0.04 }
  const dolly = 0.04 * Math.log(cam.zoom / REF.zoom)
  return (
    <AbsoluteFill>
      <Plate name="newton-off" depth="newton" cam={cam} par={par} dolly={dolly} focus={0.5} images={{ on: 'v5/plates/newton.jpg' }} draw={draw(t)} />
    </AbsoluteFill>
  )
}
