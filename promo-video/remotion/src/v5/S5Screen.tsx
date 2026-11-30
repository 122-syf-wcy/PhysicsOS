/**
 * S5 · 一块屏幕亮了起来（46.3 – 51.6 s）
 * 同一间教室里的两个孩子和一只猫：镜头先停在他们脸上，再顺着视线摇到桌上那台还黑着的电脑；
 * 「亮」字上屏幕亮起（真实的 PhysicsOS 首页），整幅画跟着暖起来；然后推进屏幕里去。
 * 屏幕里的页面是线上实拍截图，用单应矩阵贴在画里电脑的四个角上；推进的后半段四个角展开成整幅画面，
 * 正好落在 S6 的第一个机位上。
 */
import React from 'react'
import { AbsoluteFill, Img, staticFile } from 'remotion'
import { CUE } from './cues'
import { camAt, clamp01, ease, Glow, inOut, lerp, linear, outCubic, quadMatrix, type CamKey } from './lib'
import { Plate, plateToScreen, type OverlayDraw } from './Plate'
import { T } from './theme'

export const SCREEN_T = {
  lit: CUE.lit - 0.03,
  push: 50.3, // 开始推进屏幕
  land: 51.45, // 四个角展开完毕，画面 = S6 的第一个机位
}

/** 首页在屏幕里露出的区域（页面坐标，CSS px）：不含侧栏。也是 S6 的第一个机位。 */
export const HOME_R = { x: 290, y: 21, w: 1350, h: 759.375 }
export const HOME0 = { cx: HOME_R.x + HOME_R.w / 2, cy: HOME_R.y + HOME_R.h / 2, zoom: 1920 / HOME_R.w }

/** 画里电脑屏幕的四个角（画板像素 3840×2160；左上、右上、右下、左下） */
const QUAD: [number, number][] = [
  [212, 1100],
  [1228, 1132],
  [1408, 1975],
  [412, 1838],
]
const QC = { x: QUAD.reduce((a, p) => a + p[0], 0) / 4, y: QUAD.reduce((a, p) => a + p[1], 0) / 4 }
const grow = (d: number) =>
  QUAD.map(([x, y]) => {
    const l = Math.hypot(x - QC.x, y - QC.y)
    return [x + ((x - QC.x) / l) * d, y + ((y - QC.y) / l) * d] as [number, number]
  })
const QUAD_PAGE = grow(6)
const QUAD_OFF = grow(10)
const RECT: [number, number][] = [
  [0, 0],
  [1920, 0],
  [1920, 1080],
  [0, 1080],
]

const FACES = { cx: 1215, cy: 425, zoom: 1.5 }
const LAPTOP = { cx: 711, cy: 791, zoom: 1.35 }
const CAM: CamKey[] = [
  { t: 45.8, ...FACES },
  { t: 47.85, cx: 1196, cy: 438, zoom: 1.55, ease: linear },
  { t: 49.35, ...LAPTOP, ease: inOut },
  { t: SCREEN_T.push, cx: 706, cy: 789, zoom: 1.4, ease: linear },
  { t: SCREEN_T.land, cx: QC.x / 2, cy: QC.y / 2, zoom: 3.2, ease: inOut },
]

/** 没亮的屏幕：石板灰，带一道窗光的反光（画在画板上，盖住画里原本的白屏）。 */
const draw =
  (t: number): OverlayDraw =>
  (ctx) => {
    const off = 1 - ease(t, SCREEN_T.lit, 0.14, linear)
    if (off <= 0) return
    ctx.save()
    ctx.globalAlpha = off
    ctx.filter = 'blur(5px)'
    const g = ctx.createLinearGradient(QUAD[0][0], QUAD[0][1], QUAD[2][0], QUAD[2][1])
    g.addColorStop(0, '#7d8a84')
    g.addColorStop(0.55, '#65736c')
    g.addColorStop(1, '#58665f')
    ctx.fillStyle = g
    ctx.beginPath()
    QUAD_OFF.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    ctx.closePath()
    ctx.fill()
    ctx.filter = 'none'
    // 反光：一道斜着的浅色
    ctx.clip()
    const r = ctx.createLinearGradient(520, 1100, 900, 1900)
    r.addColorStop(0, 'rgba(255,255,255,0)')
    r.addColorStop(0.45, 'rgba(255,255,255,0.16)')
    r.addColorStop(0.55, 'rgba(255,255,255,0.05)')
    r.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = r
    ctx.beginPath()
    ctx.moveTo(430, 1090)
    ctx.lineTo(820, 1100)
    ctx.lineTo(1120, 1990)
    ctx.lineTo(700, 1990)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }

export const S5Screen: React.FC<{ t: number }> = ({ t }) => {
  const cam = camAt(t, CAM)
  const since = t - SCREEN_T.lit
  const m = ease(t, 50.7, SCREEN_T.land - 50.7, inOut) // 四个角从画里的电脑展开到整幅画面
  const pts = QUAD_PAGE.map(([x, y], i) => {
    const s = plateToScreen(cam, x / 2, y / 2)
    return [lerp(s.x, RECT[i][0], m), lerp(s.y, RECT[i][1], m)] as const
  })
  const pageOn = ease(t, SCREEN_T.lit + 0.04, 0.42, outCubic)
  const c = plateToScreen(cam, QC.x / 2, QC.y / 2)
  const glow = since < 0 ? 0 : (0.62 * Math.exp(-since / 0.55) + 0.1 * clamp01(since / 0.2)) * (1 - m)
  return (
    <AbsoluteFill>
      <Plate name="screen" cam={cam} focus={0.5} sat={lerp(0.84, 1, ease(t, SCREEN_T.lit, 0.7, outCubic))} lift={0.02 * (1 - ease(t, SCREEN_T.lit, 0.7, outCubic))} fade={ease(t, 50.9, 0.5, inOut)} draw={draw(t)} />
      <Glow x={c.x} y={c.y} r={760 * (cam.zoom / 1.35)} a={glow} />
      {pageOn > 0 && (
        <div style={{ position: 'absolute', left: 0, top: 0, width: HOME_R.w, height: HOME_R.h, transformOrigin: '0 0', transform: quadMatrix(HOME_R.w, HOME_R.h, pts), opacity: pageOn, overflow: 'hidden', background: T.paper }}>
          <Img src={staticFile('v5/live/home.png')} style={{ position: 'absolute', left: -HOME_R.x, top: -HOME_R.y, width: 1920, height: 1080, display: 'block' }} />
          {/* 边缘向白洇开，和画里屏幕的白边接上；展开后收掉 */}
          {m < 1 && <div style={{ position: 'absolute', inset: 0, boxShadow: 'inset 0 0 16px 7px rgba(255,255,255,0.95)', opacity: 1 - m }} />}
        </div>
      )}
    </AbsoluteFill>
  )
}
