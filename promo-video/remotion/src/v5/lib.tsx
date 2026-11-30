/**
 * v5《一束光》镜头零件：全部以秒为时间轴、逐帧纯函数（没有 CSS 动画，没有随机数）。
 * 相机与 PageCam 的换算沿用 v4（改写自 video-shotcraft assets/lib），其余是这支片子自己的绘本零件：
 * 字幕带、年份里程表、水彩晕开、光晕。
 */
import React from 'react'
import { AbsoluteFill, Easing, Img, staticFile } from 'remotion'
import { clamp01 } from '../kit/time'
import { SUBS, TAGS } from './cues'
import type { Cam } from './Plate'
import { BAND, MOTION, SANS, SERIF, T } from './theme'

export { clamp01 }
export const lerp = (a: number, b: number, u: number) => a + (b - a) * u
export const glide = Easing.bezier(...MOTION.glide)
export const inOut = Easing.bezier(...MOTION.inOut)
export const soft = Easing.bezier(...MOTION.soft)
export const outCubic = Easing.out(Easing.cubic)
export const inCubic = Easing.in(Easing.cubic)
export const linear = (u: number) => u
/** 0→1 在 [start, start+len] 上按 curve 缓动。 */
export const ease = (t: number, start: number, len: number, curve: (u: number) => number = glide) => curve(clamp01((t - start) / len))
/** 进出包络：start 起 fadeIn 秒淡入，end 前 fadeOut 秒淡出。 */
export const span = (t: number, start: number, end: number, fadeIn = 0.3, fadeOut = 0.3) => Math.min(clamp01((t - start) / fadeIn), clamp01((end - t) / fadeOut))
/** 确定性的伪随机（0…1），按整数种子取值。 */
export const rnd = (i: number, salt = 0) => {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453
  return x - Math.floor(x)
}

/* ------------------------------------------------------------ 相机 -- */

export type CamKey = { t: number; cx: number; cy: number; zoom: number; ease?: (u: number) => number }

/** 某时刻的相机：相邻关键帧之间按（后一帧指定的）缓动插值，zoom 走对数插值。 */
export function camAt(t: number, keys: CamKey[]): Cam {
  let a = keys[0]
  let b = keys[keys.length - 1]
  for (let i = 0; i < keys.length - 1; i++) {
    if (t >= keys[i].t && t <= keys[i + 1].t) {
      a = keys[i]
      b = keys[i + 1]
      break
    }
  }
  if (t < keys[0].t) b = a
  if (t > keys[keys.length - 1].t) a = b
  const u = a.t === b.t ? 1 : (b.ease ?? inOut)(clamp01((t - a.t) / (b.t - a.t)))
  return { cx: lerp(a.cx, b.cx, u), cy: lerp(a.cy, b.cy, u), zoom: Math.exp(lerp(Math.log(a.zoom), Math.log(b.zoom), u)) }
}

export const toScreen = (cam: Cam, x: number, y: number) => ({ x: 960 + (x - cam.cx) * cam.zoom, y: 540 + (y - cam.cy) * cam.zoom })

/**
 * 页面相机：纹理是线上 1920 宽 ×2 的实拍截图，按 CSS 尺寸铺在页面坐标系里。
 * 放大走 CSS zoom（布局级缩放），children 用页面坐标定位，推近时文字按放大后的尺寸栅格化。
 */
export const PageCam: React.FC<{ src: string; pageW?: number; pageH: number; cam: Cam; children?: React.ReactNode; opacity?: number; style?: React.CSSProperties }> = ({
  src,
  pageW = 1920,
  pageH,
  cam,
  children,
  opacity = 1,
  style,
}) => (
  <AbsoluteFill style={{ overflow: 'hidden', opacity, pointerEvents: 'none', ...style }}>
    <div style={{ position: 'absolute', width: pageW, height: pageH, zoom: cam.zoom, transform: `translate(${960 / cam.zoom - cam.cx}px, ${540 / cam.zoom - cam.cy}px)`, background: T.paper }}>
      <Img src={staticFile(src)} style={{ position: 'absolute', left: 0, top: 0, width: pageW, height: pageH, display: 'block' }} />
      {children}
    </div>
  </AbsoluteFill>
)

/* ------------------------------------------------------------ 纸面 -- */

