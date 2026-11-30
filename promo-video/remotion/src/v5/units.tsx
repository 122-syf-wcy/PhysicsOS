/**
 * 《一束光》拆给动效工作台用的单元（src/workbench.ts 引用）；成片本身（Film.tsx）不经过这里。
 * 每个单元只读自己那一段的本地帧，再加上它在成片里的起点（at）——摆在原位时，每一帧拿到的 t 和成片是同一个数。
 */
import React from 'react'
import { useCurrentFrame, useVideoConfig } from 'remotion'
import { FilmPicture, SubtitleLayer } from './Film'
import { GRAIN_OPACITY, PaperGrain, SUBTITLE, SubtitleLine } from './lib'

/** 画面的一段：从成片的第 at 帧起往后放。转场跨在段与段的接缝上，所以单独挪动一段会把转场切开。 */
export const segment = (at: number): React.FC => {
  const Segment: React.FC = () => {
    const frame = useCurrentFrame()
    const { fps } = useVideoConfig()
    return <FilmPicture t={(at + frame) / fps} />
  }
  Segment.displayName = `OneBeamSegment@${at}`
  return Segment
}

/**
 * 一条字幕。at / from / to / frames 是它在成片里的位置（起帧、起止秒、帧数），dur 是这一段现在的帧数（工作台注入）：
 * 没动过时 dur = frames，淡入淡出和成片逐帧相同；拉长或裁短后，淡出跟着段尾走。
 * 从素材库新拖一条时这四项都是 0，字幕就从段首显示到段尾。
 */
export const SubtitleUnit: React.FC<{ text?: string; size?: number; color?: string; at?: number; from?: number; to?: number; frames?: number; dur?: number }> = ({
  text = '',
  size = SUBTITLE.size,
  color = SUBTITLE.color,
  at = 0,
  from = 0,
  to = 0,
  frames = 0,
  dur = frames || 90,
}) => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const t = (at + frame) / fps
  return (
    <SubtitleLayer t={t}>
      <SubtitleLine text={text} rel={t - from} len={(dur - frames) / fps + (to - from)} size={size} color={color} />
    </SubtitleLayer>
  )
}
SubtitleUnit.displayName = 'OneBeamSubtitle'

/** 压在最上面的纸纹。 */
export const GrainUnit: React.FC<{ opacity?: number }> = ({ opacity = GRAIN_OPACITY }) => <PaperGrain opacity={opacity} />
GrainUnit.displayName = 'OneBeamGrain'
