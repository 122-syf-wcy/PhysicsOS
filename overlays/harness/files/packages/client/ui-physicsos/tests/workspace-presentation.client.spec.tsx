// @vitest-environment jsdom
import { withOfficialRenderer } from './official-renderer-fixture.client.ts'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PhysicsSurface, type PhysicsSurfaceProps } from '../src/client/LabWorkspace.tsx'
import { createPhysicsSurfaceController } from '../src/client/surface-store.ts'
import {
  createExperimentSceneRef,
  findExperimentTemplate,
} from '../src/client/physics/experiment-templates.ts'
import { zh } from '../src/client/locales.ts'

const translations: Readonly<Record<string, string>> = zh
const t: PhysicsSurfaceProps['t'] = key => translations[key] ?? key
const neverHook = (() => {
  throw new Error('unused hook')
}) as never

beforeEach(() => { vi.stubGlobal('innerWidth', 1360); vi.stubGlobal('innerHeight', 768); sessionStorage.clear() })

const menuAction = (name: string) => {
  const trigger = screen.getByRole('button', { name: zh['lab.more'] })
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
  return screen.getByRole('menuitem', { name })
}
const chooseAction = (name: string) => { fireEvent.click(menuAction(name)) }
const expectAction = (name: string) => {
  const item = menuAction(name)
  expect(item).toBeTruthy()
  fireEvent.keyDown(item, { key: 'Escape' })
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const mountLab = (templateId: string, expandParameters = true) => {
  const template = findExperimentTemplate(templateId)
  if (template === undefined) throw new Error(`unknown template: ${templateId}`)
  const surface = createPhysicsSurfaceController()
  surface.open('lab', withOfficialRenderer(createExperimentSceneRef(template, t(template.label)), template.id))
  const element = () => (
    <PhysicsSurface
      useLearningRecord={neverHook}
      useRecentExperiments={neverHook}
      usePhysicsSurface={selector => selector(surface.store.getSnapshot())}
      updateScene={surface.updateScene}
      t={t}
      useSessions={neverHook}
      useWorkspaces={neverHook}
      useAuth={selector => selector({ status: 'guest' })}
    />
  )
  const view = render(element())
  const more = screen.queryByRole('button', { name: '更多参数' })
  if (expandParameters && more !== null) fireEvent.click(more)
  return { ...view, surface, refresh: () => { view.rerender(element()) } }
}

describe('return to chat', () => {
  it('offers a back button that dismisses the cover to the transcript', () => {
    const template = findExperimentTemplate('rheostat-circuit')!
    const surface = createPhysicsSurfaceController()
    surface.open('lab', withOfficialRenderer(createExperimentSceneRef(template, t(template.label)), template.id))
    const openSurface = vi.fn()
    render(
      <PhysicsSurface
        useLearningRecord={neverHook}
        useRecentExperiments={neverHook}
        usePhysicsSurface={selector => selector(surface.store.getSnapshot())}
        t={t}
        openSurface={openSurface}
        useSessions={neverHook}
        useWorkspaces={neverHook}
        useAuth={selector => selector({ status: 'guest' })}
      />,
    )
    chooseAction('返回对话')
    expect(openSurface).toHaveBeenCalledWith('home')
  })

  it('leads the toolbar with the way back to the experiment centre', () => {
    const template = findExperimentTemplate('rheostat-circuit')!
    const surface = createPhysicsSurfaceController()
    surface.open('lab', withOfficialRenderer(createExperimentSceneRef(template, t(template.label)), template.id))
    const openExperimentPicker = vi.fn()
    const openSurface = vi.fn()
    render(
      <PhysicsSurface
        useLearningRecord={neverHook}
        useRecentExperiments={neverHook}
        usePhysicsSurface={selector => selector(surface.store.getSnapshot())}
        t={t}
        openSurface={openSurface}
        openExperimentPicker={openExperimentPicker}
        useSessions={neverHook}
        useWorkspaces={neverHook}
        useAuth={selector => selector({ status: 'guest' })}
      />,
    )
    const crumb = screen.getByRole('button', { name: /^实验中心/ })
    expect(crumb.textContent).toContain('电路')
    fireEvent.click(crumb)
    expect(openExperimentPicker).toHaveBeenCalledOnce()
    expect(openSurface).not.toHaveBeenCalled()
  })
})

describe('toolbar subtitle', () => {
  it('shows a sentence for the reader, never an engine note or an English factory default', () => {
    mountLab('magnetic-circular')
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy()
    expect(screen.queryByText(/Frozen uniform|Runtime/)).toBeNull()
  })
})

describe('workspace data panel', () => {
  it('shows available charts alongside the experiment and lets the student collapse them', () => {
    mountLab('rheostat-circuit')
    expect(screen.queryByRole('button', { name: '收起' })).not.toBeNull()
    expect(screen.getByText('I - t')).toBeTruthy()
    expect(screen.getByText('U - t')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '收起' }))
    expect(screen.queryByText('I - t')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: zh['lab.tab.charts'] }))
    expect(screen.getByText('I - t')).toBeTruthy()
  })

  it('stays collapsed for a static scene but still expands manually', () => {
    mountLab('series-circuit')
    /* One-state circuit: no curves, so an empty chart strip must not greet
       the student — but the strip still opens on demand. */
    const expand = screen.getByRole('button', { name: zh['lab.tab.charts'] })
    expect(screen.queryByRole('button', { name: '收起' })).toBeNull()
    fireEvent.click(expand)
    expect(screen.getByRole('button', { name: '收起' })).toBeTruthy()
  })
})