export const Paper: React.FC<{ children?: React.ReactNode; style?: React.CSSProperties }> = ({ children, style }) => <AbsoluteFill style={{ background: T.paper, ...style }}>{children}</AbsoluteFill>

/**
 * 压在最上层的纸纹：画、界面和字落在同一张纸上。
 * 效果等同于把 paper.png 正片叠底，但用的是一张预先算好的半透明图（scripts/v5-tex.py），不依赖 mix-blend-mode——
 * 这一层单独放进别的图层组（比如动效工作台里的一条轨）也是同一个结果。
 */
export const GRAIN_OPACITY = 0.75
export const PaperGrain: React.FC<{ opacity?: number }> = ({ opacity = GRAIN_OPACITY }) => (
  <Img src={staticFile('v5/tex/paper-shade.png')} style={{ position: 'absolute', left: 0, top: 0, width: 1920, height: 1080, opacity, pointerEvents: 'none' }} />
)

/** 产品标志（线上 /physicsos/brand/physicsos-mark-128.png）。 */
export const Mark: React.FC<{ size: number; style?: React.CSSProperties }> = ({ size, style }) => (
  <Img src={staticFile('live4/brand/mark-128.png')} style={{ width: size, height: size, display: 'block', ...style }} />
)

/* ---------------------------------------------------------- 字幕带 -- */

const DIGITS = '0123456789'

/** 里程表：v 是连续的数值，个位连续转，高位只在低位从 9 进 0 的那一段跟着转。 */
export const Odometer: React.FC<{ value: number; size: number; color?: string; weight?: number; family?: string; cell?: number }> = ({ value, size, color = T.green, weight = 900, family = SERIF, cell = 0.56 }) => {
  const lineH = Math.round(size * 1.16)
  const n = 4
  const cols = [] as React.ReactNode[]
  for (let k = n - 1; k >= 0; k--) {
    const p = 10 ** k
    const base = Math.floor(value / p) % 10
    const carry = k === 0 ? value - Math.floor(value) : clamp01(((value % p) / (p / 10)) - 9)
    const f = base + carry
    cols.push(
      <span key={k} style={{ display: 'inline-block', width: size * cell, height: lineH, overflow: 'hidden', textAlign: 'center' }}>
        <span style={{ display: 'block', transform: `translateY(${-f * lineH}px)` }}>
          {(DIGITS + '0').split('').map((d, j) => (
            <span key={j} style={{ display: 'block', height: lineH, lineHeight: `${lineH}px`, fontSize: size }}>
              {d}
            </span>
          ))}
        </span>
      </span>,
    )
  }
  return <span style={{ display: 'inline-flex', fontFamily: family, fontWeight: weight, color, height: lineH, fontVariantNumeric: 'lining-nums' }}>{cols}</span>
}

/** 年份随时间的取值：章节之间用里程表滚过去。 */
const YEAR_KEYS: { t: number; len: number; from: number; to: number }[] = [
  { t: 15.45, len: 1.1, from: 1604, to: 1666 },
  { t: 27.45, len: 1.05, from: 1666, to: 1831 },
  { t: 36.0, len: 0.1, from: 1831, to: 2026 }, // 这一次滚动发生在「四张小画」的时间线上，字幕带里的章节标此时是收起的
]
export const yearAt = (t: number) => {
  let v = 1604
  for (const k of YEAR_KEYS) if (t >= k.t) v = lerp(k.from, k.to, inOut(clamp01((t - k.t) / k.len)))
  return v
}

