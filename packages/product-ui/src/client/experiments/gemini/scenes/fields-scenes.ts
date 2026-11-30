/**
 * High-FPS Zero-Allocation 3D Apparatus Scenes for all 21 Electric, Magnetic,
 * Composite, Induction & Modern Physics Experiments:
 * - Electric (4): `point-charge`, `multi-point-charge`, `uniform-electric`, `parallel-plate`
 * - Magnetic (5): `straight-wire-field`, `solenoid-field`, `electromagnet`, `motor`, `magnetic-circular`
 * - Composite (6): `velocity-selector`, `mass-spectrometer`, `composite-eb`, `composite-ebg`, `multi-region-field`, `cyclotron`
 * - Induction (5): `induction-bar-motion`, `transformer`, `induction-double-bar-momentum`, `induction-double-bar-force`, `induction-flux-change`
 * - Modern (1): `photoelectric-effect`
 *
 * Static apparatus builds ONCE per `sceneRevision`; per-frame 60 FPS motion
 * mutates ONLY particle positions, motor rotor angle, induction rod sliding,
 * electron stream orbs, pre-allocated history trail vertices, and `VectorArrowPool`.
 */

import * as THREE from 'three'
import type { WorkspaceSnapshot } from '../../../physics/workspace-runtime.ts'
import { createLabelSprite } from '../materials.ts'
import {
  createHelicalSpring3D,
  createSceneMapper,
  createVectorArrow3D,
  disposeObjectTree,
  semanticRoleColor,
  VectorArrowPool,
  type CameraPresetSpec,
  type Scene2DTo3DMapper,
} from '../studio-core.ts'
import type { GeminiSceneBuildContext, GeminiSceneController } from './types.ts'

const FIELDS_PRESETS: readonly CameraPresetSpec[] = [
  { id: 'iso', label: '立体视角', position: [3.45, 2.42, 5.25], target: [0, 1.22, 0] },
  { id: 'front', label: '正视图', position: [0, 1.38, 5.6], target: [0, 1.22, 0] },
  { id: 'top', label: '俯视图', position: [0, 5.4, 1.5], target: [0, 0.9, 0] },
  { id: 'close', label: '核心特写', position: [1.55, 1.45, 2.45], target: [0, 1.18, 0] },
]

const MAX_TRAIL_PTS = 512

const VECTOR_SYMBOL_LABELS: Record<string, string> = {
  v: 'v',
  F_E: 'Fₑ',
  FE: 'Fₑ',
  F_B: 'F_B',
  FB: 'F_B',
  F_g: 'mg',
  Fg: 'mg',
  F_net: 'F合',
  Fnet: 'F合',
  F: 'F',
  a: 'a',
}

function addMagneticFieldGrid3D(
  parent: THREE.Group,
  cx: number,
  cy: number,
  w: number,
  h: number,
  z: number,
  direction: 'into-page' | 'out-of-page',
  spacingHint: number,
  palette: ReturnType<GeminiSceneBuildContext['core']['getPalette']>,
): void {
  const cols = Math.max(3, Math.min(7, Math.round(w / Math.max(0.45, spacingHint))))
  const rows = Math.max(2, Math.min(5, Math.round(h / Math.max(0.42, spacingHint))))
  const stepX = w / (cols + 0.4)
  const stepY = h / (rows + 0.4)
  const radius = Math.min(0.085, Math.min(stepX, stepY) * 0.24)
  const color = 0x2563eb
  const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.72 })
  const ringGeo = new THREE.TorusGeometry(radius, radius * 0.16, 8, 20)

  const markMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 })
  const dotGeo = direction === 'out-of-page' ? new THREE.SphereGeometry(radius * 0.36, 10, 8) : null
  const barGeo = direction === 'into-page' ? new THREE.BoxGeometry(radius * 1.4, radius * 0.24, 0.014) : null

  for (let ix = 0; ix < cols; ix++) {
    const x = cx - ((cols - 1) * stepX) / 2 + ix * stepX
    for (let iy = 0; iy < rows; iy++) {
      const y = cy - ((rows - 1) * stepY) / 2 + iy * stepY
      const ring = new THREE.Mesh(ringGeo, ringMat)
      ring.position.set(x, y, z)
      parent.add(ring)
      if (dotGeo !== null) {
        const dot = new THREE.Mesh(dotGeo, markMat)
        dot.position.set(x, y, z + 0.01)
        parent.add(dot)
      } else if (barGeo !== null) {
        const b1 = new THREE.Mesh(barGeo, markMat)
        b1.position.set(x, y, z + 0.008)
        b1.rotation.z = Math.PI / 4
        const b2 = new THREE.Mesh(barGeo, markMat)
        b2.position.set(x, y, z + 0.008)
        b2.rotation.z = -Math.PI / 4
        parent.add(b1, b2)
      }
    }
  }

  const bBadge = createLabelSprite(
    direction === 'out-of-page' ? 'B ⊙ 向外' : 'B ⊗ 向里',
    palette,
    { accent: '#2563eb', scale: 0.46 },
  )
  bBadge.position.set(cx + w / 2 - 0.46, cy + h / 2 - 0.18, z + 0.22)
  parent.add(bBadge)
}

