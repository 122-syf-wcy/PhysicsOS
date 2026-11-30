/**
 * S4a · 四百多年（35.6 – 41.0 s）：法拉第的画面收成一张小画，和伽利略、牛顿的两张并排摆在纸上；
 *        一条时间线从 1604 画到今天，第四张小画是黑板上粉笔画的斜面。
 *        「是在实验里被看见的」：一道光扫过去，前三张各自再做一遍——铜球滚下去、光穿过棱镜、指针摆动；
 *        第四张不会动，它只是一幅粉笔画。
 * S4b · 没有实验室的教室（41.0 – 46.3 s）：第四张小画展开成整幅画面，镜头从黑板慢慢拉开，一间空教室
 *        （一直是同一张 ClassroomCard，画板不重建）。
 */
import React from 'react'
import { AbsoluteFill } from 'remotion'
import { CUE } from './cues'
import { camAt, clamp01, ease, inOut, lerp, linear, Odometer, outCubic, Sheen, type CamKey } from './lib'
import { Plate, type OverlayDraw } from './Plate'
import { rampOverlay } from './S1Galileo'
import { SERIF, T } from './theme'

export const YEARS_T = {
  in: 35.25, // 法拉第的画面开始收成小画
  len: 0.95,
  line: 36.15, // 时间线起笔（「四百多年来」）
  lineLen: 1.8,
  sweep: CUE.seen - 0.1, // 一道光扫过四张小画（「是在实验里被看见的」）
  sweepLen: 1.8,
  open: 40.5, // 第四张展开成教室
  openLen: 1.1,
}
const CW = 420
const CH = 294
const TOP = 222
const SLOT_X = [72, 524, 976, 1428]
type Rect = { x: number; y: number; w: number; h: number }
const FULL: Rect = { x: 0, y: 0, w: 1920, h: 1080 }
/** 法拉第全屏画面里收成小画的那一块（检流计） */
const R3: Rect = { x: 860, y: 96, w: 1040, h: 728 }
/** 教室全屏画面里做成小画的那一块（黑板上的斜面） */
const R4: Rect = { x: 772, y: 47, w: 1144, h: 800 }
const SMALL: Rect = { x: 0, y: 0, w: 840, h: 588 }
const SHADOW = '0 24px 44px -26px rgba(36,57,46,0.44), 0 0 0 1px rgba(36,57,46,0.10)'

const SWEEP = { from: -200, to: 2120 }
const sweepX = (t: number) => lerp(SWEEP.from, SWEEP.to, ease(t, YEARS_T.sweep, YEARS_T.sweepLen, linear))
/** 光带扫到第 i 张小画左边缘的时刻：那一张从这时起「再做一遍」 */
export const sweepAt = (i: number) => YEARS_T.sweep + (YEARS_T.sweepLen * (SLOT_X[i] - 60 - SWEEP.from)) / (SWEEP.to - SWEEP.from)
const sweeping = (t: number) => t > YEARS_T.sweep && t < YEARS_T.sweep + YEARS_T.sweepLen

/**
 * 一张小画。内容画在自己的坐标系里（full），小画状态只露出其中的 rect；
 * p = 1 是摆在第 slot 格里的小画，p = 0 是铺满画面（收起 / 展开用）。
 */
const Card: React.FC<{ t: number; slot: number; full: Rect; rect: Rect; p: number; show?: number; children: React.ReactNode }> = ({ t, slot, full, rect, p, show = 1, children }) => {
  if (show <= 0) return null
  const c = { x: lerp(0, rect.x, p), y: lerp(0, rect.y, p), w: lerp(full.w, rect.w, p), h: lerp(full.h, rect.h, p) }
  const s = lerp(1, CW / rect.w, p)
  const left = lerp(0, SLOT_X[slot], p)
  const top = lerp(0, TOP, p) + (1 - show) * 26
  return (
    <div
      style={{
        position: 'absolute',
        left,
        top,
        width: c.w * s,
        height: c.h * s,
        overflow: 'hidden',
        borderRadius: 20 * p,
        boxShadow: p > 0.02 ? SHADOW : undefined,
        opacity: show,
        filter: show < 1 ? `blur(${((1 - show) * 10).toFixed(2)}px)` : undefined,
        background: T.paper,
      }}
    >
      <div style={{ position: 'absolute', left: -c.x * s, top: -c.y * s, width: full.w, height: full.h, transform: `scale(${s})`, transformOrigin: '0 0' }}>{children}</div>
      {p > 0.98 && sweeping(t) && <Sheen c={sweepX(t) - left} width={170} a={0.5} warm={0.4} />}
    </div>
  )
}

