/**
 * S6 · PhysicsOS（51.6 – 69.3 s）——全部是线上正式环境的实拍（2026-11-12）：
 *   a 首页                  51.4 – 54.0   从电脑屏幕里推进来，一道光扫过首屏
 *   b 伽利略的斜面 → 斜面运动   54.0 – 55.9   左边是那幅画（当年），右边是产品里正在跑的实验（今天）
 *   c 牛顿的光 → 小孔成像       55.9 – 57.5
 *   d 法拉第的线圈 → 变压器     57.5 – 59.2   （法拉第 1831 年的感应环——铁环上绕两个线圈——就是第一个变压器）
 *   e 实验中心「76 可用实验」    59.2 – 60.6   手画一圈
 *   f 76 张实验卡片的墙         60.4 – 63.0   「打开就能做」：一道光从左到右翻过每一张
 *   g AI 解题                 63.0 – 69.3   问题 → 回答逐段出现 → 停在「守恒校验 67/67 项通过」，手画一道线
 * 不框进侧栏（页面 x < 285）；小孔成像只露 3D 视图（下方读数条有一处未渲染的 Markdown，不入画）。
 */
import React from 'react'
import { AbsoluteFill, Img, staticFile } from 'remotion'
import cards from './cards.json'
import { CUE } from './cues'
import { bloomMask, camAt, clamp01, ease, HandCircle, HandLine, inOut, lerp, linear, outCubic, PageCam, Sheen, type CamKey } from './lib'
import { HOME0 } from './S5Screen'
import { SERIF, T } from './theme'

const pad3 = (n: number) => String(n).padStart(3, '0')
/** 进：淡入 + 从右边 46 px 滑到位；出：淡出 + 向左 40 px。 */
const enter = (t: number, at: number, len = 0.38) => {
  const u = ease(t, at, len, outCubic)
  return { opacity: u, x: (1 - u) * 46 }
}
const leave = (t: number, at: number, len = 0.3) => {
  const u = ease(t, at, len, inOut)
  return { opacity: 1 - u, x: -40 * u }
}
const inOutAt = (t: number, inAt: number, outAt: number) => {
  const a = enter(t, inAt)
  const b = leave(t, outAt)
  return { opacity: Math.min(a.opacity, b.opacity), x: a.x + b.x }
}

/* ------------------------------------------------------------ a 首页 -- */

const HOME_CAM: CamKey[] = [
  { t: 51.45, ...HOME0 },
  { t: 54.2, cx: 1096, cy: 345, zoom: 1.62, ease: inOut },
]

const Home: React.FC<{ t: number }> = ({ t }) => {
  if (t < 51.35 || t > 54.15) return null
  const out = leave(t, 53.78)
  const sheen = ease(t, CUE.brand - 0.05, 1.0, linear)
  return (
    <PageCam src="v5/live/home.png" pageH={1080} cam={camAt(t, HOME_CAM)} opacity={out.opacity} style={{ translate: `${out.x}px 0` }}>
      {/* 首屏横幅上扫过一道光（「PhysicsOS」） */}
      {sheen > 0 && sheen < 1 && (
        <div style={{ position: 'absolute', left: 660, top: 115, width: 870, height: 260, overflow: 'hidden', borderRadius: 22 }}>
          <Sheen c={lerp(-170, 1060, sheen)} width={150} a={0.22} warm={0.45} />
        </div>
      )}
    </PageCam>
  )
}

/* -------------------------------------------------- b–d 当年 → 今天 -- */

