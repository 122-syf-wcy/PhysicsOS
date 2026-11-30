/**
 * High-FPS Zero-Allocation 3D Apparatus Scenes for all 7 Wave & 2 Acoustics Experiments:
 * - Wave: `wave-travelling`, `wave-interference`, `wave-standing`,
 *   `wave-longitudinal`, `wave-reflection-refraction`, `wave-diffraction`,
 *   `wave-doppler`
 * - Acoustics: `echo-ranging`, `noise`
 *
 * Static apparatus (tank, clamps, baffle walls, diffraction screen, speaker,
 * reflectors, envelope, nodes, labels) builds ONCE per `sceneRevision`.
 * Per-frame 60 FPS motion mutates pre-allocated rope ribbon vertices, pooled
 * longitudinal rings, pooled wavefront torus scales, marker/pulse spheres, and
 * `VectorArrowPool` with ZERO geometry/material/texture allocations!
 */

import * as THREE from 'three'
import type { WorkspaceSnapshot } from '../../../physics/workspace-runtime.ts'
import { createLabelSprite } from '../materials.ts'
import {
  createSceneMapper,
  disposeObjectTree,
  semanticRoleColor,
  VectorArrowPool,
  type CameraPresetSpec,
  type Scene2DTo3DMapper,
} from '../studio-core.ts'
import type { GeminiSceneBuildContext, GeminiSceneController } from './types.ts'

const WAVE_PRESETS: readonly CameraPresetSpec[] = [
  { id: 'iso', label: '立体视角', position: [3.2, 2.55, 4.3], target: [0, 0.95, 0] },
  { id: 'front', label: '正视图', position: [0, 1.35, 5.2], target: [0, 0.95, 0] },
  { id: 'top', label: '俯视波面', position: [0, 5.4, 1.1], target: [0, 0.6, 0] },
  { id: 'close', label: '细节特写', position: [1.4, 1.45, 2.25], target: [0, 0.95, 0] },
]

const MAX_WAVE_PTS = 256
const MAX_WAVE_RINGS = 28
const MAX_LONG_RINGS = 32
const MAX_ACOUSTIC_ARCS = 16

