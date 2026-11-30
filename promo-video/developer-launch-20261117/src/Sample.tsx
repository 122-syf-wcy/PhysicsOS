import React from 'react'
import { AbsoluteFill, Audio, Img, Sequence, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion'
import timeline from '../timeline.json'

const PAPER = '#f8faf6'
const INK = '#24392e'
const GREEN = '#42734d'
const HERO = '#518055'
const MUTED = '#788579'
const FONT = '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Helvetica Neue", Arial, sans-serif'
const UI_PAPER = '#fcfbf8'
const WIDTH = 1692
const smooth = (value: number) => {
  const x = Math.max(0, Math.min(1, value))
  return x * x * (3 - 2 * x)
}
const progress = (time: number, start: number, end: number) => smooth((time - start) / (end - start))
const mix = (start: number, end: number, amount: number) => start + (end - start) * amount

type Point = readonly [number, number]

// Map a source rectangle to measured screen corners. All values depend only on time.
const perspective = (width: number, height: number, corners: readonly Point[]) => {
  const [p0, p1, p2, p3] = corners
  const dx1 = p1[0] - p2[0]
  const dx2 = p3[0] - p2[0]
  const dy1 = p1[1] - p2[1]
  const dy2 = p3[1] - p2[1]
  const dx3 = p0[0] - p1[0] + p2[0] - p3[0]
  const dy3 = p0[1] - p1[1] + p2[1] - p3[1]
  const determinant = dx1 * dy2 - dx2 * dy1
  const g = Math.abs(determinant) > 1e-8 ? (dx3 * dy2 - dx2 * dy3) / determinant : 0
  const h = Math.abs(determinant) > 1e-8 ? (dx1 * dy3 - dx3 * dy1) / determinant : 0
  const a = (p1[0] - p0[0] + g * p1[0]) / width
  const b = (p1[1] - p0[1] + g * p1[1]) / width
  const c = (p3[0] - p0[0] + h * p3[0]) / height
  const d = (p3[1] - p0[1] + h * p3[1]) / height
  return `matrix3d(${a},${b},0,${g / width},${c},${d},0,${h / height},0,0,1,0,${p0[0]},${p0[1]},0,1)`
}

const Brand = () => (
  <div style={{ position: 'absolute', left: 114, top: 61, display: 'flex', alignItems: 'center', gap: 13, color: INK, zIndex: 8, fontFamily: FONT }}>
    <Img src={staticFile('mark.png')} style={{ width: 43, height: 43, objectFit: 'contain' }} />
    <span style={{ fontSize: 31, fontWeight: 600, letterSpacing: -1 }}>PhysicsOS</span>
    <i style={{ width: 7, height: 7, borderRadius: '50%', background: '#8aa76a', margin: '16px 0 0 -8px' }} />
  </div>
)

const Scene = () => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const time = frame / fps
  const bar = 60 / timeline.music.bpm * 4
  const unfold = progress(time, 3.3, 2 * bar + 1.25)
  const proof = progress(time, 5 * bar - 0.35, 5 * bar + 0.55)
  const titleIn = progress(time, 0.08, 0.65)
  const titleOut = progress(time, 3.18, 3.78)
  const explanationTitle = progress(time, 4.65, 5.25) * (1 - progress(time, 8.45, 9.1))
  const height = mix(mix(980, 645, unfold), 744, proof)
  const top = mix(280, 180, proof)
  const screen: Point[] = [[517 * 1920 / 1360, 92 * 1080 / 768], [1218 * 1920 / 1360, 91 * 1080 / 768], [1218 * 1920 / 1360, 502 * 1080 / 768], [505 * 1920 / 1360, 500 * 1080 / 768]]
  const destination: Point[] = [[114, top], [1806, top], [1806, top + height], [114, top + height]]
  const corners = screen.map((point, index) => [mix(point[0], destination[index][0], unfold), mix(point[1], destination[index][1], unfold)] as const)
  const headerHeight = 56 * unfold
  const explanationY = -285 * WIDTH / 1990 * unfold - progress(time, 6.25, 6.95) * 8
  const sourceHeight = 1110 * WIDTH / 1990
  const sourceClip = (1110 - 895) * WIDTH / 1990 * unfold

  return (
    <AbsoluteFill style={{ background: PAPER, overflow: 'hidden', fontFamily: FONT }}>
      <AbsoluteFill style={{ opacity: 1 - unfold }}>
        <Img src={staticFile('developer-desk-plate.png')} style={{ width: 1920, height: 1080, objectFit: 'cover' }} />
        <AbsoluteFill style={{ background: 'linear-gradient(90deg, rgba(248,250,246,.95), rgba(248,250,246,.8) 27%, rgba(248,250,246,0) 49%)' }} />
      </AbsoluteFill>
      <div style={{ position: 'absolute', inset: 0, zIndex: 1, opacity: titleIn * (1 - titleOut), translate: `0 ${12 * (1 - titleIn)}px` }}>
        <div style={{ position: 'absolute', left: 119, top: 252, padding: '12px 19px', border: '1px solid #dfe9d4', borderRadius: 100, background: 'rgba(242,246,233,.86)', color: '#648054', fontSize: 21 }}>开源 · 公益</div>
        <div style={{ position: 'absolute', left: 112, top: 330, width: 550, fontSize: 64, lineHeight: 1.32, fontWeight: 600, letterSpacing: -3, color: INK }}>AI 讲的物理，<br /><span style={{ color: HERO }}>依据在哪里？</span></div>
        <div style={{ position: 'absolute', left: 120, bottom: 148, fontSize: 31, color: '#4c5f53' }}>从提问，到看见。</div>
      </div>

      <div data-target="answer-panel" style={{ position: 'absolute', width: WIDTH, height, left: 0, top: 0, transformOrigin: '0 0', transform: perspective(WIDTH, height, corners), borderRadius: 26 * unfold, border: `${unfold}px solid #dfe7db`, background: UI_PAPER, boxShadow: `0 ${16 * unfold}px ${56 * unfold}px rgba(36,57,46,${0.06 * unfold})`, overflow: 'hidden', zIndex: 3 }}>
        <div style={{ position: 'absolute', inset: '0 0 auto', height: headerHeight, overflow: 'hidden', background: '#ffffff', borderBottom: '1px solid #e8ece5', opacity: progress(time, 4.1, 4.85), zIndex: 3 }}>
          <div style={{ display: 'flex', alignItems: 'center', height: 56, padding: '0 24px', gap: 8, whiteSpace: 'nowrap' }}>
            {[0, 1, 2].map((dot) => <i key={dot} style={{ width: 8, height: 8, borderRadius: '50%', background: '#cdd7ca' }} />)}
            <span style={{ color: MUTED, fontSize: 20, marginLeft: 23 }}>physics.dongsiwei.com</span>
            <span style={{ color: GREEN, fontSize: 20, marginLeft: 'auto' }}>为什么洛伦兹力不做功？</span>
          </div>
        </div>
        <div style={{ position: 'absolute', left: 0, right: 0, top: headerHeight, bottom: 0, overflow: 'hidden' }}>
          <Img src={staticFile('answer-context.png')} style={{ position: 'absolute', width: WIDTH, height: sourceHeight, top: explanationY - 44 * proof, left: 0, clipPath: `inset(0 0 ${sourceClip}px 0)`, opacity: 1 - proof }} />
          <Img src={staticFile('answer-verification.png')} style={{ position: 'absolute', width: WIDTH, height: 'auto', top: 27 + 38 * (1 - proof), left: 0, opacity: proof }} />
        </div>
      </div>

      <Brand />
      <div style={{ position: 'absolute', left: 117, top: 166, margin: 0, color: INK, fontSize: 61, fontWeight: 600, letterSpacing: -2.5, opacity: explanationTitle }}>从问题，<span style={{ color: HERO }}>到解释。</span></div>
      <div style={{ position: 'absolute', right: 132, top: 65, color: INK, fontSize: 42, fontWeight: 500, opacity: proof }}>同一问题 · 后续物理验证</div>
      <div style={{ position: 'absolute', left: 120, right: 120, bottom: 75, textAlign: 'center', color: INK, fontSize: 37, opacity: progress(time, 14.55, 15.2) }}>回答之后，看依据。</div>
    </AbsoluteFill>
  )
}

