// Look at what the real runtime reports for one experiment: node tools/probe.mjs <id> [t,t,...] [param=value ...] [choice:id=value ...]
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
const here = dirname(fileURLToPath(import.meta.url))
const m = await import(join(here, '../out/runtime.mjs'))
const [id, times = '', ...edits] = process.argv.slice(2)
const rt = m.createExperiment(id)
for (const e of edits) {
  if (e.startsWith('choice:')) { const [k, v] = e.slice(7).split('='); rt.setChoice(k, v) }
  else if (e.startsWith('obs:')) { const [k, v] = e.slice(4).split('='); rt.setObservable(k, v === '1') }
  else { const [k, v] = e.split('='); rt.editParameter(k, Number(v)) }
}
const s0 = rt.getSnapshot()
console.log('title', s0.title, '|', s0.subtitle, '| kind', rt.getPlaybackKind?.(), '| total', s0.clock.total, '| status', s0.status)
console.log('view keys', Object.keys(s0.view).join(','))
console.log('visible', JSON.stringify(s0.view.visible))
for (const sec of s0.inspector) {
  console.log('section', sec.title, '| params', (sec.parameters ?? []).map(p => `${p.id}=${p.value}${p.unit}[${p.min}..${p.max}]`).join(' '), '| choices', (sec.choices ?? []).map(c => `${c.id}=${c.value}(${c.options.map(o => o.value + ':' + o.label).join('|')})`).join(' '))
  console.log('   derived', (sec.derived ?? []).map(d => `${d.label} ${d.symbol}=${d.value}${d.unit}`).join(' ; '))
}
console.log('events', JSON.stringify(s0.events))
console.log('charts', s0.charts.map(c => `${c.id}:${c.title}(${c.points.length})`).join(' '))
console.log('verification', s0.verification.map(v => `${v.label}:${v.status}`).join(' | '))
console.log('tree', JSON.stringify(s0.tree.map(n => ({ l: n.label, c: (n.children ?? []).map(c => c.label + (c.secondary ? '=' + c.secondary : '') + (c.observable ? '[' + c.observable + ']' : '')) }))))
for (const t of times.split(',').filter(Boolean).map(Number)) {
  rt.seek(t); const s = rt.getSnapshot()
  console.log(`t=${t}`, JSON.stringify(s.view.overlay?.readout), 'bodies', JSON.stringify((s.view.bodies ?? []).map(b => ({ id: b.id, x: +b.at.x.toFixed(3), y: +b.at.y.toFixed(3) }))))
}
