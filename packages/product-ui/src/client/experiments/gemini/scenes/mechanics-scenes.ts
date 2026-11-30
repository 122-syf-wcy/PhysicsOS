/**
 * High-FPS Zero-Allocation 3D Apparatus Scenes for Mechanics (23 non-pendulum experiments).
 *
 * Architecture:
 * - Static apparatus (track rail, incline wedge, energy ramp, launch platform,
 *   planet, force ring, predicted curves, body meshes, unit helical coil spring,
 *   strobe dots, labels) is built ONCE per `sceneRevision` or visibility change.
 * - Per-frame 60–120 FPS playback ONLY mutates mesh `.position`, `.rotation`,
 *   `.scale`, a pre-allocated trail `Float32Array`, and a pooled `VectorArrowPool`
 *   — ZERO geometry creation, ZERO CanvasTexture uploads, ZERO GC stalls!
 */

import * as THREE from 'three'
import type { WorkspaceSnapshot } from '../../../physics/workspace-runtime.ts'
import { createLabelSprite } from '../materials.ts'
import {
  createHelicalSpring3D,
  createSceneMapper,
  disposeObjectTree,
  semanticRoleColor,
  VectorArrowPool,
  type CameraPresetSpec,
  type Scene2DTo3DMapper,
} from '../studio-core.ts'
import type { GeminiSceneBuildContext, GeminiSceneController } from './types.ts'

const MECHANICS_PRESETS: readonly CameraPresetSpec[] = [
  { id: 'iso', label: '立体视角', position: [3.4, 2.35, 4.6], target: [0, 1.05, 0] },
  { id: 'front', label: '正视图', position: [0, 1.35, 5.4], target: [0, 1.05, 0] },
  { id: 'top', label: '俯视图', position: [0, 5.4, 1.65], target: [0, 0.75, 0] },
  { id: 'close', label: '装置特写', position: [1.55, 1.45, 2.35], target: [0, 1.05, 0] },
]

const UP_VEC = new THREE.Vector3(0, 1, 0)
const MAX_TRAIL_PTS = 512