function addElectricFieldGrid3D(
  parent: THREE.Group,
  cx: number,
  cy: number,
  w: number,
  h: number,
  z: number,
  dir: { readonly x: number; readonly y: number },
  spacingHint: number,
  palette: ReturnType<GeminiSceneBuildContext['core']['getPalette']>,
): void {
  const lenNorm = Math.hypot(dir.x, dir.y)
  if (lenNorm < 1e-6) return
  const ux = dir.x / lenNorm
  const uy = dir.y / lenNorm
  const vertical = Math.abs(uy) >= Math.abs(ux)

  const cols = vertical
    ? Math.max(4, Math.min(7, Math.round(w / Math.max(0.42, spacingHint))))
    : Math.max(2, Math.min(4, Math.round(w / Math.max(0.75, spacingHint))))
  const rows = vertical
    ? Math.max(1, Math.min(2, Math.round(h / 1.15)))
    : Math.max(3, Math.min(5, Math.round(h / Math.max(0.38, spacingHint))))

  const stepX = w / (cols + 0.35)
  const stepY = h / (rows + 0.35)
  const arrowLen = vertical
    ? Math.min(h * 0.72 / rows, 0.78)
    : Math.min(w * 0.72 / cols, 0.82)

  for (let ix = 0; ix < cols; ix++) {
    const x = cx - ((cols - 1) * stepX) / 2 + ix * stepX
    for (let iy = 0; iy < rows; iy++) {
      const y = cy - ((rows - 1) * stepY) / 2 + iy * stepY
      const start = new THREE.Vector3(x - (ux * arrowLen) / 2, y - (uy * arrowLen) / 2, z)
      const end = new THREE.Vector3(x + (ux * arrowLen) / 2, y + (uy * arrowLen) / 2, z)
      parent.add(createVectorArrow3D(start, end, 0xd97706, 0.012))
    }
  }

  const arrowChar = vertical ? (uy > 0 ? '↑' : '↓') : (ux > 0 ? '→' : '←')
  const eBadge = createLabelSprite(`E ${arrowChar}`, palette, { accent: '#d97706', scale: 0.46 })
  eBadge.position.set(cx - w / 2 + 0.42, cy + h / 2 - 0.18, z + 0.22)
  parent.add(eBadge)
}