/** 字幕带左侧的章节标：年份（里程表）+ 小标签；产品段换成品牌标。 */
export const ChapterTag: React.FC<{ t: number }> = ({ t }) => {
  // 年份标在「四张小画」那一段收起（年份写在小画下面），到教室再回来
  const yearOn = Math.min(ease(t, 1.3, 0.6, outCubic), Math.max(1 - ease(t, 35.2, 0.4), ease(t, 41.15, 0.55, outCubic)), 1 - ease(t, 50.75, 0.45))
  const brandOn = Math.min(ease(t, 51.75, 0.5, outCubic), 1 - ease(t, 68.9, 0.45))
  const label = TAGS.find((g) => t >= g.from && t < g.to)
  const yearLabel = TAGS.filter((g) => g.year)
  const brandLabel = TAGS.filter((g) => g.brand)
  const labels = (list: typeof TAGS, color: string, size: number) =>
    list.map((g, i) => {
      const prevEnd = i > 0 ? list[i - 1].to : -1
      const fresh = g.from - prevEnd < 0.05 ? 0.28 : 0.4 // 紧接上一条的换得快一点
      const a = Math.min(ease(t, g.from + 0.05, fresh, outCubic), 1 - ease(t, g.to - 0.2, 0.2))
      if (a <= 0) return null
      return (
        <span key={g.from} style={{ position: 'absolute', left: 0, bottom: 0, whiteSpace: 'nowrap', fontSize: size, color, opacity: a, translate: `0 ${(1 - ease(t, g.from + 0.05, fresh, outCubic)) * 10}px` }}>
          {g.label}
        </span>
      )
    })
  void label
  return (
    <>
      {yearOn > 0 && (
        <div style={{ position: 'absolute', left: 76, top: 962, height: 76, display: 'flex', alignItems: 'flex-end', gap: 18, opacity: yearOn, translate: `0 ${(1 - ease(t, 1.3, 0.6, outCubic)) * 14}px` }}>
          <Odometer value={yearAt(t)} size={62} />
          <span style={{ position: 'relative', height: 44, width: 290, fontFamily: SERIF, fontWeight: 600, letterSpacing: 2, marginBottom: 10 }}>{labels(yearLabel, T.ink2, 32)}</span>
        </div>
      )}
      {brandOn > 0 && (
        <div style={{ position: 'absolute', left: 76, top: 962, height: 76, display: 'flex', alignItems: 'center', gap: 14, opacity: brandOn, translate: `0 ${(1 - ease(t, 51.75, 0.5, outCubic)) * 14}px` }}>
          <Mark size={46} />
          <span style={{ fontFamily: SANS, fontWeight: 600, fontSize: 36, color: T.ink, letterSpacing: -0.4 }}>PhysicsOS</span>
          <span style={{ width: 1, height: 30, background: T.line, margin: '0 8px' }} />
          <span style={{ position: 'relative', height: 44, width: 340, fontFamily: SANS, fontWeight: 500, alignSelf: 'center' }}>{labels(brandLabel, T.ink2, 32)}</span>
        </div>
      )}
    </>
  )
}

/**
 * 一条旁白字幕：宋体，落在纸白的字幕带里（淡入上移，淡出）。
 * rel 是这条字幕出现了多久（秒），len 是它的时长——只看相对时间，所以整条可以在时间线上挪。
 */
export const SUBTITLE = { size: 60, color: T.ink as string }
export const SubtitleLine: React.FC<{ text: string; rel: number; len: number; cx?: number; size?: number; color?: string }> = ({ text, rel, len, cx = 960, size = SUBTITLE.size, color = SUBTITLE.color }) => {
  if (rel < 0 || rel > len) return null
  const inU = outCubic(clamp01(rel / 0.24))
  const outU = clamp01((len - rel) / 0.16)
  return (
    <div style={{ position: 'absolute', left: cx - 800, width: 1600, top: 958, height: 84, display: 'flex', justifyContent: 'center', alignItems: 'center', pointerEvents: 'none' }}>
      <div
        style={{
          fontFamily: SERIF,
          fontWeight: 700,
          fontSize: size,
          letterSpacing: 3,
          color,
          whiteSpace: 'nowrap',
          opacity: Math.min(inU, outU),
          translate: `0 ${(1 - inU) * 12}px`,
          filter: inU < 1 ? `blur(${(1 - inU) * 6}px)` : undefined,
        }}
      >
        {text}
      </div>
    </div>
  )
}

/** 旁白字幕：按停顿换句，同一时刻只有一条。 */
export const Subtitles: React.FC<{ t: number; cx?: number }> = ({ t, cx }) => {
  const line = SUBS.find((s) => t >= s.from && t <= s.to)
  return line ? <SubtitleLine text={line.text} rel={t - line.from} len={line.to - line.from} cx={cx} /> : null
}

/** 字幕带的底：画面在这里向纸白晕开（不规则的水彩边），下面是纯纸白；左边是章节标。字幕另算一层（Subtitles）。 */
export const Band: React.FC<{ t: number; opacity?: number; tag?: boolean }> = ({ t, opacity = 1, tag = true }) => (
  <AbsoluteFill style={{ pointerEvents: 'none', opacity }}>
    <Img src={staticFile('v5/tex/band.png')} style={{ position: 'absolute', left: 0, top: BAND.top - 26, width: 1920, height: 260 }} />
    <div style={{ position: 'absolute', left: 0, top: BAND.top - 26 + 259, width: 1920, height: 1080 - (BAND.top - 26 + 259), background: T.paper }} />
    {tag && <ChapterTag t={t} />}
  </AbsoluteFill>
)