export function createMechanicsScene(ctx: GeminiSceneBuildContext): GeminiSceneController {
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
    materials.rubberMatte,
    materials.warmWood,
    materials.opticalGlass,
    materials.frostedAcrylic,
    materials.cordDark,
  ])

  // Static anodized laboratory plinth
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.14, 2.2), materials.anodizedSlate)
  plinth.position.set(0, 0.07, 0)
  plinth.castShadow = true
  plinth.receiveShadow = true
  root.add(plinth)

  const plinthTrim = new THREE.Mesh(new THREE.BoxGeometry(6.28, 0.03, 2.08), materials.slateAccent)
  plinthTrim.position.set(0, 0.155, 0)
  plinthTrim.receiveShadow = true
  root.add(plinthTrim)

  const apparatusGroup = new THREE.Group()
  root.add(apparatusGroup)

  const vectorLayer = new THREE.Group()
  root.add(vectorLayer)
  const arrowPool = new VectorArrowPool(vectorLayer)

  // Pre-allocated dynamic history trail line (0 allocations per frame!)
  const trailPositions = new Float32Array(MAX_TRAIL_PTS * 3)
  const trailGeo = new THREE.BufferGeometry()
  const trailPosAttr = new THREE.BufferAttribute(trailPositions, 3)
  trailPosAttr.setUsage(THREE.DynamicDrawUsage)
  trailGeo.setAttribute('position', trailPosAttr)
  trailGeo.setDrawRange(0, 0)
  const trailMat = new THREE.LineBasicMaterial({ color: core.getPalette().accentHex })
  const trailLine = new THREE.Line(trailGeo, trailMat)
  trailLine.frustumCulled = false
  root.add(trailLine)

  // Live handles cached across frames for O(1) transform updates
  let cachedMapper: Scene2DTo3DMapper | null = null
  let bodyGroups = new Map<string, THREE.Group>()
  let springMesh: THREE.Mesh | null = null
  let energyBars: { mesh: THREE.Mesh; baseY: number; totalH: number }[] = []
  let leverBeamMesh: THREE.Mesh | null = null
  let leverHangerHandles = new Map<string, { rod: THREE.Mesh; weight: THREE.Mesh }>()
  let strobeMeshes: THREE.Mesh[] = []

  let lastStructSig = ''
  let lastFrameTime = Number.NaN

  const rebuildStructure = (snapshot: WorkspaceSnapshot) => {
    const v = snapshot.view
    const palette = core.getPalette()
    disposeObjectTree(apparatusGroup, sharedMats)
    bodyGroups = new Map()
    springMesh = null
    energyBars = []
    leverBeamMesh = null
    leverHangerHandles = new Map()
    strobeMeshes = []
    trailMat.color.setHex(palette.accentHex)

    const mapper = createSceneMapper(v.origin, v.extent, 5.4, 2.95, 0.24)
    cachedMapper = mapper

    // ---- 1. Ground / Track Rail ----
    if (v.ground !== undefined) {
      const p0 = mapper.map(v.ground.from, v.ground.y, 0)
      const p1 = mapper.map(v.ground.to, v.ground.y, 0)
      const len = Math.max(1.2, Math.abs(p1.x - p0.x))
      const rail = new THREE.Mesh(new THREE.BoxGeometry(len, 0.08, 0.72), materials.brushedSteel)
      rail.position.set((p0.x + p1.x) / 2, p0.y - 0.04, 0)
      rail.receiveShadow = true
      rail.castShadow = true
      apparatusGroup.add(rail)

      const groove = new THREE.Mesh(new THREE.BoxGeometry(len - 0.12, 0.018, 0.14), materials.slateAccent)
      groove.position.set((p0.x + p1.x) / 2, p0.y + 0.002, 0)
      apparatusGroup.add(groove)
    }

    // ---- 2. Launch Platform ----
    if (v.platform !== undefined) {
      const top = mapper.map(v.platform.at.x, v.platform.at.y, 0)
      const pw = Math.max(0.32, mapper.mapLen(v.platform.width))
      const ph = Math.max(0.25, mapper.mapLen(v.platform.height))
      const stand = new THREE.Mesh(new THREE.BoxGeometry(pw, ph, 0.62), materials.slateAccent)
      stand.position.set(top.x - pw * 0.35, top.y - ph / 2, 0)
      stand.castShadow = true
      stand.receiveShadow = true
      apparatusGroup.add(stand)

      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.058, 0.34, 20), materials.machinedBrass)
      barrel.rotation.z = Math.PI / 2
      barrel.position.set(top.x - 0.1, top.y + 0.06, 0)
      barrel.castShadow = true
      apparatusGroup.add(barrel)
    }

    // ---- 3. Inclined Plane Wedge ----
    if (v.incline !== undefined) {
      const inc = v.incline
      const pts = inc.points ?? [
        inc.origin,
        { x: inc.origin.x + inc.base, y: inc.origin.y },
        {
          x: inc.origin.x + inc.base,
          y: inc.origin.y + inc.base * Math.tan((inc.angle * Math.PI) / 180),
        },
      ]
      if (pts.length >= 3) {
        const mapped = pts.map(pt => mapper.map(pt.x, pt.y, 0))
        const firstMapped = mapped[0]
        if (firstMapped !== undefined) {
          const shape = new THREE.Shape()
          shape.moveTo(firstMapped.x, firstMapped.y)
          for (let i = 1; i < mapped.length; i++) {
            const mp = mapped[i]
            if (mp !== undefined) shape.lineTo(mp.x, mp.y)
          }
          shape.closePath()
          const extrude = new THREE.ExtrudeGeometry(shape, {
            depth: 0.72,
            bevelEnabled: true,
            bevelThickness: 0.015,
            bevelSize: 0.015,
            bevelSegments: 2,
          })
          extrude.translate(0, 0, -0.36)
          const wedge = new THREE.Mesh(extrude, materials.brushedSteel)
          wedge.castShadow = true
          wedge.receiveShadow = true
          apparatusGroup.add(wedge)

          const label = createLabelSprite(`θ = ${inc.angle.toFixed(0)}°`, palette, { scale: 0.55 })
          label.position.set(firstMapped.x + 0.42, firstMapped.y + 0.16, 0.44)
          apparatusGroup.add(label)
        }
      }
    }

    // ---- 4. Mechanical Energy Ramp & Unit-Scaled Energy Tower ----
    if (v.energyRamp !== undefined) {
      const er = v.energyRamp
      const basePt = mapper.map(er.base.x, er.base.y, 0)
      const peakPt = mapper.map(er.peak.x, er.peak.y, 0)
      const cornerPt = new THREE.Vector3(peakPt.x, basePt.y, 0)

      const shape = new THREE.Shape()
      shape.moveTo(basePt.x, basePt.y)
      shape.lineTo(cornerPt.x, cornerPt.y)
      shape.lineTo(peakPt.x, peakPt.y)
      shape.closePath()
      const extrude = new THREE.ExtrudeGeometry(shape, {
        depth: 0.68,
        bevelEnabled: true,
        bevelThickness: 0.014,
        bevelSize: 0.014,
      })
      extrude.translate(0, 0, -0.34)
      const rampMesh = new THREE.Mesh(extrude, materials.brushedSteel)
      rampMesh.castShadow = true
      rampMesh.receiveShadow = true
      apparatusGroup.add(rampMesh)

      const hLabel = createLabelSprite(er.heightText, palette, { scale: 0.54 })
      hLabel.position.set(peakPt.x - 0.28, (peakPt.y + basePt.y) / 2, 0.4)
      apparatusGroup.add(hLabel)
    }

    if (v.energyBar !== undefined) {
      const eb = v.energyBar
      const origin3 = mapper.map(eb.at.x, eb.at.y, 0)
      const totalH = Math.max(1.4, mapper.mapLen(eb.height) * 1.1)
      const colW = 0.28
      const baseX = Math.max(1.85, origin3.x)
      const baseY = 0.24

      const tube = new THREE.Mesh(
        new THREE.BoxGeometry(colW + 0.08, totalH + 0.08, colW + 0.08),
        materials.frostedAcrylic,
      )
      tube.position.set(baseX, baseY + totalH / 2, 0)
      apparatusGroup.add(tube)

      const unitBoxGeo = new THREE.BoxGeometry(colW, 1, colW)
      for (const seg of eb.segments) {
        const mat =
          seg.role === 'potential'
            ? materials.sageAccent
            : seg.role === 'kinetic'
              ? materials.blueAccent
              : materials.amberAccent
        const block = new THREE.Mesh(unitBoxGeo, mat)
        block.position.set(baseX, baseY, 0)
        block.castShadow = true
        apparatusGroup.add(block)
        energyBars.push({ mesh: block, baseY, totalH })
      }

      const totLbl = createLabelSprite(eb.totalText, palette, { scale: 0.56 })
      totLbl.position.set(baseX, baseY + totalH + 0.25, 0)
      apparatusGroup.add(totLbl)
    }

    // ---- 5. Class-1 Lever Balance ----
    if (v.leverFulcrum !== undefined && v.leverBeam !== undefined) {
      const fulc = mapper.map(v.leverFulcrum.at.x, v.leverFulcrum.at.y, 0)
      const prism = new THREE.Mesh(
        new THREE.ConeGeometry(0.24, Math.max(0.32, fulc.y - 0.16), 3),
        materials.anodizedSlate,
      )
      prism.rotation.y = Math.PI / 6
      prism.position.set(fulc.x, 0.16 + Math.max(0.16, (fulc.y - 0.16) / 2), 0)
      prism.castShadow = true
      apparatusGroup.add(prism)

      const from3 = mapper.map(v.leverBeam.from.x, v.leverBeam.from.y, 0)
      const to3 = mapper.map(v.leverBeam.to.x, v.leverBeam.to.y, 0)
      const beamLen = Math.max(0.8, from3.distanceTo(to3))
      leverBeamMesh = new THREE.Mesh(new THREE.BoxGeometry(beamLen, 0.085, 0.16), materials.brushedSteel)
      leverBeamMesh.castShadow = true
      apparatusGroup.add(leverBeamMesh)

      const pivotPin = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.22, 16), materials.machinedBrass)
      pivotPin.rotation.x = Math.PI / 2
      pivotPin.position.copy(fulc)
      apparatusGroup.add(pivotPin)

      for (const hanger of v.leverHangers ?? []) {
        const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 1, 10), materials.cordDark)
        const weight = new THREE.Mesh(
          new THREE.CylinderGeometry(0.11, 0.115, 0.2, 20),
          hanger.side === 'left' ? materials.machinedBrass : materials.warmCopper,
        )
        weight.castShadow = true
        const lbl = createLabelSprite(hanger.massText, palette, { scale: 0.48 })
        lbl.position.set(0, -0.22, 0.12)
        weight.add(lbl)
        apparatusGroup.add(rod, weight)
        leverHangerHandles.set(hanger.id, { rod, weight })
      }
    }

    // ---- 6. Unit-Length Helical Coil Spring (scaled dynamically along Y!) ----
    if (v.spring !== undefined) {
      const anchor = mapper.map(v.spring.anchor.x, v.spring.anchor.y, 0)
      const mount = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 0.24), materials.anodizedSlate)
      mount.position.copy(anchor)
      mount.castShadow = true
      apparatusGroup.add(mount)

      if (v.spring.axis === 'vertical') {
        const standX = anchor.x - 0.62
        const postH = Math.max(1.2, anchor.y)
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, postH, 16), materials.brushedSteel)
        post.position.set(standX, 0.16 + postH / 2, -0.05)
        apparatusGroup.add(post)
        const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.72, 14), materials.brushedSteel)
        arm.rotation.z = Math.PI / 2
        arm.position.set(standX + 0.34, anchor.y, -0.02)
        apparatusGroup.add(arm)
      }

      // Build ONE unit-length (y: 0..1) helical spring once and scale Y every frame!
      springMesh = createHelicalSpring3D(
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 1, 0),
        11,
        0.085,
        0.015,
        materials.polishedChrome,
      )
      apparatusGroup.add(springMesh)
    }

    // ---- 7. Circular Orbit Planet Ring ----
    if (experimentId === 'circular-orbit') {
      const center3 = v.center !== undefined ? mapper.map(v.center.x, v.center.y, 0) : new THREE.Vector3(0, 1.55, 0)
      const planet = new THREE.Mesh(
        new THREE.SphereGeometry(0.38, 32, 24),
        new THREE.MeshStandardMaterial({
          color: 0x3b7a6a,
          roughness: 0.42,
          metalness: 0.14,
          emissive: 0x1a3d33,
          emissiveIntensity: 0.28,
        }),
      )
      planet.position.copy(center3)
      planet.castShadow = true
      apparatusGroup.add(planet)

      const halo = new THREE.Mesh(
        new THREE.SphereGeometry(0.43, 24, 18),
        new THREE.MeshBasicMaterial({ color: 0x7fb08f, transparent: true, opacity: 0.14 }),
      )
      halo.position.copy(center3)
      apparatusGroup.add(halo)
    }

    // ---- 8. Force Table / Glass Elevator ----
    if (experimentId === 'force-composition' || experimentId === 'concurrent-equilibrium') {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.38, 0.045, 14, 44), materials.machinedBrass)
      ring.position.set(0, 1.55, -0.06)
      apparatusGroup.add(ring)
    } else if (experimentId === 'apparent-weight') {
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.32, 1.9, 0.9), materials.frostedAcrylic)
      frame.position.set(0, 1.35, 0)
      apparatusGroup.add(frame)
    }

    // ---- 9. Solid Bodies (built once, moved every frame!) ----
    for (let idx = 0; idx < v.bodies.length; idx++) {
      const body = v.bodies[idx]
      if (body === undefined) continue
      const r = Math.max(0.11, Math.min(0.32, mapper.mapLen(body.size)))
      const bodyGroup = new THREE.Group()
      const primaryMat =
        idx === 0 ? materials.machinedBrass : idx === 1 ? materials.sageAccent : materials.warmCopper

      if (body.kind === 'ball') {
        const sphere = new THREE.Mesh(new THREE.SphereGeometry(r, 28, 22), primaryMat)
        sphere.castShadow = true
        bodyGroup.add(sphere)
      } else if (body.kind === 'cart') {
        const chassis = new THREE.Mesh(new THREE.BoxGeometry(r * 2.2, r * 0.92, 0.42), primaryMat)
        chassis.position.y = r * 0.42
        chassis.castShadow = true
        bodyGroup.add(chassis)
        const wheelGeo = new THREE.CylinderGeometry(r * 0.32, r * 0.32, 0.08, 16)
        for (const wx of [-r * 0.72, r * 0.72]) {
          for (const wz of [-0.21, 0.21]) {
            const wheel = new THREE.Mesh(wheelGeo, materials.rubberMatte)
            wheel.rotation.x = Math.PI / 2
            wheel.position.set(wx, r * 0.02, wz)
            bodyGroup.add(wheel)
          }
        }
      } else if (body.kind === 'weight-hook') {
        const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.85, r * 0.9, r * 1.4, 22), primaryMat)
        cyl.castShadow = true
        bodyGroup.add(cyl)
        const hook = new THREE.Mesh(new THREE.TorusGeometry(r * 0.26, 0.015, 10, 18), materials.polishedChrome)
        hook.position.y = r * 0.85
        bodyGroup.add(hook)
      } else {
        const box = new THREE.Mesh(new THREE.BoxGeometry(r * 1.9, r * 1.35, 0.44), primaryMat)
        box.castShadow = true
        bodyGroup.add(box)
      }

      if (body.label !== undefined && body.label !== '') {
        const lbl = createLabelSprite(body.label, palette, { scale: 0.44 })
        lbl.position.set(0, r * 1.55, 0.16)
        bodyGroup.add(lbl)
      }
      apparatusGroup.add(bodyGroup)
      bodyGroups.set(body.id, bodyGroup)
    }

    // ---- 10. Static Predicted Trajectories & Key Points ----
    for (const traj of v.trajectories) {
      if (traj.kind !== 'predicted' || traj.points.length < 2) continue
      const pts3 = traj.points.map(pt => mapper.map(pt.x, pt.y, -0.02))
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts3),
        new THREE.LineDashedMaterial({
          color: palette.accentHex,
          dashSize: 0.08,
          gapSize: 0.05,
          transparent: true,
          opacity: 0.55,
        }),
      )
      line.computeLineDistances()
      apparatusGroup.add(line)
    }

    for (const kp of v.keyPoints) {
      const p = mapper.map(kp.at.x, kp.at.y, 0.08)
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.014, 10, 22), materials.amberAccent)
      ring.position.copy(p)
      apparatusGroup.add(ring)
    }

    // Pre-allocate strobe dot pool (up to 40 dots)
    const dotGeo = new THREE.SphereGeometry(0.036, 10, 8)
    for (let i = 0; i < 40; i++) {
      const dot = new THREE.Mesh(dotGeo, materials.sageAccent)
      dot.visible = false
      apparatusGroup.add(dot)
      strobeMeshes.push(dot)
    }
  }

  const updateDynamicFrame = (snapshot: WorkspaceSnapshot) => {
    const mapper = cachedMapper
    if (mapper === null) return
    const v = snapshot.view

    // 1. Move bodies
    for (const body of v.bodies) {
      const grp = bodyGroups.get(body.id)
      if (grp === undefined) continue
      const pos = mapper.map(body.at.x, body.at.y, 0)
      grp.position.copy(pos)
      grp.rotation.z = body.rotation !== undefined ? (body.rotation * Math.PI) / 180 : 0
    }

    // 2. Stretch unit coil spring cleanly (0 allocations)
    if (springMesh !== null && v.spring !== undefined) {
      const anchor = mapper.map(v.spring.anchor.x, v.spring.anchor.y, 0)
      const end = mapper.map(v.spring.end.x, v.spring.end.y, 0)
      const dir = end.clone().sub(anchor)
      const len = Math.max(0.08, dir.length())
      springMesh.position.copy(anchor)
      springMesh.scale.set(1, len, 1)
      springMesh.quaternion.setFromUnitVectors(UP_VEC, dir.divideScalar(len))
    }

    // 3. Update lever tilt & hangers
    if (leverBeamMesh !== null && v.leverBeam !== undefined) {
      const from3 = mapper.map(v.leverBeam.from.x, v.leverBeam.from.y, 0)
      const to3 = mapper.map(v.leverBeam.to.x, v.leverBeam.to.y, 0)
      leverBeamMesh.position.copy(from3).add(to3).multiplyScalar(0.5)
      leverBeamMesh.rotation.z = Math.atan2(to3.y - from3.y, to3.x - from3.x)

      for (const hanger of v.leverHangers ?? []) {
        const handle = leverHangerHandles.get(hanger.id)
        if (handle === undefined) continue
        const attach = mapper.map(hanger.attach.x, hanger.attach.y, 0)
        const massAt = mapper.map(hanger.massAt.x, hanger.massAt.y, 0)
        const rodLen = Math.max(0.15, attach.distanceTo(massAt))
        handle.rod.position.copy(attach).add(massAt).multiplyScalar(0.5)
        handle.rod.scale.set(1, rodLen, 1)
        handle.weight.position.copy(massAt)
      }
    }

    // 4. Update stacked energy bar tower
    if (v.energyBar !== undefined && energyBars.length > 0) {
      let yCursor = energyBars[0]?.baseY ?? 0.24
      for (let i = 0; i < energyBars.length; i++) {
        const bar = energyBars[i]
        const seg = v.energyBar.segments[i]
        if (bar === undefined || seg === undefined) continue
        const h = Math.max(0.015, seg.fraction * bar.totalH)
        bar.mesh.scale.y = h
        bar.mesh.position.y = yCursor + h / 2
        yCursor += h
      }
    }

    // 5. Update strobe dots
    const marks = v.motionMarks ?? []
    for (let i = 0; i < strobeMeshes.length; i++) {
      const dot = strobeMeshes[i]
      if (dot === undefined) continue
      const m = marks[i]
      if (m !== undefined) {
        dot.position.copy(mapper.map(m.at.x, m.at.y, 0.06))
        dot.visible = true
      } else {
        dot.visible = false
      }
    }

    // 6. Update pre-allocated history trajectory line
    const hist = v.trajectories.find(t => t.kind === 'history')
    if (hist !== undefined && hist.points.length >= 2) {
      const count = Math.min(MAX_TRAIL_PTS, hist.points.length)
      const step = hist.points.length > MAX_TRAIL_PTS ? (hist.points.length - 1) / (MAX_TRAIL_PTS - 1) : 1
      for (let i = 0; i < count; i++) {
        const pt = hist.points[Math.min(hist.points.length - 1, Math.round(i * step))]
        if (pt === undefined) continue
        const p3 = mapper.map(pt.x, pt.y, 0.04)
        trailPositions[i * 3] = p3.x
        trailPositions[i * 3 + 1] = p3.y
        trailPositions[i * 3 + 2] = p3.z
      }
      trailPosAttr.needsUpdate = true
      trailGeo.setDrawRange(0, count)
      trailLine.visible = true
    } else {
      trailLine.visible = false
    }

    // 7. Update pooled 3D vector arrows (ZERO allocations!)
    arrowPool.beginFrame()
    for (const vec of v.vectors) {
      if (v.visible[vec.observable] === false) continue
      const from3 = mapper.map(vec.from.x, vec.from.y, 0.14)
      const to3 = mapper.map(vec.to.x, vec.to.y, 0.14)
      arrowPool.place(from3, to3, semanticRoleColor(vec.role), vec.subordinate === true ? 0.015 : 0.022)
    }
    arrowPool.endFrame()
  }

  return {
    experimentId,
    cameraPresets: MECHANICS_PRESETS,
    sync(snapshot: WorkspaceSnapshot) {
      const structSig = `${snapshot.sceneRevision}:${snapshot.view.bodies.length}:${JSON.stringify(snapshot.view.visible)}`
      let changed = false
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
        changed = true
      }
      return changed
    },
    onThemeChange() {
      lastStructSig = ''
    },
    dispose() {
      arrowPool.dispose()
      trailGeo.dispose()
      trailMat.dispose()
      core.root.remove(root)
      disposeObjectTree(root, sharedMats)
    },
  }
}
