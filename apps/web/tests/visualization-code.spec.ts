import { describe, expect, it } from 'vitest'
import { createPythonLearningApi, readVisualizationJob } from '../src/api/python-learning.ts'
import { createVisualCodeLesson } from '../src/visualizations/visual-code-lesson.ts'
import { isolatedPlaybackUrl } from '../src/visualizations/visual-code-playback.ts'

const app = 'https://physics.dongsiwei.com'
const runtimeHost = `${'ab'.repeat(16)}.studio.invalid`
const path = `/v1/${'ab'.repeat(32)}/`
const runtime = `https://${runtimeHost}${path}`

describe('isolated Three.js playback URL', () => {
  it('allows only a parsed independent HTTPS runtime (or two different loopback origins)', () => {
    expect(isolatedPlaybackUrl(runtime, app)?.origin).toBe(`https://${runtimeHost}`)
    expect(isolatedPlaybackUrl(`http://127.0.0.1:9321${path}`, 'http://localhost:9322')?.port).toBe('9321')
    expect(isolatedPlaybackUrl(`http://[::1]:9321${path}`, 'http://[::1]:9322')?.port).toBe('9321')
  })

  it.each([
    `${app}${path}`,
    `https://${'ab'.repeat(16)}.isolated.dongsiwei.com${path}`,
    `https://${'ab'.repeat(16)}.isolated.dongsiwei.com.${path}`,
    `https://${runtimeHost}:8080${path}`,
    `https://user@${runtimeHost}${path}`,
    `https://physics.dongsiwei.com@${runtimeHost}${path}`,
    `https://${runtimeHost}${path}#fragment`,
    `https://${runtimeHost}${path}?permission=top`,
    `https://${runtimeHost}/other/${'ab'.repeat(32)}/`,
    `https://studio.invalid${path}`,
    `http://${runtimeHost}${path}`,
    `http://127.0.0.1:9321${path}`,
    `https://localhost.studio.invalid${path}`,
    '//studio.invalid/v1/anything/',
    'javascript:void(0)',
    'data:text/html,empty',
  ])('rejects a non-contract URL: %s', candidate => {
    expect(isolatedPlaybackUrl(candidate, app)).toBeUndefined()
  })

  it('does not match a loopback substring or unique port by itself', () => {
    expect(isolatedPlaybackUrl(`http://localhost.studio.invalid${path}`, 'http://localhost:9322')).toBeUndefined()
    expect(isolatedPlaybackUrl(`http://localhost:9322${path}`, 'http://localhost:9322')).toBeUndefined()
  })
})

const work = { versionId: 'vwork_current', jobId: 'job1', title: '斜面演示', lesson: {}, code: { workId: 'work1', parentVersionId: 'vwork_parent', canReadSource: true } }
const job = { id: 'job1', sessionId: 's1', parentRunId: null, revision: 1, status: 'failed', stage: 'failed', title: '斜面演示', message: '', renderer: 'threejs', canResume: true }

it('keeps playback, source, capability and resume on the credentialed app API with no cached responses', async () => {
  const version = 'vwork_current', works = `/physicsos/v1/visualizations/works/${version}`
  const code = '/physicsos/v1/visualizations/code/capability', resume = '/physicsos/v1/visualizations/jobs/job1/resume'
  const source = { workId: 'work1', sourceSha256: 'a'.repeat(64), files: { 'src/scene.ts': 'export function render() {}' }, parentVersionId: 'vwork_parent' }
  const responses = new Map<string, unknown>([
    [works, { work }], [`${works}/playback`, { launchUrl: runtime, expiresAt: '2026-12-01T09:05:00Z' }],
    [`${works}/source`, source], [code, { enabled: true }], [resume, { job }],
  ] as const)
  const calls: [string, string][] = []
  const api = createPythonLearningApi(async (input, init) => {
    const url = String(input)
    expect(init).toMatchObject({ credentials: 'same-origin', cache: 'no-store', redirect: 'error' })
    expect(init?.body).toBeUndefined()
    calls.push([url, init?.method ?? 'GET'])
    return Response.json(responses.get(url))
  })
  expect((await api.visualizationWork(version)).code).toEqual(work.code)
  expect(await api.visualizationPlayback(version)).toEqual(responses.get(`${works}/playback`))
  expect(await api.visualizationSource(version)).toEqual(source)
  expect(await api.visualizationCodeCapability()).toEqual({ enabled: true })
  expect(await api.resumeVisualization('job1')).toMatchObject({ renderer: 'threejs', canResume: true })
  expect(calls).toEqual([[works, 'GET'], [`${works}/playback`, 'POST'], [`${works}/source`, 'GET'], [code, 'GET'], [resume, 'POST']])
  expect(readVisualizationJob(job, 's2')).toBeUndefined()
})

it('treats missing code metadata as legacy and rejects widened source access metadata', async () => {
  const { code, ...legacy } = work
  const api = (value: unknown) => createPythonLearningApi(async () => Response.json({ work: value }))
  expect((await api(legacy).visualizationWork(work.versionId)).code).toBeUndefined()
  await expect(api({ ...work, code: { ...code, files: {} } }).visualizationWork(work.versionId)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
})

it('uses trusted numerical readings for two variants at one cursor and keeps time when restoring original parameters', () => {
  const variant = (id: string, angle: number, force: number) => ({
    id, values: { angle }, bodyFacts: { block: { mass: 2 } },
    frames: [0, 1, 2].map(t => ({ t, bodies: { block: { position: [t, 1, 0], velocity: [t, 0, 0], netForce: [force, 0, 0], forces: {} } } })),
  })
  const lesson = createVisualCodeLesson({
    schemaVersion: 1, durationSeconds: 2, title: '斜面演示',
    objects: [{ id: 'block', role: 'body', kind: 'box', label: '滑块', position: [0, 1, 0], rotation: [0, 0, 0], size: [1, 1, 1], color: '#345678' }],
    parameters: [{ id: 'angle', label: '倾角', unit: 'deg', default: 30, values: [30, 40] }],
    steps: [{ title: '初始条件', text: '滑块在倾斜面上。', at: 0 }],
    frameBindings: [{ objectId: 'block', bodyId: 'block', quantity: 'position' }],
    engine: { variants: [variant('default', 30, 4), variant('steeper', 40, 6)] },
  })
  lesson.seek(1.254)
  expect(lesson.setParameter('angle', 40)).toMatchObject({ time: 1.254, sampleTime: 1, variantId: 'steeper' })
  expect(lesson.compare('default', 1.254).readouts[0]?.value).toBe(2)
  expect(lesson.snapshot().readouts[0]?.value).toBe(3)
  expect(lesson.reset()).toMatchObject({ time: 1.254, sampleTime: 1, variantId: 'default', parameters: { angle: 30 } })
  for (let i = 0; i < 24; i++) expect(Math.abs(lesson.orbit(Math.PI / 9).orbit[0])).toBeLessThanOrEqual(Math.PI)
})