/* ---------------------------------------------------------- 水彩晕开 -- */

/** 晕开的形状：一簇半径、偏移各不相同的圆的并集（固定参数），随 u 长大；边缘 feather 像水洇进纸里。 */
const LOBES = Array.from({ length: 11 }, (_, i) => {
  const a = (i / 11) * Math.PI * 2 + rnd(i, 1) * 0.5
  return { dx: Math.cos(a) * (0.2 + rnd(i, 2) * 0.26), dy: Math.sin(a) * (0.2 + rnd(i, 2) * 0.26), r: 0.52 + rnd(i, 3) * 0.3, lag: rnd(i, 4) * 0.12 }
})
export const bloomMask = (u: number, cx: number, cy: number, reach: number, feather = 46, grow = 0) => {
  const parts = [{ dx: 0, dy: 0, r: 0.78, lag: 0 }, ...LOBES].map((l) => {
    const uu = clamp01((u - l.lag) / (1 - l.lag))
    const R = uu * reach
    const r = Math.max(0, R * l.r + grow)
    return `radial-gradient(circle at ${(cx + l.dx * R).toFixed(1)}px ${(cy + l.dy * R).toFixed(1)}px, #000 ${Math.max(0, r - feather).toFixed(1)}px, transparent ${r.toFixed(1)}px)`
  })
  return parts.join(', ')
}

/**
 * 水彩晕开转场：新画面从 (cx, cy) 像一滴颜料洇开，盖住旧画面；边上带一圈略深的湿边。
 * u = 0 不显示，u = 1 铺满（去掉遮罩）。reach 是铺满所需的半径（到最远角的距离 × 1.5 左右）。
 */
export const BloomReveal: React.FC<{ u: number; cx: number; cy: number; reach?: number; children: React.ReactNode; edge?: string }> = ({ u, cx, cy, reach = 2400, children, edge = 'rgba(96,122,108,0.34)' }) => {
  if (u <= 0) return null
  if (u >= 1) return <AbsoluteFill>{children}</AbsoluteFill>
  const m = bloomMask(u, cx, cy, reach)
  const mEdge = bloomMask(u, cx, cy, reach, 30, 14)
  return (
    <>
      <AbsoluteFill style={{ background: edge, maskImage: mEdge, WebkitMaskImage: mEdge }} />
      <AbsoluteFill style={{ maskImage: m, WebkitMaskImage: m }}>{children}</AbsoluteFill>
    </>
  )
}

/* ------------------------------------------------------------ 光 -- */

/** 一团柔光（屏幕空间）：暖白，中心实、向外散。r 是半径，a 是强度。 */
export const Glow: React.FC<{ x: number; y: number; r: number; a: number; color?: string; core?: number }> = ({ x, y, r, a, color = '255,250,235', core = 0.18 }) =>
  a <= 0 || r <= 0 ? null : (
    <div
      style={{
        position: 'absolute',
        left: x - r,
        top: y - r,
        width: 2 * r,
        height: 2 * r,
        borderRadius: '50%',
        pointerEvents: 'none',
        background: `radial-gradient(circle, rgba(${color},${a}) 0%, rgba(${color},${a * 0.85}) ${core * 100}%, rgba(${color},${a * 0.35}) 48%, rgba(${color},0) 72%)`,
      }}
    />
  )

/** 整幅提亮到纸白（转场用）：a = 1 时完全是纸。 */
export const Wash: React.FC<{ a: number; color?: string }> = ({ a, color = T.paper }) => (a <= 0 ? null : <AbsoluteFill style={{ background: color, opacity: clamp01(a), pointerEvents: 'none' }} />)

/** 一道斜着扫过去的柔光（屏幕空间，叠在内容上）：c 是光带中心的 x，随时间从左到右。 */
const bell = (rgb: string, a: number, c: number, w: number) =>
  [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1].map((k) => `rgba(${rgb},${(a * Math.cos((k * Math.PI) / 2) ** 2).toFixed(3)}) ${(c + k * w).toFixed(1)}px`).join(', ')

