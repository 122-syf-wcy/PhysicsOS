/**
 * Narration with Xiaomi MiMo mimo-v2.5-tts (https://mimo.mi.com/models/zh-CN/mimo-v2.5-tts).
 * The key is read from promo-video/.env.local (MIMO_API_KEY, git-ignored) and only goes into the request header.
 *
 * The script (lines.json) is written in paragraphs, and each paragraph is read in ONE take, so that the sentences in it
 * keep one breath and one mood (the article: "按完整的自然段生成音频"). tools/vo_align.py then finds where each sentence
 * and each word sits in the take.
 *
 *   node tools/tts_mimo.mjs                              # every paragraph → vo/para/<id>.wav
 *   node tools/tts_mimo.mjs --only b,d                   # some paragraphs again
 *   node tools/tts_mimo.mjs --only b --takes 3           # several readings → vo/para/takes/b-1.wav …
 *   node tools/tts_mimo.mjs --only a --voice 白桦 --out vo/audition/白桦     # the same real lines in another voice
 *
 * Each take is trimmed of silence at both ends and brought to -18 LUFS with one fixed gain (no dynamics processing),
 * 48 kHz mono. "text" in lines.json is what is spoken; "show" (optional) is what the picture and the subtitles show.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENV = path.resolve(HERE, '../.env.local')
const key = readFileSync(ENV, 'utf8').match(/^MIMO_API_KEY=(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '')
if (!key) throw new Error(`missing MIMO_API_KEY in ${ENV}`)

const args = process.argv.slice(2)
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d)
const script = JSON.parse(readFileSync(path.resolve(opt('--lines', path.join(HERE, 'lines.json'))), 'utf8'))
const VOICE = opt('--voice', script.voice)
const FEMALE = ['冰糖', '茉莉'].includes(VOICE)
const OUT = path.resolve(opt('--out', path.join(HERE, 'vo/para')))
const only = args.includes('--only') ? opt('--only').split(',') : null
const takes = Number(opt('--takes', 0))
mkdirSync(takes ? path.join(OUT, 'takes') : OUT, { recursive: true })

async function speak(text, style, file) {
  const direction = FEMALE ? style.replaceAll('学长', '学姐') : style
  const res = await fetch('https://api.xiaomimimo.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'mimo-v2.5-tts', messages: [{ role: 'user', content: direction }, { role: 'assistant', content: text }], audio: { format: 'wav', voice: VOICE }, stream: false }),
    signal: AbortSignal.timeout(240_000),
  })
  const body = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status} ${body.slice(0, 200)}`)
  const data = JSON.parse(body).choices?.[0]?.message?.audio?.data
  if (!data) throw new Error(`no audio in response ${body.slice(0, 160)}`)
  const raw = file.replace(/\.wav$/, '.raw.wav'), cut = file.replace(/\.wav$/, '.cut.wav')
  writeFileSync(raw, Buffer.from(data, 'base64'))
  // silence off both ends, then one fixed gain that puts the highest peak at -3 dBTP (no dynamics processing here:
  // the takes are brought to one loudness in the mix, sound.py)
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-af', 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.12,areverse', '-ar', '48000', '-ac', '1', cut])
  const probe = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', cut, '-af', 'loudnorm=I=-18:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'], { encoding: 'utf8' }).stderr
  const m = JSON.parse(probe.slice(probe.lastIndexOf('{'), probe.lastIndexOf('}') + 1))
  const gain = -3 - Number(m.input_tp)
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', cut, '-af', `volume=${gain.toFixed(2)}dB`, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', file])
  execFileSync('rm', ['-f', raw, cut])
  return Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim())
}

const retry = async fn => {
  for (let i = 0; ; i++) {
    try { return await fn() } catch (e) {
      if (i >= 5 || !/HTTP (429|5\d\d)|fetch failed|timeout|aborted/i.test(e.message)) throw e
      console.log(`  retry ${i + 1}: ${e.message.slice(0, 80)}`)
      await new Promise(r => setTimeout(r, 6000 * (i + 1)))
    }
  }
}

for (const P of script.paragraphs) {
  if (only && !only.includes(P.id)) continue
  const text = P.lines.map(l => l.text).join(''), style = script.styles[P.style] ?? script.styles.friend
  for (let k = 1; k <= Math.max(1, takes); k++) {
    const file = takes ? path.join(OUT, 'takes', `${P.id}-${k}.wav`) : path.join(OUT, `${P.id}.wav`)
    const d = await retry(() => speak(text, style, file))
    console.log(`${path.basename(file, '.wav')} [${VOICE}] ${d.toFixed(2)}s  ${[...text].length} 字  ${([...text.replace(/[^\p{Script=Han}A-Za-z]/gu, '')].length / d).toFixed(2)} 字/秒  ${text}`)
  }
}
