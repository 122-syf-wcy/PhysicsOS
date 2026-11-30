import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const bytes = name => readFileSync(new URL(name,import.meta.url))
const {sha256} = JSON.parse(bytes('freeze.json'))
for (const [name,hash] of Object.entries(sha256)) assert.equal(createHash('sha256').update(bytes(name)).digest('hex'),hash,`frozen input changed: ${name}`)
const {tasks} = JSON.parse(bytes('inputs.json')), {cases} = JSON.parse(bytes('judge.json'))
assert.equal(tasks.length,24); assert.deepEqual(tasks.map(t=>t.id).sort(),Object.keys(cases).sort())
console.log('24 tasks, rubric, protocol and stimuli verified; no model calls')