/**
 * 一道扫过的光带（c 是光带中心沿渐变方向的位置，width 是半宽）。
 * 纸白上的提亮是看不见的，所以光分两层画：下层用正片叠底的暖黄，让纸面和画泛一层日光（warm > 0 时才画，白纸上也看得见）；
 * 上层是一条窄一些的白色高光，在深色的地方提亮。两层都是余弦钟形，没有折线。
 */
export const Sheen: React.FC<{ c: number; width?: number; a?: number; warm?: number; deg?: number; color?: string }> = ({ c, width = 190, a = 0.5, warm = 0, deg = 104, color = '255,252,240' }) => (
  <>
    {warm > 0 && <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', mixBlendMode: 'multiply', background: `linear-gradient(${deg}deg, ${bell('255,226,150', warm, c, width)})` }} />}
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', background: `linear-gradient(${deg}deg, ${bell(color, a, c, warm > 0 ? width * 0.6 : width)})` }} />
  </>
)

/* ------------------------------------------------------------ 手绘 -- */

const handPath = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')

/** 手画的一圈（绿色水笔）：略微不圆、首尾交叠一小段；u 是画出的比例。 */
export const HandCircle: React.FC<{ x: number; y: number; rx: number; ry: number; u: number; color?: string; width?: number; rot?: number }> = ({ x, y, rx, ry, u, color = T.green, width = 5, rot = -4 }) => {
  if (u <= 0) return null
  const pts: [number, number][] = []
  const n = 72
  for (let i = 0; i <= n; i++) {
    const k = i / n
    const th = (-205 + 400 * k) * (Math.PI / 180)
    const wob = 1 + 0.035 * Math.sin(2 * th + 0.8) + 0.05 * (k - 0.5)
    pts.push([Math.cos(th) * rx * wob, Math.sin(th) * ry * wob])
  }
  return (
    <svg style={{ position: 'absolute', left: x - rx - 30, top: y - ry - 30, width: 2 * rx + 60, height: 2 * ry + 60, overflow: 'visible', pointerEvents: 'none' }}>
      <g transform={`translate(${rx + 30} ${ry + 30}) rotate(${rot})`}>
        <path d={handPath(pts)} pathLength={1} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" strokeDasharray="1 1" strokeDashoffset={1 - clamp01(u)} opacity={0.92} />
      </g>
    </svg>
  )
}

/** 手画的一道下划线：中间微微下坠，收笔略轻。 */
export const HandLine: React.FC<{ x0: number; x1: number; y: number; u: number; color?: string; width?: number; sag?: number }> = ({ x0, x1, y, u, color = T.green, width = 5, sag = 3 }) => {
  if (u <= 0) return null
  const pts: [number, number][] = []
  for (let i = 0; i <= 24; i++) {
    const k = i / 24
    pts.push([x0 + (x1 - x0) * k, y + Math.sin(k * Math.PI) * sag + Math.sin(k * 9) * 0.7])
  }
  return (
    <svg style={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1, overflow: 'visible', pointerEvents: 'none' }}>
      <path d={handPath(pts)} pathLength={1} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeDasharray="1 1" strokeDashoffset={1 - clamp01(u)} opacity={0.9} />
    </svg>
  )
}

/* ------------------------------------------------------------ 透视 -- */

/** 单应矩阵：把 (0,0)–(w,h) 的矩形映到屏幕上的四个点（左上、右上、右下、左下），返回 CSS matrix3d（transform-origin 取 0 0）。 */
export function quadMatrix(w: number, h: number, p: readonly (readonly [number, number])[]): string {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = p
  const dx1 = x1 - x2
  const dx2 = x3 - x2
  const sx = x0 - x1 + x2 - x3
  const dy1 = y1 - y2
  const dy2 = y3 - y2
  const sy = y0 - y1 + y2 - y3
  const den = dx1 * dy2 - dx2 * dy1
  const g = (sx * dy2 - dx2 * sy) / den
  const hh = (dx1 * sy - sx * dy1) / den
  const a = x1 - x0 + g * x1
  const b = x3 - x0 + hh * x3
  const d = y1 - y0 + g * y1
  const e = y3 - y0 + hh * y3
  const m = [a / w, d / w, 0, g / w, b / h, e / h, 0, hh / h, 0, 0, 1, 0, x0, y0, 0, 1]
  return `matrix3d(${m.map((v) => (Math.abs(v) < 1e-12 ? 0 : v)).join(',')})`
}
