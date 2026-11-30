/**
 * Gemini Second Edition 3D Interactive Physics Studio (`gemini-v2`).
 *
 * Renders ALL 76 PhysicsOS experiments inside a unified Three.js 0.180.0 PBR 3D
 * laboratory harmonized with PhysicsOS's warm sunlit notebook light palette and
 * charcoal dark mode, sharing the exact same {@link WorkspaceRuntime} and
 * {@link ExperimentSession} as First Edition (`gpt-v1`).
 *
 * For `simple-pendulum`, runs the genuine RK4 nonlinear ODE solver
 * (`d²θ/dt² = -(g/L)sinθ`), measures real full-oscillation periods via zero
 * crossings, compares against small-angle `T₀ = 2π√(L/g)`, and plots `T²–L`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import type { PhysicsWorkspaceProps } from '../../PhysicsWorkspace.tsx'
import { AgentDrawer } from '../../AgentDrawer.tsx'
import { EditionSwitcher } from '../EditionSwitcher.tsx'
import { useExperimentSession } from '../use-experiment-session.ts'
import type { DerivedQuantityView, QuantityParameter } from '../../physics/scene-visual-model.ts'
import {
  getExperimentStudioSpec,
  PENDULUM_ANGLE_PRESETS,
  PENDULUM_GRAVITY_PRESETS,
  PENDULUM_LENGTH_PRESETS,
} from './experiment-guides.ts'
import {
  buildPendulumRecord,
  classifyAngleRegime,
  createInitialPendulumState,
  exactEllipticPeriod,
  RAD_TO_DEG,
  regimeLabel,
  stepPendulumState,
  theoreticalSmallAnglePeriod,
  type PendulumParams,
  type PendulumRecord,
  type PendulumState,
} from './pendulum-physics.ts'
import { buildGeminiSceneController } from './scenes/registry.ts'
import type { GeminiSceneController } from './scenes/types.ts'
import { createStudioCore, type CameraPresetSpec, type StudioCoreHandle } from './studio-core.ts'
import css from './GeminiStudioWorkspace.module.css'

const PLAYBACK_SPEEDS = [0.5, 1, 2] as const

interface GenericRecord {
  readonly id: number
  readonly time: number
  readonly primaryParam: string
  readonly primaryMetric: string
  readonly secondaryMetric: string
}

function readPendulumParamsFromSnapshot(
  params: readonly QuantityParameter[],
): PendulumParams {
  const find = (id: string, fallback: number) =>
    params.find(p => p.id === id)?.value ?? fallback
  return {
    length: Math.max(0.2, Math.min(2.5, Number(find('pendulumLength', 1.0).toFixed(2)))),
    initialAngleDeg: Math.max(2, Math.min(75, Math.round(find('amplitude', 5)))),
    gravity: Math.max(1.0, Math.min(25.0, Number(find('gravity', 9.8).toFixed(2)))),
  }
}

function formatChartTick(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '0'
  const abs = Math.abs(value)
  if (abs < 0.01 || abs >= 1e4) return value.toExponential(1)
  return String(Number(value.toPrecision(3)))
}

function formatParamValue(value: number): string {
  if (!Number.isFinite(value)) return '0'
  if (value === 0) return '0'
  const abs = Math.abs(value)
  if (abs < 0.001 || abs >= 1e5) return value.toExponential(2)
  return String(Number(value.toPrecision(4)))
}

function formatSimTime(seconds: number, totalSeconds: number): string {
  if (!Number.isFinite(seconds)) return '0.00 s'
  const ref = totalSeconds > 0 ? totalSeconds : Math.abs(seconds)
  if (ref > 0 && ref < 1e-6) return `${(seconds * 1e9).toFixed(1)} ns`
  if (ref > 0 && ref < 1e-3) return `${(seconds * 1e6).toFixed(2)} μs`
  if (ref > 0 && ref < 0.05) return `${(seconds * 1e3).toFixed(2)} ms`
  return `${seconds.toFixed(2)} s`
}

function setTextFast(el: HTMLElement | null, text: string): void {
  if (el === null) return
  const first = el.firstChild
  if (first !== null && first.nodeType === 3 && el.childNodes.length === 1) {
    if (first.nodeValue !== text) first.nodeValue = text
  } else {
    el.textContent = text
  }
}

interface SliderRange {
  readonly min: number
  readonly max: number
  readonly step: number
}

function niceMagnitude(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 1
  const exp = Math.floor(Math.log10(x))
  const base = Math.pow(10, exp)
  const frac = x / base
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 5 ? 5 : 10
  return nice * base
}

/**
 * Compute physically scale-preserving slider bounds for any SI parameter
 * (from 10^-27 kg proton mass and 10^-19 C elementary charge up to 10^5 m/s).
 * Anchored per experiment so dragging never causes bounds to run away or collapse.
 */
function computeAnchoredSliderRange(param: QuantityParameter): SliderRange {
  if (param.min !== undefined && param.max !== undefined && param.max > param.min) {
    const span = param.max - param.min
    const step =
      param.step !== undefined && param.step > 0 && param.step <= span / 2
        ? param.step
        : niceMagnitude(span / 80)
    return { min: param.min, max: param.max, step }
  }

  const absVal = Math.abs(param.value)
  const stepHint = param.step !== undefined && param.step > 0 ? param.step : 0
  const refScale = Math.max(absVal, stepHint * 10, 1e-30)

  // Electric charge (e.g., proton 1.6e-19 C or micro-coulomb 2e-6 C): allow symmetric +/- exploration
  if (param.id === 'q' || param.symbol === 'q' || param.unit === 'C') {
    const span = niceMagnitude(Math.max(refScale * 3.5, stepHint * 8))
    const min = param.min ?? -span
    const max = param.max ?? span
    const total = Math.max(max - min, 1e-30)
    const step =
      stepHint > 0 && stepHint <= total / 8 ? stepHint : niceMagnitude(total / 40)
    return { min, max, step }
  }

  // Microscopic particle mass (e.g., 1.67e-27 kg): keep strictly positive within physical scale
  if ((param.id === 'm' || param.symbol === 'm') && absVal > 0 && absVal < 1e-6) {
    const min = Math.max(param.min ?? 0, niceMagnitude(absVal * 0.25))
    const max = param.max ?? niceMagnitude(absVal * 4)
    const safeMax = max > min ? max : min * 10
    const total = safeMax - min
    const step =
      stepHint > 0 && stepHint <= total / 10 ? stepHint : niceMagnitude(total / 40)
    return { min, max: safeMax, step }
  }

  // General physical parameters (v0, E, B, L, R, k, etc.) preserving exact SI magnitude
  const min =
    param.min !== undefined
      ? param.min
      : param.value < 0
        ? -niceMagnitude(refScale * 2.5)
        : 0
  const rawMax =
    param.max !== undefined
      ? param.max
      : niceMagnitude(Math.max(refScale * 2.5, min + refScale * 2))
  const max = rawMax > min ? rawMax : min + niceMagnitude(refScale)
  const total = max - min
  const step =
    stepHint > 0 && stepHint <= total / 8 ? stepHint : niceMagnitude(total / 50)
  return { min, max, step: step > 0 ? step : total / 50 }
}