const Captions = () => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const time = frame / fps
  const cue = timeline.captions.find((item) => time >= item.from && time < item.to)
  if (!cue || time < 3.3) return null // The opening headline already carries the first spoken question.
  const opacity = Math.min(1, (time - cue.from) / 0.1, (cue.to - time) / 0.1)
  return <div style={{ position: 'absolute', left: 114, right: 114, top: 963, textAlign: 'center', fontFamily: FONT, fontSize: 56, fontWeight: 500, lineHeight: 1.4, color: INK, opacity, zIndex: 10 }}>{cue.text}</div>
}

export const DeveloperLaunchSample = () => {
  const { fps } = useVideoConfig()
  return (
    <AbsoluteFill style={{ background: PAPER, overflow: 'hidden' }}>
      <Scene />
      <Captions />
      <Sequence name="苏打 · 中文原声" from={Math.round(timeline.voice.start * fps)} durationInFrames={Math.ceil(timeline.voice.duration * fps)}>
        <Audio src={staticFile('voice.wav')} volume={1} />
      </Sequence>
      <Sequence name="轻音乐 · Mixkit" durationInFrames={Math.ceil(timeline.duration * fps)}>
        <Audio src={staticFile('music.wav')} volume={(frame) => interpolate(frame, [0, fps * 0.6, fps * 14.2, fps * 15.1, fps * timeline.duration], [0.15, 0.55, 0.55, 0.72, 0.3], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })} />
      </Sequence>
    </AbsoluteFill>
  )
}
