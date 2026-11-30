/**
 * Narration with Xiaomi MiMo mimo-v2.5-tts (https://mimo.mi.com/models/zh-CN/mimo-v2.5-tts).
 * The key is read from promo-video/.env.local (MIMO_API_KEY, git-ignored) and only goes into the request header.
 *
 *   node tools/tts_mimo.mjs                 # every line in lines.json → vo/<id>.wav + vo/dur.json
 *   node tools/tts_mimo.mjs --only v03,v07  # redo some lines
 *   node tools/tts_mimo.mjs --voice 茉莉 --out vo
 *   node tools/tts_mimo.mjs --only v05 --takes 4   # several readings of a line → vo/takes/v05-1.wav …, to choose from (tools/pick_take.py)
 *
 * Each line is trimmed of leading/trailing silence, normalised to -16 LUFS and written as 48 kHz mono.
 * A line may name a delivery ("style": book | turn | close); the default is the film's narrator.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENV = path.resolve(HERE, '../.env.local')
const key = readFileSync(ENV, 'utf8').match(/^MIMO_API_KEY=(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '')
if (!key) throw new Error(`missing MIMO_API_KEY in ${ENV}`)

const args = process.argv.slice(2)
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d)
const VOICE = opt('--voice', '茉莉')
const STYLES = {
  narrator: '给朋友介绍一个自己很喜欢、觉得很酷的东西：声音明亮、有精神、干脆利落，带一点笑意和自信。不要播音腔，不要念稿感。语速稍快，句子里的逗号只做很短的停顿。',
  book: '像老师在课堂上念课本里的一道例题：平、稳、不带情绪，吐字清楚，语速正常偏快，中间的逗号只停一下。',
  turn: '话锋一转，带着一点笑意和干脆的劲儿，像在说“别费劲了，看我的”。前半句轻快，后半句肯定有力，语速偏快，一口气说完。',
  close: '收尾的一句：真诚、笃定、温暖，稍微放慢，每个停顿都从容，最后三个字落得稳。',
}
const OUT = path.resolve(opt('--out', path.join(HERE, 'vo')))
mkdirSync(OUT, { recursive: true })
const lines = JSON.parse(readFileSync(path.resolve(opt('--lines', path.join(HERE, 'lines.json'))), 'utf8'))
const only = args.includes('--only') ? opt('--only').split(',') : null

async function speak(text, style, file) {
  const res = await fetch('https://api.xiaomimimo.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'mimo-v2.5-tts',
      messages: [{ role: 'user', content: STYLES[style] ?? STYLES.narrator }, { role: 'assistant', content: text }],
      audio: { format: 'wav', voice: VOICE },
      stream: false,
    }),
    signal: AbortSignal.timeout(180_000),
  })
  const body = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status} ${body.slice(0, 200)}`)
  const data = JSON.parse(body).choices?.[0]?.message?.audio?.data
  if (!data) throw new Error(`no audio in response ${body.slice(0, 160)}`)
  const raw = file.replace(/\.wav$/, '.raw.wav')
  writeFileSync(raw, Buffer.from(data, 'base64'))
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-af',
    'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.12,areverse,loudnorm=I=-16:TP=-1.5:LRA=11',
    '-ar', '48000', '-ac', '1', file])
  execFileSync('rm', ['-f', raw])
  return Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim())
}

const retry = async (fn) => {
  for (let i = 0; ; i++) {
    try { return await fn() } catch (e) {
      if (i >= 5 || !/HTTP (429|5\d\d)|fetch failed|timeout|aborted/i.test(e.message)) throw e
      console.log(`  retry ${i + 1}: ${e.message.slice(0, 80)}`)
      await new Promise((r) => setTimeout(r, 6000 * (i + 1)))
    }
  }
}

const durFile = path.join(OUT, 'dur.json')
const dur = existsSync(durFile) ? JSON.parse(readFileSync(durFile, 'utf8')) : {}
const takes = Number(opt('--takes', 0))
if (takes > 0) {
  mkdirSync(path.join(OUT, 'takes'), { recursive: true })
  for (const L of lines) {
    if (only && !only.includes(L.id)) continue
    for (let k = 1; k <= takes; k++) {
      const file = path.join(OUT, 'takes', `${L.id}-${k}.wav`)
      const d = await retry(() => speak(L.text, L.style, file))
      console.log(`${L.id}-${k} ${d.toFixed(2)}s  ${L.text}`)
    }
  }
  process.exit(0)
}
for (const L of lines) {
  if (only && !only.includes(L.id)) continue
  const file = path.join(OUT, `${L.id}.wav`)
  dur[L.id] = +(await retry(() => speak(L.text, L.style, file))).toFixed(3)
  console.log(`${L.id} ${dur[L.id].toFixed(2)}s  ${L.text}`)
  writeFileSync(durFile + '.tmp', JSON.stringify(dur, null, 1))
  renameSync(durFile + '.tmp', durFile)
}