describe('force composition controls', () => {
  it('shows paired force magnitude and direction controls before opening more parameters, then commits scene edits', () => {
    const { surface } = mountLab('force-composition', false)
    const panel = document.body.querySelector('[data-force-quick-parameters]')!
    expect(panel).toBeTruthy()
    expect(panel.querySelectorAll('[data-force-pair]')).toHaveLength(2)
    const field = (label: string): HTMLInputElement => panel.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement
    const firstMagnitude = field('分力 F1 大小')
    const firstAngle = field('分力 F1 方向')
    const secondMagnitude = field('分力 F2 大小')
    const secondAngle = field('分力 F2 方向')
    expect(firstMagnitude.value).toBe('3')
    expect(firstAngle.value).toBe('0')
    expect(firstAngle.inputMode).toBe('text')
    expect(secondMagnitude.value).toBe('4')
    expect(secondAngle.value).toBe('90')
    expect(document.body.querySelector('input[aria-label="质量"]')).toBeNull()

    for (const [input, value] of [[firstMagnitude, '6'], [firstAngle, '30'], [secondMagnitude, '5'], [secondAngle, '-90']] as const) {
      fireEvent.change(input, { target: { value } })
      fireEvent.blur(input)
    }
    fireEvent.change(firstMagnitude, { target: { value: '-2' } })
    expect(firstMagnitude.getAttribute('aria-invalid')).toBe('true')
    fireEvent.blur(firstMagnitude)
    expect(firstMagnitude.value).toBe('6')
    const scene = surface.store.getSnapshot().sceneRef!.scene
    expect(scene.revision).toBe(4)
    const first = scene.forces.find(force => force.id === 'force-applied')!.vector!.vector
    const second = scene.forces.find(force => force.id === 'force-applied-2')!.vector!.vector
    expect(first.x).toBeCloseTo(3 * Math.sqrt(3))
    expect(first.y).toBeCloseTo(3)
    expect(second.x).toBeCloseTo(0)
    expect(second.y).toBeCloseTo(-5)
    expect(field('分力 F2 方向').value).toBe('-90')
  })

  it('shows all three editable pairs on the force-balance experiment and keeps other quick fields unchanged', () => {
    vi.stubGlobal('innerWidth', 390)
    const { unmount } = mountLab('concurrent-equilibrium', false)
    const panel = document.body.querySelector('[data-force-quick-parameters]')!
    expect(panel.querySelectorAll('[data-force-pair]')).toHaveLength(3)
    for (const label of ['分力 F1 大小', '分力 F1 方向', '分力 F2 大小', '分力 F2 方向', '分力 F3 大小', '分力 F3 方向']) {
      expect(panel.querySelector(`input[aria-label="${label}"]`)).toBeTruthy()
    }
    expect(panel.querySelector('input[aria-label="分力 F3 方向"]')?.getAttribute('inputmode')).toBe('text')
    unmount()

    vi.stubGlobal('innerWidth', 1360)
    mountLab('projectile-horizontal', false)
    expect(document.body.querySelector('input[aria-label="初速度"]')).toBeTruthy()
    expect(document.body.querySelector('input[aria-label="初始高度"]')).toBeTruthy()
    expect(document.body.querySelector('[data-force-quick-parameters]')).toBeNull()
  })
})