const CARD = { x: 576, y: 49, w: 1284, h: 748 }
type Lab = {
  from: number
  to: number
  year: string
  who: string
  plate: string
  /** 小画的中心与边长（画板单位 1920×1080） */
  crop: { cx: number; cy: number; size: number }
  dir: string
  count: number
  /** 每秒走几帧实拍 */
  rate: number
  /** 实拍帧的 CSS 高度（宽 1146） */
  frameH: number
  /** 卡片里露出的那一块：左上角（实拍帧 CSS 坐标）与放大倍数 */
  x0: number
  top: number
  scale: number
  /** 卡片里慢推的中心（卡片坐标） */
  focus: { x: number; y: number }
}
const LABS: Lab[] = [
  { from: 54.0, to: 55.9, year: '1604', who: '伽利略', plate: 'galileo', crop: { cx: 440, cy: 440, size: 860 }, dir: 'seq/incline', count: 106, rate: 54, frameH: 1027, x0: 0, top: 56, scale: 1284 / 1146, focus: { x: 620, y: 330 } },
  { from: 55.9, to: 57.5, year: '1666', who: '牛顿', plate: 'newton', crop: { cx: 1000, cy: 520, size: 800 }, dir: 'orbit/pinhole', count: 71, rate: 42, frameH: 1009, x0: 0, top: 62, scale: 1284 / 1146, focus: { x: 660, y: 400 } },
  { from: 57.5, to: 59.2, year: '1831', who: '法拉第', plate: 'faraday', crop: { cx: 545, cy: 800, size: 600 }, dir: 'orbit/transformer', count: 61, rate: 34, frameH: 1043, x0: 60, top: 112, scale: 1.25, focus: { x: 640, y: 420 } },
]
const LABS_IN = 53.95
const LABS_OUT = 59.02
const XFADE = 0.3
/** 第 i 个实验的显现程度：相邻两个在交界处叠化。 */
const labOn = (t: number, i: number) => {
  const l = LABS[i]
  const a = i === 0 ? 1 : clamp01((t - (l.from - XFADE / 2)) / XFADE)
  const b = i === LABS.length - 1 ? 1 : clamp01((l.to + XFADE / 2 - t) / XFADE)
  return Math.min(a, b)
}

const VIG = { x: 86, y: 104, size: 440 }
const VIG_MASK = bloomMask(1, VIG.size / 2, VIG.size / 2, 178, 26)

const Labs: React.FC<{ t: number }> = ({ t }) => {
  if (t < LABS_IN || t > LABS_OUT + 0.32) return null
  const card = inOutAt(t, LABS_IN, LABS_OUT)
  const side = inOutAt(t, LABS_IN + 0.06, LABS_OUT)
  const arrow = ease(t, LABS_IN + 0.3, 0.4, outCubic)
  return (
    <AbsoluteFill>
      {/* 左：当年的那幅画 + 年份 */}
      <div style={{ position: 'absolute', left: 0, top: 0, opacity: side.opacity, translate: `${side.x * 0.6}px 0` }}>
        {LABS.map((l, i) => {
          const on = labOn(t, i)
          if (on <= 0) return null
          const k = (VIG.size / l.crop.size) * lerp(1, 1.07, ease(t, l.from - 0.2, l.to - l.from + 0.4, linear))
          const pop = i === 0 ? ease(t, LABS_IN + 0.06, 0.5, outCubic) : ease(t, l.from - XFADE / 2, 0.45, outCubic)
          return (
            <React.Fragment key={l.year}>
              <div style={{ position: 'absolute', left: VIG.x, top: VIG.y, width: VIG.size, height: VIG.size, overflow: 'hidden', opacity: on, scale: String(lerp(0.9, 1, pop)), maskImage: VIG_MASK, WebkitMaskImage: VIG_MASK }}>
                <Img src={staticFile(`v5/plates/${l.plate}.jpg`)} style={{ position: 'absolute', left: VIG.size / 2 - l.crop.cx * k, top: VIG.size / 2 - l.crop.cy * k, width: 1920 * k, height: 1080 * k, display: 'block', maxWidth: 'none' }} />
              </div>
              <div style={{ position: 'absolute', left: VIG.x - 40, width: VIG.size + 80, top: VIG.y + VIG.size + 4, textAlign: 'center', fontFamily: SERIF, opacity: on, translate: `0 ${(1 - pop) * 10}px` }}>
                <div style={{ fontSize: 70, fontWeight: 900, color: T.green, lineHeight: '80px', fontVariantNumeric: 'lining-nums' }}>{l.year}</div>
                <div style={{ fontSize: 34, fontWeight: 600, color: T.ink2, letterSpacing: 5, lineHeight: '48px' }}>{l.who}</div>
              </div>
            </React.Fragment>
          )
        })}
        {/* 手画的箭头：从画指向屏幕 */}
        <svg style={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1, overflow: 'visible' }}>
          <path d="M 498 318 C 516 306, 536 304, 556 312" pathLength={1} fill="none" stroke={T.green} strokeWidth={5} strokeLinecap="round" strokeDasharray="1 1" strokeDashoffset={1 - arrow} opacity={0.9} />
          <path d="M 541 298 L 558 313 L 538 324" pathLength={1} fill="none" stroke={T.green} strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" strokeDasharray="1 1" strokeDashoffset={1 - ease(t, LABS_IN + 0.6, 0.2, outCubic)} opacity={0.9} />
        </svg>
      </div>
      {/* 右：产品里的实验（实拍帧） */}
      <div
        style={{
          position: 'absolute',
          left: CARD.x,
          top: CARD.y,
          width: CARD.w,
          height: CARD.h,
          borderRadius: 18,
          overflow: 'hidden',
          background: '#fcfbf7',
          boxShadow: '0 30px 60px -34px rgba(36,57,46,0.5), 0 0 0 1px rgba(36,57,46,0.12)',
          opacity: card.opacity,
          translate: `${card.x}px 0`,
        }}
      >
        {LABS.map((l, i) => {
          const on = labOn(t, i)
          if (on <= 0) return null
          const idx = Math.max(0, Math.min(l.count - 1, Math.round((t - l.from + XFADE / 2) * l.rate)))
          const push = lerp(1, 1.04, ease(t, l.from - 0.2, l.to - l.from + 0.4, linear))
          return (
            <div key={l.dir} style={{ position: 'absolute', inset: 0, opacity: on, transform: `scale(${push})`, transformOrigin: `${l.focus.x}px ${l.focus.y}px` }}>
              <Img src={staticFile(`v5/live/${l.dir}/f_${pad3(idx)}.jpg`)} style={{ position: 'absolute', left: -l.x0 * l.scale, top: -l.top * l.scale, width: 1146 * l.scale, height: l.frameH * l.scale, display: 'block', maxWidth: 'none' }} />
            </div>
          )
        })}
      </div>
    </AbsoluteFill>
  )
}

