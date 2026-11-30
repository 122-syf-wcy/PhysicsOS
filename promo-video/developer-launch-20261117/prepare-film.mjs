import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const publicDir = path.join(root, 'public')
await mkdir(publicDir, { recursive: true })
for (const name of ['developer-desk-plate.png', 'developer-desk-composite.png', 'answer-context.png', 'answer-explanation.png', 'answer-verification.png', 'answer-source.png']) {
  await copyFile(path.join(root, 'assets', name), path.join(publicDir, name))
}
await copyFile(path.resolve(root, '../../overlays/harness/files/apps/web/public/physicsos/brand/physicsos-mark-128.png'), path.join(publicDir, 'mark.png'))
await copyFile(path.join(root, 'out/audition-v1/A-soda.wav'), path.join(publicDir, 'voice.wav'))
// Reuse the licensed track already downloaded for the previous PhysicsOS film.
const source = path.resolve(root, '../remotion/public/audio/music/motivating-mornings.mp3')
const config = JSON.parse(await readFile(path.join(root, 'timeline.json'), 'utf8'))
execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(config.music.sourceStart), '-i', source, '-t', String(config.duration), '-af', `afade=t=in:d=0.16,afade=t=out:st=${config.duration - 1.1}:d=1.1,loudnorm=I=-23:TP=-4:LRA=9`, '-ar', '48000', '-ac', '2', path.join(publicDir, 'music.wav')])
await writeFile(path.join(publicDir, 'MUSIC.md'), '# Music\n\nMotivating Mornings — Ahjay Stelino.\nSource: https://assets.mixkit.co/music/33/33.mp3\nLicense: Mixkit Stock Music Free License, https://mixkit.co/license/#musicFree .\nExisting source downloaded 2026-10-31. This sample uses the opening nine measured bars at reduced volume.\n')
console.log('Prepared frame assets, chosen MiMo voice and licensed background music.')