describe('workspace panel folding', () => {
  it('folds a scene-tree group on click and expands it again', () => {
    mountLab('rheostat-circuit')
    fireEvent.click(screen.getByRole('button', { name: '图层' }))
    const group = within(screen.getByRole('region', { name: '场景与对象' })).getAllByRole('button').find(
      button => button.getAttribute('aria-expanded') === 'true' && button.closest('li') !== null,
    )!
    const item = group.closest('li')!
    expect(item.querySelector('ul')).toBeTruthy()

    fireEvent.click(group)
    expect(group.getAttribute('aria-expanded')).toBe('false')
    expect(item.querySelector('ul')).toBeNull()

    fireEvent.click(group)
    expect(group.getAttribute('aria-expanded')).toBe('true')
    expect(item.querySelector('ul')).toBeTruthy()
  })

  it('folds a side panel track via its chevron and restores via the toolbar toggle', () => {
    mountLab('rheostat-circuit')
    const cover = document.querySelector('[data-physicsos-surface="lab"]')!
    fireEvent.click(screen.getByRole('button', { name: '图层' }))
    fireEvent.click(screen.getByRole('button', { name: '收起场景面板' }))
    expect(cover.getAttribute('data-scene-collapsed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '图层' }))
    expect(cover.getAttribute('data-scene-collapsed')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '收起检查器' }))
    expect(cover.getAttribute('data-inspector-collapsed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '检查器' }))
    expect(cover.getAttribute('data-inspector-collapsed')).toBeNull()
  })
})

describe('workspace focus mode', () => {
  it('returns keyboard focus to the action menu after entering and exiting focus mode', async () => {
    mountLab('rheostat-circuit')
    const trigger = screen.getByRole('button', { name: zh['lab.more'] })
    trigger.focus()
    chooseAction('专注实验')
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })
    chooseAction('退出专注')
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })
  })

  it('hides the side panels reversibly while keeping the tools', () => {
    mountLab('rheostat-circuit')
    fireEvent.click(screen.getByRole('button', { name: '图层' }))
    expect(screen.getByRole('region', { name: '场景与对象' })).toBeTruthy()
    expect(screen.getByRole('complementary', { name: /检查器|快捷参数/ })).toBeTruthy()

    chooseAction('专注实验')
    expectAction('退出专注')
    expect(screen.queryByRole('region', { name: '场景与对象' })).toBeNull()
    expect(screen.queryByRole('complementary', { name: /检查器|快捷参数/ })).toBeNull()
    /* Tools stay reachable on the bench: playback, report, agent dock. */
    expect(screen.getByRole('button', { name: '播放 / 暂停' })).toBeTruthy()
    expectAction('报告')
    expect(screen.getByRole('button', { name: 'AI 助教' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '播放 / 暂停' }))
    expect(screen.getByRole('button', { name: '播放 / 暂停' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '播放 / 暂停' }))
    expect(screen.getByRole('button', { name: '播放 / 暂停' }).getAttribute('aria-pressed')).toBe('false')

    chooseAction('报告')
    const report = screen.getByRole('dialog', { name: '实验报告' })
    fireEvent.click(within(report).getByRole('button', { name: '收起' }))
    expect(screen.queryByRole('dialog', { name: '实验报告' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'AI 助教' }))
    const assistant = screen.getByRole('complementary', { name: 'AI 助教' })
    fireEvent.click(within(assistant).getByRole('button', { name: '收起' }))
    expect(screen.getByRole('button', { name: 'AI 助教' })).toBeTruthy()

    /* Re-open for the free-form composer: a typed question lands in the local
       thread as a structured card — the same lane the suggestions use. */
    fireEvent.click(screen.getByRole('button', { name: 'AI 助教' }))
    const drawer = screen.getByRole('complementary', { name: 'AI 助教' })
    const input = within(drawer).getByRole('textbox', { name: '例如：水平速度在哪里？' })
    fireEvent.change(input, { target: { value: '最高点的高度是多少' } })
    fireEvent.click(within(drawer).getByRole('button', { name: '发送' }))
    expect(within(drawer).getByText('最高点的高度是多少')).toBeTruthy()
    expect(within(drawer).getByText('分析')).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('button', { name: '收起' }))

    chooseAction('退出专注')
    expectAction('专注实验')
    expect(screen.getByRole('region', { name: '场景与对象' })).toBeTruthy()
    expect(screen.getByRole('complementary', { name: /检查器|快捷参数/ })).toBeTruthy()
  })

  it('reinitializes focus and data visibility when the active scene changes', () => {
    const { surface, refresh } = mountLab('rheostat-circuit')
    chooseAction('专注实验')

    const staticTemplate = findExperimentTemplate('series-circuit')!
    surface.open('lab', createExperimentSceneRef(staticTemplate, t(staticTemplate.label)))
    refresh()
    expectAction('专注实验')
    expect(screen.queryByRole('region', { name: '场景与对象' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '图层' }))
    expect(screen.getByRole('region', { name: '场景与对象' })).toBeTruthy()
    expect(screen.getByRole('button', { name: zh['lab.tab.charts'] })).toBeTruthy()

    const chartTemplate = findExperimentTemplate('rheostat-circuit')!
    surface.open('lab', createExperimentSceneRef(chartTemplate, t(chartTemplate.label)))
    refresh()
    expect(screen.queryByRole('button', { name: '收起' })).not.toBeNull()
    expect(screen.getByText('I - t')).toBeTruthy()
  })

  it('hands the side surfaces over between the agent and the drawers', () => {
    mountLab('magnetic-circular')

    /* The agent owns the rail while it is open: asking for the scene drawer
       releases the rail and the agent steps away. */
    fireEvent.click(screen.getByRole('button', { name: 'AI 助教' }))
    expect(screen.getByRole('complementary', { name: 'AI 助教' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '图层' }))
    expect(screen.queryByRole('complementary', { name: 'AI 助教' })).toBeNull()
    expect(screen.getByRole('region', { name: '场景与对象' })).toBeTruthy()

    /* And back: the dock dismisses a live drawer before it takes the rail. */
    fireEvent.click(screen.getByRole('button', { name: 'AI 助教' }))
    expect(screen.getByRole('complementary', { name: 'AI 助教' })).toBeTruthy()
    expect(
      screen.getByRole('button', { name: '图层' }).getAttribute('aria-expanded'),
    ).toBe('false')
  })
})