export function createFieldsScene(ctx: GeminiSceneBuildContext): GeminiSceneController {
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
    materials.opticalGlass,
    materials.frostedAcrylic,
  ])

  const plinth = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.14, 2.6), materials.anodizedSlate)
  plinth.position.set(0, 0.07, 0)
  plinth.castShadow = true
  plinth.receiveShadow = true
  root.add(plinth)

  const apparatusGroup = new THREE.Group()
  root.add(apparatusGroup)

  const vectorLayer = new THREE.Group()
  root.add(vectorLayer)
  const arrowPool = new VectorArrowPool(vectorLayer)
  const vectorLabelSprites = new Map<string, THREE.Sprite>()

  const getVectorLabelSprite = (symbol: string, role: string): THREE.Sprite => {
    const key = `${symbol}:${role}`
    let sp = vectorLabelSprites.get(key)
    if (sp === undefined) {
      const text = VECTOR_SYMBOL_LABELS[symbol] ?? symbol
      const accentHex = `#${semanticRoleColor(role as never).toString(16).padStart(6, '0')}`
      sp = createLabelSprite(text, core.getPalette(), { accent: accentHex, scale: 0.44 })
      sp.visible = false
      vectorLayer.add(sp)
      vectorLabelSprites.set(key, sp)
    }
    return sp
  }

  // Pre-allocated dynamic particle history trail (0 allocations per frame!)
  const trailPositions = new Float32Array(MAX_TRAIL_PTS * 3)
  const trailGeo = new THREE.BufferGeometry()
  const trailPosAttr = new THREE.BufferAttribute(trailPositions, 3)
  trailPosAttr.setUsage(THREE.DynamicDrawUsage)
  trailGeo.setAttribute('position', trailPosAttr)
  trailGeo.setDrawRange(0, 0)
  const trailMat = new THREE.LineBasicMaterial({ color: 0xdc3b3b })
  const trailLine = new THREE.Line(trailGeo, trailMat)
  trailLine.frustumCulled = false
  root.add(trailLine)

  let cachedMapper: Scene2DTo3DMapper | null = null
  let electronOrbs: { mesh: THREE.Mesh; start: THREE.Vector3; end: THREE.Vector3; phase: number }[] = []
  let particleMeshes = new Map<string, THREE.Object3D>()
  let motorRotorGroup: THREE.Group | null = null
  let inductionBarMesh: THREE.Mesh | null = null
  let inductionPairBarMeshes = new Map<string, THREE.Mesh>()

  let lastStructSig = ''
  let lastFrameTime = Number.NaN

  const rebuildStructure = (snapshot: WorkspaceSnapshot) => {
    const v = snapshot.view
    const palette = core.getPalette()
    disposeObjectTree(apparatusGroup, sharedMats)
    electronOrbs = []
    particleMeshes = new Map()
    motorRotorGroup = null
    inductionBarMesh = null
    inductionPairBarMeshes = new Map()
    trailMat.color.setHex(palette.accentHex)

    const mapper = createSceneMapper(v.origin, v.extent, 5.3, 2.75, 0.28)
    cachedMapper = mapper

    // ---- 1. Photoelectric Effect Vacuum Tube ----
    if (v.photoelectricRig !== undefined) {
      const rig = v.photoelectricRig
      const cath = mapper.map(rig.cathodeAt.x, rig.cathodeAt.y, 0)
      const coll = mapper.map(rig.collectorAt.x, rig.collectorAt.y, 0)
      const src = mapper.map(rig.sourceAt.x, rig.sourceAt.y, 0)
      const halfH = Math.max(0.45, mapper.mapLen(rig.halfHeight))
      const mid = cath.clone().add(coll).multiplyScalar(0.5)
      const tubeLen = Math.max(2.2, cath.distanceTo(coll) + 1.1)

      const tube = new THREE.Mesh(
        new THREE.CylinderGeometry(halfH * 1.25, halfH * 1.25, tubeLen, 28, 1, true),
        materials.opticalGlass,
      )
      tube.rotation.z = Math.PI / 2
      tube.position.copy(mid)
      apparatusGroup.add(tube)

      const cathodePlate = new THREE.Mesh(new THREE.CylinderGeometry(halfH * 0.85, halfH * 0.85, 0.08, 22), materials.warmCopper)
      cathodePlate.rotation.z = Math.PI / 2
      cathodePlate.position.copy(cath)
      const collectorPlate = new THREE.Mesh(new THREE.CylinderGeometry(halfH * 0.72, halfH * 0.72, 0.08, 22), materials.brushedSteel)
      collectorPlate.rotation.z = Math.PI / 2
      collectorPlate.position.copy(coll)
      apparatusGroup.add(cathodePlate, collectorPlate)

      const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 0.34, 18), materials.anodizedSlate)
      lamp.position.copy(src)
      lamp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), cath.clone().sub(src).normalize())
      apparatusGroup.add(lamp)

      const beamLen = src.distanceTo(cath)
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.14, beamLen, 14),
        new THREE.MeshBasicMaterial({ color: 0x7c3aed, transparent: true, opacity: 0.42 }),
      )
      beam.position.copy(src).add(cath).multiplyScalar(0.5)
      beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), cath.clone().sub(src).normalize())
      apparatusGroup.add(beam)

      const hasCurrent = !rig.photocurrentText.startsWith('0.00 ') && !rig.photocurrentText.includes('= 0 ')
      if (hasCurrent) {
        const eGeo = new THREE.SphereGeometry(0.045, 10, 8)
        const eMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6, emissive: 0x3b82f6, emissiveIntensity: 0.7 })
        for (let i = 0; i < 9; i++) {
          const orb = new THREE.Mesh(eGeo, eMat)
          const yOff = ((i % 3) - 1) * halfH * 0.42
          const zOff = (Math.floor(i / 3) - 1) * 0.22
          const s = cath.clone().add(new THREE.Vector3(0.08, yOff, zOff))
          const e = coll.clone().add(new THREE.Vector3(-0.08, yOff, zOff))
          orb.position.copy(s)
          apparatusGroup.add(orb)
          electronOrbs.push({ mesh: orb, start: s, end: e, phase: i / 9 })
        }
      }

      const readout = createLabelSprite(`${rig.photocurrentText} · ${rig.stoppingPotentialText}`, palette, { scale: 0.65 })
      readout.position.set(mid.x, mid.y + halfH * 1.55, 0.1)
      apparatusGroup.add(readout)
      return
    }

    // ---- 2. Ideal Transformer ----
    if (v.transformerCore !== undefined) {
      const tc = v.transformerCore
      const from3 = mapper.map(tc.from.x, tc.from.y, 0)
      const to3 = mapper.map(tc.to.x, tc.to.y, 0)
      const mid = from3.clone().add(to3).multiplyScalar(0.5)
      const coreW = Math.max(2.6, from3.distanceTo(to3) + 0.8)
      const coreH = 1.65

      const topBar = new THREE.Mesh(new THREE.BoxGeometry(coreW, 0.26, 0.42), materials.slateAccent)
      topBar.position.set(mid.x, mid.y + coreH / 2, 0)
      const botBar = new THREE.Mesh(new THREE.BoxGeometry(coreW, 0.26, 0.42), materials.slateAccent)
      botBar.position.set(mid.x, mid.y - coreH / 2, 0)
      const leftLeg = new THREE.Mesh(new THREE.BoxGeometry(0.28, coreH, 0.42), materials.slateAccent)
      leftLeg.position.set(mid.x - coreW / 2 + 0.14, mid.y, 0)
      const rightLeg = new THREE.Mesh(new THREE.BoxGeometry(0.28, coreH, 0.42), materials.slateAccent)
      rightLeg.position.set(mid.x + coreW / 2 - 0.14, mid.y, 0)
      for (const b of [topBar, botBar, leftLeg, rightLeg]) {
        b.castShadow = true
        apparatusGroup.add(b)
      }

      for (const coil of v.transformerCoils ?? []) {
        const cx = coil.primary ? mid.x - coreW / 2 + 0.14 : mid.x + coreW / 2 - 0.14
        const turns = Math.max(5, Math.min(18, coil.turnsLoops))
        const helix = createHelicalSpring3D(
          new THREE.Vector3(cx, mid.y - coreH * 0.36, 0),
          new THREE.Vector3(cx, mid.y + coreH * 0.36, 0),
          turns,
          0.28,
          0.024,
          coil.primary ? materials.warmCopper : materials.machinedBrass,
        )
        apparatusGroup.add(helix)

        const lbl = createLabelSprite(`${coil.turnsText} · ${coil.voltageText}`, palette, { scale: 0.56 })
        lbl.position.set(cx + (coil.primary ? -0.78 : 0.78), mid.y + 0.18, 0.15)
        apparatusGroup.add(lbl)
      }

      const ratioLbl = createLabelSprite(`${tc.ratioText} · ${tc.powerText}`, palette, { scale: 0.62 })
      ratioLbl.position.set(mid.x, mid.y + coreH / 2 + 0.42, 0.1)
      apparatusGroup.add(ratioLbl)
      return
    }

    // ---- 3. Current-Magnetic Rigs ----
    if (v.currentWire !== undefined) {
      const cw = v.currentWire
      const at = mapper.map(cw.at.x, cw.at.y, 0)
      const board = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.06, 2.2), materials.frostedAcrylic)
      board.position.set(at.x, 1.15, 0)
      apparatusGroup.add(board)

      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 2.35, 20), materials.warmCopper)
      rod.position.set(at.x, 1.3, 0)
      rod.castShadow = true
      apparatusGroup.add(rod)

      apparatusGroup.add(
        createVectorArrow3D(
          new THREE.Vector3(at.x, cw.direction > 0 ? 1.55 : 2.25, 0.12),
          new THREE.Vector3(at.x, cw.direction > 0 ? 2.25 : 1.55, 0.12),
          0xdc3b3b,
          0.026,
        ),
      )

      for (const circle of v.currentFieldCircles ?? []) {
        const r = Math.max(0.25, mapper.mapLen(circle.radius))
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(r, circle.probe ? 0.022 : 0.014, 10, 44),
          circle.probe ? materials.sageAccent : materials.blueAccent,
        )
        ring.rotation.x = Math.PI / 2
        ring.position.set(at.x, 1.2, 0)
        apparatusGroup.add(ring)
      }

      const lbl = createLabelSprite(cw.currentText, palette, { scale: 0.56 })
      lbl.position.set(at.x, 2.58, 0)
      apparatusGroup.add(lbl)
      return
    }

    if (v.currentCoil !== undefined) {
      const cc = v.currentCoil
      const at = mapper.map(cc.at.x, cc.at.y, 0)
      const halfL = Math.max(0.9, mapper.mapLen(cc.halfLength))
      const r = Math.max(0.32, Math.min(0.65, mapper.mapLen(cc.radius)))
      apparatusGroup.add(
        createHelicalSpring3D(
          new THREE.Vector3(at.x - halfL, at.y, 0),
          new THREE.Vector3(at.x + halfL, at.y, 0),
          Math.max(8, Math.min(20, cc.loopCount)),
          r,
          0.028,
          materials.warmCopper,
        ),
      )

      if (v.currentCore !== undefined) {
        const coreBar = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.68, r * 0.68, halfL * 2.4, 22), materials.slateAccent)
        coreBar.rotation.z = Math.PI / 2
        coreBar.position.copy(at)
        coreBar.castShadow = true
        apparatusGroup.add(coreBar)

        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.68, 0.45), materials.brushedSteel)
        arm.position.set(at.x + cc.northPole * (halfL * 1.38), at.y, 0)
        arm.castShadow = true
        apparatusGroup.add(arm)

        const pullLbl = createLabelSprite(`${v.currentCore.pullText} · ${v.currentCore.heldMassText}`, palette, { scale: 0.56 })
        pullLbl.position.set(at.x + cc.northPole * (halfL * 1.38), at.y + 0.62, 0.1)
        apparatusGroup.add(pullLbl)
      }

      const nLbl = createLabelSprite('N', palette, { accent: '#dc3b3b', scale: 0.46 })
      nLbl.position.set(at.x + cc.northPole * (halfL + 0.34), at.y + r + 0.2, 0)
      const sLbl = createLabelSprite('S', palette, { accent: '#2563eb', scale: 0.46 })
      sLbl.position.set(at.x - cc.northPole * (halfL + 0.34), at.y + r + 0.2, 0)
      apparatusGroup.add(nLbl, sLbl)

      for (const fl of v.currentFieldLines ?? []) {
        if (fl.points.length < 2) continue
        const pts3 = fl.points.map(p => mapper.map(p.x, p.y, 0.04))
        const curve = new THREE.CatmullRomCurve3(pts3)
        apparatusGroup.add(
          new THREE.Mesh(
            new THREE.TubeGeometry(curve, Math.min(72, pts3.length * 2), fl.probe ? 0.018 : 0.011, 8, false),
            fl.probe ? materials.sageAccent : materials.blueAccent,
          ),
        )
      }
      return
    }

    if (v.currentRotor !== undefined) {
      const mr = v.currentRotor
      const at = mapper.map(mr.at.x, mr.at.y, 0)
      const nPole = new THREE.Mesh(new THREE.BoxGeometry(0.56, 1.35, 1.35), materials.crimsonAccent)
      nPole.position.set(at.x - 1.65, at.y, 0)
      nPole.castShadow = true
      const sPole = new THREE.Mesh(new THREE.BoxGeometry(0.56, 1.35, 1.35), materials.blueAccent)
      sPole.position.set(at.x + 1.65, at.y, 0)
      sPole.castShadow = true
      apparatusGroup.add(nPole, sPole)

      const rotor = new THREE.Group()
      rotor.position.copy(at)
      const armW = 1.6
      const armD = 1.2
      const sideGeo = new THREE.CylinderGeometry(0.045, 0.045, armD, 14)
      const leftBar = new THREE.Mesh(sideGeo, materials.warmCopper)
      leftBar.rotation.x = Math.PI / 2
      leftBar.position.x = -armW / 2
      const rightBar = new THREE.Mesh(sideGeo, materials.warmCopper)
      rightBar.rotation.x = Math.PI / 2
      rightBar.position.x = armW / 2
      const frontBar = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, armW, 12), materials.warmCopper)
      frontBar.rotation.z = Math.PI / 2
      frontBar.position.z = armD / 2
      const backBar = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, armW, 12), materials.warmCopper)
      backBar.rotation.z = Math.PI / 2
      backBar.position.z = -armD / 2
      rotor.add(leftBar, rightBar, frontBar, backBar)
      apparatusGroup.add(rotor)
      motorRotorGroup = rotor

      const lbl = createLabelSprite(`${mr.torqueText} · ${mr.forceText}`, palette, { scale: 0.62 })
      lbl.position.set(at.x, at.y + 1.28, 0.1)
      apparatusGroup.add(lbl)
      return
    }

    // ---- 4. Electromagnetic Induction Rigs ----
    if (v.inductionField !== undefined) {
      const inf = v.inductionField
      const p0 = mapper.map(inf.origin.x, inf.origin.y, 0)
      const w = Math.max(1.8, mapper.mapLen(inf.size.width))
      const h = Math.max(1.2, mapper.mapLen(inf.size.height))
      const cx = p0.x + w / 2
      const cy = p0.y + h / 2
      const fieldBox = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, 0.56),
        new THREE.MeshStandardMaterial({
          color: 0x3b82f6,
          transparent: true,
          opacity: 0.1,
          roughness: 0.3,
          depthWrite: false,
        }),
      )
      fieldBox.position.set(cx, cy, -0.06)
      apparatusGroup.add(fieldBox)
      addMagneticFieldGrid3D(
        apparatusGroup,
        cx,
        cy,
        w * 0.9,
        h * 0.85,
        -0.14,
        inf.marks === 'out' ? 'out-of-page' : 'into-page',
        0.55,
        palette,
      )
    }

    for (const rail of v.inductionRails ?? []) {
      const a = mapper.map(rail.from.x, rail.from.y, 0)
      const b = mapper.map(rail.to.x, rail.to.y, 0)
      const len = Math.max(0.2, a.distanceTo(b))
      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, len, 12), materials.brushedSteel)
      cyl.position.copy(a).add(b).multiplyScalar(0.5)
      cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize())
      apparatusGroup.add(cyl)
    }

    if (v.inductionBar !== undefined) {
      const len = Math.max(0.9, mapper.mapLen(v.inductionBar.length))
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, len, 18), materials.warmCopper)
      rod.castShadow = true
      apparatusGroup.add(rod)
      inductionBarMesh = rod
    }

    for (const bar of v.inductionPairBars ?? []) {
      const len = Math.max(0.9, mapper.mapLen(bar.length))
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, len, 18), materials.machinedBrass)
      rod.castShadow = true
      apparatusGroup.add(rod)
      inductionPairBarMeshes.set(bar.id, rod)
    }

    if (v.inductionCoil !== undefined) {
      const ic = v.inductionCoil
      const at = mapper.map(ic.at.x, ic.at.y, 0)
      const r = Math.max(0.45, mapper.mapLen(ic.diameter) / 2)
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.042, 14, 42), materials.warmCopper)
      ring.position.copy(at)
      ring.castShadow = true
      apparatusGroup.add(ring)
    }

    // ---- 5. Cyclotron Twin Copper D-Dees ----
    if (experimentId === 'cyclotron') {
      const deeShape = new THREE.Shape()
      deeShape.absarc(0, 0, 1.32, -Math.PI / 2, Math.PI / 2, false)
      deeShape.closePath()
      const deeGeo = new THREE.ExtrudeGeometry(deeShape, {
        depth: 0.24,
        bevelEnabled: true,
        bevelThickness: 0.018,
        bevelSize: 0.018,
      })
      deeGeo.translate(0, 0, -0.12)
      const deeMat = new THREE.MeshStandardMaterial({
        color: 0xc26d3a,
        metalness: 0.82,
        roughness: 0.28,
        transparent: true,
        opacity: 0.44,
        depthWrite: false,
      })
      const rightDee = new THREE.Mesh(deeGeo, deeMat)
      rightDee.position.set(0.08, 1.5, -0.05)
      const leftDee = new THREE.Mesh(deeGeo, deeMat)
      leftDee.rotation.z = Math.PI
      leftDee.position.set(-0.08, 1.5, -0.05)
      apparatusGroup.add(rightDee, leftDee)
    }

    // ---- 6. Composite Regions, Plates, E/B Field Visualizations, Point Charges & Trajectories ----
    const hasCompositeRegions = (v.compositeRegions?.length ?? 0) > 0
    for (const reg of v.compositeRegions ?? []) {
      const at = mapper.map(reg.at.x, reg.at.y, -0.08)
      const w = Math.max(0.4, mapper.mapLen(reg.width))
      const h = Math.max(0.8, mapper.mapLen(reg.height))
      const color = reg.kind === 'selector' ? 0x3c6249 : reg.kind === 'deflection' ? 0x2563eb : 0x94a3b8
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, 0.42),
        new THREE.MeshStandardMaterial({ color, transparent: true, opacity: 0.1, roughness: 0.3, depthWrite: false }),
      )
      box.position.copy(at)
      apparatusGroup.add(box)

      // Crisp wireframe border around the field region
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, 0.42)),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.34 }),
      )
      edges.position.copy(at)
      apparatusGroup.add(edges)

      // Real 3D Magnetic Field symbols (⊗ into-page / ⊙ out-of-page) inside region
      if (reg.magneticField !== undefined && v.visible.magneticField !== false) {
        addMagneticFieldGrid3D(
          apparatusGroup,
          at.x,
          at.y,
          w * 0.9,
          h * 0.84,
          -0.16,
          reg.magneticField.direction,
          Math.max(0.45, mapper.mapLen(reg.magneticField.spacing)),
          palette,
        )
      }

      // Real 3D Electric Field arrow array + polarity-aware parallel plates for selector region
      if (reg.electricField !== undefined && v.visible.electricField !== false) {
        const ef = reg.electricField
        addElectricFieldGrid3D(
          apparatusGroup,
          at.x,
          at.y,
          w * 0.88,
          h * 0.84,
          -0.06,
          ef.direction,
          Math.max(0.42, mapper.mapLen(ef.spacing)),
          palette,
        )

        if (reg.kind === 'selector') {
          const verticalE = Math.abs(ef.direction.y) >= Math.abs(ef.direction.x)
          const slitGap = Math.max(0.24, h * 0.18)
          const wallH = Math.max(0.18, (h - slitGap) / 2)
          if (verticalE) {
            const topPositive = ef.direction.y < 0 // E points down -> top plate is +
            const topPlate = new THREE.Mesh(
              new THREE.BoxGeometry(w + 0.08, 0.075, 0.62),
              topPositive ? materials.crimsonAccent : materials.blueAccent,
            )
            topPlate.position.set(at.x, at.y + h / 2 + 0.04, 0)
            topPlate.castShadow = true
            const botPlate = new THREE.Mesh(
              new THREE.BoxGeometry(w + 0.08, 0.075, 0.62),
              topPositive ? materials.blueAccent : materials.crimsonAccent,
            )
            botPlate.position.set(at.x, at.y - h / 2 - 0.04, 0)
            botPlate.castShadow = true
            apparatusGroup.add(topPlate, botPlate)

            const topSign = createLabelSprite(topPositive ? '+ 正极板' : '− 负极板', palette, {
              accent: topPositive ? '#dc3b3b' : '#2563eb',
              scale: 0.44,
            })
            topSign.position.set(at.x - w / 2 - 0.56, at.y + h / 2 + 0.08, 0.1)
            const botSign = createLabelSprite(topPositive ? '− 负极板' : '+ 正极板', palette, {
              accent: topPositive ? '#2563eb' : '#dc3b3b',
              scale: 0.44,
            })
            botSign.position.set(at.x - w / 2 - 0.56, at.y - h / 2 - 0.08, 0.1)
            apparatusGroup.add(topSign, botSign)

            // Entrance (S1) and Exit (S2) collimator slit baffles
            for (const sideX of [at.x - w / 2 - 0.09, at.x + w / 2 + 0.09]) {
              const upperWall = new THREE.Mesh(new THREE.BoxGeometry(0.055, wallH, 0.58), materials.anodizedSlate)
              upperWall.position.set(sideX, at.y + slitGap / 2 + wallH / 2, 0)
              const lowerWall = new THREE.Mesh(new THREE.BoxGeometry(0.055, wallH, 0.58), materials.anodizedSlate)
              lowerWall.position.set(sideX, at.y - slitGap / 2 - wallH / 2, 0)
              apparatusGroup.add(upperWall, lowerWall)
            }
          } else {
            // Horizontal E field: slit-perforated +/- accelerator plates so the beam aperture stays open
            const leftPositive = ef.direction.x > 0
            const leftMat = leftPositive ? materials.crimsonAccent : materials.blueAccent
            const rightMat = leftPositive ? materials.blueAccent : materials.crimsonAccent
            for (const [sideX, plateMat] of [
              [at.x - w / 2 - 0.05, leftMat],
              [at.x + w / 2 + 0.05, rightMat],
            ] as const) {
              const upperPlate = new THREE.Mesh(new THREE.BoxGeometry(0.07, wallH, 0.58), plateMat)
              upperPlate.position.set(sideX, at.y + slitGap / 2 + wallH / 2, 0)
              const lowerPlate = new THREE.Mesh(new THREE.BoxGeometry(0.07, wallH, 0.58), plateMat)
              lowerPlate.position.set(sideX, at.y - slitGap / 2 - wallH / 2, 0)
              apparatusGroup.add(upperPlate, lowerPlate)
            }

            const lSign = createLabelSprite(leftPositive ? '+ 极板' : '− 极板', palette, {
              accent: leftPositive ? '#dc3b3b' : '#2563eb',
              scale: 0.44,
            })
            lSign.position.set(at.x - w / 2 - 0.14, at.y + h / 2 + 0.28, 0.1)
            const rSign = createLabelSprite(leftPositive ? '− 极板' : '+ 极板', palette, {
              accent: leftPositive ? '#2563eb' : '#dc3b3b',
              scale: 0.44,
            })
            rSign.position.set(at.x + w / 2 + 0.14, at.y + h / 2 + 0.28, 0.1)
            apparatusGroup.add(lSign, rSign)
          }

          const axisPts = [
            new THREE.Vector3(at.x - w / 2 - 0.65, at.y, 0.01),
            new THREE.Vector3(at.x + w / 2 + 0.65, at.y, 0.01),
          ]
          const axisLine = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(axisPts),
            new THREE.LineDashedMaterial({ color: 0x64748b, dashSize: 0.09, gapSize: 0.07, transparent: true, opacity: 0.52 }),
          )
          axisLine.computeLineDistances()
          apparatusGroup.add(axisLine)

          const s1Lbl = createLabelSprite('狭缝 S₁', palette, { scale: 0.38 })
          s1Lbl.position.set(at.x - w / 2 - 0.14, at.y - h / 2 - 0.28, 0.1)
          const s2Lbl = createLabelSprite('狭缝 S₂', palette, { scale: 0.38 })
          s2Lbl.position.set(at.x + w / 2 + 0.14, at.y - h / 2 - 0.28, 0.1)
          apparatusGroup.add(s1Lbl, s2Lbl)
        }
      }

      const lbl = createLabelSprite(reg.label, palette, { scale: 0.44 })
      lbl.position.set(at.x, at.y + h / 2 + 0.32, 0.12)
      apparatusGroup.add(lbl)
    }

    // Global uniform E / B fields (e.g. magnetic-circular, uniform-electric, composite-eb, composite-ebg)
    if (!hasCompositeRegions && v.field !== undefined && v.visible.magneticField !== false) {
      addMagneticFieldGrid3D(
        apparatusGroup,
        0,
        1.5,
        4.6,
        2.3,
        -0.18,
        v.field.direction,
        Math.max(0.55, mapper.mapLen(v.field.spacing)),
        palette,
      )
    }
    if (!hasCompositeRegions && v.electricField !== undefined && v.visible.electricField !== false) {
      addElectricFieldGrid3D(
        apparatusGroup,
        0,
        1.5,
        4.4,
        2.15,
        -0.08,
        v.electricField.direction,
        Math.max(0.55, mapper.mapLen(v.electricField.spacing)),
        palette,
      )
    }

    for (const plate of v.plates ?? []) {
      const at = mapper.map(plate.at.x, plate.at.y, 0)
      const len = Math.max(1.2, mapper.mapLen(plate.length))
      const bar = new THREE.Mesh(
        new THREE.BoxGeometry(len, 0.09, 0.85),
        plate.sign === 'positive' ? materials.crimsonAccent : plate.sign === 'negative' ? materials.blueAccent : materials.brushedSteel,
      )
      bar.position.copy(at)
      bar.castShadow = true
      apparatusGroup.add(bar)
    }

    for (const src of v.pointChargeSources ?? []) {
      const at = mapper.map(src.at.x, src.at.y, 0)
      const r = Math.max(0.14, Math.min(0.28, mapper.mapLen(src.radius)))
      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(r, 24, 18),
        src.sign === 'positive' ? materials.crimsonAccent : materials.blueAccent,
      )
      sphere.position.copy(at)
      sphere.castShadow = true
      apparatusGroup.add(sphere)
      const signLbl = createLabelSprite(src.sign === 'positive' ? '+Q' : '−Q', palette, { scale: 0.42 })
      signLbl.position.set(at.x, at.y + r + 0.2, 0.08)
      apparatusGroup.add(signLbl)
    }

    for (const sl of v.fieldStreamlines ?? []) {
      if (sl.points.length < 2) continue
      const pts3 = sl.points.map(p => mapper.map(p.x, p.y, 0))
      apparatusGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts3),
          new THREE.LineBasicMaterial({ color: palette.accentHex, transparent: true, opacity: 0.56 }),
        ),
      )
    }

    for (const eq of v.equipotentials ?? []) {
      if (eq.points.length < 2) continue
      const pts3 = eq.points.map(p => mapper.map(p.x, p.y, -0.02))
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts3),
        new THREE.LineDashedMaterial({ color: 0xd97706, dashSize: 0.06, gapSize: 0.04, transparent: true, opacity: 0.55 }),
      )
      line.computeLineDistances()
      apparatusGroup.add(line)
    }

    // Full trajectory guide (history + predicted) so the entire path bends visibly across all timestamps
    if (v.visible.trajectory !== false) {
      const histPts = v.trajectories.find(t => t.kind === 'history')?.points ?? []
      const predPts = v.trajectories.find(t => t.kind === 'predicted')?.points ?? []
      const combined = [...histPts, ...predPts]
      if (combined.length >= 2) {
        const pts3: THREE.Vector3[] = []
        const stride = Math.max(1, Math.floor(combined.length / 480))
        for (let i = 0; i < combined.length; i += stride) {
          const p = combined[i]
          if (p !== undefined) pts3.push(mapper.map(p.x, p.y, 0.03))
        }
        const lastP = combined[combined.length - 1]
        if (lastP !== undefined) {
          const last3 = mapper.map(lastP.x, lastP.y, 0.03)
          if (pts3.length === 0 || pts3[pts3.length - 1]!.distanceToSquared(last3) > 1e-6) {
            pts3.push(last3)
          }
        }
        if (pts3.length >= 2) {
          const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(pts3),
            new THREE.LineDashedMaterial({
              color: palette.accentHex,
              dashSize: 0.08,
              gapSize: 0.045,
              transparent: true,
              opacity: 0.85,
            }),
          )
          line.computeLineDistances()
          apparatusGroup.add(line)
        }
      }
    }

    // ---- 7. Dynamic Charged Particles with +q / −q Sign Badge (built once, moved every frame!) ----
    for (const part of v.particles) {
      const group = new THREE.Group()
      const orb = new THREE.Mesh(
        new THREE.SphereGeometry(0.095, 22, 16),
        part.sign === 'positive' ? materials.crimsonAccent : materials.blueAccent,
      )
      orb.castShadow = true
      group.add(orb)
      const qLbl = createLabelSprite(part.sign === 'positive' ? '+q' : '−q', palette, {
        accent: part.sign === 'positive' ? '#dc3b3b' : '#2563eb',
        scale: 0.3,
      })
      qLbl.position.set(0, 0.19, 0.06)
      group.add(qLbl)
      apparatusGroup.add(group)
      particleMeshes.set(part.id, group)
    }
  }

  const updateDynamicFrame = (snapshot: WorkspaceSnapshot, elapsed: number): boolean => {
    const mapper = cachedMapper
    if (mapper === null) return false
    const v = snapshot.view
    let animated = false

    // 1. Streaming photoelectrons
    if (electronOrbs.length > 0) {
      for (const item of electronOrbs) {
        const u = (elapsed * 0.65 + item.phase) % 1
        item.mesh.position.lerpVectors(item.start, item.end, u)
      }
      animated = true
    }

    // 2. Motor rotor angle
    if (motorRotorGroup !== null && v.currentRotor !== undefined) {
      motorRotorGroup.rotation.z = v.currentRotor.angle
    }

    // 3. Induction sliding bar(s)
    if (inductionBarMesh !== null && v.inductionBar !== undefined) {
      inductionBarMesh.position.copy(mapper.map(v.inductionBar.at.x, v.inductionBar.at.y, 0.06))
    }
    for (const bar of v.inductionPairBars ?? []) {
      const mesh = inductionPairBarMeshes.get(bar.id)
      if (mesh !== undefined) {
        mesh.position.copy(mapper.map(bar.at.x, bar.at.y, 0.06))
      }
    }

    // 4. Charged particles
    for (const part of v.particles) {
      const orb = particleMeshes.get(part.id)
      if (orb !== undefined) {
        orb.position.copy(mapper.map(part.at.x, part.at.y, 0.06))
      }
    }

    // 5. History trajectory line (0 allocations)
    const hist = v.trajectories.find(t => t.kind === 'history')
    if (hist !== undefined && hist.points.length >= 2) {
      const count = Math.min(MAX_TRAIL_PTS, hist.points.length)
      const step = hist.points.length > MAX_TRAIL_PTS ? (hist.points.length - 1) / (MAX_TRAIL_PTS - 1) : 1
      for (let i = 0; i < count; i++) {
        const pt = hist.points[Math.min(hist.points.length - 1, Math.round(i * step))]
        if (pt === undefined) continue
        const p3 = mapper.map(pt.x, pt.y, 0.05)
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

    // 6. Pooled force & velocity arrows + live vector tip labels
    arrowPool.beginFrame()
    for (const sp of vectorLabelSprites.values()) sp.visible = false
    if (v.currentRotor !== undefined) {
      for (const f of v.currentRotor.forces) {
        arrowPool.place(mapper.map(f.from.x, f.from.y, 0.14), mapper.map(f.to.x, f.to.y, 0.14), 0x3c6249, 0.026)
      }
    }
    for (const fa of v.inductionForceArrows ?? []) {
      const a = mapper.map(fa.at.x, fa.at.y, 0.16)
      const l = Math.max(0.25, mapper.mapLen(fa.length))
      arrowPool.place(a, a.clone().add(new THREE.Vector3(fa.direction * l, 0, 0)), 0xd97706, 0.024)
    }
    for (const vec of v.vectors) {
      if (v.visible[vec.observable] === false) continue
      const from3 = mapper.map(vec.from.x, vec.from.y, 0.14)
      const to3 = mapper.map(vec.to.x, vec.to.y, 0.14)
      if (from3.distanceTo(to3) < 0.04) continue
      arrowPool.place(from3, to3, semanticRoleColor(vec.role), 0.02)
      if (vec.symbol) {
        const dir3 = to3.clone().sub(from3).normalize()
        const lbl = getVectorLabelSprite(vec.symbol, vec.role)
        lbl.position.copy(to3).addScaledVector(dir3, 0.16)
        lbl.position.z = 0.2
        lbl.visible = true
      }
    }
    arrowPool.endFrame()

    return animated
  }

  return {
    experimentId,
    cameraPresets: FIELDS_PRESETS,
    sync(snapshot: WorkspaceSnapshot, elapsed: number) {
      const v = snapshot.view
      const regSig = (v.compositeRegions ?? [])
        .map(r => `${r.id}:${r.electricField?.direction.x.toFixed(2) ?? ''},${r.electricField?.direction.y.toFixed(2) ?? ''}:${r.magneticField?.direction ?? ''}`)
        .join('|')
      const partSig = v.particles.map(p => `${p.id}:${p.sign}`).join(',')
      const globSig = `${v.electricField?.direction.x.toFixed(2) ?? ''},${v.electricField?.direction.y.toFixed(2) ?? ''}:${v.field?.direction ?? ''}`
      const structSig = `${snapshot.sceneRevision}:${partSig}:${regSig}:${globSig}:${JSON.stringify(v.visible)}`
      if (structSig !== lastStructSig) {
        lastStructSig = structSig
        rebuildStructure(snapshot)
        updateDynamicFrame(snapshot, elapsed)
        lastFrameTime = snapshot.clock.time
        return true
      }
      const timeChanged = snapshot.clock.time !== lastFrameTime
      if (timeChanged) lastFrameTime = snapshot.clock.time
      const animated = updateDynamicFrame(snapshot, elapsed)
      return timeChanged || animated
    },
    onThemeChange() {
      for (const sp of vectorLabelSprites.values()) {
        vectorLayer.remove(sp)
        disposeObjectTree(sp)
      }
      vectorLabelSprites.clear()
      lastStructSig = ''
    },
    dispose() {
      arrowPool.dispose()
      for (const sp of vectorLabelSprites.values()) {
        vectorLayer.remove(sp)
        disposeObjectTree(sp)
      }
      vectorLabelSprites.clear()
      trailGeo.dispose()
      trailMat.dispose()
      core.root.remove(root)
      disposeObjectTree(root, sharedMats)
    },
  }
}