/** 第三张：把全屏的法拉第画面收成小画（p = 0 时就是全屏，结构不变，画板不会重建）。 */
export const FaradayCard: React.FC<{ t: number; children: React.ReactNode }> = ({ t, children }) => (
  <Card t={t} slot={2} full={FULL} rect={R3} p={ease(t, YEARS_T.in, YEARS_T.len, inOut)}>
    {children}
  </Card>
)

/* ------------------------------------------------------------ 教室 -- */

const BOARD = { cx: 1410, cy: 330, zoom: 1.9 }
const ROOM = { cx: 1004, cy: 598, zoom: 1.06 }
const CLASS_CAM: CamKey[] = [
  { t: 37.5, ...BOARD },
  { t: YEARS_T.open, ...BOARD },
  { t: 47.0, ...ROOM, ease: inOut },
]

const Classroom: React.FC<{ t: number }> = ({ t }) => {
  const cam = camAt(t, CLASS_CAM)
  const par = { x: (cam.cx - BOARD.cx) * 0.05, y: (cam.cy - BOARD.cy) * 0.05 }
  const dolly = 0.05 * Math.log(cam.zoom / BOARD.zoom)
  // 黑板是对焦面：小画里的粉笔斜面不随视差挪动
  return <Plate name="classroom" cam={cam} par={par} dolly={dolly} focus={0.094} sat={0.84} lift={0.02} />
}

/** 第四张：黑板上的粉笔斜面；40.5 s 起展开成整幅教室。 */
export const ClassroomCard: React.FC<{ t: number }> = ({ t }) => {
  const at = YEARS_T.line + YEARS_T.lineLen // 时间线画到「今天」
  if (t < at - 0.15) return null
  const p = 1 - ease(t, YEARS_T.open, YEARS_T.openLen, inOut)
  return (
    <Card t={t} slot={3} full={FULL} rect={R4} p={p} show={ease(t, at - 0.1, 0.6, outCubic)}>
      <Classroom t={t} />
    </Card>
  )
}

/* ------------------------------------------------------------ 小画 -- */

/** 牛顿那张的「再来一次」：一点光沿着光束跑到棱镜，色散那一片亮一下。 */
const HOLE = { x: 217, y: 705 }
const PRISM = { x: 2040, y: 1203 }
const WALL = { x: 3380, y: 1240 }
const newtonPulse =
  (tau: number): OverlayDraw =>
  (ctx) => {
    if (tau <= 0 || tau > 1.7) return
    const glow = (x: number, y: number, r: number, a: number, rgb = '255,250,232') => {
      if (a <= 0) return
      const g = ctx.createRadialGradient(x, y, 0, x, y, r)
      g.addColorStop(0, `rgba(${rgb},${a})`)
      g.addColorStop(0.4, `rgba(${rgb},${a * 0.45})`)
      g.addColorStop(1, `rgba(${rgb},0)`)
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.fill()
    }
    // 光束上的一点光
    const u1 = clamp01(tau / 0.42)
    if (u1 < 1) {
      for (let i = 0; i < 7; i++) {
        const k = Math.max(0, u1 - i * 0.03)
        glow(lerp(HOLE.x, PRISM.x, k), lerp(HOLE.y, PRISM.y, k), 150 - i * 12, 0.85 * (1 - i / 7))
      }
    }
    // 棱镜一闪
    const flash = clamp01((tau - 0.36) / 0.1) * clamp01((0.95 - tau) / 0.45)
    glow(PRISM.x, PRISM.y - 40, 260, 0.8 * flash)
    // 色散那一片：从棱镜铺到墙上
    const u2 = clamp01((tau - 0.42) / 0.55)
    const fade = clamp01((1.7 - tau) / 0.7)
    if (u2 > 0) {
      glow(lerp(PRISM.x, WALL.x, outCubic(u2)), lerp(PRISM.y, WALL.y, outCubic(u2)), 420 + 260 * u2, 0.42 * fade * Math.sin(Math.PI * clamp01(u2 * 0.9 + 0.1)) ** 0.5)
      glow(WALL.x, WALL.y, 620, 0.34 * fade * clamp01((u2 - 0.6) / 0.4))
    }
  }