it('offers slow motion down to 0.01x while leaving the experiment paused', () => {
  mountLab('rheostat-circuit')
  const rates = screen.getByRole('combobox', { name: '播放倍速' })
  for (const rate of [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2]) {
    fireEvent.click(rates)
    const option = screen.queryByRole('option', { name: `${rate}x` })
    expect(option).not.toBeNull()
    fireEvent.click(option!)
    expect(rates.textContent).toContain(`${rate}x`)
    expect(screen.getByRole('button', { name: '播放 / 暂停' }).getAttribute('aria-pressed')).toBe('false')
  }
})

describe('floating workspace controls', () => {
  it.each([[1360, 520], [390, 844], [320, 568]])('switches graph and parameters at %ix%i while preserving the parameter draft', (width, height) => {
    vi.stubGlobal('innerWidth', width)
    vi.stubGlobal('innerHeight', height)
    const { container } = mountLab('projectile-horizontal')
    const header = screen.getByRole('heading', { level: 1 }).closest('header')
    if (header === null) throw new Error('Missing workspace header')
    /* The float has its own chart tab; only the header button selects the panel. */
    const chartToggle = within(header).getByRole('button', { name: zh['lab.tab.charts'] })
    const inspectorToggle = within(header).getByRole('button', { name: '检查器' })
    if (chartToggle.getAttribute('aria-pressed') !== 'true') fireEvent.click(chartToggle)
    expect(chartToggle.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('region', { name: zh['lab.tab.charts'] })).toBeTruthy()
    expect(screen.queryByRole('complementary', { name: /检查器|快捷参数/ })).toBeNull()
    fireEvent.click(inspectorToggle)
    const inspector = screen.getByRole('complementary', { name: /检查器|快捷参数/ })
    expect(inspectorToggle.getAttribute('aria-expanded')).toBe('true')
    expect(chartToggle.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('region', { name: zh['lab.tab.charts'] })).toBeNull()
    const input = within(inspector).getByRole('textbox', { name: '初速度' }) as HTMLInputElement
    const revision = container.querySelector('[data-physicsos-surface="lab"]')?.getAttribute('data-scene-revision')
    fireEvent.change(input, { target: { value: '12.' } })
    fireEvent.click(chartToggle)
    expect(chartToggle.getAttribute('aria-pressed')).toBe('true')
    expect(inspectorToggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('region', { name: zh['lab.tab.charts'] })).toBeTruthy()
    expect(screen.queryByRole('complementary', { name: /检查器|快捷参数/ })).toBeNull()
    fireEvent.click(inspectorToggle)
    expect(screen.queryByRole('region', { name: zh['lab.tab.charts'] })).toBeNull()
    expect(within(screen.getByRole('complementary', { name: /检查器|快捷参数/ })).getByRole('textbox', { name: '初速度' })).toBe(input)
    expect(input.value).toBe('12.')
    expect(container.querySelector('[data-physicsos-surface="lab"]')?.getAttribute('data-scene-revision')).toBe(revision)
  })

  it('opens the scene on demand and closes a focused float without losing its observable changes', async () => {
    vi.stubGlobal('innerWidth', 720)
    const { container } = mountLab('magnetic-circular')
    const toggle = screen.getByRole('button', { name: '图层' })
    expect(screen.queryByRole('region', { name: '场景与对象' })).toBeNull()
    toggle.focus()
    fireEvent.click(toggle)
    const scene = screen.getByRole('region', { name: '场景与对象' })
    expect(scene.id).toBe(toggle.getAttribute('aria-controls'))
    const close = within(scene).getByRole('button', { name: '关闭图层' })
    expect(document.activeElement).toBe(close)
    const velocityLabels = () => [...container.querySelectorAll('svg text')].filter(node => node.textContent === 'v')
    expect(velocityLabels()).toHaveLength(1)
    fireEvent.click(within(scene).getByRole('button', { name: '速度' }))
    expect(velocityLabels()).toHaveLength(0)
    fireEvent.keyDown(close, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: '场景与对象' })).toBeNull()
    await waitFor(() => { expect(document.activeElement).toBe(toggle) })
    fireEvent.click(toggle)
    expect(velocityLabels()).toHaveLength(0)
  })

  it('keeps modeless float tab navigation native and restores controls through the toolbar', () => {
    mountLab('magnetic-circular')
    fireEvent.click(screen.getByRole('button', { name: '图层' }))
    const scene = screen.getByRole('region', { name: '场景与对象' })
    const controls = within(scene).getAllByRole('button')
    const last = controls.at(-1)!
    last.focus()
    expect(fireEvent.keyDown(last, { key: 'Tab' })).toBe(true)
    fireEvent.click(within(scene).getByRole('button', { name: '收起场景面板' }))
    expect(screen.queryByRole('region', { name: '场景与对象' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '图层' }))
    expect(screen.getByRole('region', { name: '场景与对象' })).toBeTruthy()
  })
})

