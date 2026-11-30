/**
 * S1 · 1604，伽利略的斜面（0 – 15.3 s）
 * 一个铜球从手边滚下斜面；水钟每滴一次（相等的时间），就在斜面上留下一个影子。
 * 影子之间的路：1、3、5、7。铜球的位置按 s ∝ t² 逐帧算出来，不是摆拍。
 */
import React from 'react'
import { AbsoluteFill } from 'remotion'
import { CUE, SCENE } from './cues'
import { camAt, clamp01, ease, inOut, lerp, outCubic, type CamKey } from './lib'
import { Plate, type OverlayDraw } from './Plate'
import { T } from './theme'

/* 画板像素（3840×2160）里的斜面：槽面中心线 y = Y0 + K (x − X0) */
const K = 0.2221
const rampY = (x: number) => 1051 + K * (x - 1050)
const TH = Math.atan(K)
const NX = Math.sin(TH)
const NY = -Math.cos(TH)
const R = 31
const X0 = 1075
const L = 2615
const ROLL = 8 // 滚完全程的秒数
const TICKS = 4 // 每 2 s 一滴
export const RELEASE = CUE.release
/** 第 k 滴时铜球的位置（k = 0…4）：1 : 4 : 9 : 16 */
const tickX = (k: number) => X0 + L * (k / TICKS) ** 2
const center = (x: number) => ({ x: x + 0.92 * R * NX, y: rampY(x) + 0.92 * R * NY })

/** 松手后 tau 秒时铜球的位置（画板 x）：s ∝ t²，到挡块处轻轻弹一下停住。 */
export const ballX = (tau: number) => {
  if (tau <= 0) return X0
  if (tau < ROLL) return X0 + L * (tau / ROLL) ** 2
  const s = tau - ROLL
  return X0 + L - 10 * Math.exp(-s * 5) * Math.abs(Math.sin(s * 13))
}

const CAM: CamKey[] = [
  { t: 0, cx: 800, cy: 468, zoom: 2.3 },
  { t: 1.2, cx: 796, cy: 470, zoom: 2.26 },
  { t: 3.05, cx: 606, cy: 520, zoom: 2.16, ease: inOut },
  { t: 3.7, cx: 612, cy: 522, zoom: 2.12 },
  { t: 10.7, cx: 1040, cy: 606, zoom: 1.1, ease: (u) => u * u * (3 - 2 * u) },
  { t: 15.4, cx: 1050, cy: 612, zoom: 1.15 },
]
const REF = { cx: 1040, cy: 606, zoom: 1.1 }

const INK = '36,57,46'
const GREEN = '66,115,77'

export type RampState = {
  /** 松手后的秒数 */
  tau: number
  /** 第 g 段弧线画出的比例 0…1 */
  arc: (g: number, ballX: number) => number
  /** 第 g 个数字出现的进度（≥1 为落定） */
  num: (g: number) => number
  drops?: boolean
}

