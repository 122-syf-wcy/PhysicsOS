/**
 * v5《一束光》视觉 tokens。
 * 品牌色取自官网与应用（physics.dongsiwei.com）：纸白 #f8faf6 · 墨绿 #24392e · 森林绿 #42734d / #518055 · 嫩绿 #d8efab。
 * 整片是「明亮的水彩绘本」：纸白做底，画面高明度，文字用墨绿，光只用一处暖金。
 */
export const T = {
  paper: '#f8faf6',
  ink: '#24392e',
  ink2: '#4c5f53',
  muted: '#788579',
  green: '#42734d',
  hero: '#518055',
  lime: '#d8efab',
  gold: '#f2c14e',
  sun: '#fff4d6',
  white: '#ffffff',
  line: 'rgba(36,57,46,0.16)',
} as const

/** 产品与品牌的字体：官网声明 'DM Sans','PingFang SC'，但没有随站分发 DM Sans，线上截图里实际落在苹方；这里与截图保持一致。 */
export const SANS = '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Helvetica Neue", Arial, sans-serif'
/** 旁白与年份用宋体：绘本里「讲故事的声音」。 */
export const SERIF = '"Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", serif'
export const NUM = { fontVariantNumeric: 'tabular-nums' as const }

export const W = 1920
export const H = 1080
/** 字幕带：画面从 top 开始向纸白过渡，solid 以下是纯纸白。 */
export const BAND = { top: 846, solid: 930 } as const

/** 动效性格：慢、稳、不回弹（讲故事的节奏）。 */
export const MOTION = {
  glide: [0.33, 0, 0.15, 1] as const,
  inOut: [0.45, 0, 0.2, 1] as const,
  soft: [0.25, 0.1, 0.25, 1] as const,
}
