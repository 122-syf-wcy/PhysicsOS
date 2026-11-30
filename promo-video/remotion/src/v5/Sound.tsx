/**
 * v5 的声音：三条 stem（旁白 / 钉点音与拟音 / 配乐），由 scripts/v5-score.py 对着 cues.ts 合成并预混——
 * 旁白压音乐、总线限幅、输出音轨偏移的补偿都在那里做，这里每条都按原样播放。
 * 每个声音钉在哪个画面动作上，见 sound-cues.json。
 * 配乐单独受 `bgm` inputProp 控制：无 BGM 版保留旁白和 SFX，出自同一条时间线。
 */
import React from 'react'
import { Audio, staticFile } from 'remotion'

/** 三条 stem（public/ 下的路径），每条都和成片一样长。 */
export const STEMS = { vo: 'v5/audio/vo.wav', sfx: 'v5/audio/sfx.wav', bgm: 'v5/audio/bgm.wav' } as const

export const Soundtrack: React.FC<{ bgm: boolean }> = ({ bgm }) => (
  <>
    <Audio src={staticFile(STEMS.vo)} />
    <Audio src={staticFile(STEMS.sfx)} />
    {bgm && <Audio src={staticFile(STEMS.bgm)} />}
  </>
)
