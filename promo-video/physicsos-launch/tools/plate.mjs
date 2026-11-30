/**
 * Life-scene plates: still photographs made by the image model the user named (gpt-image-2.6-sunburst @ image.haqiuhaqiu.xyz).
 * They stand where the article's Seedance footage stands: a real place, a device whose screen is black, and nothing else —
 * the product's own interface is put into the black screen later, by code (js/plate.js).
 *
 *   node tools/plate.mjs <job ...> [--take N] [--size 3840x2160]     # plates/raw/<job>-<n>.png + plates/manifest.json
 *   node tools/plate.mjs                                              # list the jobs
 *
 * Prompts live in plates/prompts.json: { "<job>": { "prompt": "...", "size"?: "WxH", "ref"?: "plates/raw/x.png" } }.
 * A job with "ref" goes to /v1/images/edits with that picture as the reference.
 * The key is read from promo-video/.env.local (IMAGEGEN_API_KEY, git-ignored) and only goes into the request header.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const env = Object.fromEntries(readFileSync(path.resolve(HERE, '../.env.local'), 'utf8').split('\n')
  .map(l => l.match(/^([A-Z_]+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2].trim().replace(/^["']|["']$/g, '')]))
const BASE = env.IMAGEGEN_BASE_URL ?? 'https://image.haqiuhaqiu.xyz', MODEL = env.IMAGEGEN_MODEL ?? 'gpt-image-2.6-sunburst'
if (!env.IMAGEGEN_API_KEY) throw new Error('missing IMAGEGEN_API_KEY in promo-video/.env.local')

const JOBS = JSON.parse(readFileSync(path.join(HERE, 'plates/prompts.json'), 'utf8'))
const args = process.argv.slice(2)
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d)
const takes = Number(opt('--take', 1)) || 1, SIZE = opt('--size', '3840x2160')
const names = args.filter((a, i) => !a.startsWith('--') && !['--take', '--size'].includes(args[i - 1]))
if (!names.length) { for (const [k, j] of Object.entries(JOBS)) if (!k.startsWith('_')) console.log(`${k}${j.ref ? `  (edit of ${j.ref})` : ''}`); process.exit(0) }

const OUT = path.join(HERE, 'plates/raw'); mkdirSync(OUT, { recursive: true })
const manifestPath = path.join(HERE, 'plates/manifest.json')
const readManifest = () => (existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : [])
const text = job => [job.prompt, ...(job.use ?? []).map(k => JOBS[k])].join(' ')      // "use": shared paragraphs (keys starting with _)

function request(job, size) {
  const headers = { Authorization: `Bearer ${env.IMAGEGEN_API_KEY}` }, signal = AbortSignal.timeout(900_000)
  if (job.ref) {
    const form = new FormData()
    form.set('model', MODEL); form.set('prompt', text(job)); form.set('size', size)
    form.set('image', new Blob([readFileSync(path.join(HERE, job.ref))], { type: 'image/png' }), 'reference.png')
    return fetch(`${BASE}/v1/images/edits`, { method: 'POST', headers, body: form, signal })
  }
  return fetch(`${BASE}/v1/images/generations`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: MODEL, prompt: text(job), n: 1, size }), signal })
}

async function generate(name, n) {
  const job = JOBS[name]; if (!job || name.startsWith('_')) throw new Error(`unknown job ${name}`)
  const size = job.size ?? SIZE, started = Date.now()
  let res, body
  for (let attempt = 0; ; attempt++) {
    try {
      res = await request(job, size); body = await res.text()
      if (res.ok) break
      if (attempt >= 3 || !(res.status === 429 || res.status >= 500)) throw new Error(`${name}: HTTP ${res.status} ${body.slice(0, 300)}`)
    } catch (e) {
      if (attempt >= 3 || /HTTP 4\d\d/.test(e.message)) throw e
      console.log(`  ${name}: retry ${attempt + 1} (${e.message.slice(0, 100)})`)
    }
    await new Promise(r => setTimeout(r, 15_000 * (attempt + 1)))
  }
  const item = JSON.parse(body).data?.[0]
  const buf = item?.b64_json ? Buffer.from(item.b64_json, 'base64') : Buffer.from(await (await fetch(item.url)).arrayBuffer())
  const file = `${name}-${n}.png`
  writeFileSync(path.join(OUT, file), buf)
  const manifest = readManifest()
  manifest.push({ file, model: MODEL, endpoint: `${BASE}${job.ref ? '/v1/images/edits' : '/v1/images/generations'}`, ...(job.ref ? { reference: job.ref } : {}),
    size, prompt: text(job), bytes: buf.length, elapsedMs: Date.now() - started, createdAt: new Date().toISOString() })
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 1) + '\n')
  console.log(`${file} ok (${Math.round((Date.now() - started) / 1000)}s, ${(buf.length / 1e6).toFixed(1)} MB)`)
}

const tasks = []
for (const name of names) {
  const already = readManifest().filter(m => m.file.startsWith(`${name}-`)).length
  for (let i = 1; i <= takes; i++) tasks.push(generate(name, already + i).catch(e => console.error(e.message)))
}
await Promise.all(tasks)
