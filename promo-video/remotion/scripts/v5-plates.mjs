/**
 * v5《一束光》水彩画板：gpt-image-2.6-sunburst @ image.haqiuhaqiu.xyz（用户指定的生图模型）。
 * 密钥只从不入库的 promo-video/.env.local 读取（IMAGEGEN_API_KEY），只放进请求头，不打印。
 *
 *   node scripts/v5-plates.mjs <job ...> [--take N] [--size 3840x2160]
 *
 * 输出 public/v5/plates/<job>-<n>.png 与 manifest.json（提示词、模型、尺寸、耗时；图片本身不入库）。
 * 带 ref 的任务走 /v1/images/edits（以产品启动页封面为参考，保持品牌 IP 的角色与画风）。
 *
 * 画风（2026-11-12 用户要求「风格不要那么暗色」后改定）：高明度、白天、纸白透出来的水彩绘本，
 * 和产品启动页封面同一个调子；阴影只用浅蓝灰/淡紫，不出现大面积深色。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../../..')
const env = Object.fromEntries(
  readFileSync(path.join(root, 'promo-video/.env.local'), 'utf8')
    .split('\n').map((l) => l.match(/^([A-Z_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]),
)
const BASE = env.IMAGEGEN_BASE_URL ?? 'https://image.haqiuhaqiu.xyz'
const MODEL = env.IMAGEGEN_MODEL ?? 'gpt-image-2.6-sunburst'
if (!env.IMAGEGEN_API_KEY) throw new Error('missing IMAGEGEN_API_KEY in promo-video/.env.local')

const SPLASH = path.join(root, 'overlays/harness/files/apps/web/design-assets/splash/splash-campus-wide-master.png')
const OUT = path.join(here, '../public/v5/plates')

// 画风锁：从产品启动页封面的水彩画风里来——明亮、通透、白天
const STYLE = [
  'Hand-painted watercolour picture-book illustration in a bright, airy, high-key palette: fine graphite and ink linework, soft transparent washes, visible cold-press paper grain, the white of the paper shining through everywhere.',
  'Colours are light, fresh and gentle — warm cream, pale ochre, sage and leaf green, soft sky blue, a little peach and terracotta. Shadows are only pale blue-grey or light lavender washes: nothing is dark, no black areas, no night, no heavy contrast, no gloomy mood.',
  'Soft natural daylight fills the whole scene. Gentle storybook figures with simple soft faces (not photorealistic, not a 3D render, not chibi).',
  'The painting fills the whole 16:9 frame edge to edge, no vignette, no white border. Calm, warm, hopeful mood.',
  'No text, no letters, no numbers, no captions, no signature, no watermark, no frame.',
].join(' ')

const IP_LOCK = [
  'Keep EXACTLY the same characters from the reference image, same faces, hairstyles, outfits and art style:',
  'the boy has black short slightly tousled hair and a cream knit short-sleeve tee with a buttoned placket;',
  'the girl has long dark wavy hair with bangs, clear round glasses, a navy striped top and a dark knit cardigan;',
  'the cat is a silver tabby with a cream patch on its back, white muzzle and chest, amber round eyes, pink nose, dark tail tip and a pale blue collar.',
  'Same bright watercolour cartoon rendering as the reference (large expressive eyes, soft rounded faces, clean fine linework, luminous white-paper highlights). Not photographic, not 3D, not chibi.',
].join(' ')

const JOBS = {
  galileo: {
    prompt: `A bright spring morning around the year 1604, a scholar's airy workshop in Padua, Italy, with whitewashed plaster walls and a pale terracotta tiled floor. A very long, perfectly straight wooden inclined plane — a narrow pale wooden beam with a smooth shallow groove running along its top — crosses the whole picture as a long gentle ramp seen exactly from the side: its high end is at the left, resting on a tall wooden trestle at about one third of the picture height from the top, and it slopes down at roughly twelve degrees to its low end near the right edge, resting on a low wooden block. The groove is completely EMPTY: there is no ball anywhere on the ramp. At the high left end stands Galileo in profile facing right: a bearded man of about forty in a warm russet-brown Renaissance robe with a white collar and a soft cap, leaning forward, his open right hand hovering just above the top of the groove as if he has just let something go, watching intently down the ramp. In the wall behind the ramp, toward the right, a large open arched window shows a pale blue sky, soft clouds and the faint domes and towers of Padua in light washes; warm morning sunlight streams in through it as one soft diagonal beam that falls across the wall, the ramp and the floor. On a small table behind the upper part of the ramp: a small brass water clock (a little bucket dripping into a cup), a quill and loose papers with faint geometric sketches. The bottom fifth of the picture is quiet, pale, sunlit floor with nothing on it. ${STYLE}`,
  },
  newton: {
    prompt: `A sunny day in the year 1666, an upstairs room in an English country farmhouse with whitewashed plaster walls and pale oak beams. At the far left the wooden window shutters are closed, and in the shutter there is one small round hole. Through the hole a single thin, perfectly straight beam of brilliant white-gold sunlight enters and crosses the room from left to right, slightly descending, with tiny dust motes glowing inside it. In the middle of the picture the beam passes through a small triangular glass prism standing on a plain pale wooden table, bends, and spreads into a widening fan of vivid rainbow colours — red, orange, yellow, green, blue, violet — which lands as a tall glowing spectrum band on the white plaster wall at the right. Young Isaac Newton, about twenty-three, shoulder-length light brown hair, a loose white shirt and a soft grey-blue waistcoat, stands behind the table in three-quarter view with one hand near the prism, quietly amazed. The room is only gently shaded, not dark: the walls behind the beam are painted in a light lavender-blue wash, just deep enough for the white sunbeam and the rainbow to read clearly, and soft daylight glows around the edges of the shutters. A chair, a shelf with a few books and a small globe in pale washes. The bottom fifth of the picture is quiet pale wooden floor with nothing on it. ${STYLE}`,
  },
  faraday: {
    prompt: `A bright morning in the year 1831, the laboratory of the Royal Institution in London: a tall sash window at the back lets in soft daylight, the walls are pale, and shelves of glass bottles and jars are painted in light blue-green washes. A sturdy pale wooden workbench runs across the whole picture. At the left on the bench lies a hollow cylindrical coil of copper wire wound on a paper tube, about as long as a hand, on its side; Michael Faraday — a man of about forty with wavy dark-brown hair parted at the side, a soft slate-blue tailcoat, a high white collar and a cream cravat — stands behind the bench at the left and pushes a straight bar magnet into the open end of the coil with his right hand, concentrating, with a hint of a smile. Two thin copper wires run from the coil along the bench to the right, to a galvanometer that stands alone at the right third of the picture: a round brass instrument on a small wooden base whose flat circular white dial stands upright and faces the viewer, clearly visible and fairly large, with a few small plain tick marks along its upper arc and one single thin dark needle pointing straight up at the centre mark. The bottom fifth of the picture is the quiet pale front of the workbench with nothing on it. ${STYLE}`,
  },
  classroom: {
    prompt: `A clear, bright morning. An ordinary small village-school classroom in the mountains of southwest China, with NO laboratory equipment at all: rows of simple worn pale wooden desks and chairs, walls painted pale mint green below and white above, and on the front wall at the right a soft green chalkboard with a plain white chalk line drawing of a triangle-shaped ramp with a small round ball at its top (a simple diagram, no writing). On the nearest desk in the foreground lies an open textbook showing a small printed diagram. Large windows along the left wall show layered green karst mountains under a pale blue sky, and soft sunlight falls in across the desks and the floor. The room is empty of people, quiet and still, waiting. The bottom fifth of the picture is quiet pale desk surface with nothing on it. ${STYLE}`,
  },
  screen: {
    ref: SPLASH,
    prompt: `A bright morning in a plain village-school classroom in the mountains of southwest China, with simple pale wooden desks and NO laboratory equipment; pale mint-green and white walls, soft sunlight from the windows. On a wooden desk in the left half of the picture stands an open laptop with a thin graphite-grey bezel, seen from the front-right, so that its screen is a clear, large, slightly angled rectangle facing the viewer: the screen is completely BLANK, an evenly glowing pure white surface with absolutely nothing drawn on it (no interface, no pictures, no text, no icons). The boy and the girl sit close together at the desk in the right half of the picture, seen in three-quarter view, leaning toward the laptop with delighted, curious faces softly lit by the screen; the cat sits on the desk next to the laptop, looking at the screen with wide eyes. Behind them: empty desks, a soft green chalkboard with a simple white chalk drawing of a triangular ramp, and a window showing green karst mountains and a pale blue sky. The bottom fifth of the picture is quiet pale desk surface with nothing on it. ${IP_LOCK} ${STYLE}`,
  },
  valley: {
    prompt: `Early morning, just after sunrise, in a mountain valley in rural southwest China, seen from a hillside: layered karst peaks in pale blue and soft green washes receding into white morning mist, terraced fields in fresh greens with patches of soft yellow rapeseed flowers, a small village with grey tiled roofs, and in the middle distance a simple two-storey white village school building with a small red flag on a flagpole in its yard. The sun has just risen above the peaks at the upper left; one broad, soft beam of golden sunlight comes down across the valley and lands exactly on the school, which glows warmly, while the rest of the valley rests in gentle pale-blue morning shade (light and misty, not dark). The sky is high and luminous: pale peach near the sun fading to very light blue, with a few soft clouds. The bottom sixth of the picture is pale dewy grass on the hillside with nothing on it. ${STYLE}`,
  },
  // 「光还没进来」与「磁铁还没推进去」：以已定稿的画板为参考做局部改画，只在遮罩区域内取用（见 v5-prep.py）
  'newton-off': {
    ref: path.join(OUT, 'newton-1.png'),
    prompt: `Edit this watercolour painting and change only the light. Keep the composition, the room, the young man, his pose and face, the table, the glass prism, the chair, the books, the shelf, the globe, the beams and the floor exactly as they are: same positions, same sizes, same colours, same brushwork, same paper grain. REMOVE the white-gold sunbeam completely. REMOVE the glowing hole: the wooden shutter at the left is intact, closed, plain weathered planks with no hole and no glow. REMOVE every rainbow colour: the prism is plain clear colourless glass with no light passing through it, and the back wall and the whole right wall are plain light lavender-blue plaster painted in a soft mottled wash, with nothing projected on them. No beam, no rays, no spectrum, no coloured light anywhere. No text, no signature, no watermark.`,
  },
  'faraday-pre': {
    ref: path.join(OUT, 'faraday-1.png'),
    prompt: `Edit this watercolour painting and change only the man's right forearm, right hand and the bar magnet. The red-and-blue bar magnet is now held in his right hand clearly OUTSIDE the copper coil, about one hand's width to the left of the coil's open end, pointing at the opening but not yet inserted; the open end of the coil is empty, showing its pale paper tube inside. His right arm is drawn back accordingly. Keep everything else exactly as it is: the same face and expression, hair, coat and cravat, his left hand resting on the bench, the same copper coil, the two wires, the galvanometer with its needle pointing straight up, the window, the shelves of bottles and the bench — same positions, same sizes, same colours, same brushwork, same paper grain. No text, no signature, no watermark.`,
  },
  // 「光还没进来」与「磁铁还没推进去」：以已定稿的画板为参考做局部改画，只在遮罩区域内取用（见 v5-prep.py）
  'newton-off': {
    ref: path.join(OUT, 'newton-1.png'),
    prompt: `Edit this watercolour painting and change only the light. Keep the composition, the room, the young man, his pose and face, the table, the glass prism, the chair, the books, the shelf, the globe, the beams and the floor exactly as they are: same positions, same sizes, same colours, same brushwork, same paper grain. REMOVE the white-gold sunbeam completely. REMOVE the glowing hole: the wooden shutter at the left is intact, closed, plain weathered planks with no hole and no glow. REMOVE every rainbow colour: the prism is plain clear colourless glass with no light passing through it, and the back wall and the whole right wall are plain light lavender-blue plaster painted in a soft mottled wash, with nothing projected on them. No beam, no rays, no spectrum, no coloured light anywhere. No text, no signature, no watermark.`,
  },
  'faraday-pre': {
    ref: path.join(OUT, 'faraday-1.png'),
    prompt: `Edit this watercolour painting and change only the man's right forearm, right hand and the bar magnet. The red-and-blue bar magnet is now held in his right hand clearly OUTSIDE the copper coil, about one hand's width to the left of the coil's open end, pointing at the opening but not yet inserted; the open end of the coil is empty, showing its pale paper tube inside. His right arm is drawn back accordingly. Keep everything else exactly as it is: the same face and expression, hair, coat and cravat, his left hand resting on the bench, the same copper coil, the two wires, the galvanometer with its needle pointing straight up, the window, the shelves of bottles and the bench — same positions, same sizes, same colours, same brushwork, same paper grain. No text, no signature, no watermark.`,
  },
  ball: {
    size: '1024x1024',
    prompt: `A single small polished bronze sphere, perfectly round, painted in watercolour with fine ink linework: warm golden-brown metal with a soft highlight on its upper left and a darker lower right edge. Centred, filling about half of the picture, isolated on a plain pure white background, no shadow, no floor, no other objects. No text, no signature, no border.`,
  },
}

const args = process.argv.slice(2)
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d)
const take = Number(opt('--take', 1)) || 1
const SIZE = opt('--size', '3840x2160')
const names = args.filter((a, i) => !a.startsWith('--') && !['--take', '--size'].includes(args[i - 1]))
if (!names.length) { console.log(`jobs: ${Object.keys(JOBS).join(', ')}`); process.exit(0) }

mkdirSync(OUT, { recursive: true })
const manifestPath = path.join(OUT, 'manifest.json')
const readManifest = () => (existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : [])

async function request(job, size) {
  if (job.ref) {
    const form = new FormData()
    form.set('model', MODEL); form.set('prompt', job.prompt); form.set('size', size)
    form.set('image', new Blob([readFileSync(job.ref)], { type: 'image/png' }), 'reference.png')
    return fetch(`${BASE}/v1/images/edits`, { method: 'POST', headers: { Authorization: `Bearer ${env.IMAGEGEN_API_KEY}` }, body: form, signal: AbortSignal.timeout(900_000) })
  }
  return fetch(`${BASE}/v1/images/generations`, {
    method: 'POST', headers: { Authorization: `Bearer ${env.IMAGEGEN_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, prompt: job.prompt, n: 1, size }), signal: AbortSignal.timeout(900_000),
  })
}

async function generate(name, n) {
  const job = JOBS[name]
  if (!job) throw new Error(`unknown job ${name}`)
  const size = job.size ?? SIZE
  const started = Date.now()
  let res, text
  for (let attempt = 0; ; attempt++) {
    try {
      res = await request(job, size); text = await res.text()
      if (res.ok) break
      if (attempt >= 3 || !(res.status === 429 || res.status >= 500)) throw new Error(`${name}: HTTP ${res.status} ${text.slice(0, 300)}`)
    } catch (e) {
      if (attempt >= 3 || /HTTP 4\d\d/.test(e.message)) throw e
      console.log(`  ${name}: retry ${attempt + 1} (${e.message.slice(0, 100)})`)
    }
    await new Promise((r) => setTimeout(r, 15_000 * (attempt + 1)))
  }
  const item = JSON.parse(text).data?.[0]
  const buf = item?.b64_json ? Buffer.from(item.b64_json, 'base64') : Buffer.from(await (await fetch(item.url)).arrayBuffer())
  const file = `${name}-${n}.png`
  writeFileSync(path.join(OUT, file), buf)
  const manifest = readManifest()
  manifest.push({
    file, model: MODEL, endpoint: `${BASE}${job.ref ? '/v1/images/edits' : '/v1/images/generations'}`,
    ...(job.ref ? { reference: path.relative(root, job.ref) } : {}),
    size, prompt: job.prompt, bytes: buf.length, elapsedMs: Date.now() - started, createdAt: new Date().toISOString(),
  })
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  console.log(`${file} ok (${Math.round((Date.now() - started) / 1000)}s, ${(buf.length / 1e6).toFixed(1)} MB)`)
}

const tasks = []
for (const name of names) {
  const already = readManifest().filter((m) => m.file.startsWith(`${name}-`)).length
  for (let i = 1; i <= take; i++) tasks.push(generate(name, already + i).catch((e) => console.error(e.message)))
}
await Promise.all(tasks)
