/**
 * Flagship 3D Apparatus: Simple Pendulum (`simple-pendulum`).
 *
 * Crafted with the tactile laboratory precision of the reference studio,
 * harmonized with PhysicsOS's warm sunlit notebook light palette and charcoal
 * dark studio mode:
 * - Heavy beveled anodized-slate base + leveling feet + upright stainless rod
 * - Horizontal cantilevered cross-arm + machined brass conical pivot chuck
 * - Frosted acrylic semi-circular protractor (`0°–80°`, `≤5° 小摆角区`),
 *   live sweeping angle sector (sage-green in small-angle, amber in large-angle),
 *   and blue `±θ₀` rim markers
 * - Vertical graduated metric ruler with sliding sage-green `L` indicator bracket
 * - Braided cord, gleaming machined brass bob, vertical dashed plumb line,
 *   equilibrium ring, and `[−θ₀, +θ₀]` swing trajectory arc
 */

import * as THREE from 'three'
import {
  createLabelSprite,
  createProtractorTexture,
  createVerticalRulerTexture,
  type StudioPalette,
} from '../materials.ts'
import { classifyAngleRegime, DEG_TO_RAD } from '../pendulum-physics.ts'
import { disposeObjectTree, type CameraPresetSpec } from '../studio-core.ts'
import type { GeminiSceneBuildContext, GeminiSceneController, PendulumLiveInput } from './types.ts'
import type { WorkspaceSnapshot } from '../../../physics/workspace-runtime.ts'

const STAND_X = -0.92
const PIVOT_X = 0
const PIVOT_Y = 2.74
const PROTRACTOR_RADIUS = 0.56
const RULER_X = 0.86
const RULER_MAX_M = 2.6
const VISUAL_SCALE = 0.88 // 1.0 m -> 0.88 3D units so L=2.50 m still clears the floor gracefully

const DEFAULT_PRESETS: readonly CameraPresetSpec[] = [
  { id: 'iso', label: '立体视角', position: [2.85, 2.18, 4.65], target: [-0.04, 1.44, 0.0] },
  { id: 'front', label: '正视图', position: [0.0, 1.56, 5.15], target: [-0.02, 1.44, 0.0] },
  { id: 'protractor', label: '刻度特写', position: [0.16, 2.42, 1.66], target: [0.0, 2.42, 0.0] },
  { id: 'bob', label: '摆球特写', position: [1.05, 1.48, 1.65], target: [0.0, 1.45, 0.0] },
]