/* -------------------------------------------------------- e 实验中心 -- */

const EC_IN = 59.14
const EC_OUT = 60.4
const EC_CAM: CamKey[] = [
  { t: EC_IN, cx: 1090, cy: 415, zoom: 1.3 },
  { t: EC_OUT, cx: 1094, cy: 412, zoom: 1.33, ease: linear },
  { t: EC_OUT + 0.5, cx: 1090, cy: 452, zoom: 1.2, ease: inOut },
]

/** 页面右上角的「76 可用实验」（页面坐标，含边框）。页面里它只有 12 px 的小字，所以从原位放大提起来给人看清。 */
const PILL = { x: 1545.5, y: 54.5, w: 121, h: 53 }
const PILL_S = 2.08
const PILL_OY = 0.037 // 放大的锚点：右上角附近（向左、向下长；提起来的胶囊可以盖过下面那条分割线）

const Center: React.FC<{ t: number }> = ({ t }) => {
  if (t < EC_IN || t > EC_OUT + 0.5) return null
  const a = enter(t, EC_IN)
  const out = 1 - ease(t, EC_OUT, 0.45, inOut)
  const lift = ease(t, CUE.count - 0.1, 0.4, outCubic)
  const s = lerp(1, PILL_S, lift)
  // 放大后的中心与半轴（给手画的圈用）
  const cx = PILL.x + PILL.w - (PILL.w * PILL_S) / 2
  const cy = PILL.y + PILL.h * PILL_OY + PILL.h * PILL_S * (0.5 - PILL_OY)
  return (
    <PageCam src="v5/live/ec.png" pageH={1080} cam={camAt(t, EC_CAM)} opacity={Math.min(a.opacity, out)} style={{ translate: `${a.x}px 0` }}>
      {lift > 0 && (
        <div
          style={{
            position: 'absolute',
            left: PILL.x,
            top: PILL.y,
            width: PILL.w,
            height: PILL.h,
            borderRadius: 8.5,
            overflow: 'hidden',
            transform: `scale(${s.toFixed(4)})`,
            transformOrigin: `100% ${PILL_OY * 100}%`,
            boxShadow: `0 ${(5 * lift).toFixed(2)}px ${(14 * lift).toFixed(2)}px -5px rgba(36,57,46,${(0.3 * lift).toFixed(3)})`,
          }}
        >
          <Img src={staticFile('v5/live/ec.png')} style={{ position: 'absolute', left: -PILL.x, top: -PILL.y, width: 1920, height: 1080, display: 'block', maxWidth: 'none' }} />
        </div>
      )}
      {/* 圈要把整个胶囊（连四个角）圈在里面 */}
      <HandCircle x={cx} y={cy} rx={(PILL.w * PILL_S) / 2 + 58} ry={(PILL.h * PILL_S) / 2 + 29} u={ease(t, CUE.count + 0.12, 0.42, inOut)} width={3.6} />
    </PageCam>
  )
}