/** 斜面上的一切（挡块、水滴、影子、铜球、弧线、数字），画在画板像素坐标里。 */
export const rampOverlay =
  ({ tau, arc, num, drops = true }: RampState): OverlayDraw =>
  (ctx, img) => {
    const bx = ballX(tau)
    const c = center(bx)

    /* 斜面尽头的小挡块（实验装置的一部分：铜球滚到这里停住） */
    {
      const sx = X0 + L + R + 6
      const sy = rampY(sx)
      ctx.save()
      ctx.translate(sx, sy)
      ctx.rotate(TH)
      ctx.fillStyle = '#d8a865'
      ctx.strokeStyle = 'rgba(120,82,44,0.9)'
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.roundRect(0, -50, 24, 56, 5)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = 'rgba(255,240,205,0.55)'
      ctx.fillRect(4, -46, 6, 46)
      ctx.restore()
    }

    /* 水钟的水滴：每一滴落进碗里的那一刻就是一次「相等的时间」 */
    for (let k = drops ? -1 : 99; k <= TICKS; k++) {
      const land = (k * ROLL) / TICKS
      const u = (tau - (land - 0.62)) / 0.62 // 0 挂在桶底 → 1 落进碗里
      if (u > 0 && u < 1) {
        const hang = clamp01(u / 0.45)
        const fall = clamp01((u - 0.45) / 0.55)
        const y = 828 + hang * 8 + fall * fall * 112
        const s = 0.55 + 0.45 * hang
        ctx.save()
        ctx.translate(1571, y)
        ctx.scale(s, s * (1 + fall * 0.5))
        ctx.fillStyle = 'rgba(150,176,196,0.92)'
        ctx.beginPath()
        ctx.moveTo(0, -11)
        ctx.bezierCurveTo(7, -1, 8, 6, 0, 9)
        ctx.bezierCurveTo(-8, 6, -7, -1, 0, -11)
        ctx.fill()
        ctx.fillStyle = 'rgba(255,255,255,0.85)'
        ctx.beginPath()
        ctx.ellipse(-2.2, 1, 1.8, 3.2, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
      const sp = (tau - land) / 0.7
      if (sp > 0 && sp < 1) {
        // 碗里的一圈涟漪
        ctx.strokeStyle = `rgba(255,255,255,${0.9 * (1 - sp)})`
        ctx.lineWidth = 3
        ctx.beginPath()
        ctx.ellipse(1571, 950, 10 + sp * 46, 3 + sp * 9, 0, 0, Math.PI * 2)
        ctx.stroke()
      }
    }

    /* 每一滴留下的影子 + 斜面侧面的小刻痕 */
    for (let k = 0; k < TICKS; k++) {
      const at = (k * ROLL) / TICKS
      if (tau < at) continue
      const a = clamp01((tau - at) / 0.25)
      const gx = tickX(k)
      const g = center(gx)
      ctx.globalAlpha = 0.46 * a
      ctx.drawImage(img.ball, g.x - R * 1.04, g.y - R * 1.04, R * 2.08, R * 2.08)
      ctx.globalAlpha = 1
    }
    for (let k = 0; k <= TICKS; k++) {
      const at = (k * ROLL) / TICKS
      if (tau < at) continue
      const a = clamp01((tau - at) / 0.2)
      const gx = tickX(k)
      const gy = rampY(gx) + 16
      ctx.strokeStyle = `rgba(${INK},${0.8 * a})`
      ctx.lineWidth = 5
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(gx - NX * 2, gy)
      ctx.lineTo(gx - NX * 30, gy + 30 * -NY)
      ctx.stroke()
      // 落点的一圈涟漪
      const rp = (tau - at) / 0.75
      if (rp > 0 && rp < 1) {
        const g = center(gx)
        ctx.strokeStyle = `rgba(${GREEN},${0.75 * (1 - rp) ** 1.5})`
        ctx.lineWidth = 5 * (1 - rp) + 1.5
        ctx.beginPath()
        ctx.arc(g.x, g.y, R + 6 + outCubic(rp) * 70, 0, Math.PI * 2)
        ctx.stroke()
      }
    }

    /* 铜球：接触影 + 球体 + 随滚动转的斑纹 */
    ctx.fillStyle = 'rgba(92,62,30,0.26)'
    ctx.beginPath()
    ctx.ellipse(bx + 5, rampY(bx) + 3, R * 0.95, R * 0.3, TH, 0, Math.PI * 2)
    ctx.fill()
    ctx.drawImage(img.ball, c.x - R * 1.04, c.y - R * 1.04, R * 2.08, R * 2.08)
    {
      const phi = (bx - X0) / Math.cos(TH) / R
      ctx.save()
      ctx.beginPath()
      ctx.arc(c.x, c.y, R * 0.97, 0, Math.PI * 2)
      ctx.clip()
      for (let i = 0; i < 5; i++) {
        const a = phi + (i * Math.PI * 2) / 5 + (i % 2) * 0.5
        const rr = R * (0.42 + 0.2 * (i % 3) * 0.5)
        const px = c.x + Math.cos(a) * rr
        const py = c.y + Math.sin(a) * rr
        ctx.fillStyle = i % 2 ? 'rgba(255,236,190,0.34)' : 'rgba(96,58,22,0.3)'
        ctx.beginPath()
        ctx.ellipse(px, py, R * 0.24, R * 0.15, a, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()
    }

    /* 「它走过的路」：影子之间的弧；「1、3、5、7」落在弧上 */
    for (let g = 0; g < TICKS; g++) {
      const xa = tickX(g)
      const xb = tickX(g + 1)
      const p = arc(g, bx)
      if (p <= 0) continue
      const lift = 92
      const ax = xa + NX * lift
      const ay = rampY(xa) + NY * lift
      const bx2 = xb + NX * lift
      const by = rampY(xb) + NY * lift
      const bulge = 56 + (xb - xa) * 0.045
      const mx = (ax + bx2) / 2 + NX * bulge
      const my = (ay + by) / 2 + NY * bulge
      ctx.strokeStyle = `rgba(${GREEN},0.95)`
      ctx.lineWidth = 6
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      const steps = 48
      for (let i = 0; i <= steps * p; i++) {
        const u = i / steps
        const x = (1 - u) * (1 - u) * ax + 2 * u * (1 - u) * mx + u * u * bx2
        const y = (1 - u) * (1 - u) * ay + 2 * u * (1 - u) * my + u * u * by
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      }
      ctx.stroke()
      // 两端的小竖线，落到影子头顶
      const cap = (x: number, y: number, a: number) => {
        ctx.globalAlpha = a
        ctx.beginPath()
        ctx.moveTo(x - NX * 20, y - NY * 20)
        ctx.lineTo(x + NX * 6, y + NY * 6)
        ctx.stroke()
        ctx.globalAlpha = 1
      }
      cap(ax, ay, clamp01(p * 6))
      if (p >= 1) cap(bx2, by, 1)

      const nu = num(g)
      if (nu > 0) {
        const e = clamp01(nu)
        const scale = e < 0.6 ? lerp(0.5, 1.12, outCubic(e / 0.6)) : lerp(1.12, 1, inOut((e - 0.6) / 0.4))
        const nx = (ax + bx2) / 2 + NX * (bulge * 0.5 + 92)
        const ny = (ay + by) / 2 + NY * (bulge * 0.5 + 92)
        const halo = ctx.createRadialGradient(nx, ny, 10, nx, ny, 128)
        halo.addColorStop(0, `rgba(250,248,240,${0.92 * clamp01(e * 1.6)})`)
        halo.addColorStop(0.55, `rgba(250,248,240,${0.7 * clamp01(e * 1.6)})`)
        halo.addColorStop(1, 'rgba(250,248,240,0)')
        ctx.fillStyle = halo
        ctx.beginPath()
        ctx.arc(nx, ny, 128, 0, Math.PI * 2)
        ctx.fill()
        ctx.save()
        ctx.translate(nx, ny)
        ctx.scale(scale, scale)
        ctx.font = '900 132px "Songti SC", "STSong", serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillStyle = `rgba(${INK},${clamp01(e * 2)})`
        ctx.fillText(String(2 * g + 1), 0, 6)
        ctx.restore()
      }
    }
  }

const draw = (t: number): OverlayDraw =>
  rampOverlay({
    tau: t - RELEASE,
    arc: (g, bx) => {
      const start = g < 3 ? CUE.paths + g * 0.32 : CUE.paths + 1.02
      const lim = g < 3 ? 1 : clamp01((bx - tickX(g)) / (tickX(g + 1) - tickX(g)))
      return Math.min(ease(t, start, g < 3 ? 0.5 : 0.75, inOut), lim)
    },
    num: (g) => (t - CUE.numbers[g]) / 0.34,
  })

export const S1Galileo: React.FC<{ t: number }> = ({ t }) => {
  const cam = camAt(t, CAM)
  const par = { x: (cam.cx - REF.cx) * 0.045, y: (cam.cy - REF.cy) * 0.045 }
  const dolly = 0.045 * Math.log(cam.zoom / REF.zoom)
  const fadeIn = 1 - ease(t, 0.1, 1.0, outCubic)
  void SCENE
  void T
  return (
    <AbsoluteFill>
      <Plate name="galileo" depth="galileo-band" cam={cam} par={par} dolly={dolly} focus={0.62} images={{ ball: 'v5/sprites/ball.png' }} draw={draw(t)} fade={fadeIn} />
    </AbsoluteFill>
  )
}
