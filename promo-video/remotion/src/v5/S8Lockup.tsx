/**
 * S8 · 现在，轮到你了（77.8 – 84 s）
 * 山谷的阳光涨满成纸白，落版在纸上：产品自己的开屏插画（两个孩子和猫，线上 /physicsos/splash）在右，
 * 左边是旁白的最后一句（当标题用，不再另出字幕），然后是品牌、官网标语和网址；最后静置 2 s 以上。
 */
import React from 'react'
import { AbsoluteFill, Img, staticFile } from 'remotion'
import { CUE } from './cues'
import { ease, HandLine, inOut, lerp, linear, Mark, outCubic, Sheen } from './lib'
import { SANS, SERIF, T } from './theme'

export const LOCKUP_T = { art: 78.0, brand: 80.75 }

const Rise: React.FC<{ t: number; at: number; len?: number; dy?: number; children: React.ReactNode; style?: React.CSSProperties }> = ({ t, at, len = 0.5, dy = 16, children, style }) => {
  const u = ease(t, at, len, outCubic)
  if (u <= 0) return null
  return <div style={{ position: 'absolute', opacity: u, translate: `0 ${(1 - u) * dy}px`, filter: u < 1 ? `blur(${((1 - u) * 7).toFixed(2)}px)` : undefined, whiteSpace: 'nowrap', ...style }}>{children}</div>
}

export const S8Lockup: React.FC<{ t: number }> = ({ t }) => {
  const k = lerp(1.05, 1.0, ease(t, LOCKUP_T.art, 6, outCubic))
  // 最后一道光：匀速从左到右走过整幅落版（81.75 → 83.05），之后静置
  const sheen = ease(t, 81.75, 1.3, linear)
  const art = ease(t, LOCKUP_T.art, 1.5, inOut)
  const artR = 300 + art * 2300
  const artMask = art >= 1 ? undefined : `radial-gradient(circle at 1480px 560px, #000 ${(artR - 640).toFixed(1)}px, transparent ${artR.toFixed(1)}px)`
  return (
    <AbsoluteFill style={{ background: T.paper }}>
      {/* 开屏插画：白底用正片叠底落在纸上；从右边柔和地显出来（很宽的羽化边，没有硬边的洞） */}
      {art > 0 && (
        <AbsoluteFill style={{ background: T.paper, opacity: Math.min(1, art * 1.25), maskImage: artMask, WebkitMaskImage: artMask }}>
          <Img src={staticFile('live4/brand/splash-2560.webp')} style={{ position: 'absolute', left: 1920 - 1920 * k, top: (1080 - 1080 * k) * 0.6, width: 1920 * k, height: 1080 * k, mixBlendMode: 'multiply', display: 'block' }} />
        </AbsoluteFill>
      )}

      {/* 标题 = 旁白的最后一句 */}
      <Rise t={t} at={CUE.now - 0.06} style={{ left: 128, top: 214, fontFamily: SERIF, fontWeight: 900, fontSize: 132, lineHeight: '156px', letterSpacing: 8, color: T.ink }}>
        现在，
      </Rise>
      <Rise t={t} at={CUE.yourTurn - 0.06} style={{ left: 128, top: 372, fontFamily: SERIF, fontWeight: 900, fontSize: 132, lineHeight: '156px', letterSpacing: 8, color: T.green }}>
        轮到你了。
      </Rise>

      <HandLine x0={134} x1={318} y={590} u={ease(t, LOCKUP_T.brand - 0.2, 0.45, inOut)} width={5} sag={2.5} />

      {/* 品牌、标语、网址 */}
      <Rise t={t} at={LOCKUP_T.brand} dy={12} style={{ left: 128, top: 632, display: 'flex', alignItems: 'center', gap: 18 }}>
        <Mark size={62} />
        <span style={{ fontFamily: SANS, fontWeight: 600, fontSize: 60, color: T.ink, letterSpacing: -0.8 }}>PhysicsOS</span>
        <span style={{ width: 1.5, height: 36, background: T.line, margin: '0 10px' }} />
        <span style={{ fontFamily: SANS, fontWeight: 500, fontSize: 34, color: T.ink2, letterSpacing: 3 }}>开源 · 公益</span>
      </Rise>
      <Rise t={t} at={LOCKUP_T.brand + 0.2} dy={12} style={{ left: 130, top: 722, fontFamily: SERIF, fontWeight: 700, fontSize: 42, lineHeight: '56px', letterSpacing: 4, color: T.ink2 }}>
        让好奇心，有处发生。
      </Rise>
      <Rise t={t} at={LOCKUP_T.brand + 0.4} dy={12} style={{ left: 130, top: 806, fontFamily: SANS, fontWeight: 600, fontSize: 46, lineHeight: '58px', letterSpacing: 0.4, color: T.green }}>
        physics.dongsiwei.com
      </Rise>

      {/* 最后一道光，从左到右扫过整幅落版 */}
      {sheen > 0 && sheen < 1 && <Sheen c={lerp(-120, 2460, sheen)} width={340} a={0.2} warm={0.42} deg={102} />}
    </AbsoluteFill>
  )
}