describe('playback keyboard and replay affordance', () => {
  it('steps to the end with ArrowRight, offers 重播, and Space replays from t = 0', () => {
    mountLab('uniform-acceleration')
    const cover = document.querySelector<HTMLElement>('[data-physicsos-surface="lab"]')!
    expect(cover.dataset['physicsosRunning']).toBe('false')

    /* Ten ArrowRight steps of a tenth each walk the paused clock to the end. */
    for (let i = 0; i < 10; i += 1) {
      fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    }
    expect(screen.getAllByRole('button', { name: '重播' }).length).toBeGreaterThan(0)

    /* Space replays: the clock rewinds and the run starts again. */
    fireEvent.keyDown(document.body, { key: ' ' })
    expect(cover.dataset['physicsosRunning']).toBe('true')
    expect(screen.queryByRole('button', { name: '重播' })).toBeNull()

    /* ArrowLeft seeks back (and pauses), Home rewinds to t = 0. */
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(cover.dataset['physicsosRunning']).toBe('false')
    fireEvent.keyDown(document.body, { key: 'Home' })
    expect(screen.queryByRole('button', { name: '重播' })).toBeNull()
  })

  it('yields the keys to focused controls instead of hijacking them', () => {
    mountLab('uniform-acceleration')
    const cover = document.querySelector<HTMLElement>('[data-physicsos-surface="lab"]')!
    const run = screen.getByRole('button', { name: '播放 / 暂停' })
    run.focus()
    /* A focused button owns Space natively; the document listener must not
       toggle a second time on top of the button's own activation. */
    expect(fireEvent.keyDown(run, { key: ' ' })).toBe(true)
    expect(cover.dataset['physicsosRunning']).toBe('false')
  })
})