export function createPendulumScene(ctx: GeminiSceneBuildContext): GeminiSceneController {
  const { core } = ctx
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
    materials.ceramicWhite,
    materials.rubberMatte,
    materials.frostedAcrylic,
    materials.cordDark,
  ])

  let currentLength = 1.0
  let currentInitAngleDeg = 5
  let lastBuiltArcAngle = -1
  let lastBuiltArcLength = -1

  // ---------------- 1. Retort Stand Base & Feet ----------------
  const standGroup = new THREE.Group()
  root.add(standGroup)

  const baseSlab = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.09, 0.86), materials.anodizedSlate)
  baseSlab.position.set(STAND_X + 0.24, 0.065, 0)
  baseSlab.castShadow = true
  baseSlab.receiveShadow = true
  standGroup.add(baseSlab)

  const baseBevel = new THREE.Mesh(new THREE.BoxGeometry(1.34, 0.03, 0.78), materials.slateAccent)
  baseBevel.position.set(STAND_X + 0.24, 0.125, 0)
  baseBevel.castShadow = true
  baseBevel.receiveShadow = true
  standGroup.add(baseBevel)

  // 4 matte rubber feet
  const footGeo = new THREE.CylinderGeometry(0.048, 0.055, 0.024, 16)
  for (const fx of [-0.56, 0.56]) {
    for (const fz of [-0.32, 0.32]) {
      const foot = new THREE.Mesh(footGeo, materials.rubberMatte)
      foot.position.set(STAND_X + 0.24 + fx, 0.012, fz)
      standGroup.add(foot)
    }
  }

  // Spirit level bubble badge on base
  const levelRing = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.06, 0.018, 24), materials.brushedSteel)
  levelRing.position.set(STAND_X + 0.72, 0.145, 0.22)
  standGroup.add(levelRing)
  const levelDot = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.02, 24), materials.sageAccent)
  levelDot.position.set(STAND_X + 0.72, 0.148, 0.22)
  standGroup.add(levelDot)

  // Upright collar & stainless steel mast
  const baseCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.108, 0.12, 24), materials.slateAccent)
  baseCollar.position.set(STAND_X, 0.18, 0)
  baseCollar.castShadow = true
  standGroup.add(baseCollar)

  const uprightH = PIVOT_Y + 0.14
  const uprightRod = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.034, uprightH, 24), materials.brushedSteel)
  uprightRod.position.set(STAND_X, 0.14 + uprightH / 2, 0)
  uprightRod.castShadow = true
  standGroup.add(uprightRod)

  const topCap = new THREE.Mesh(new THREE.SphereGeometry(0.042, 20, 16), materials.polishedChrome)
  topCap.position.set(STAND_X, 0.14 + uprightH, 0)
  standGroup.add(topCap)

  // Boss-head clamp + horizontal cantilever cross-arm
  const clampBlock = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, 0.14), materials.anodizedSlate)
  clampBlock.position.set(STAND_X, PIVOT_Y + 0.06, 0)
  clampBlock.castShadow = true
  standGroup.add(clampBlock)

  const thumbScrew = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.08, 20), materials.machinedBrass)
  thumbScrew.rotation.z = Math.PI / 2
  thumbScrew.position.set(STAND_X - 0.11, PIVOT_Y + 0.06, 0)
  standGroup.add(thumbScrew)

  const armLen = Math.abs(PIVOT_X - STAND_X) + 0.24
  const crossArm = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, armLen, 20), materials.brushedSteel)
  crossArm.rotation.z = Math.PI / 2
  crossArm.position.set(STAND_X + armLen / 2 - 0.06, PIVOT_Y + 0.06, 0)
  crossArm.castShadow = true
  standGroup.add(crossArm)

  const armEndCap = new THREE.Mesh(new THREE.SphereGeometry(0.03, 16, 12), materials.polishedChrome)
  armEndCap.position.set(STAND_X + armLen - 0.06, PIVOT_Y + 0.06, 0)
  standGroup.add(armEndCap)

  // Conical brass pivot chuck right above (0, PIVOT_Y, 0)
  const pivotHousing = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.056, 0.08, 24), materials.anodizedSlate)
  pivotHousing.position.set(PIVOT_X, PIVOT_Y + 0.06, 0)
  pivotHousing.castShadow = true
  standGroup.add(pivotHousing)

  const pivotCone = new THREE.Mesh(new THREE.ConeGeometry(0.038, 0.065, 24), materials.machinedBrass)
  pivotCone.rotation.x = Math.PI
  pivotCone.position.set(PIVOT_X, PIVOT_Y + 0.015, 0)
  standGroup.add(pivotCone)

  const pivotPin = new THREE.Mesh(new THREE.SphereGeometry(0.016, 16, 12), materials.polishedChrome)
  pivotPin.position.set(PIVOT_X, PIVOT_Y, 0)
  standGroup.add(pivotPin)

  // ---------------- 2. Frosted Acrylic Protractor & Sweeping Angle Wedge ----------------
  let protractorTex = createProtractorTexture(core.getPalette())
  const protractorMat = new THREE.MeshBasicMaterial({
    map: protractorTex,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  const protractorPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(PROTRACTOR_RADIUS * 2.18, PROTRACTOR_RADIUS * 1.19),
    protractorMat,
  )
  // Align texture center (cx=512, cy=44 of 1024x560) with PIVOT_Y
  protractorPlane.position.set(PIVOT_X, PIVOT_Y - PROTRACTOR_RADIUS * 0.502, -0.045)
  root.add(protractorPlane)

  // Pre-allocated dynamic sweeping angle sector (0 -> theta) — ZERO per-frame allocations!
  const MAX_WEDGE_SEGS = 48
  const wedgePositions = new Float32Array((MAX_WEDGE_SEGS + 2) * 3)
  const wedgeIndices: number[] = []
  for (let i = 1; i <= MAX_WEDGE_SEGS; i++) {
    wedgeIndices.push(0, i, i + 1)
  }
  const wedgeGeo = new THREE.BufferGeometry()
  const wedgePosAttr = new THREE.BufferAttribute(wedgePositions, 3)
  wedgePosAttr.setUsage(THREE.DynamicDrawUsage)
  wedgeGeo.setAttribute('position', wedgePosAttr)
  wedgeGeo.setIndex(wedgeIndices)
  wedgeGeo.setDrawRange(0, 0)

  const wedgeMat = new THREE.MeshBasicMaterial({
    color: core.getPalette().accentHex,
    transparent: true,
    opacity: 0.34,
    side: THREE.DoubleSide,
    depthWrite: false,
  })
  const wedgeMesh = new THREE.Mesh(wedgeGeo, wedgeMat)
  wedgeMesh.position.set(PIVOT_X, PIVOT_Y, -0.025)
  wedgeMesh.frustumCulled = false
  root.add(wedgeMesh)

  // ±θ₀ blue rim markers on the protractor
  const markerGeo = new THREE.SphereGeometry(0.019, 14, 12)
  const leftRimMarker = new THREE.Mesh(markerGeo, materials.blueAccent)
  const rightRimMarker = new THREE.Mesh(markerGeo, materials.blueAccent)
  root.add(leftRimMarker, rightRimMarker)

  // ---------------- 3. Vertical Metric Ruler + Sliding L Indicator ----------------
  const rulerHeight = RULER_MAX_M * VISUAL_SCALE
  let rulerTex = createVerticalRulerTexture(core.getPalette(), RULER_MAX_M)
  const rulerFaceMat = new THREE.MeshStandardMaterial({
    map: rulerTex,
    roughness: 0.45,
    metalness: 0.06,
  })
  const rulerBar = new THREE.Mesh(new THREE.BoxGeometry(0.22, rulerHeight, 0.028), [
    materials.anodizedSlate,
    materials.anodizedSlate,
    materials.anodizedSlate,
    materials.anodizedSlate,
    rulerFaceMat,
    materials.anodizedSlate,
  ])
  rulerBar.position.set(RULER_X, PIVOT_Y - rulerHeight / 2, -0.06)
  rulerBar.castShadow = true
  root.add(rulerBar)

  const rulerStandBase = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.05, 0.28), materials.anodizedSlate)
  rulerStandBase.position.set(RULER_X, 0.025, -0.06)
  root.add(rulerStandBase)

  const rulerPost = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, PIVOT_Y, 12), materials.brushedSteel)
  rulerPost.position.set(RULER_X + 0.12, PIVOT_Y / 2, -0.06)
  root.add(rulerPost)

  // Sliding L indicator pointer & dashed horizontal guide
  const sliderGroup = new THREE.Group()
  root.add(sliderGroup)
  const sliderTab = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.055, 0.052), materials.sageAccent)
  sliderTab.position.set(RULER_X - 0.02, 0, -0.04)
  sliderGroup.add(sliderTab)
  const sliderTip = new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.08, 12), materials.sageAccent)
  sliderTip.rotation.z = Math.PI / 2
  sliderTip.position.set(RULER_X - 0.19, 0, -0.04)
  sliderGroup.add(sliderTip)

  const lGuideMat = new THREE.LineDashedMaterial({
    color: core.getPalette().accentHex,
    dashSize: 0.05,
    gapSize: 0.04,
    transparent: true,
    opacity: 0.65,
  })
  const lGuideLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0.08, 0, -0.02),
      new THREE.Vector3(RULER_X - 0.22, 0, -0.02),
    ]),
    lGuideMat,
  )
  lGuideLine.computeLineDistances()
  sliderGroup.add(lGuideLine)

  let lSprite = createLabelSprite('L = 1.00 m', core.getPalette(), { scale: 0.46 })
  lSprite.position.set(RULER_X - 0.34, 0.16, 0.06)
  sliderGroup.add(lSprite)
  let lastLSpriteText = 'L = 1.00 m'

  // ---------------- 4. Plumb Line, Equilibrium Ring & Swing Trajectory Arc ----------------
  const plumbMat = new THREE.LineDashedMaterial({
    color: core.getPalette().dark ? 0x9bb5a4 : 0x5c7365,
    dashSize: 0.06,
    gapSize: 0.05,
    transparent: true,
    opacity: 0.62,
  })
  const plumbGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(PIVOT_X, PIVOT_Y, -0.01),
    new THREE.Vector3(PIVOT_X, PIVOT_Y - 1.0 * VISUAL_SCALE, -0.01),
  ])
  const plumbLine = new THREE.Line(plumbGeo, plumbMat)
  plumbLine.computeLineDistances()
  root.add(plumbLine)

  const eqRing = new THREE.Mesh(new THREE.TorusGeometry(0.095, 0.011, 14, 36), materials.sageAccent)
  eqRing.position.set(PIVOT_X, PIVOT_Y - 1.0 * VISUAL_SCALE, -0.01)
  root.add(eqRing)

  const swingArcMat = new THREE.LineBasicMaterial({
    color: core.getPalette().accentHex,
    transparent: true,
    opacity: 0.52,
  })
  const swingArc = new THREE.Line(new THREE.BufferGeometry(), swingArcMat)
  root.add(swingArc)

  // ---------------- 5. Dynamic Pendulum String & Machined Brass Bob ----------------
  const pendulumPivotGroup = new THREE.Group()
  pendulumPivotGroup.position.set(PIVOT_X, PIVOT_Y, 0)
  root.add(pendulumPivotGroup)

  const stringMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0085, 1, 12), materials.cordDark)
  stringMesh.castShadow = true
  pendulumPivotGroup.add(stringMesh)

  const bobGroup = new THREE.Group()
  pendulumPivotGroup.add(bobGroup)

  const bobRadius = 0.088
  const bobSphere = new THREE.Mesh(new THREE.SphereGeometry(bobRadius, 36, 28), materials.machinedBrass)
  bobSphere.castShadow = true
  bobSphere.receiveShadow = true
  bobGroup.add(bobSphere)

  const bobEyelet = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.006, 10, 20), materials.polishedChrome)
  bobEyelet.position.y = bobRadius + 0.012
  bobGroup.add(bobEyelet)

  const bobCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.036, 0.022, 20), materials.machinedBrass)
  bobCollar.position.y = bobRadius - 0.004
  bobGroup.add(bobCollar)

  // Floor projection shadow marker directly beneath bob
  const floorMarker = new THREE.Mesh(
    new THREE.RingGeometry(0.045, 0.068, 28),
    new THREE.MeshBasicMaterial({
      color: core.getPalette().accentHex,
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
    }),
  )
  floorMarker.rotation.x = -Math.PI / 2
  floorMarker.position.y = 0.004
  root.add(floorMarker)

  // Zero-allocation in-place update of dynamic sweeping wedge geometry (0 -> theta)
  const updateWedge = (thetaRad: number, initAngleDeg: number) => {
    const absTheta = Math.min(Math.abs(thetaRad), 85 * DEG_TO_RAD)
    const regime = classifyAngleRegime(initAngleDeg)
    const palette = core.getPalette()
    wedgeMat.color.setHex(regime === 'large' ? palette.warnHex : palette.accentHex)
    wedgeMat.opacity = regime === 'large' ? 0.36 : 0.32

    if (absTheta < 0.003) {
      wedgeMesh.visible = false
      return
    }
    wedgeMesh.visible = true
    const segs = Math.min(MAX_WEDGE_SEGS, Math.max(8, Math.ceil((absTheta * 180) / Math.PI / 2)))
    const r = PROTRACTOR_RADIUS * 0.92
    wedgePositions[0] = 0
    wedgePositions[1] = 0
    wedgePositions[2] = 0
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * thetaRad
      const offset = (i + 1) * 3
      wedgePositions[offset] = Math.sin(a) * r
      wedgePositions[offset + 1] = -Math.cos(a) * r
      wedgePositions[offset + 2] = 0
    }
    wedgePosAttr.needsUpdate = true
    wedgeGeo.setDrawRange(0, segs * 3)
  }

  const updateArcAndMarkers = (lengthM: number, initAngleDeg: number) => {
    if (
      Math.abs(lengthM - lastBuiltArcLength) < 1e-4 &&
      Math.abs(initAngleDeg - lastBuiltArcAngle) < 1e-3
    ) {
      return
    }
    lastBuiltArcLength = lengthM
    lastBuiltArcAngle = initAngleDeg

    const visualL = Math.max(0.18, Math.min(2.45, lengthM * VISUAL_SCALE))
    const rad0 = Math.min(80, Math.max(1, initAngleDeg)) * DEG_TO_RAD

    // Update ±θ₀ rim markers
    const rimR = PROTRACTOR_RADIUS * 0.975
    rightRimMarker.position.set(
      PIVOT_X + Math.sin(rad0) * rimR,
      PIVOT_Y - Math.cos(rad0) * rimR,
      -0.02,
    )
    leftRimMarker.position.set(
      PIVOT_X - Math.sin(rad0) * rimR,
      PIVOT_Y - Math.cos(rad0) * rimR,
      -0.02,
    )

    // Update swing arc geometry
    const arcPts: THREE.Vector3[] = []
    const steps = 64
    for (let i = 0; i <= steps; i++) {
      const a = -rad0 + (i / steps) * (2 * rad0)
      arcPts.push(new THREE.Vector3(PIVOT_X + Math.sin(a) * visualL, PIVOT_Y - Math.cos(a) * visualL, -0.015))
    }
    swingArc.geometry.dispose()
    swingArc.geometry = new THREE.BufferGeometry().setFromPoints(arcPts)

    // Update plumb line and equilibrium ring
    plumbLine.geometry.dispose()
    plumbLine.geometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(PIVOT_X, PIVOT_Y, -0.01),
      new THREE.Vector3(PIVOT_X, PIVOT_Y - visualL, -0.01),
    ])
    plumbLine.computeLineDistances()
    eqRing.position.set(PIVOT_X, PIVOT_Y - visualL, -0.01)

    // Update vertical ruler slider position & label
    sliderGroup.position.y = PIVOT_Y - visualL
    const nextLabel = `L = ${lengthM.toFixed(2)} m`
    if (nextLabel !== lastLSpriteText) {
      lastLSpriteText = nextLabel
      sliderGroup.remove(lSprite)
      disposeObjectTree(lSprite)
      lSprite = createLabelSprite(nextLabel, core.getPalette(), { scale: 0.46 })
      lSprite.position.set(RULER_X - 0.34, 0.16, 0.06)
      sliderGroup.add(lSprite)
    }

    // Update string & bob offset
    const cordLen = Math.max(0.06, visualL - bobRadius)
    stringMesh.scale.set(1, cordLen, 1)
    stringMesh.position.y = -cordLen / 2
    bobGroup.position.y = -visualL
  }

  let lastDrawnTheta = Number.NaN
  let lastDrawnLength = Number.NaN
  let lastDrawnInitDeg = Number.NaN

  return {
    experimentId: ctx.experimentId,
    cameraPresets: DEFAULT_PRESETS,
    sync(snapshot: WorkspaceSnapshot, _elapsed: number, pendulum?: PendulumLiveInput) {
      let thetaRad = 0
      let lengthM = currentLength
      let initAngleDeg = currentInitAngleDeg

      if (pendulum !== undefined) {
        thetaRad = pendulum.state.theta
        lengthM = pendulum.params.length
        initAngleDeg = pendulum.params.initialAngleDeg
      } else if (snapshot.view.pendulum !== undefined) {
        const p = snapshot.view.pendulum
        const dx = p.bob.x - p.pivot.x
        const dy = p.pivot.y - p.bob.y
        thetaRad = Math.atan2(dx, Math.max(1e-4, dy))
        lengthM = Math.max(0.2, Math.min(2.5, p.length))
        initAngleDeg = Math.max(2, Math.abs(thetaRad) * (180 / Math.PI))
      }

      if (
        Math.abs(thetaRad - lastDrawnTheta) < 1e-6 &&
        Math.abs(lengthM - lastDrawnLength) < 1e-5 &&
        Math.abs(initAngleDeg - lastDrawnInitDeg) < 1e-4
      ) {
        return false
      }
      lastDrawnTheta = thetaRad
      lastDrawnLength = lengthM
      lastDrawnInitDeg = initAngleDeg

      currentLength = lengthM
      currentInitAngleDeg = initAngleDeg

      updateArcAndMarkers(lengthM, initAngleDeg)
      pendulumPivotGroup.rotation.z = thetaRad
      updateWedge(thetaRad, initAngleDeg)

      const visualL = Math.max(0.18, Math.min(2.45, lengthM * VISUAL_SCALE))
      floorMarker.position.x = PIVOT_X + Math.sin(thetaRad) * visualL
      return true
    },
    onThemeChange(palette: StudioPalette) {
      lastDrawnTheta = Number.NaN
      const nextP = createProtractorTexture(palette)
      protractorMat.map = nextP
      protractorMat.needsUpdate = true
      protractorTex.dispose()
      protractorTex = nextP

      const nextR = createVerticalRulerTexture(palette, RULER_MAX_M)
      rulerFaceMat.map = nextR
      rulerFaceMat.needsUpdate = true
      rulerTex.dispose()
      rulerTex = nextR

      plumbMat.color.setHex(palette.dark ? 0x9bb5a4 : 0x5c7365)
      swingArcMat.color.setHex(palette.accentHex)
      lGuideMat.color.setHex(palette.accentHex)
      ;(floorMarker.material as THREE.MeshBasicMaterial).color.setHex(palette.accentHex)

      sliderGroup.remove(lSprite)
      disposeObjectTree(lSprite)
      lSprite = createLabelSprite(lastLSpriteText, palette, { scale: 0.46 })
      lSprite.position.set(RULER_X - 0.34, 0.16, 0.06)
      sliderGroup.add(lSprite)
    },
    resolvePreset(presetId: string) {
      const visualL = Math.max(0.18, Math.min(2.45, currentLength * VISUAL_SCALE))
      const bobY = Math.max(0.32, PIVOT_Y - visualL)
      if (presetId === 'bob') {
        return {
          id: 'bob',
          label: '摆球特写',
          position: [1.02, bobY + 0.14, 1.55],
          target: [0, bobY, 0],
        }
      }
      return DEFAULT_PRESETS.find(p => p.id === presetId)
    },
    dispose() {
      core.root.remove(root)
      disposeObjectTree(root, sharedMats)
    },
  }
}
