import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const script = JSON.parse(await readFile(path.join(root, 'voiceover-audition.json'), 'utf8'))
const localConfig = await readFile(path.resolve(root, '../.env.local'), 'utf8')
const key = localConfig.match(/^MIMO_API_KEY=(.+)$/m)?.[1]?.trim()
if (!key) throw new Error('Missing local MiMo credential')
const output = path.resolve(root, process.argv[2] ?? 'out/audition-v1')
await mkdir(path.dirname(output), { recursive: true })
await mkdir(output)
const results = []
const saveManifest = () => writeFile(path.join(output, 'manifest.json'), JSON.stringify({
  model: script.model,
  endpoint: 'https://api.xiaomimimo.com/v1/chat/completions',
  text: script.text,
  tts: script.tts,
  style: script.style,
  candidates: results,
}, null, 2) + '\n')
await writeFile(path.join(output, 'script.json'), JSON.stringify(script, null, 2) + '\n')

for (const candidate of script.candidates) {
  console.log(`Generating ${candidate.id} (${candidate.voice})`)
  const response = await fetch('https://api.xiaomimimo.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: script.model,
      messages: [{ role: 'user', content: script.style }, { role: 'assistant', content: script.tts }],
      audio: { format: 'wav', voice: candidate.voice },
      stream: false,
    }),
    signal: AbortSignal.timeout(180_000),
  }).catch(() => { throw new Error('MiMo network request failed; no response or credential logged. Check connection before issuing a new paid request.') })
  if (!response.ok) {
    await response.arrayBuffer()
    throw new Error(`MiMo returned HTTP ${response.status}; response body omitted.`)
  }
  const data = await response.json()
  const encoded = data.choices?.[0]?.message?.audio?.data
  if (typeof encoded !== 'string' || encoded.length < 100) throw new Error('MiMo did not return audio; response body omitted.')
  const raw = path.join(output, `${candidate.id}.raw.wav`)
  const wav = path.join(output, `${candidate.id}.wav`)
  const mp3 = path.join(output, `${candidate.id}.mp3`)
  await writeFile(raw, Buffer.from(encoded, 'base64'))
  execFileSync('ffmpeg', ['-v', 'error', '-n', '-i', raw, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '48000', '-ac', '1', wav])
  execFileSync('ffmpeg', ['-v', 'error', '-n', '-i', wav, '-codec:a', 'libmp3lame', '-b:a', '192k', mp3])
  execFileSync('ffmpeg', ['-v', 'error', '-i', wav, '-f', 'null', '-'])
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,sample_rate,channels', '-of', 'json', wav], { encoding: 'utf8' }))
  const duration = Number(probe.format.duration)
  const entry = { ...candidate, duration: Math.round(duration * 1000) / 1000, wav: path.basename(wav), mp3: path.basename(mp3), raw: path.basename(raw), audio: probe.streams, usage: data.usage ?? null }
  results.push(entry)
  await saveManifest()
  console.log(`${candidate.id}: ${entry.duration}s, 48kHz mono WAV + MP3`)
}