describe('readout card', () => {
  /* The card is draggable chrome: pointer gestures on it reposition it inside
     the canvas and must never leak into trajectory hover/seek. jsdom reports
     a zero rect for layout, so the svg gets a viewBox-sized rect to make
     client and viewBox coordinates coincide. */
  const mountCanvasProbe = () => {
    mountLab('projectile-horizontal')
    const svg = document.querySelector<SVGSVGElement>('svg[role="img"]')!
    const viewBox = svg.getAttribute('viewBox')?.split(' ').map(Number) ?? []
    const vbW = viewBox[2] ?? 0
    const vbH = viewBox[3] ?? 0
    Object.defineProperty(svg, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: vbW, height: vbH, right: vbW, bottom: vbH, x: 0, y: 0, toJSON: () => ({}) }),
    })
    const panel = () => document.querySelector<SVGRectElement>('rect[class*="readoutPanel"]')!
    return { svg, panel, vbW, vbH }
  }

  it('repositions on drag and stays inside the canvas', () => {
    const { panel, vbW, vbH } = mountCanvasProbe()
    const x0 = Number(panel().getAttribute('x'))
    const y0 = Number(panel().getAttribute('y'))
    const w = Number(panel().getAttribute('width'))
    const h = Number(panel().getAttribute('height'))
    const grab = { x: x0 + w / 2, y: y0 + h / 2 }

    /* Below the drag threshold the card holds still. */
    fireEvent.pointerDown(panel(), { pointerId: 7, clientX: grab.x, clientY: grab.y })
    fireEvent.pointerMove(panel(), { pointerId: 7, clientX: grab.x + 1, clientY: grab.y })
    expect(Number(panel().getAttribute('x'))).toBe(x0)

    fireEvent.pointerMove(panel(), { pointerId: 7, clientX: grab.x + 150, clientY: grab.y + 90 })
    expect(Number(panel().getAttribute('x'))).toBeCloseTo(x0 + 150, 5)
    expect(Number(panel().getAttribute('y'))).toBeCloseTo(y0 + 90, 5)
    fireEvent.pointerUp(panel(), { pointerId: 7, clientX: grab.x + 150, clientY: grab.y + 90 })

    /* A drag past the far corner clamps inside the canvas bounds. */
    fireEvent.pointerDown(panel(), { pointerId: 7, clientX: x0 + 150 + w / 2, clientY: y0 + 90 + h / 2 })
    fireEvent.pointerMove(panel(), { pointerId: 7, clientX: vbW + 5000, clientY: vbH + 5000 })
    expect(Number(panel().getAttribute('x'))).toBeCloseTo(vbW - w - 4, 5)
    expect(Number(panel().getAttribute('y'))).toBeCloseTo(vbH - h - 4, 5)
    fireEvent.pointerUp(panel(), { pointerId: 7 })
  })

  it('swallows the release click so a card drag never seeks the trajectory', () => {
    const { panel } = mountCanvasProbe()
    const scrubber = () => document.querySelector('input[type="range"]')!
    const before = scrubber().getAttribute('aria-valuetext')
    const x0 = Number(panel().getAttribute('x'))
    const y0 = Number(panel().getAttribute('y'))

    fireEvent.pointerDown(panel(), { pointerId: 3, clientX: x0 + 5, clientY: y0 + 5 })
    fireEvent.pointerMove(panel(), { pointerId: 3, clientX: x0 + 85, clientY: y0 + 60 })
    fireEvent.pointerUp(panel(), { pointerId: 3, clientX: x0 + 85, clientY: y0 + 60 })
    fireEvent.click(panel())

    expect(scrubber().getAttribute('aria-valuetext')).toBe(before)
  })

  it('ignores foreign pointers, survives cancel, and no-ops without layout', () => {
    mountLab('projectile-horizontal')
    const panel = () => document.querySelector<SVGRectElement>('rect[class*="readoutPanel"]')!
    const x0 = Number(panel().getAttribute('x'))

    /* No layout rect: the gesture cannot be measured, so nothing moves. */
    fireEvent.pointerDown(panel(), { pointerId: 5, clientX: x0, clientY: 0 })
    fireEvent.pointerMove(panel(), { pointerId: 5, clientX: x0 + 100, clientY: 100 })
    expect(Number(panel().getAttribute('x'))).toBe(x0)

    /* Pointer moves without an active drag, or from another pointer, pass. */
    const svg = document.querySelector<SVGSVGElement>('svg[role="img"]')!
    const viewBox = svg.getAttribute('viewBox')?.split(' ').map(Number) ?? []
    const vbW = viewBox[2] ?? 0
    const vbH = viewBox[3] ?? 0
    Object.defineProperty(svg, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: vbW, height: vbH, right: vbW, bottom: vbH, x: 0, y: 0, toJSON: () => ({}) }),
    })
    fireEvent.pointerMove(panel(), { pointerId: 9, clientX: 200, clientY: 200 })
    fireEvent.pointerDown(panel(), { pointerId: 5, clientX: x0 + 2, clientY: 20 })
    fireEvent.pointerMove(panel(), { pointerId: 9, clientX: 400, clientY: 300 })
    expect(Number(panel().getAttribute('x'))).toBe(x0)
    fireEvent.pointerCancel(panel(), { pointerId: 9 })
    fireEvent.pointerCancel(panel(), { pointerId: 5 })
    fireEvent.pointerMove(panel(), { pointerId: 5, clientX: 400, clientY: 300 })
    expect(Number(panel().getAttribute('x'))).toBe(x0)
  })
})
