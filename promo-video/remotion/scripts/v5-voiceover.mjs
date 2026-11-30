/**
 * v5《一束光》旁白：小米 MiMo mimo-v2.5-tts（用户指定）。
 * 密钥只从不入库的 promo-video/.env.local 读取（MIMO_API_KEY），只放进请求头，不打印。
 *
 *   node scripts/v5-voiceover.mjs                      # src/v5/voiceover.json 里的每一句 → public/v5/vo/<id>.wav
 *   node scripts/v5-voiceover.mjs --only v03,v07       # 只重做某几句
 *   node scripts/v5-voiceover.mjs --takes 3            # 每句录 3 条：<id>.t1.wav … 供 ASR 校对后挑选
 *   node scripts/v5-voiceover.mjs --voice 茉莉 --out public/v5/vo-audition/茉莉 --only v01,v12   # 试音
 *
 * 每条：去掉首尾静音、归一到 -16 LUFS、48 kHz 单声道；时长写进 <out>/durations.json。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const proj = path.resolve(here, '..')
const key = readFileSync(path.resolve(proj, '../.env.local'), 'utf8').match(/^MIMO_API_KEY=(.+)$/m)?.[1]?.trim()
if (!key) throw new Error('missing MIMO_API_KEY in promo-video/.env.local')

const args = process.argv.slice(2)
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d)
const script = JSON.parse(readFileSync(path.resolve(proj, opt('--script', 'src/v5/voiceover.json')), 'utf8'))
const VOICE = opt('--voice', script.voice)
const STYLE = opt('--style', script.style)
const OUT = path.resolve(proj, opt('--out', 'public/v5/vo'))
const TAKES = Number(opt('--takes', 1)) || 1
const only = args.includes('--only') ? opt('--only').split(',') : null
mkdirSync(OUT, { recursive: true })

async function speak(text, style, file) {
  const res = await fetch('https://api.xiaomimimo.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'mimo-v2.5-tts',
      messages: [{ role: 'user', content: style }, { role: 'assistant', content: text }],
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

const durFile = path.join(OUT, 'durations.json')
const dur = existsSync(durFile) ? JSON.parse(readFileSync(durFile, 'utf8')) : {}
const jobs = []
for (const L of script.lines) {
  if (only && !only.includes(L.id)) continue
  for (let t = 1; t <= TAKES; t++) jobs.push({ L, name: TAKES > 1 ? `${L.id}.t${t}` : L.id })
}
// 接口限流 100 RPM；并发 3 条足够快
let next = 0
await Promise.all(Array.from({ length: 3 }, async () => {
  while (next < jobs.length) {
    const { L, name } = jobs[next++]
    const style = L.style ? `${STYLE}\n这一句：${L.style}` : STYLE
    const d = await retry(() => speak(L.tts ?? L.text, style, path.join(OUT, `${name}.wav`)))
    dur[name] = +d.toFixed(3)
    console.log(`${name} ${d.toFixed(2)}s  ${L.tts ?? L.text}`)
    writeFileSync(durFile + '.tmp', JSON.stringify(dur, null, 1)); renameSync(durFile + '.tmp', durFile)
  }
}))
console.log(`voice=${VOICE} total=${Object.entries(dur).filter(([k]) => !/\.t\d+$/.test(k)).reduce((a, [, v]) => a + v, 0).toFixed(1)}s`)