export function createWaveAcousticsScene(ctx: GeminiSceneBuildContext): GeminiSceneController {
  const { core, experimentId } = ctx
  const { materials } = core
  const root = new THREE.Group()
  core.root.add(root)

  const sharedMats = new Set<THREE.Material>([
    materials.anodizedSlate,
    materials.slateAccent,
    materials.brushedSteel,
    materials.polishedChrome,
    materials.machinedBrass,
    materials.warmCopper,
    materials.sageAccent,
    materials.amberAccent,
    materials.blueAccent,
    materials.crimsonAccent,
    materials.ceramicWhite,
    materials.frostedAcrylic,
    materials.waterSurface,
    materials.opticalGlass,
  ])

  const deck = new THREE.Mesh(new THREE.BoxGeometry(6.3, 0.14, 2.6), materials.anodizedSlate)
  deck.position.set(0, 0.07, 0)
  deck.receiveShadow = true
  deck.castShadow = true
  root.add(deck)

  const staticGroup = new THREE.Group()
  root.add(staticGroup)

  const vectorLayer = new THREE.Group()
  root.add(vectorLayer)
  const arrowPool = new VectorArrowPool(vectorLayer)

  // Pre-allocated dynamic rope ribbon mesh (thick visible 3D band, 0 allocations per frame!)
  const ribbonVerts = new Float32Array(MAX_WAVE_PTS * 2 * 3)
  const ribbonNormals = new Float32Array(MAX_WAVE_PTS * 2 * 3)
  for (let i = 0; i < MAX_WAVE_PTS * 2; i++) {
    ribbonNormals[i * 3] = 0
    ribbonNormals[i * 3 + 1] = 0.28
    ribbonNormals[i * 3 + 2] = 0.96
  }
  const ribbonIndices: number[] = []
  for (let i = 0; i < MAX_WAVE_PTS - 1; i++) {
    const a = i * 2
    const b = a + 1
    const c = a + 2
    const d = a + 3
    ribbonIndices.push(a, b, c, b, d, c)
  }
  const ribbonGeo = new THREE.BufferGeometry()
  const ribbonPosAttr = new THREE.BufferAttribute(ribbonVerts, 3)
  ribbonPosAttr.setUsage(THREE.DynamicDrawUsage)
  ribbonGeo.setAttribute('position', ribbonPosAttr)
  ribbonGeo.setAttribute('normal', new THREE.BufferAttribute(ribbonNormals, 3))
  ribbonGeo.setIndex(ribbonIndices)
  ribbonGeo.setDrawRange(0, 0)
  const ribbonMat = new THREE.MeshStandardMaterial({
    color: core.getPalette().accentHex,
    emissive: core.getPalette().accentHex,
    emissiveIntensity: 0.36,
    roughness: 0.34,
    metalness: 0.14,
    side: THREE.DoubleSide,
  })
  const ribbonMesh = new THREE.Mesh(ribbonGeo, ribbonMat)
  ribbonMesh.frustumCulled = false
  ribbonMesh.visible = false
  root.add(ribbonMesh)

  // Pre-allocated pool of longitudinal compression rings
  const longRingGeo = new THREE.TorusGeometry(0.14, 0.018, 10, 22)
  const longRings: THREE.Mesh[] = []
  for (let i = 0; i < MAX_LONG_RINGS; i++) {
    const ring = new THREE.Mesh(longRingGeo, materials.machinedBrass)
    ring.rotation.y = Math.PI / 2
    ring.visible = false
    root.add(ring)
    longRings.push(ring)
  }

  // Pre-allocated pool of unit-radius wavefront rings (scaled dynamically!)
  const unitRingGeo = new THREE.TorusGeometry(1, 0.016, 8, 44)
  const waveRingMats: THREE.MeshBasicMaterial[] = []
  const waveRings: THREE.Mesh[] = []
  for (let i = 0; i < MAX_WAVE_RINGS; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: core.getPalette().accentHex,
      transparent: true,
      opacity: 0.55,
    })
    const mesh = new THREE.Mesh(unitRingGeo, mat)
    mesh.visible = false
    root.add(mesh)
    waveRingMats.push(mat)
    waveRings.push(mesh)
  }

  // Pre-allocated pool of unit-radius acoustic wavefront arcs
  const unitArcGeo = new THREE.TorusGeometry(1, 0.018, 8, 26, Math.PI * 0.72)
  const acousticArcs: THREE.Mesh[] = []
  for (let i = 0; i < MAX_ACOUSTIC_ARCS; i++) {
    const mesh = new THREE.Mesh(unitArcGeo, materials.sageAccent)
    mesh.visible = false
    root.add(mesh)
    acousticArcs.push(mesh)
  }

  // Reusable marker & acoustic pulse orbs
  const waveMarkerOrb = new THREE.Mesh(new THREE.SphereGeometry(0.082, 20, 16), materials.machinedBrass)
  waveMarkerOrb.castShadow = true
  waveMarkerOrb.visible = false
  root.add(waveMarkerOrb)

  const pulseOrb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 20, 14), materials.sageAccent)
  pulseOrb.visible = false
  root.add(pulseOrb)

  let cachedMapper: Scene2DTo3DMapper | null = null
  let cachedEqY = 1.2
  let lastStructSig = ''
  let lastFrameTime = Number.NaN

  const rebuildStructure = (snapshot: WorkspaceSnapshot) => {
    const v = snapshot.view
    const palette = core.getPalette()
    disposeObjectTree(staticGroup, sharedMats)
    ribbonMat.color.setHex(palette.accentHex)
    for (const m of waveRingMats) m.color.setHex(palette.accentHex)

    const mapper = createSceneMapper(v.origin, v.extent, 5.4, 2.55, 0.34)
    cachedMapper = mapper

    // 1. Ripple Tank static basin & sources
    if ((v.waveSources !== undefined && v.waveSources.length > 0) || (v.waveFronts !== undefined && v.waveFronts.length > 0)) {
      const tankFrame = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.18, 2.2), materials.frostedAcrylic)
      tankFrame.position.set(0, 0.23, 0)
      staticGroup.add(tankFrame)

      const waterBed = new THREE.Mesh(new THREE.BoxGeometry(5.45, 0.06, 2.05), materials.waterSurface)
      waterBed.position.set(0, 0.25, 0)
      staticGroup.add(waterBed)

      for (const src of v.waveSources ?? []) {
        const p = mapper.map(src.at.x, src.at.y, 0)
        const dipper = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.045, 0.42, 16), materials.machinedBrass)
        dipper.position.set(p.x, p.y, 0)
        dipper.castShadow = true
        staticGroup.add(dipper)

        const lbl = createLabelSprite(src.label, palette, { scale: 0.4 })
        lbl.position.set(p.x, p.y + 0.32, 0.12)
        staticGroup.add(lbl)
      }

      if (v.wavePoint !== undefined && v.visible.superposition !== false) {
        const p = mapper.map(v.wavePoint.at.x, v.wavePoint.at.y, 0.08)
        const mat =
          v.wavePoint.verdict === 'constructive'
            ? materials.sageAccent
            : v.wavePoint.verdict === 'destructive'
              ? materials.crimsonAccent
              : materials.amberAccent
        const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.085, 18, 14), mat)
        beacon.position.copy(p)
        staticGroup.add(beacon)

        const lbl = createLabelSprite(v.wavePoint.readout, palette, { scale: 0.56 })
        lbl.position.set(p.x, p.y + 0.28, 0.14)
        staticGroup.add(lbl)
      }
    }

    // 2. Single-Slit Wave Diffraction static baffles & screen
    if (v.waveDiffraction !== undefined) {
      const wd = v.waveDiffraction
      const slit = mapper.map(wd.slitAt.x, wd.slitAt.y, 0)
      const scr = mapper.map(wd.screenAt.x, wd.screenAt.y, 0)
      const slitGap = Math.max(0.14, mapper.mapLen(wd.slitWidth))
      const halfH = Math.max(0.85, mapper.mapLen(wd.screenHalfHeight))

      const wallH = Math.max(0.4, halfH - slitGap / 2)
      const topWall = new THREE.Mesh(new THREE.BoxGeometry(0.08, wallH, 1.1), materials.anodizedSlate)
      topWall.position.set(slit.x, slit.y + slitGap / 2 + wallH / 2, 0)
      const botWall = new THREE.Mesh(new THREE.BoxGeometry(0.08, wallH, 1.1), materials.anodizedSlate)
      botWall.position.set(slit.x, slit.y - slitGap / 2 - wallH / 2, 0)
      staticGroup.add(topWall, botWall)

      const screenMesh = new THREE.Mesh(new THREE.BoxGeometry(0.06, halfH * 2.1, 1.15), materials.ceramicWhite)
      screenMesh.position.set(scr.x, scr.y, 0)
      staticGroup.add(screenMesh)

      const maxI = Math.max(1e-6, ...wd.intensitySamples.map(s => s.intensity))
      for (const sample of wd.intensitySamples) {
        const sy = mapper.map(wd.screenAt.x, sample.y, 0).y
        const norm = Math.max(0, Math.min(1, sample.intensity / maxI))
        if (norm < 0.015) continue
        const barLen = norm * 0.95
        const bar = new THREE.Mesh(
          new THREE.BoxGeometry(barLen, 0.045, 0.52),
          new THREE.MeshStandardMaterial({
            color: palette.accentHex,
            emissive: palette.accentHex,
            emissiveIntensity: 0.25 + norm * 0.45,
          }),
        )
        bar.position.set(scr.x + 0.04 + barLen / 2, sy, 0)
        staticGroup.add(bar)
      }
    }

    // 3. Wave Clamp Posts, Equilibrium Axis, Envelope & Nodes
    if (v.waveProfile !== undefined && v.visible.waveform !== false) {
      const wp = v.waveProfile
      const eq0 = mapper.map(wp.equilibrium.from.x, wp.equilibrium.from.y, 0)
      const eq1 = mapper.map(wp.equilibrium.to.x, wp.equilibrium.to.y, 0)
      cachedEqY = eq0.y

      for (const endPt of [eq0, eq1]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.044, endPt.y + 0.35, 14), materials.brushedSteel)
        post.position.set(endPt.x, (endPt.y + 0.35) / 2 + 0.08, 0)
        post.castShadow = true
        staticGroup.add(post)

        const chuck = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.1, 16), materials.machinedBrass)
        chuck.rotation.z = Math.PI / 2
        chuck.position.copy(endPt)
        staticGroup.add(chuck)
      }

      const eqLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([eq0, eq1]),
        new THREE.LineDashedMaterial({
          color: palette.dark ? 0x8ea396 : 0x64756a,
          dashSize: 0.08,
          gapSize: 0.05,
        }),
      )
      eqLine.computeLineDistances()
      staticGroup.add(eqLine)
    }

    if (v.waveEnvelope !== undefined) {
      for (const arr of [v.waveEnvelope.upper, v.waveEnvelope.lower]) {
        if (arr.length < 2) continue
        const pts3 = arr.map(pt => mapper.map(pt.x, pt.y, -0.04))
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts3),
          new THREE.LineDashedMaterial({
            color: palette.accentHex,
            dashSize: 0.06,
            gapSize: 0.05,
            transparent: true,
            opacity: 0.5,
          }),
        )
        line.computeLineDistances()
        staticGroup.add(line)
      }
    }

    if (v.waveNodes !== undefined && v.visible.nodes !== false) {
      for (const n of v.waveNodes) {
        const p = mapper.map(n.at.x, n.at.y, 0.04)
        const mesh = new THREE.Mesh(
          new THREE.SphereGeometry(n.kind === 'node' ? 0.058 : 0.072, 16, 12),
          n.kind === 'node' ? materials.crimsonAccent : materials.amberAccent,
        )
        mesh.position.copy(p)
        staticGroup.add(mesh)
      }
    }

    // 4. Acoustics static sources, reflectors & noise barrier
    for (const src of v.acousticSources ?? []) {
      const p = mapper.map(src.at.x, src.at.y, 0)
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 0.42, 16), materials.anodizedSlate)
      base.position.set(p.x, p.y - 0.16, 0)
      const horn = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.38, 20, 1, true), materials.machinedBrass)
      horn.rotation.z = -Math.PI / 2
      horn.position.set(p.x + 0.16, p.y + 0.12, 0)
      staticGroup.add(base, horn)
    }

    for (const wall of v.acousticReflectors ?? []) {
      const p = mapper.map(wall.at.x, wall.at.y, 0)
      const h = Math.max(1.2, mapper.mapLen(wall.halfHeight) * 2)
      const cliff = new THREE.Mesh(new THREE.BoxGeometry(0.26, h, 1.35), materials.slateAccent)
      cliff.position.set(p.x, Math.max(0.14 + h / 2, p.y), 0)
      cliff.castShadow = true
      cliff.receiveShadow = true
      staticGroup.add(cliff)
    }

    if (v.noiseRig !== undefined) {
      const nr = v.noiseRig
      const src = mapper.map(nr.sourceAt.x, nr.sourceAt.y, 0)
      const lis = mapper.map(nr.listenerAt.x, nr.listenerAt.y, 0)

      const speaker = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.56, 0.42), materials.anodizedSlate)
      speaker.position.set(src.x, Math.max(0.44, src.y), 0)
      speaker.castShadow = true
      staticGroup.add(speaker)
      const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.09, 0.12, 18), materials.warmCopper)
      cone.rotation.z = Math.PI / 2
      cone.position.set(src.x + 0.22, Math.max(0.44, src.y), 0)
      staticGroup.add(cone)

      const meterBody = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.42, 0.22), materials.sageAccent)
      meterBody.position.set(lis.x, Math.max(0.4, lis.y), 0)
      meterBody.castShadow = true
      staticGroup.add(meterBody)
      const mic = new THREE.Mesh(new THREE.SphereGeometry(0.065, 14, 10), materials.polishedChrome)
      mic.position.set(lis.x - 0.16, Math.max(0.48, lis.y + 0.08), 0)
      staticGroup.add(mic)

      const dbLbl = createLabelSprite(nr.levelText, palette, { scale: 0.58 })
      dbLbl.position.set(lis.x, Math.max(0.95, lis.y + 0.52), 0.1)
      staticGroup.add(dbLbl)

      if (nr.barrierAt !== undefined) {
        const b = mapper.map(nr.barrierAt.x, nr.barrierAt.y, 0)
        const barrier = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.35, 1.45), materials.frostedAcrylic)
        barrier.position.set(b.x, 0.82, 0)
        barrier.castShadow = true
        staticGroup.add(barrier)

        const bLbl = createLabelSprite(nr.barrierText, palette, { scale: 0.5 })
        bLbl.position.set(b.x, 1.68, 0.1)
        staticGroup.add(bLbl)
      }

      for (const wfR of nr.wavefronts) {
        const r = Math.max(0.18, mapper.mapLen(wfR))
        const arc = new THREE.Mesh(
          new THREE.TorusGeometry(r, 0.012, 8, 24, Math.PI * 0.65),
          new THREE.MeshBasicMaterial({ color: palette.accentHex, transparent: true, opacity: 0.45 }),
        )
        arc.position.set(src.x, Math.max(0.44, src.y), 0.04)
        arc.rotation.z = -Math.PI * 0.325
        staticGroup.add(arc)
      }
    }
  }

  const updateDynamicFrame = (snapshot: WorkspaceSnapshot) => {
    const mapper = cachedMapper
    if (mapper === null) return
    const v = snapshot.view

    // 1. Update pre-allocated undulating rope ribbon or longitudinal rings (0 allocations!)
    const showWave = v.waveProfile !== undefined && v.visible.waveform !== false && v.waveProfile.points.length >= 2
    if (showWave && v.waveProfile !== undefined) {
      const pts = v.waveProfile.points
      if (experimentId === 'wave-longitudinal') {
        ribbonMesh.visible = false
        const count = Math.min(MAX_LONG_RINGS, pts.length)
        const step = pts.length / count
        for (let i = 0; i < MAX_LONG_RINGS; i++) {
          const ring = longRings[i]
          if (ring === undefined) continue
          if (i < count) {
            const pt = pts[Math.min(pts.length - 1, Math.floor(i * step))]
            if (pt !== undefined) {
              const p3 = mapper.map(pt.x, pt.y, 0)
              ring.position.set(p3.x, cachedEqY, 0)
              ring.visible = true
            }
          } else {
            ring.visible = false
          }
        }
      } else {
        for (const r of longRings) r.visible = false
        const count = Math.min(MAX_WAVE_PTS, pts.length)
        const step = pts.length > MAX_WAVE_PTS ? (pts.length - 1) / (MAX_WAVE_PTS - 1) : 1
        const halfThickness = 0.032
        for (let i = 0; i < count; i++) {
          const pt = pts[Math.min(pts.length - 1, Math.round(i * step))]
          if (pt === undefined) continue
          const p3 = mapper.map(pt.x, pt.y, 0)
          const base = i * 6
          ribbonVerts[base] = p3.x
          ribbonVerts[base + 1] = p3.y + halfThickness
          ribbonVerts[base + 2] = 0.02
          ribbonVerts[base + 3] = p3.x
          ribbonVerts[base + 4] = p3.y - halfThickness
          ribbonVerts[base + 5] = -0.02
        }
        ribbonPosAttr.needsUpdate = true
        ribbonGeo.setDrawRange(0, (count - 1) * 6)
        ribbonMesh.visible = true
      }
    } else {
      ribbonMesh.visible = false
      for (const r of longRings) r.visible = false
    }

    // 2. Update wave marker orb
    if (v.waveMarker !== undefined) {
      waveMarkerOrb.position.copy(mapper.map(v.waveMarker.at.x, v.waveMarker.at.y, 0.04))
      waveMarkerOrb.visible = true
    } else {
      waveMarkerOrb.visible = false
    }

    // 3. Update pooled wavefront rings via `.scale` & `.position` (0 allocations!)
    const fronts = v.waveFronts ?? []
    for (let i = 0; i < MAX_WAVE_RINGS; i++) {
      const ring = waveRings[i]
      const mat = waveRingMats[i]
      if (ring === undefined || mat === undefined) continue
      const f = fronts[i]
      if (f !== undefined) {
        const c = mapper.map(f.center.x, f.center.y, 0.04)
        const r = Math.max(0.06, mapper.mapLen(f.radius))
        ring.position.copy(c)
        ring.scale.set(r, r, 1)
        mat.opacity = Math.max(0.18, 0.72 - r * 0.16)
        ring.visible = true
      } else {
        ring.visible = false
      }
    }

    // 4. Update acoustic pulse orb & pooled acoustic arcs
    if (v.acousticPulse !== undefined) {
      pulseOrb.position.copy(mapper.map(v.acousticPulse.at.x, v.acousticPulse.at.y, 0.06))
      pulseOrb.material = v.acousticPulse.phase === 'return' ? materials.amberAccent : materials.sageAccent
      pulseOrb.visible = true
    } else {
      pulseOrb.visible = false
    }

    const aFronts = v.visible.wavefronts !== false ? (v.acousticWavefronts ?? []) : []
    for (let i = 0; i < MAX_ACOUSTIC_ARCS; i++) {
      const arc = acousticArcs[i]
      if (arc === undefined) continue
      const wf = aFronts[i]
      if (wf !== undefined) {
        const c = mapper.map(wf.at.x, wf.at.y, 0.04)
        const r = Math.max(0.1, mapper.mapLen(wf.radius))
        arc.position.copy(c)
        arc.scale.set(r, r, 1)
        arc.rotation.z = wf.direction === 'forward' ? -Math.PI * 0.36 : Math.PI - Math.PI * 0.36
        arc.visible = true
      } else {
        arc.visible = false
      }
    }

    // 5. Pooled velocity/force vectors
    arrowPool.beginFrame()
    for (const vec of v.vectors) {
      if (v.visible[vec.observable] === false) continue
      arrowPool.place(
        mapper.map(vec.from.x, vec.from.y, 0.12),
        mapper.map(vec.to.x, vec.to.y, 0.12),
        semanticRoleColor(vec.role),
        0.02,
      )
    }
    arrowPool.endFrame()
  }

  return {
    experimentId,
    cameraPresets: WAVE_PRESETS,
    sync(snapshot: WorkspaceSnapshot) {
      const structSig = `${snapshot.sceneRevision}:${JSON.stringify(snapshot.view.visible)}`
      if (structSig !== lastStructSig) {
        lastStructSig = structSig
        rebuildStructure(snapshot)
        updateDynamicFrame(snapshot)
        lastFrameTime = snapshot.clock.time
        return true
      }
      if (snapshot.clock.time !== lastFrameTime) {
        lastFrameTime = snapshot.clock.time
        updateDynamicFrame(snapshot)
        return true
      }
      return false
    },
    onThemeChange(palette) {
      ribbonMat.color.setHex(palette.accentHex)
      ribbonMat.emissive.setHex(palette.accentHex)
      lastStructSig = ''
    },
    dispose() {
      arrowPool.dispose()
      ribbonGeo.dispose()
      ribbonMat.dispose()
      longRingGeo.dispose()
      unitRingGeo.dispose()
      for (const m of waveRingMats) m.dispose()
      unitArcGeo.dispose()
      core.root.remove(root)
      disposeObjectTree(root, sharedMats)
    },
  }
}