const LABELS = [
  { year: 1604, name: '伽利略 · 斜面' },
  { year: 1666, name: '牛顿 · 棱镜' },
  { year: 1831, name: '法拉第 · 线圈' },
  { year: 2026, name: '今天' },
]

export const Years: React.FC<{ t: number }> = ({ t }) => {
  if (t < YEARS_T.in) return null
  const lineY = TOP + CH + 44
  const x0 = SLOT_X[0] + CW / 2
  const x1 = SLOT_X[3] + CW / 2
  const line = ease(t, YEARS_T.line, YEARS_T.lineLen, linear)
  const reach = (i: number) => YEARS_T.line + (YEARS_T.lineLen * i) / 3
  // 铜球再滚一遍（5 倍速），弧线和 1·3·5·7 一直在
  const tau = (t - sweepAt(0)) * 5
  const drift = ease(t, YEARS_T.in, 6, linear)
  const cam1 = { cx: 1148, cy: 540, zoom: lerp(0.5445, 0.562, drift) }
  const cam2 = { cx: 1071, cy: 540, zoom: lerp(0.5445, 0.562, drift) }
  return (
    <AbsoluteFill style={{ background: T.paper }}>
      <Card t={t} slot={0} full={SMALL} rect={SMALL} p={1} show={ease(t, YEARS_T.in + 0.5, 0.7, outCubic)}>
        <Plate name="galileo" depth="galileo-band" w={840} h={588} cam={cam1} images={{ ball: 'v5/sprites/ball.png' }} draw={rampOverlay({ tau, arc: () => 1, num: () => 1, drops: false })} />
      </Card>
      <Card t={t} slot={1} full={SMALL} rect={SMALL} p={1} show={ease(t, YEARS_T.in + 0.3, 0.7, outCubic)}>
        <Plate name="newton" w={840} h={588} cam={cam2} draw={newtonPulse(t - sweepAt(1))} />
      </Card>
      {/* 时间线 */}
      <div style={{ position: 'absolute', left: x0, top: lineY - 1.5, width: (x1 - x0) * line, height: 3, borderRadius: 2, background: T.green, opacity: 0.5 }} />
      {LABELS.map((y, i) => {
        const cx = SLOT_X[i] + CW / 2
        const u = ease(t, reach(i) - 0.04, 0.45, outCubic)
        // 第四个年份：时间线离开 1831 就开始转，画到头时停在 2026
        const rolling = i === 3
        const yearU = rolling ? ease(t, reach(2) + 0.1, 0.35, outCubic) : u
        const value = rolling ? lerp(1831, 2026, ease(t, reach(2) + 0.15, YEARS_T.lineLen / 3 + 0.05, inOut)) : y.year
        return (
          <React.Fragment key={y.year}>
            {u > 0 && <div style={{ position: 'absolute', left: cx - 9, top: lineY - 9, width: 18, height: 18, borderRadius: 9, background: T.green, scale: String(lerp(0.2, 1, u)), opacity: u }} />}
            <div style={{ position: 'absolute', left: cx - 210, width: 420, top: lineY + 22, textAlign: 'center', fontFamily: SERIF }}>
              <div style={{ height: 66, display: 'flex', justifyContent: 'center', opacity: yearU, translate: `0 ${(1 - yearU) * 12}px` }}>
                <Odometer value={value} size={56} />
              </div>
              <div style={{ fontSize: 32, fontWeight: 600, color: T.ink2, letterSpacing: 3, lineHeight: '46px', opacity: u, translate: `0 ${(1 - u) * 10}px` }}>{y.name}</div>
            </div>
          </React.Fragment>
        )
      })}
    </AbsoluteFill>
  )
}
