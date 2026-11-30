// Run from the repository root: node --import ./tools/physics-compute/tests/source-loader.mjs
// --test tools/validation-worker/tests/visual-lesson-offline.test.mjs. No network listeners or backend services.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { before, after, test } from 'node:test'
import { compute } from '../../physics-compute/src/compute.ts'
import { launchDeclarativeBrowser } from '../src/declarative-webgl.ts'
import { evaluateVisualLesson, planPaint } from '../src/visual-lesson-browser.ts'
import { parseVisualLesson, verifyVisualFrames } from '../src/visual-lesson-physics.ts'

const python =
  process.env.PHYSICSOS_VISUAL_TEST_PYTHON ??
  fileURLToPath(new URL('../../../services/api/.venv/bin/python', import.meta.url))
const helper = fileURLToPath(new URL('./visual_fixture.py', import.meta.url))
const noProxy = {
  ...process.env,
  PYTHONPATH: fileURLToPath(new URL('../../../services/api/src', import.meta.url)),
}
let browser
before(async () => {
  browser = await launchDeclarativeBrowser()
})
after(async () => {
  await browser?.close()
})

for (const name of ['incline', 'helix', 'composition'])
  test(
    `${name}: actual compute verdict, independent native frames, shared teacher WebGL, Python publication gate`,
    { timeout: 60_000 },
    async () => {
      const cmd = spawn(python, [helper, 'verify', name], {
        env: noProxy,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      const exit = once(cmd, 'exit')
      let err = '',
        report,
        computeCount = 0
      cmd.stderr.on('data', (b) => {
        err += String(b)
      })
      try {
        for await (const line of createInterface({ input: cmd.stdout, crlfDelay: Infinity })) {
          const { type, payload } = JSON.parse(line)
          if (type === 'compute') {
            // Exact function executed by the stateless private service. No simulated DTOs.
            const actual = compute('simulate', payload)
            cmd.stdin.write(JSON.stringify(actual) + '\n')
            computeCount++
          } else if (type === 'browser') {
            const verdict = await evaluateVisualLesson(browser, payload)
            cmd.stdin.write(JSON.stringify(verdict) + '\n')
            const drifted = structuredClone(payload)
            drifted.expected.framesSha256 = 'a'.repeat(64)
            assert.throws(() => parseVisualLesson(drifted))
            const oldBuild = structuredClone(payload)
            oldBuild.expected.rendererAssetsSha256 = '0'.repeat(64)
            await assert.rejects(evaluateVisualLesson(browser, oldBuild), { status: 503 })
            const frozen = parseVisualLesson(payload),
              body = Object.keys(frozen.lesson.engine.variants[0].frames[0].bodies)[0]
            const state = frozen.lesson.engine.variants[0].frames[2].bodies[body]
            state.position[0] += 0.314159
            assert.throws(() => verifyVisualFrames(frozen))
            const wrongForce = parseVisualLesson(payload)
            const forces = wrongForce.lesson.engine.variants[0].frames[1].bodies[body].forces
            forces[Object.keys(forces)[0]][1] += 0.5
            assert.throws(() => verifyVisualFrames(wrongForce))
            const missingTrail = parseVisualLesson(payload)
            missingTrail.lesson.frameBindings = missingTrail.lesson.frameBindings.filter(
              (b) => b.quantity !== 'trajectory',
            )
            assert.throws(() => verifyVisualFrames(missingTrail))
            const stale = parseVisualLesson(payload).lesson,
              base = stale.engine.variants[0]
            for (const variant of stale.engine.variants)
              variant.frames = structuredClone(base.frames)
            assert.throws(() => planPaint(stale))
          } else if (type === 'complete') report = payload
          else assert.fail('unexpected fixture protocol')
        }
        const [status] = await exit
        assert.equal(status, 0, err)
        assert.ok(report?.passed)
        assert.ok(computeCount >= 3)
        assert.equal(report.physics.length, computeCount)
        const e = report.evidence
        assert.equal(e.surface, 'webgl2')
        assert.ok(e.nativeBodyFrames > 100)
        console.log(
          JSON.stringify({
            fixture: name,
            computeCalls: computeCount,
            nativeBodyFrames: e.nativeBodyFrames,
            paintedPixels: e.motion.paintedPixels,
            motionPixels: e.motion.changedPixels,
            editPixels: e.parameters.map((p) => p.changedPixels),
            rendererAssetsSha256: e.rendererAssetsSha256,
          }),
        )
      } finally {
        cmd.stdin.end()
        cmd.kill()
      }
    },
  )