export function GeminiStudioWorkspace({
  experimentId,
  runtime,
  onSceneChange,
  t,
  onSwitchExperiment,
  onAddToCanvas,
  recordAttempt,
}: PhysicsWorkspaceProps) {
  const { session, snapshot, commit, frameSource } = useExperimentSession(runtime, onSceneChange)
  const resolvedId = experimentId ?? snapshot.domain
  const isPendulum = resolvedId === 'simple-pendulum'
  const spec = useMemo(
    () => getExperimentStudioSpec(experimentId, snapshot.title),
    [experimentId, snapshot.title],
  )

  const allParams = useMemo(
    () => snapshot.inspector.flatMap(section => section.parameters ?? []),
    [snapshot.inspector],
  )
  const allDerived = useMemo(
    () => snapshot.inspector.flatMap(section => section.derived ?? []),
    [snapshot.inspector],
  )
  const allChoices = useMemo(
    () => snapshot.inspector.flatMap(section => section.choices ?? []),
    [snapshot.inspector],
  )

  // ---------------- Pendulum Flagship State (Exact RK4 ODE) ----------------
  const [pendulumParams, setPendulumParams] = useState<PendulumParams>(() =>
    isPendulum
      ? {
          ...readPendulumParamsFromSnapshot(allParams),
          // Default to classic 1.00 m & 5° small-angle inquiry when opening fresh 2m/15° scene
          ...(Math.abs((allParams.find(p => p.id === 'pendulumLength')?.value ?? 2) - 2) < 0.01 &&
          Math.abs((allParams.find(p => p.id === 'amplitude')?.value ?? 15) - 15) < 0.5
            ? { length: 1.0, initialAngleDeg: 5, gravity: 9.8 }
            : {}),
        }
      : { length: 1.0, initialAngleDeg: 5, gravity: 9.8 },
  )
  const pendulumParamsRef = useRef<PendulumParams>(pendulumParams)
  pendulumParamsRef.current = pendulumParams

  const pendulumStateRef = useRef<PendulumState>(createInitialPendulumState(pendulumParams))
  const [pendulumHud, setPendulumHud] = useState<PendulumState>(pendulumStateRef.current)
  const [pendulumRecords, setPendulumRecords] = useState<PendulumRecord[]>([])

  // ---------------- Generic 75-Experiment State ----------------
  const [genericRecords, setGenericRecords] = useState<GenericRecord[]>([])
  const [paramEditedCount, setParamEditedCount] = useState(0)
  const [activeChartId, setActiveChartId] = useState<string>('')
  const sliderRangesRef = useRef<{ expId: string; map: Map<string, SliderRange> }>({
    expId: resolvedId,
    map: new Map(),
  })
  if (sliderRangesRef.current.expId !== resolvedId) {
    sliderRangesRef.current = { expId: resolvedId, map: new Map() }
  }
  const getAnchoredRange = (param: QuantityParameter): SliderRange => {
    const map = sliderRangesRef.current.map
    let range = map.get(param.id)
    if (range === undefined) {
      range = computeAnchoredSliderRange(param)
      map.set(param.id, range)
    } else if (Number.isFinite(param.value) && (param.value < range.min || param.value > range.max)) {
      const expandedMin = Math.min(range.min, param.value)
      const expandedMax = Math.max(range.max, param.value)
      range = { min: expandedMin, max: expandedMax, step: range.step }
      map.set(param.id, range)
    }
    return range
  }

  // ---------------- Shared UI & Studio Controls ----------------
  const [running, setRunning] = useState<boolean>(isPendulum ? false : snapshot.clock.running)
  const runningRef = useRef<boolean>(running)
  runningRef.current = running

  const [speed, setSpeed] = useState<number>(1)
  const speedRef = useRef<number>(speed)
  speedRef.current = speed

  const [leftOpen, setLeftOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 920)
  const [rightOpen, setRightOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 920)
  const [agentOpen, setAgentOpen] = useState(false)
  const [activePresetId, setActivePresetId] = useState('iso')
  const [cameraPresets, setCameraPresets] = useState<readonly CameraPresetSpec[]>([])
  const [webglError, setWebglError] = useState<string | null>(null)

  const canvasHostRef = useRef<HTMLDivElement | null>(null)
  const coreRef = useRef<StudioCoreHandle | null>(null)
  const sceneCtrlRef = useRef<GeminiSceneController | null>(null)
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  const frameSourceRef = useRef(frameSource)
  frameSourceRef.current = frameSource
  const runtimeRef = useRef(runtime)
  runtimeRef.current = runtime
  const sessionRef = useRef(session)
  sessionRef.current = session

  // Direct DOM refs for 60 FPS live numeric/bar telemetry with ZERO React re-renders during playback!
  const angleTextRef = useRef<HTMLSpanElement | null>(null)
  const angleBarRef = useRef<HTMLSpanElement | null>(null)
  const timeTextRef = useRef<HTMLSpanElement | null>(null)
  const progressFillRef = useRef<HTMLDivElement | null>(null)
  const genericTimeRef = useRef<HTMLSpanElement | null>(null)

  const syncPendulumDom = useCallback((state: PendulumState, params: PendulumParams) => {
    const deg = state.theta * RAD_TO_DEG
    setTextFast(angleTextRef.current, `${deg >= 0 ? '+' : ''}${deg.toFixed(1)}°`)
    if (angleBarRef.current !== null) {
      const ratio = Math.min(1, Math.abs(deg) / Math.max(10, params.initialAngleDeg))
      if (deg >= 0) {
        angleBarRef.current.style.left = '50%'
        angleBarRef.current.style.right = 'auto'
      } else {
        angleBarRef.current.style.left = 'auto'
        angleBarRef.current.style.right = '50%'
      }
      angleBarRef.current.style.width = `${(ratio * 50).toFixed(2)}%`
    }
    setTextFast(timeTextRef.current, `${state.elapsedTime.toFixed(2)} s`)
    if (progressFillRef.current !== null) {
      progressFillRef.current.style.width = `${Math.round(state.cycleProgress * 100)}%`
    }
  }, [])

  // Re-sync live telemetry DOM whenever the left column is re-opened.
  useEffect(() => {
    if (!leftOpen) return
    if (isPendulum) {
      syncPendulumDom(pendulumStateRef.current, pendulumParamsRef.current)
    } else {
      const live = frameSourceRef.current.get()
      setTextFast(genericTimeRef.current, formatSimTime(live.clock.time, live.clock.total))
    }
  }, [leftOpen, isPendulum, syncPendulumDom])

  // Keep play/pause button in sync when finite runtimes auto-stop (e.g., projectile impact).
  useEffect(() => {
    if (!isPendulum) {
      setRunning(snapshot.clock.running)
      runningRef.current = snapshot.clock.running
    }
    coreRef.current?.markDirty()
  }, [isPendulum, snapshot.clock.running, snapshot.sceneRevision])

  // Sync pendulum param edits cleanly into shared WorkspaceRuntime too
  const updatePendulumParam = useCallback(
    (patch: Partial<PendulumParams>) => {
      setPendulumParams((prev) => {
        const next: PendulumParams = { ...prev, ...patch }
        pendulumParamsRef.current = next
        const resetState = createInitialPendulumState(next)
        pendulumStateRef.current = resetState
        setPendulumHud(resetState)
        syncPendulumDom(resetState, next)
        if (patch.length !== undefined) sessionRef.current.commitParameter('pendulumLength', next.length)
        if (patch.initialAngleDeg !== undefined) {
          sessionRef.current.commitParameter('amplitude', Math.min(60, next.initialAngleDeg))
        }
        if (patch.gravity !== undefined) sessionRef.current.commitParameter('gravity', next.gravity)
        coreRef.current?.markDirty()
        return next
      })
      setParamEditedCount(c => c + 1)
    },
    [syncPendulumDom],
  )

  const handleToggleRun = useCallback(() => {
    setRunning((prev) => {
      const next = !prev
      runningRef.current = next
      if (isPendulum) {
        if (!next) {
          syncPendulumDom(pendulumStateRef.current, pendulumParamsRef.current)
          setPendulumHud(pendulumStateRef.current)
        }
      } else {
        sessionRef.current.setRunning(next)
      }
      coreRef.current?.markDirty()
      return next
    })
  }, [isPendulum, syncPendulumDom])

  const handleReset = useCallback(() => {
    setRunning(false)
    runningRef.current = false
    if (isPendulum) {
      const resetState = createInitialPendulumState(pendulumParamsRef.current)
      pendulumStateRef.current = resetState
      setPendulumHud(resetState)
      syncPendulumDom(resetState, pendulumParamsRef.current)
    } else {
      sessionRef.current.setRunning(false)
      sessionRef.current.commit(runtimeRef.current.seek(0))
      setTextFast(genericTimeRef.current, formatSimTime(0, snapshotRef.current.clock.total))
    }
    coreRef.current?.markDirty()
  }, [isPendulum, syncPendulumDom])

  const handleSpeedChange = useCallback(
    (nextRate: number) => {
      setSpeed(nextRate)
      speedRef.current = nextRate
      if (!isPendulum) {
        sessionRef.current.commit(runtimeRef.current.setRate(nextRate))
      }
      coreRef.current?.markDirty()
    },
    [isPendulum],
  )

  // ---------------- Mount Three.js Studio Core + Bespoke Scene ----------------
  useEffect(() => {
    const host = canvasHostRef.current
    if (host === null) return

    let core: StudioCoreHandle
    try {
      core = createStudioCore(host)
      setWebglError(null)
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : '当前浏览器暂不支持 WebGL 三维渲染')
      return
    }

    const ctrl = buildGeminiSceneController(
      { experimentId: resolvedId, core },
      frameSourceRef.current.get().domain,
    )
    coreRef.current = core
    sceneCtrlRef.current = ctrl
    setCameraPresets(ctrl.cameraPresets)
    const initialPreset = ctrl.cameraPresets[0]
    if (initialPreset !== undefined) {
      setActivePresetId(initialPreset.id)
      core.setCameraPreset(initialPreset, true)
    }

    core.setOnThemeChange((palette) => {
      ctrl.onThemeChange?.(palette)
    })

    let domAccum = 0
    let lastCommittedCycles = pendulumStateRef.current.cycleCount
    core.setOnFrame((dt, elapsed) => {
      if (isPendulum) {
        let stepped = false
        if (runningRef.current) {
          const next = stepPendulumState(
            pendulumStateRef.current,
            pendulumParamsRef.current,
            dt * speedRef.current,
          )
          pendulumStateRef.current = next
          stepped = true

          // Push live angle/time/progress straight to DOM refs (0 React renders during swing!)
          domAccum += dt
          if (domAccum >= 0.032) {
            domAccum = 0
            syncPendulumDom(next, pendulumParamsRef.current)
          }

          // Only trigger a React state commit when a full oscillation period completes!
          if (next.cycleCount !== lastCommittedCycles) {
            lastCommittedCycles = next.cycleCount
            setPendulumHud(next)
          }
        } else {
          lastCommittedCycles = pendulumStateRef.current.cycleCount
        }
        const synced = ctrl.sync(frameSourceRef.current.get(), elapsed, {
          params: pendulumParamsRef.current,
          state: pendulumStateRef.current,
        })
        return stepped || synced === true
      }

      // Non-pendulum: read 60 FPS authoritative frame from `frameSource` (advanced once by useExperimentSession).
      const liveFrame = frameSourceRef.current.get()
      domAccum += dt
      if (domAccum >= 0.032) {
        domAccum = 0
        setTextFast(genericTimeRef.current, formatSimTime(liveFrame.clock.time, liveFrame.clock.total))
      }
      return ctrl.sync(liveFrame, elapsed) === true
    })

    return () => {
      ctrl.dispose()
      core.dispose()
      coreRef.current = null
      sceneCtrlRef.current = null
    }
  }, [resolvedId, isPendulum, syncPendulumDom])

  const handleCameraPreset = useCallback((preset: CameraPresetSpec) => {
    setActivePresetId(preset.id)
    const resolved = sceneCtrlRef.current?.resolvePreset?.(preset.id) ?? preset
    coreRef.current?.setCameraPreset(resolved, false)
  }, [])

  // ---------------- Pendulum Derived Metrics & Recording ----------------
  const t0 = useMemo(
    () => theoreticalSmallAnglePeriod(pendulumParams.length, pendulumParams.gravity),
    [pendulumParams.length, pendulumParams.gravity],
  )
  const tExact = useMemo(
    () =>
      exactEllipticPeriod(
        pendulumParams.length,
        pendulumParams.gravity,
        pendulumParams.initialAngleDeg,
      ),
    [pendulumParams.length, pendulumParams.gravity, pendulumParams.initialAngleDeg],
  )
  const regime = classifyAngleRegime(pendulumParams.initialAngleDeg)
  const activeMeasuredT = pendulumHud.averageMeasuredPeriod ?? pendulumHud.measuredPeriod
  const deviationPct = activeMeasuredT !== null ? ((activeMeasuredT - t0) / t0) * 100 : null
  const exactDeviationPct = ((tExact - t0) / t0) * 100

  const handleRecordPendulum = useCallback(() => {
    const measured = pendulumStateRef.current.averageMeasuredPeriod ?? pendulumStateRef.current.measuredPeriod
    if (measured === null) return
    setPendulumRecords((prev) => [
      ...prev,
      buildPendulumRecord(prev.length + 1, pendulumParamsRef.current, measured),
    ])
  }, [])

  const handleRecordGeneric = useCallback(() => {
    const p0 = allParams[0]
    const d0 = allDerived[0]
    const d1 = allDerived[1]
    setGenericRecords((prev) => [
      ...prev,
      {
        id: prev.length + 1,
        time: snapshot.clock.time,
        primaryParam: p0 !== undefined ? `${p0.symbol}=${p0.value}${p0.unit}` : `rev ${snapshot.sceneRevision}`,
        primaryMetric: d0 !== undefined ? `${d0.value} ${d0.unit}` : `${snapshot.clock.time.toFixed(2)} s`,
        secondaryMetric: d1 !== undefined ? `${d1.value} ${d1.unit}` : '—',
      },
    ])
  }, [allParams, allDerived, snapshot.clock.time, snapshot.sceneRevision])

  // ---------------- Guided Inquiry Step Completion ----------------
  const stepDoneFlags = useMemo<readonly [boolean, boolean, boolean, boolean]>(() => {
    if (isPendulum) {
      const distinctLengths = new Set(pendulumRecords.map(r => r.length.toFixed(2))).size
      return [
        pendulumHud.cycleCount >= 1,
        pendulumRecords.length >= 1,
        distinctLengths >= 2,
        distinctLengths >= 3 || (pendulumParams.initialAngleDeg >= 20 && pendulumHud.cycleCount >= 1),
      ]
    }
    return [
      running || snapshot.clock.time > 0.05 || paramEditedCount > 0,
      genericRecords.length >= 1,
      paramEditedCount >= 1 && genericRecords.length >= 2,
      genericRecords.length >= 3,
    ]
  }, [isPendulum, pendulumHud.cycleCount, pendulumRecords, pendulumParams.initialAngleDeg, running, snapshot.clock.time, paramEditedCount, genericRecords.length])

  // ---------------- Inline SVG Chart Geometry ----------------
  const renderPendulumChart = () => {
    const maxL = Math.max(2.5, ...pendulumRecords.map(r => r.length))
    const slope = (4 * Math.PI * Math.PI) / Math.max(0.1, pendulumParams.gravity)
    const maxT2 = Math.max(slope * maxL * 1.12, ...pendulumRecords.map(r => r.measuredPeriodSq * 1.1), 1)
    const padL = 34
    const padR = 10
    const padT = 12
    const padB = 22
    const w = 290
    const h = 122
    const plotW = w - padL - padR
    const plotH = h - padT - padB
    const xOf = (l: number) => padL + (l / maxL) * plotW
    const yOf = (t2: number) => padT + plotH - (t2 / maxT2) * plotH

    return (
      <svg className={css.chartSvg} viewBox={`0 0 ${w} ${h}`} role="img" aria-label="T² 与摆长 L 关系图像">
        {/* Horizontal gridlines */}
        {[0.25, 0.5, 0.75, 1].map((f) => {
          const y = padT + plotH * (1 - f)
          return (
            <line
              key={f}
              x1={padL}
              y1={y}
              x2={w - padR}
              y2={y}
              stroke="currentColor"
              strokeOpacity="0.1"
              strokeDasharray="3 3"
            />
          )
        })}
        {/* Axes */}
        <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="currentColor" strokeOpacity="0.32" />
        <line x1={padL} y1={padT + plotH} x2={w - padR} y2={padT + plotH} stroke="currentColor" strokeOpacity="0.32" />
        {/* Theoretical line T² = (4π²/g)·L */}
        <line
          x1={xOf(0)}
          y1={yOf(0)}
          x2={xOf(maxL)}
          y2={yOf(slope * maxL)}
          stroke="var(--physics-accent, #497357)"
          strokeWidth="1.8"
          strokeDasharray="5 4"
        />
        {/* Recorded points */}
        {pendulumRecords.map((rec) => (
          <g key={rec.id}>
            <circle
              cx={xOf(rec.length)}
              cy={yOf(rec.measuredPeriodSq)}
              r={4.2}
              fill={rec.regime === 'large' ? '#d97706' : 'var(--physics-accent-strong, #3c6249)'}
              stroke="var(--dsw-alias-bg-base, #ffffff)"
              strokeWidth="1.5"
            />
          </g>
        ))}
        {/* Labels */}
        <text x={padL - 4} y={padT + 4} textAnchor="end" fontSize="9" fill="currentColor" opacity="0.65">
          {maxT2.toFixed(1)}
        </text>
        <text x={padL - 4} y={padT + plotH} textAnchor="end" fontSize="9" fill="currentColor" opacity="0.65">
          0
        </text>
        <text x={padL + 4} y={padT + 9} fontSize="9" fill="var(--physics-accent-strong, #3c6249)" fontWeight="600">
          T² (s²) — 虚线为 4π²L/g
        </text>
        <text x={w - padR} y={h - 5} textAnchor="end" fontSize="9" fill="currentColor" opacity="0.65">
          L (m) → {maxL.toFixed(1)}
        </text>
      </svg>
    )
  }

  const renderGenericChart = () => {
    const charts = snapshot.charts
    if (charts.length === 0) {
      return (
        <p className={css.emptyHint}>
          调节参数并点击“+ 记录数据”，对比物理量变化规律。
        </p>
      )
    }
    const defaultChart =
      resolvedId === 'velocity-selector'
        ? (charts.find(c => c.id === 'y-t') ?? charts[0])
        : charts[0]
    const series = charts.find(c => c.id === activeChartId) ?? defaultChart
    if (series === undefined || series.points.length < 2) {
      return (
        <p className={css.emptyHint}>
          调节参数并点击“+ 记录数据”，对比物理量变化规律。
        </p>
      )
    }
    const pts = series.points
    const firstPt = pts[0]
    const lastPt = pts[pts.length - 1]
    if (firstPt === undefined || lastPt === undefined) return null
    const minT = firstPt.t
    const maxT = lastPt.t > minT ? lastPt.t : minT + 1e-12
    let minV = Infinity
    let maxV = -Infinity
    for (const p of pts) {
      if (p.value < minV) minV = p.value
      if (p.value > maxV) maxV = p.value
    }
    if (!Number.isFinite(minV) || !Number.isFinite(maxV)) return null
    const refMag = Math.max(Math.abs(maxV), Math.abs(minV), 0)
    if (Math.abs(maxV - minV) <= Math.max(refMag * 1e-6, 1e-30)) {
      const pad = refMag > 0 ? refMag * 0.25 : 0.05
      minV -= pad
      maxV += pad
    }
    const padL = 48
    const padR = 12
    const padT = 18
    const padB = 20
    const w = 290
    const h = 124
    const plotW = w - padL - padR
    const plotH = h - padT - padB
    const xOf = (tv: number) => padL + ((tv - minT) / (maxT - minT)) * plotW
    const yOf = (vv: number) => padT + plotH - ((vv - minV) / (maxV - minV)) * plotH
    const pathD = pts
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${xOf(p.t).toFixed(1)},${yOf(p.value).toFixed(1)}`)
      .join(' ')
    const curX = xOf(Math.max(minT, Math.min(maxT, snapshot.clock.time)))

    return (
      <>
        {charts.length > 1 ? (
          <div className={css.chartTabs} role="tablist" aria-label="物理图像切换">
            {charts.slice(0, 4).map((c) => (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={c.id === series.id}
                className={clsx(css.chartTab, c.id === series.id && css.chartTabActive)}
                onClick={() => {
                  setActiveChartId(c.id)
                }}
              >
                {c.title}
              </button>
            ))}
          </div>
        ) : null}
        <svg className={css.chartSvg} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={series.title}>
          <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="currentColor" strokeOpacity="0.28" />
          <line x1={padL} y1={padT + plotH} x2={w - padR} y2={padT + plotH} stroke="currentColor" strokeOpacity="0.28" />
          {minV < 0 && maxV > 0 ? (
            <line
              x1={padL}
              y1={yOf(0)}
              x2={w - padR}
              y2={yOf(0)}
              stroke="currentColor"
              strokeOpacity="0.16"
              strokeDasharray="3 3"
            />
          ) : null}
          <path d={pathD} fill="none" stroke="var(--physics-accent-strong, #3c6249)" strokeWidth="2" />
          <line
            x1={curX}
            y1={padT}
            x2={curX}
            y2={padT + plotH}
            stroke="#d97706"
            strokeWidth="1.2"
            strokeDasharray="3 3"
          />
          <text x={padL - 5} y={padT + 4} textAnchor="end" fontSize="8.5" fill="currentColor" opacity="0.68">
            {formatChartTick(maxV)}
          </text>
          <text x={padL - 5} y={padT + plotH} textAnchor="end" fontSize="8.5" fill="currentColor" opacity="0.68">
            {formatChartTick(minV)}
          </text>
          <text x={padL + 4} y={padT - 4} fontSize="9.5" fill="var(--physics-accent-strong, #3c6249)" fontWeight="650">
            {series.title} ({series.yLabel})
          </text>
          <text x={w - padR} y={h - 4} textAnchor="end" fontSize="8.5" fill="currentColor" opacity="0.65">
            t → {formatSimTime(maxT, maxT)}
          </text>
        </svg>
      </>
    )
  }

  const angleDeg = pendulumHud.theta * RAD_TO_DEG
  const angleBarRatio = Math.min(1, Math.abs(angleDeg) / Math.max(10, pendulumParams.initialAngleDeg))

  const telemetryMetrics: readonly DerivedQuantityView[] = allDerived.slice(0, 4)

  return (
    <div
      className={css.studio}
      data-physicsos-surface="lab"
      data-physicsos-domain={snapshot.domain}
      data-experiment-edition="gemini-v2"
      data-experiment-id={resolvedId}
      data-physicsos-running={running ? 'true' : 'false'}
      data-scene-revision={snapshot.sceneRevision}
    >
      {/* Full-bleed Three.js PBR 3D Studio Viewport */}
      <div ref={canvasHostRef} className={css.canvasHost} data-gemini-3d-canvas="" />
      {webglError !== null ? (
        <div className={css.canvasFallback} role="alert">
          <div>
            <strong>三维实验视图初始化失败</strong>
            <p>{webglError} — 你可以切换回「第一版 GPT」继续实验。</p>
          </div>
        </div>
      ) : null}

      {/* Floating Top Bar */}
      <header className={css.topBar}>
        <div className={css.topLeft}>
          {onSwitchExperiment !== undefined ? (
            <button type="button" className={css.backBtn} onClick={onSwitchExperiment}>
              ← {t('lab.backToCenter')}
            </button>
          ) : null}
          <div className={css.glassPill}>
            <span className={css.brandBadge} aria-hidden="true">G</span>
            <div className={css.titleGroup}>
              <div className={css.titleRow}>
                <h1 className={css.title}>{snapshot.title}</h1>
                <span className={css.editionPill}>第二版 · Gemini 3D</span>
              </div>
              <span className={css.subtitle}>{spec.subtitle}</span>
            </div>
            <span className={css.formulaPill} title={spec.formula}>{spec.formula}</span>
          </div>
        </div>

        <div className={css.topRight}>
          <EditionSwitcher variant="compact" />
          <button
            type="button"
            className={clsx(css.actionBtn, leftOpen && css.actionBtnActive)}
            aria-pressed={leftOpen}
            onClick={() => {
              setLeftOpen(v => !v)
            }}
          >
            监测与步骤
          </button>
          <button
            type="button"
            className={clsx(css.actionBtn, rightOpen && css.actionBtnActive)}
            aria-pressed={rightOpen}
            onClick={() => {
              setRightOpen(v => !v)
            }}
          >
            控制与记录
          </button>
          {onAddToCanvas !== undefined ? (
            <button type="button" className={css.actionBtn} onClick={onAddToCanvas}>
              {t('canvas.addToCanvas')}
            </button>
          ) : null}
          <button
            type="button"
            className={clsx(css.actionBtn, agentOpen && css.actionBtnActive)}
            aria-pressed={agentOpen}
            onClick={() => {
              setAgentOpen(v => !v)
            }}
          >
            ✧ AI 助教
          </button>
        </div>
      </header>

      {/* Left Floating Column: Real-Time Telemetry + Guided Inquiry Steps */}
      {leftOpen ? (
        <aside className={css.leftColumn} aria-label="实时监测与探究步骤">
          <section className={css.panelCard}>
            <div className={css.cardHead}>
              <h2 className={css.cardTitle}>
                <span className={css.cardDot} />
                实时物理量监测
              </h2>
              <span className={clsx(css.statusTag, isPendulum && regime === 'large' && css.statusTagWarn)}>
                {isPendulum
                  ? regime === 'small'
                    ? '小摆角近似区'
                    : regime === 'near-small'
                      ? '近似临界区'
                      : '大摆角非线性'
                  : snapshot.status === 'verified'
                    ? '物理引擎已验证'
                    : '运行监测中'}
              </span>
            </div>

            {isPendulum ? (
              <>
                <div className={css.metricGrid}>
                  <div className={css.metricTile}>
                    <span className={css.metricLabel}>实时摆角 θ</span>
                    <span ref={angleTextRef} className={css.metricValue} data-pendulum-angle="">
                      {`${angleDeg >= 0 ? '+' : ''}${angleDeg.toFixed(1)}°`}
                    </span>
                    <div className={css.biMeter}>
                      <span className={css.biMeterCenter} />
                      <span
                        ref={angleBarRef}
                        className={css.biMeterFill}
                        style={
                          angleDeg >= 0
                            ? { left: '50%', width: `${angleBarRatio * 50}%` }
                            : { right: '50%', width: `${angleBarRatio * 50}%` }
                        }
                      />
                    </div>
                  </div>
                  <div className={css.metricTile}>
                    <span className={css.metricLabel}>经过时间 t</span>
                    <span ref={timeTextRef} className={css.metricValue} data-pendulum-time="">
                      {pendulumHud.elapsedTime.toFixed(2)} s
                    </span>
                    <span className={css.metricSub}>已完成 {pendulumHud.cycleCount} 个完整周期</span>
                  </div>
                  <div className={clsx(css.metricTile, css.metricTileHighlight)}>
                    <span className={css.metricLabel}>测量周期 T测</span>
                    <span className={css.metricValue} data-pendulum-measured="">
                      {activeMeasuredT !== null ? `${activeMeasuredT.toFixed(3)} s` : '待测…'}
                    </span>
                    <div className={css.progressTrack}>
                      <div
                        ref={progressFillRef}
                        className={css.progressFill}
                        style={{ width: `${Math.round(pendulumHud.cycleProgress * 100)}%` }}
                      />
                    </div>
                  </div>
                  <div className={css.metricTile}>
                    <span className={css.metricLabel}>小角理论 T₀</span>
                    <span className={css.metricValue} data-pendulum-theory="">
                      {t0.toFixed(3)} s
                    </span>
                    <span className={css.metricSub}>2π√(L/g)</span>
                  </div>
                </div>

                <div className={clsx(css.regimeBox, regime === 'large' && css.regimeBoxWarn)}>
                  <div className={css.regimeRow}>
                    <span>{regimeLabel(regime)}</span>
                    <span>
                      {deviationPct !== null
                        ? `相对偏差 ${deviationPct >= 0 ? '+' : ''}${deviationPct.toFixed(2)}%`
                        : `理论修正 +${exactDeviationPct.toFixed(2)}%`}
                    </span>
                  </div>
                  <span>
                    {regime === 'small'
                      ? '小角条件下 sinθ ≈ θ，RK4 方程实测周期与 T₀ = 2π√(L/g) 高度一致。'
                      : regime === 'near-small'
                        ? '摆角略超 5°，实测周期已略大于小角理论值 T₀，可与 5° 对比。'
                        : `大摆角下回复力矩与 sinθ 成正比而非 θ，精确椭圆积分周期 T精确 = ${tExact.toFixed(3)} s。`}
                  </span>
                </div>
              </>
            ) : (
              <>
                <div className={css.metricGrid}>
                  <div className={clsx(css.metricTile, css.metricTileHighlight)}>
                    <span className={css.metricLabel}>仿真时间 t</span>
                    <span ref={genericTimeRef} className={css.metricValue}>
                      {formatSimTime(snapshot.clock.time, snapshot.clock.total)}
                    </span>
                    <span className={css.metricSub}>
                      总时长 {formatSimTime(snapshot.clock.total, snapshot.clock.total)}
                    </span>
                  </div>
                  {telemetryMetrics.map((m) => (
                    <div key={m.id} className={css.metricTile}>
                      <span className={css.metricLabel}>
                        {m.symbol !== '' ? `${m.label} (${m.symbol})` : m.label}
                      </span>
                      <span className={css.metricValue}>{m.value}</span>
                      <span className={css.metricSub}>{m.unit || '实时量'}</span>
                    </div>
                  ))}
                </div>
                {snapshot.derivation[0] !== undefined ? (
                  <div className={css.regimeBox}>
                    <div className={css.regimeRow}>
                      <span>{snapshot.derivation[0].title}</span>
                      <span>{spec.formula}</span>
                    </div>
                    <span>{snapshot.derivation[0].detail ?? snapshot.subtitle}</span>
                  </div>
                ) : null}
              </>
            )}
          </section>

          <section className={css.panelCard}>
            <div className={css.cardHead}>
              <h2 className={css.cardTitle}>
                <span className={css.cardDot} />
                实验探究步骤 · 控制变量法
              </h2>
              <span className={css.statusTag}>
                {stepDoneFlags.filter(Boolean).length} / 4
              </span>
            </div>
            <ol className={css.stepList}>
              {spec.inquirySteps.map((text, idx) => (
                <li key={idx} className={clsx(css.stepItem, stepDoneFlags[idx] && css.stepDone)}>
                  <span className={css.stepNum}>{stepDoneFlags[idx] ? '✓' : idx + 1}</span>
                  <span>{text}</span>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      ) : null}

      {/* Right Floating Column: Parameters + Data Recording & Chart */}
      {rightOpen && !agentOpen ? (
        <aside className={css.rightColumn} aria-label="实验参数控制与数据记录">
          <section className={css.panelCard}>
            <div className={css.cardHead}>
              <h2 className={css.cardTitle}>
                <span className={css.cardDot} />
                实验控制与参数调节
              </h2>
              <div className={css.speedSeg} role="group" aria-label="播放倍速">
                {PLAYBACK_SPEEDS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    className={clsx(css.speedBtn, speed === r && css.speedBtnActive)}
                    onClick={() => {
                      handleSpeedChange(r)
                    }}
                  >
                    {r}×
                  </button>
                ))}
              </div>
            </div>

            <div className={css.playbackRow}>
              <button
                type="button"
                className={css.primaryBtn}
                data-gemini-toggle-run=""
                onClick={handleToggleRun}
              >
                {running ? '⏸ 暂停实验' : '▶ 开始实验'}
              </button>
              <button
                type="button"
                className={css.secondaryBtn}
                data-gemini-reset=""
                onClick={handleReset}
              >
                ↺ 重置
              </button>
            </div>

            <div className={css.paramList}>
              {isPendulum ? (
                <>
                  {/* Length L */}
                  <div className={css.paramRow}>
                    <div className={css.paramHeader}>
                      <span className={css.paramName}>摆长 L</span>
                      <span className={css.paramVal}>{pendulumParams.length.toFixed(2)} m</span>
                    </div>
                    <input
                      type="range"
                      className={css.slider}
                      aria-label="摆长 L"
                      min={0.2}
                      max={2.5}
                      step={0.05}
                      value={pendulumParams.length}
                      onChange={(e) => {
                        updatePendulumParam({ length: Number(e.target.value) })
                      }}
                    />
                    <div className={css.chipRow}>
                      {PENDULUM_LENGTH_PRESETS.map((p) => (
                        <button
                          key={p.value}
                          type="button"
                          className={clsx(
                            css.chip,
                            Math.abs(pendulumParams.length - p.value) < 0.01 && css.chipActive,
                          )}
                          onClick={() => {
                            updatePendulumParam({ length: p.value })
                          }}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Initial Angle θ₀ */}
                  <div className={css.paramRow}>
                    <div className={css.paramHeader}>
                      <span className={css.paramName}>初始摆角 θ₀</span>
                      <span className={css.paramVal}>{pendulumParams.initialAngleDeg.toFixed(0)}°</span>
                    </div>
                    <input
                      type="range"
                      className={css.slider}
                      aria-label="初始摆角"
                      min={2}
                      max={75}
                      step={1}
                      value={pendulumParams.initialAngleDeg}
                      onChange={(e) => {
                        updatePendulumParam({ initialAngleDeg: Number(e.target.value) })
                      }}
                    />
                    <div className={css.chipRow}>
                      {PENDULUM_ANGLE_PRESETS.map((p) => (
                        <button
                          key={p.value}
                          type="button"
                          className={clsx(
                            css.chip,
                            Math.abs(pendulumParams.initialAngleDeg - p.value) < 0.5 && css.chipActive,
                          )}
                          onClick={() => {
                            updatePendulumParam({ initialAngleDeg: p.value })
                          }}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Gravity g */}
                  <div className={css.paramRow}>
                    <div className={css.paramHeader}>
                      <span className={css.paramName}>重力加速度 g</span>
                      <span className={css.paramVal}>{pendulumParams.gravity.toFixed(2)} m/s²</span>
                    </div>
                    <input
                      type="range"
                      className={css.slider}
                      aria-label="重力加速度"
                      min={1.0}
                      max={25.0}
                      step={0.01}
                      value={pendulumParams.gravity}
                      onChange={(e) => {
                        updatePendulumParam({ gravity: Number(e.target.value) })
                      }}
                    />
                    <div className={css.chipRow}>
                      {PENDULUM_GRAVITY_PRESETS.map((p) => (
                        <button
                          key={p.value}
                          type="button"
                          className={clsx(
                            css.chip,
                            Math.abs(pendulumParams.gravity - p.value) < 0.05 && css.chipActive,
                          )}
                          onClick={() => {
                            updatePendulumParam({ gravity: p.value })
                          }}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  {allParams.slice(0, 6).map((param) => {
                    const { min, max, step } = getAnchoredRange(param)
                    return (
                      <div key={param.id} className={css.paramRow}>
                        <div className={css.paramHeader}>
                          <span className={css.paramName}>{param.label}</span>
                          <span className={css.paramVal}>
                            {formatParamValue(param.value)} {param.unit}
                          </span>
                        </div>
                        <input
                          type="range"
                          className={css.slider}
                          aria-label={param.label}
                          min={min}
                          max={max}
                          step={step}
                          value={Math.max(min, Math.min(max, param.value))}
                          onChange={(e) => {
                            const val = Number(e.target.value)
                            session.commitParameter(param.id, val)
                            setParamEditedCount(c => c + 1)
                          }}
                        />
                      </div>
                    )
                  })}
                  {allChoices.map((choice) => (
                    <div key={choice.id} className={css.paramRow}>
                      <div className={css.paramHeader}>
                        <span className={css.paramName}>{choice.label}</span>
                      </div>
                      <div className={css.chipRow}>
                        {choice.options.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            className={clsx(css.chip, choice.value === opt.value && css.chipActive)}
                            onClick={() => {
                              session.commit(runtime.setChoice(choice.id, opt.value))
                              setParamEditedCount(c => c + 1)
                            }}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          </section>

          <section className={css.panelCard}>
            <div className={css.cardHead}>
              <h2 className={css.cardTitle}>
                <span className={css.cardDot} />
                实验数据记录与图像
              </h2>
              <div className={css.recordActions}>
                <button
                  type="button"
                  className={css.recordBtn}
                  data-gemini-record=""
                  disabled={isPendulum && activeMeasuredT === null}
                  onClick={isPendulum ? handleRecordPendulum : handleRecordGeneric}
                >
                  + 记录数据
                </button>
                <button
                  type="button"
                  className={css.clearBtn}
                  disabled={isPendulum ? pendulumRecords.length === 0 : genericRecords.length === 0}
                  onClick={() => {
                    if (isPendulum) setPendulumRecords([])
                    else setGenericRecords([])
                  }}
                >
                  清空
                </button>
              </div>
            </div>

            <div className={css.chartBox}>
              {isPendulum ? renderPendulumChart() : renderGenericChart()}
            </div>

            <div className={css.tableWrap}>
              {isPendulum ? (
                pendulumRecords.length === 0 ? (
                  <p className={css.emptyHint}>
                    等待完成 1 个完整摆动后，点击“+ 记录数据”绘制 T²–L 关系点。
                  </p>
                ) : (
                  <table className={css.dataTable}>
                    <thead>
                      <tr>
                        <th>L(m)</th>
                        <th>θ₀</th>
                        <th>T测(s)</th>
                        <th>T²(s²)</th>
                        <th>偏差</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pendulumRecords.map((rec) => (
                        <tr key={rec.id}>
                          <td>{rec.length.toFixed(2)}</td>
                          <td>{rec.initialAngleDeg}°</td>
                          <td>{rec.measuredPeriod.toFixed(3)}</td>
                          <td>{rec.measuredPeriodSq.toFixed(2)}</td>
                          <td className={Math.abs(rec.deviationPct) <= 1 ? css.devOk : css.devWarn}>
                            {rec.deviationPct >= 0 ? '+' : ''}
                            {rec.deviationPct.toFixed(2)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : genericRecords.length === 0 ? (
                <p className={css.emptyHint}>
                  点击“+ 记录数据”保存当前状态，对比不同条件下的测量结果。
                </p>
              ) : (
                <table className={css.dataTable}>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>参数</th>
                      <th>读数 1</th>
                      <th>读数 2</th>
                    </tr>
                  </thead>
                  <tbody>
                    {genericRecords.map((row) => (
                      <tr key={row.id}>
                        <td>{row.id}</td>
                        <td>{row.primaryParam}</td>
                        <td>{row.primaryMetric}</td>
                        <td>{row.secondaryMetric}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        </aside>
      ) : null}

      {/* Floating AI Tutor Drawer */}
      {agentOpen ? (
        <div className={css.agentOverlay}>
          <AgentDrawer
            snapshot={snapshot}
            runtime={runtime}
            onSnapshot={commit}
            t={t}
            {...(recordAttempt === undefined ? {} : { recordAttempt })}
            onClose={() => {
              setAgentOpen(false)
            }}
          />
        </div>
      ) : null}

      {/* Bottom-Center Camera Preset Dock */}
      <nav className={css.cameraDock} aria-label="三维视角切换">
        <div className={css.cameraPills}>
          {cameraPresets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={clsx(css.camBtn, activePresetId === preset.id && css.camBtnActive)}
              data-camera-preset={preset.id}
              onClick={() => {
                handleCameraPreset(preset)
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <span className={css.orbitHint}>左键旋转 · 滚轮缩放 · 右键平移</span>
      </nav>
    </div>
  )
}