/* ---------------------------------------------------- f 76 张卡片的墙 -- */

const COLS = 16
const CELL = { w: 218, h: 271, gap: 14 }
const PITCH = { x: CELL.w + CELL.gap, y: CELL.h + CELL.gap }
const ROWS = Math.ceil(cards.length / COLS)
const WALL = { w: COLS * CELL.w + (COLS - 1) * CELL.gap, h: ROWS * CELL.h + (ROWS - 1) * CELL.gap }
const WALL_S = 1840 / WALL.w
const WALL_C = { x: 960, y: 414 }
const LAST = cards.length - (ROWS - 1) * COLS
const cellOf = (i: number) => {
  const row = Math.floor(i / COLS)
  const col = i % COLS
  const shift = row === ROWS - 1 ? ((COLS - LAST) * PITCH.x) / 2 : 0
  return { row, col, x: col * PITCH.x + shift, y: row * PITCH.y }
}
/** 前面看过的三个实验，在墙上留一圈绿 */
const FEATURED = new Set(['incline', 'pinhole', 'transformer'])
const WALL_IN = EC_OUT
const WALL_OUT = 62.84
const WAVE = CUE.open - 0.05

const Wall: React.FC<{ t: number }> = ({ t }) => {
  if (t < WALL_IN || t > WALL_OUT + 0.32) return null
  const s = Math.exp(lerp(Math.log(0.94), Math.log(WALL_S), ease(t, WALL_IN, 0.95, inOut)))
  const on = Math.min(ease(t, WALL_IN + 0.05, 0.4, linear), 1 - ease(t, WALL_OUT, 0.3, inOut))
  const outS = lerp(1, 0.975, ease(t, WALL_OUT, 0.3, inOut))
  return (
    <AbsoluteFill style={{ opacity: on }}>
      <div style={{ position: 'absolute', left: WALL_C.x - (WALL.w / 2) * s * outS, top: WALL_C.y - (WALL.h / 2) * s * outS, width: WALL.w, height: WALL.h, transform: `scale(${s * outS})`, transformOrigin: '0 0' }}>
        {cards.map((c, i) => {
          const p = cellOf(i)
          // 一道光从左上到右下翻过去：每张卡片依次抬起、亮一下
          // 最后一张在 WAVE + 1.22 s 落回去，之后整面墙静止 0.5 s 再走
          const u = clamp01((t - WAVE - (p.col * 0.044 + p.row * 0.03)) / 0.44)
          const lift = Math.sin(Math.PI * u)
          const kept = FEATURED.has(c.id) ? clamp01(u * 1.6) : 0
          return (
            <div
              key={c.id}
              style={{
                position: 'absolute',
                left: p.x,
                top: p.y,
                width: CELL.w,
                height: c.h,
                borderRadius: 14,
                overflow: 'hidden',
                transform: `translateY(${-10 * lift}px) scale(${1 + 0.085 * lift})`,
                boxShadow: `0 ${10 + 22 * lift}px ${22 + 30 * lift}px -16px rgba(36,57,46,${0.34 + 0.2 * lift}), 0 0 0 ${1 + 5 * kept}px ${kept > 0 ? `rgba(66,115,77,${0.25 + 0.75 * kept})` : 'rgba(36,57,46,0.10)'}`,
                zIndex: lift > 0.02 ? 2 : kept > 0 ? 1 : 0,
              }}
            >
              <Img src={staticFile(`v5/live/cards/${c.id}.png`)} style={{ position: 'absolute', left: 0, top: 0, width: CELL.w, height: c.h, display: 'block' }} />
              {lift > 0.01 && <div style={{ position: 'absolute', inset: 0, background: `rgba(255,252,238,${0.5 * lift})` }} />}
            </div>
          )
        })}
      </div>
    </AbsoluteFill>
  )
}

