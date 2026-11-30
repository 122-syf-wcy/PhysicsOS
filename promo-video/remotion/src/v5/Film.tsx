/**
 * v5《一束光》合成：九个场景按时间轴叠放，接缝各用一种「光」或「水彩」的转场；
 * 上面依次是字幕带的底与章节标、旁白字幕、一层纸纹。
 */
import React from 'react'
import { AbsoluteFill } from 'remotion'
import { useTime } from '../kit/time'
import { SCENE } from './cues'
import { Band, BloomReveal, clamp01, ease, inCubic, inOut, linear, PaperGrain, Subtitles, Wash } from './lib'
import { S1Galileo } from './S1Galileo'
import { S2Newton } from './S2Newton'
import { S3Faraday } from './S3Faraday'
import { ClassroomCard, FaradayCard, Years, YEARS_T } from './S4Years'
import { S5Screen, SCREEN_T } from './S5Screen'
import { S6Product } from './S6Product'
import { S7Valley, sunOnScreen } from './S7Valley'
import { S8Lockup } from './S8Lockup'
import { Soundtrack } from './Sound'
import { T } from './theme'

/** 接缝 1：伽利略窗外的天光涨满画面（纸白），牛顿的房间从光里显出来。 */
const WindowLight: React.FC<{ t: number }> = ({ t }) => {
  const at = SCENE.newton.from
  const grow = ease(t, at - 0.9, 0.9, inCubic)
  const out = 1 - ease(t, at, 0.85, inOut)
  if (t < at - 0.9 || out <= 0) return null
  if (t >= at) return <Wash a={out} />
  const r = grow * 2500
  return (
    <AbsoluteFill
      style={{
        pointerEvents: 'none',
        background: `radial-gradient(circle at 1545px 186px, ${T.paper} 0px, ${T.paper} ${Math.max(0, r - 260).toFixed(1)}px, rgba(248,250,246,0.55) ${(r * 0.92).toFixed(1)}px, rgba(248,250,246,0) ${(r + 60).toFixed(1)}px)`,
      }}
    />
  )
}

/** 接缝 8：山谷里的太阳涨满画面（纸白），落版从纸上出现。 */
const SunBloom: React.FC<{ t: number }> = ({ t }) => {
  if (t < 77.1 || t >= 78.0) return null
  const grow = ease(t, 77.1, 0.86, inCubic)
  const r = grow * 2700
  const c = sunOnScreen(t)
  return (
    <AbsoluteFill
      style={{
        pointerEvents: 'none',
        background: `radial-gradient(circle at ${c.x.toFixed(1)}px ${c.y.toFixed(1)}px, ${T.paper} 0px, ${T.paper} ${Math.max(0, r - 300).toFixed(1)}px, rgba(248,250,246,0.55) ${(r * 0.92).toFixed(1)}px, rgba(248,250,246,0) ${(r + 80).toFixed(1)}px)`,
      }}
    />
  )
}

/** 接缝 2：一道淡彩虹色的水洗从左扫到右，扫过之处换成下一幅画。 */
const SWEEP_DEG = 99
const SWEEP_LEN = 1920 * Math.sin((SWEEP_DEG * Math.PI) / 180) + 1080 * Math.abs(Math.cos((SWEEP_DEG * Math.PI) / 180))
const sweepFront = (u: number) => -420 + u * (SWEEP_LEN + 840)
const ColourSweep: React.FC<{ u: number; children: React.ReactNode }> = ({ u, children }) => {
  if (u <= 0) return null
  if (u >= 1) return <AbsoluteFill>{children}</AbsoluteFill>
  const f = sweepFront(u)
  const mask = `linear-gradient(${SWEEP_DEG}deg, #000 ${(f - 300).toFixed(1)}px, transparent ${f.toFixed(1)}px)`
  const band = (o: number, c: string) => `${c} ${(f + o).toFixed(1)}px`
  const a = Math.sin(Math.PI * clamp01(u)) ** 0.6
  return (
    <>
      <AbsoluteFill style={{ maskImage: mask, WebkitMaskImage: mask }}>{children}</AbsoluteFill>
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          opacity: 0.9 * a,
          background: `linear-gradient(${SWEEP_DEG}deg, ${band(-520, 'rgba(255,255,255,0)')}, ${band(-400, 'rgba(203,170,255,0.5)')}, ${band(-300, 'rgba(150,196,255,0.6)')}, ${band(-205, 'rgba(160,232,196,0.66)')}, ${band(-115, 'rgba(255,240,160,0.72)')}, ${band(-40, 'rgba(255,198,150,0.7)')}, ${band(30, 'rgba(255,160,160,0.55)')}, ${band(150, 'rgba(255,255,255,0)')})`,
          filter: 'blur(18px)',
        }}
      />
    </>
  )
}