/* ---------------------------------------------------------- g AI 解题 -- */

const CHAT_IN = 62.98
const CHAT_BG = '#fcfbf7'
const ASK = 63.12 // 问题气泡出现（「想不通」）
const ANSWER = 64.0 // 回答开始出现（「就问」之前半拍）
// 第一个机位就是一页对话：问题在右上，回答从左边一段段出现；然后竖直往下，停在「引擎里的实证」
const CHAT_CAM: CamKey[] = [
  { t: CHAT_IN, cx: 837, cy: 222, zoom: 1.85 },
  { t: 65.1, cx: 837, cy: 233, zoom: 1.89, ease: linear },
  { t: 66.5, cx: 700, cy: 640, zoom: 2.3, ease: inOut },
  { t: 70.2, cx: 703, cy: 644, zoom: 2.36, ease: linear },
]
/** 问题气泡弹出时放大的倍数（页面里是 15 px 的字；回答开始出现时落回原位） */
const ASK_S = 1.3
/** 回答自上而下出现到哪一行（页面 y） */
const revealY = (t: number) => {
  const keys: [number, number][] = [
    [ANSWER, 100],
    [65.1, 410],
    [66.3, 705],
    [67.3, 860],
  ]
  if (t <= keys[0][0]) return keys[0][1]
  for (let i = 0; i < keys.length - 1; i++) if (t <= keys[i + 1][0]) return lerp(keys[i][1], keys[i + 1][1], (t - keys[i][0]) / (keys[i + 1][0] - keys[i][0]))
  return 2000
}

const Chat: React.FC<{ t: number }> = ({ t }) => {
  if (t < CHAT_IN) return null
  const a = enter(t, CHAT_IN)
  const pop = ease(t, ASK, 0.36, outCubic)
  const askS = lerp(0.86, ASK_S, pop) + (1 - ASK_S) * ease(t, ANSWER - 0.05, 0.55, inOut)
  const y = revealY(t)
  return (
    <PageCam src="v5/live/chat/s_00.jpg" pageW={1638} pageH={1004} cam={camAt(t, CHAT_CAM)} opacity={a.opacity} style={{ background: CHAT_BG, translate: `${a.x}px 0` }}>
      {/* 问题气泡：先盖住，再弹出来 */}
      <div style={{ position: 'absolute', left: 1070, top: 4, width: 230, height: 70, background: CHAT_BG }} />
      {pop > 0 && (
        <div style={{ position: 'absolute', left: 1070, top: 4, width: 230, height: 70, overflow: 'hidden', opacity: pop, transform: `translateY(${(1 - pop) * 10}px) scale(${askS.toFixed(4)})`, transformOrigin: '90% 80%' }}>
          <Img src={staticFile('v5/live/chat/s_00.jpg')} style={{ position: 'absolute', left: -1070, top: -4, width: 1638, height: 1004, display: 'block', maxWidth: 'none' }} />
        </div>
      )}
      {/* 回答：还没出现的部分用页面底色盖着，边缘 40 px 渐隐 */}
      {y < 1100 && <div style={{ position: 'absolute', left: 300, top: y - 40, width: 1338, height: 1400, background: `linear-gradient(to bottom, rgba(252,251,247,0) 0px, ${CHAT_BG} 40px)` }} />}
      <HandLine x0={679} x1={820} y={593} u={ease(t, CUE.engine + 0.2, 0.42, inOut)} width={2.4} sag={1.3} />
    </PageCam>
  )
}

/** 首页之后各页接手的时刻——动效工作台的清单（src/workbench.ts）按它把产品段切成一页一段。 */
export const PRODUCT_PAGES: { id: string; from: number }[] = [
  ...LABS.map((l) => ({ id: l.dir.split('/')[1], from: l.from })),
  { id: 'centre', from: EC_IN },
  { id: 'wall', from: WALL_IN },
  { id: 'chat', from: CHAT_IN },
]

export const S6Product: React.FC<{ t: number }> = ({ t }) => (
  <AbsoluteFill style={{ background: T.paper }}>
    <Home t={t} />
    <Labs t={t} />
    <Center t={t} />
    <Wall t={t} />
    <Chat t={t} />
  </AbsoluteFill>
)