/** 字幕带（底、章节标、字幕）在落版前收掉。 */
export const BAND_T = { out: 77.3, outLen: 0.45, end: 77.8 }
const bandOpacity = (t: number) => 1 - ease(t, BAND_T.out, BAND_T.outLen, inOut)

/**
 * 画面本身：九个场景、八处接缝、落版，加上字幕带的底和章节标——t 时刻整幅画面，不含字幕、纸纹和声音。
 * 它只是 t 的函数，所以也能按时间切成一段一段单独摆（src/workbench.ts 就是这么拆的）。
 */
export const FilmPicture: React.FC<{ t: number }> = ({ t }) => {
  const on = (s: { from: number; to: number }, pre = 0, post = 0) => t >= s.from - pre && t < s.to + post
  return (
    <AbsoluteFill style={{ background: T.paper, overflow: 'hidden' }}>
      {on(SCENE.galileo) && <S1Galileo t={t} />}
      {on(SCENE.newton, 0, 0.6) && <S2Newton t={t} />}
      {t >= YEARS_T.in && t < YEARS_T.open + YEARS_T.openLen + 0.05 && <Years t={t} />}
      {t >= SCENE.faraday.from - 0.6 && t < YEARS_T.open + YEARS_T.openLen + 0.05 && (
        <ColourSweep u={ease(t, SCENE.faraday.from - 0.55, 1.15, inOut)}>
          <FaradayCard t={t}>
            <S3Faraday t={t} />
          </FaradayCard>
        </ColourSweep>
      )}
      {t >= 37.6 && t < 47.0 && <ClassroomCard t={t} />}
      {t >= SCREEN_T.land - 0.1 && t < 70.2 && <S6Product t={t} />}
      {t >= 45.85 && t < SCREEN_T.land + 0.2 && (
        <AbsoluteFill style={{ opacity: Math.min(ease(t, 45.9, 1.0, inOut), 1 - ease(t, SCREEN_T.land, 0.17, linear)) }}>
          <S5Screen t={t} />
        </AbsoluteFill>
      )}
      {t >= 68.7 && t < 78.05 && (
        <BloomReveal u={ease(t, 68.75, 1.3, inOut)} cx={540} cy={215} reach={2600}>
          <S7Valley t={t} />
        </BloomReveal>
      )}
      <WindowLight t={t} />
      <SunBloom t={t} />
      {t >= 77.95 && <S8Lockup t={t} />}
      {t < BAND_T.end && <Band t={t} opacity={bandOpacity(t)} />}
    </AbsoluteFill>
  )
}

/** 字幕那一层：跟字幕带一起在落版前收掉。 */
export const SubtitleLayer: React.FC<{ t: number; children: React.ReactNode }> = ({ t, children }) =>
  t < BAND_T.end ? <AbsoluteFill style={{ pointerEvents: 'none', opacity: bandOpacity(t) }}>{children}</AbsoluteFill> : null

export const Film: React.FC<{ bgm?: boolean }> = ({ bgm = true }) => {
  const t = useTime()
  return (
    <AbsoluteFill style={{ background: T.paper, overflow: 'hidden' }}>
      <FilmPicture t={t} />
      <SubtitleLayer t={t}>
        <Subtitles t={t} />
      </SubtitleLayer>
      <PaperGrain />
      <Soundtrack bgm={bgm} />
    </AbsoluteFill>
  )
}
