/**
 * Bespoke 60 FPS Three.js PBR 3D Studio Scenes for the 5 Classic High-School
 * Dynamic Equilibrium Models (`dynamic-eq-*`).
 *
 * Left stage: physically accurate 3D apparatus + live 3D force arrows (G, F₁, F₂).
 * Right stage: synchronized real-time 3D Closed Force Vector Triangle
 * (plus fixed-direction ray / similar △OAB highlight / exact Auxiliary Circumcircle!).
 */

import * as THREE from 'three'
import type { WorkspaceSnapshot } from '../../../physics/workspace-runtime.ts'
import {
  defaultDynamicEquilibriumParams,
  isDynamicEquilibriumId,
  solveDynamicEquilibrium,
  type DynamicEquilibriumId,
  type DynamicEquilibriumParams,
  type DynamicEquilibriumSolution,
  type Vec2,
} from '../../../physics/dynamic-equilibrium-model.ts'
import { createLabelSprite } from '../materials.ts'
import {
  createVectorArrow3D,
  disposeObjectTree,
  type CameraPresetSpec,
} from '../studio-core.ts'
import type { GeminiSceneBuildContext, GeminiSceneController } from './types.ts'

const EQ_PRESETS: readonly CameraPresetSpec[] = [
  { id: 'front', label: '正视图（对照图解）', position: [0.04, 1.56, 9.35], target: [0.04, 1.48, 0] },
  { id: 'iso', label: '立体视角', position: [1.65, 2.75, 9.05], target: [0.04, 1.45, 0] },
  { id: 'apparatus', label: '装置特写', position: [-1.22, 1.52, 4.95], target: [-1.22, 1.42, 0] },
  { id: 'triangle', label: '力三角形特写', position: [1.34, 1.54, 4.55], target: [1.34, 1.48, 0] },
]

const DEG = Math.PI / 180
const COLOR_G = 0xdc3b3b
const COLOR_F1 = 0x2563eb
const COLOR_F2 = 0x15803d
const COLOR_GOLD = 0xd97706

function readParamsFromSnapshot(
  id: DynamicEquilibriumId,
  snapshot: WorkspaceSnapshot,
): DynamicEquilibriumParams {
  const base = defaultDynamicEquilibriumParams(id)
  const params = snapshot.inspector.flatMap(s => s.parameters ?? [])
  const choices = snapshot.inspector.flatMap(s => s.choices ?? [])
  const num = (pid: string, fallback: number): number =>
    params.find(p => p.id === pid)?.value ?? fallback
  const sweepChoice = choices.find(c => c.id === 'liveKnotSweep')?.value

  return {
    mass: num('mass', base.mass),
    thetaDeg: num('thetaDeg', base.thetaDeg),
    betaDeg: num('betaDeg', base.betaDeg),
    alphaDeg: num('alphaDeg', base.alphaDeg),
    spanD: num('spanD', base.spanD),
    ropeL: num('ropeL', base.ropeL),
    heightDiff: num('heightDiff', base.heightDiff),
    liveKnotSweep: sweepChoice === 'span' ? 'span' : 'height',
    radiusR: num('radiusR', base.radiusR),
    pulleyH: num('pulleyH', base.pulleyH),
    phiDeg: num('phiDeg', base.phiDeg),
    gammaDeg: num('gammaDeg', base.gammaDeg),
    phi1Deg: num('phi1Deg', base.phi1Deg),
  }
}

function addRodBetween(
  parent: THREE.Group,
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  material: THREE.Material,
): void {
  const diff = b.clone().sub(a)
  const len = diff.length()
  if (len < 0.005) return
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, 12), material)
  cyl.position.copy(a).add(b).multiplyScalar(0.5)
  cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), diff.divideScalar(len))
  cyl.castShadow = true
  parent.add(cyl)
}

function addDashedSegment(
  parent: THREE.Group,
  a: THREE.Vector3,
  b: THREE.Vector3,
  color: number,
  opacity = 0.65,
): void {
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([a, b]),
    new THREE.LineDashedMaterial({ color, dashSize: 0.08, gapSize: 0.05, transparent: true, opacity }),
  )
  line.computeLineDistances()
  parent.add(line)
}

function addForceWithLabel(
  parent: THREE.Group,
  origin: THREE.Vector3,
  vecN: Vec2,
  scale: number,
  color: number,
  label: string,
  palette: ReturnType<GeminiSceneBuildContext['core']['getPalette']>,
  z = 0.24,
): void {
  const dx = vecN.x * scale
  const dy = vecN.y * scale
  const len = Math.hypot(dx, dy)
  if (len < 0.06) return
  const start = new THREE.Vector3(origin.x, origin.y, z)
  const end = new THREE.Vector3(origin.x + dx, origin.y + dy, z)
  parent.add(createVectorArrow3D(start, end, color, 0.025))

  const dir = new THREE.Vector3(dx / len, dy / len, 0)
  const sp = createLabelSprite(label, palette, {
    accent: `#${color.toString(16).padStart(6, '0')}`,
    scale: 0.48,
  })
  sp.position.copy(end).addScaledVector(dir, 0.24)
  sp.position.z = z + 0.08
  parent.add(sp)
}

function addHangingWeight(
  parent: THREE.Group,
  knot: THREE.Vector3,
  massKg: number,
  materials: GeminiSceneBuildContext['core']['materials'],
): void {
  const cordBottom = new THREE.Vector3(knot.x, knot.y - 0.26, knot.z)
  addRodBetween(parent, knot, cordBottom, 0.011, materials.brushedSteel)

  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.055, 0.014, 10, 18), materials.polishedChrome)
  ring.position.copy(knot)
  parent.add(ring)

  const r = 0.11 + Math.min(0.06, massKg * 0.008)
  const weight = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.06, 0.23, 22), materials.machinedBrass)
  weight.position.set(knot.x, cordBottom.y - 0.115, knot.z)
  weight.castShadow = true
  parent.add(weight)
}

/**
 * Right-side synchronized 3D Closed Force Vector Triangle (+ Auxiliary Circle / Fixed-Direction Ray).
 * Visually shows G + F₁ + F₂ = 0 closing at every angle and highlights exact extrema!
 */
function buildVectorTrianglePanel(
  parent: THREE.Group,
  sol: DynamicEquilibriumSolution,
  materials: GeminiSceneBuildContext['core']['materials'],
  palette: ReturnType<GeminiSceneBuildContext['core']['getPalette']>,
): void {
  const boardCenter = new THREE.Vector3(1.34, 1.54, -0.1)
  const boardW = 2.16
  const boardH = 2.28

  // Frosted acrylic vector analysis board
  const board = new THREE.Mesh(
    new THREE.BoxGeometry(boardW, boardH, 0.05),
    materials.frostedAcrylic,
  )
  board.position.copy(boardCenter)
  parent.add(board)

  const border = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(boardW, boardH, 0.055)),
    new THREE.LineBasicMaterial({ color: palette.accentHex, transparent: true, opacity: 0.42 }),
  )
  border.position.copy(boardCenter)
  parent.add(border)

  const panelTitle =
    sol.id === 'dynamic-eq-aux-circle'
      ? '外接辅助圆 · 拉密定理'
      : sol.id === 'dynamic-eq-similar-triangle'
        ? '相似力三角形（~ △OAB）'
        : sol.id === 'dynamic-eq-live-knot'
          ? '等腰力三角形（T₁ = T₂）'
          : '动态闭合力三角形（图解法）'
  const titleLbl = createLabelSprite(panelTitle, palette, { scale: 0.54 })
  titleLbl.position.set(boardCenter.x, boardCenter.y + boardH / 2 + 0.24, 0.06)
  parent.add(titleLbl)

  // Compute circumcircle first (if aux-circle model) so both triangle AND circle fit 100% inside board
  const { o, a, b } = sol.triangle
  let circumData: { ux: number; uy: number; rN: number } | null = null
  if (sol.id === 'dynamic-eq-aux-circle' && sol.auxCircle !== undefined) {
    const ax = o.x
    const ay = o.y
    const bx = a.x
    const by = a.y
    const cx = b.x
    const cy = b.y
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    if (Math.abs(d) > 1e-6) {
      const ux =
        ((ax * ax + ay * ay) * (by - cy) +
          (bx * bx + by * by) * (cy - ay) +
          (cx * cx + cy * cy) * (ay - by)) /
        d
      const uy =
        ((ax * ax + ay * ay) * (cx - bx) +
          (bx * bx + by * by) * (ax - cx) +
          (cx * cx + cy * cy) * (bx - ax)) /
        d
      circumData = { ux, uy, rN: Math.hypot(ux - ax, uy - ay) }
    }
  }

  const rawPts = [o, a, b]
  const minX = circumData
    ? Math.min(...rawPts.map(p => p.x), circumData.ux - circumData.rN)
    : Math.min(...rawPts.map(p => p.x))
  const maxX = circumData
    ? Math.max(...rawPts.map(p => p.x), circumData.ux + circumData.rN)
    : Math.max(...rawPts.map(p => p.x))
  const minY = circumData
    ? Math.min(...rawPts.map(p => p.y), circumData.uy - circumData.rN)
    : Math.min(...rawPts.map(p => p.y))
  const maxY = circumData
    ? Math.max(...rawPts.map(p => p.y), circumData.uy + circumData.rN)
    : Math.max(...rawPts.map(p => p.y))
  const spanX = Math.max(maxX - minX, 1)
  const spanY = Math.max(maxY - minY, 1)
  const forceScale = Math.min(1.42 / spanX, 1.56 / spanY)
  const midX = (minX + maxX) / 2
  const midY = (minY + maxY) / 2

  const z = 0.06
  const toBoard = (pt: Vec2): THREE.Vector3 =>
    new THREE.Vector3(
      boardCenter.x + (pt.x - midX) * forceScale,
      boardCenter.y + (pt.y - midY) * forceScale,
      z,
    )

  const pO = toBoard(o)
  const pA = toBoard(a)
  const pB = toBoard(b)

  // 1. Auxiliary Circumcircle for Model 5 (`dynamic-eq-aux-circle`)
  if (circumData) {
    const cCenter = toBoard({ x: circumData.ux, y: circumData.uy })
    const cRadius = circumData.rN * forceScale
    if (cRadius > 0.14 && cRadius < 0.96) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(cRadius, 0.013, 8, 64),
        new THREE.MeshBasicMaterial({ color: COLOR_GOLD, transparent: true, opacity: 0.78 }),
      )
      ring.position.set(cCenter.x, cCenter.y, z - 0.02)
      parent.add(ring)
    }
  }

  // 2. Fixed-direction ray & shortest perpendicular guide for Model 1 & Model 2 (图解法!)
  if (sol.id === 'dynamic-eq-baffle' || sol.id === 'dynamic-eq-rope-rotate') {
    const f1Len = Math.hypot(sol.f1.vector.x, sol.f1.vector.y)
    if (f1Len > 1e-5) {
      const ux = sol.f1.vector.x / f1Len
      const uy = sol.f1.vector.y / f1Len
      const curLen = pB.distanceTo(pA)
      const rayLen = Math.min(curLen + 0.42, 1.72)
      const rayEnd = new THREE.Vector3(pA.x + ux * rayLen, pA.y + uy * rayLen, z - 0.01)
      addDashedSegment(parent, pA, rayEnd, COLOR_F1, 0.54)

      // Projection of O onto the F1 ray -> exact perpendicular minimum point for F2!
      const tProj = (pO.x - pA.x) * ux + (pO.y - pA.y) * uy
      const pFoot = new THREE.Vector3(pA.x + ux * tProj, pA.y + uy * tProj, z - 0.01)
      addDashedSegment(parent, pFoot, pO, COLOR_GOLD, 0.8)

      const minDot = new THREE.Mesh(
        new THREE.SphereGeometry(0.032, 12, 10),
        new THREE.MeshBasicMaterial({ color: COLOR_GOLD }),
      )
      minDot.position.copy(pFoot)
      parent.add(minDot)
    }
  }

  // 3. Draw the 3 closed vector arrows: G (O→A), F₁ (A→B), F₂ (B→O)
  parent.add(createVectorArrow3D(pO, pA, COLOR_G, 0.022))
  parent.add(createVectorArrow3D(pA, pB, COLOR_F1, 0.022))
  parent.add(createVectorArrow3D(pB, pO, COLOR_F2, 0.022))

  // Midpoint labels on triangle edges
  const addEdgeLabel = (from: THREE.Vector3, to: THREE.Vector3, text: string, colorHex: string, offset: Vec2) => {
    const mid = from.clone().add(to).multiplyScalar(0.5)
    const sp = createLabelSprite(text, palette, { accent: colorHex, scale: 0.42 })
    sp.position.set(mid.x + offset.x, mid.y + offset.y, z + 0.08)
    parent.add(sp)
  }
  addEdgeLabel(pO, pA, `G=${sol.gravity.toFixed(1)}N`, '#dc3b3b', { x: -0.34, y: 0 })
  addEdgeLabel(pA, pB, `${sol.f1.symbol}=${sol.f1.magnitude.toFixed(1)}N`, '#2563eb', { x: 0.24, y: -0.1 })
  addEdgeLabel(pB, pO, `${sol.f2.symbol}=${sol.f2.magnitude.toFixed(1)}N`, '#15803d', { x: 0.22, y: 0.16 })

  // Equilibrium check badge at bottom of vector board
  const eqBadge = createLabelSprite('ΣF = G + F₁ + F₂ = 0（首尾闭合）', palette, { scale: 0.42 })
  eqBadge.position.set(boardCenter.x, boardCenter.y - boardH / 2 - 0.18, 0.06)
  parent.add(eqBadge)
}

export function createDynamicEquilibriumScene(ctx: GeminiSceneBuildContext): GeminiSceneController {
  const { core, experimentId } = ctx
  const { materials } = core
  const modelId: DynamicEquilibriumId = isDynamicEquilibriumId(experimentId)
    ? experimentId
    : 'dynamic-eq-baffle'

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

  // Continuous studio laboratory base plinth
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(5.5, 0.14, 2.2), materials.anodizedSlate)
  plinth.position.set(0.04, 0.07, 0)
  plinth.castShadow = true
  plinth.receiveShadow = true
  root.add(plinth)

  const dynamicGroup = new THREE.Group()
  root.add(dynamicGroup)

  let lastSig = ''

  const rebuild = (snapshot: WorkspaceSnapshot) => {
    const palette = core.getPalette()
    const params = readParamsFromSnapshot(modelId, snapshot)
    const sol = solveDynamicEquilibrium(modelId, params)

    disposeObjectTree(dynamicGroup, sharedMats)

    const appScale =
      sol.id === 'dynamic-eq-live-knot'
        ? 0.72
        : sol.id === 'dynamic-eq-similar-triangle' || sol.id === 'dynamic-eq-aux-circle'
          ? 0.76
          : 0.78
    const ox =
      sol.id === 'dynamic-eq-baffle'
        ? -0.82
        : sol.id === 'dynamic-eq-rope-rotate'
          ? -1.35
          : sol.id === 'dynamic-eq-similar-triangle'
            ? -1.32
            : -1.24
    const oy =
      sol.id === 'dynamic-eq-baffle'
        ? 0.56
        : sol.id === 'dynamic-eq-aux-circle'
          ? 0.64
          : sol.id === 'dynamic-eq-rope-rotate'
            ? 0.46
            : sol.id === 'dynamic-eq-live-knot'
              ? 0.34
              : 0.24
    const toWorld = (pt: Vec2, z = 0): THREE.Vector3 =>
      new THREE.Vector3(ox + pt.x * appScale, oy + pt.y * appScale, z)
    const forceScale = 0.88 / Math.max(sol.gravity, sol.f1.magnitude, sol.f2.magnitude, 1)

    // ---- Model 1: Smooth Incline + Rotating Baffle ----
    if (sol.id === 'dynamic-eq-baffle') {
      const hinge = toWorld(sol.anchors['hinge']!)
      const slopeTop = toWorld(sol.anchors['slopeTop']!)
      const baffleTip = toWorld(sol.anchors['baffleTip']!)
      const ballP = toWorld(sol.bodyPos)

      // Solid extruded triangular incline wedge resting on plinth top (y = 0.14)
      const wedgeBaseY = 0.14
      const wedgeShape = new THREE.Shape()
      wedgeShape.moveTo(slopeTop.x, wedgeBaseY)
      wedgeShape.lineTo(hinge.x, wedgeBaseY)
      wedgeShape.lineTo(hinge.x, hinge.y)
      wedgeShape.lineTo(slopeTop.x, slopeTop.y)
      wedgeShape.closePath()
      const wedgeGeo = new THREE.ExtrudeGeometry(wedgeShape, { depth: 0.62, bevelEnabled: false })
      wedgeGeo.translate(0, 0, -0.31)
      const wedge = new THREE.Mesh(wedgeGeo, materials.slateAccent)
      wedge.castShadow = true
      wedge.receiveShadow = true
      dynamicGroup.add(wedge)

      // Smooth polished rail surface along incline
      addRodBetween(dynamicGroup, slopeTop, hinge, 0.024, materials.brushedSteel)

      // Hinged rotating translucent baffle plate
      const baffleDiff = baffleTip.clone().sub(hinge)
      const baffleLen = baffleDiff.length()
      const baffleMid = hinge.clone().add(baffleTip).multiplyScalar(0.5)
      const bafflePlate = new THREE.Mesh(new THREE.BoxGeometry(0.048, baffleLen, 0.62), materials.opticalGlass)
      bafflePlate.position.copy(baffleMid)
      bafflePlate.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), baffleDiff.clone().normalize())
      dynamicGroup.add(bafflePlate)
      const baffleEdge = new THREE.Mesh(new THREE.BoxGeometry(0.054, baffleLen, 0.04), materials.warmCopper)
      baffleEdge.position.set(baffleMid.x, baffleMid.y, 0.31)
      baffleEdge.quaternion.copy(bafflePlate.quaternion)
      dynamicGroup.add(baffleEdge)

      // Chrome hinge pin
      const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.054, 0.72, 18), materials.polishedChrome)
      pin.rotation.x = Math.PI / 2
      pin.position.copy(hinge)
      dynamicGroup.add(pin)

      // Smooth brass sphere
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.28 * appScale, 28, 22), materials.machinedBrass)
      ball.position.copy(ballP)
      ball.castShadow = true
      dynamicGroup.add(ball)

      const angLbl = createLabelSprite(`θ=${params.thetaDeg.toFixed(0)}° · β=${params.betaDeg.toFixed(0)}°`, palette, { scale: 0.44 })
      angLbl.position.set((slopeTop.x + hinge.x) * 0.5, wedgeBaseY + 0.24, 0.36)
      dynamicGroup.add(angLbl)

      // Place arrows cleanly in front of wedge front face (z = 0.31) so G is never occluded
      addForceWithLabel(dynamicGroup, ballP, sol.fg.vector, forceScale, COLOR_G, `G=${sol.gravity.toFixed(1)}N`, palette, 0.42)
      addForceWithLabel(dynamicGroup, ballP, sol.f1.vector, forceScale, COLOR_F1, `N₁=${sol.f1.magnitude.toFixed(1)}N`, palette, 0.42)
      addForceWithLabel(dynamicGroup, ballP, sol.f2.vector, forceScale, COLOR_F2, `N₂=${sol.f2.magnitude.toFixed(1)}N`, palette, 0.42)
    }

    // ---- Model 2: Fixed Rope OA + Rotating Pull Force F ----
    else if (sol.id === 'dynamic-eq-rope-rotate') {
      const knot = toWorld(sol.bodyPos)
      const aPos = toWorld(sol.anchors['anchorA']!)
      const bPos = toWorld(sol.anchors['anchorB']!)

      // Overhead gantry beam + side upright column grounded on plinth
      const beamW = 2.05
      const beamX = ox + 0.1
      const beam = new THREE.Mesh(new THREE.BoxGeometry(beamW, 0.11, 0.38), materials.anodizedSlate)
      beam.position.set(beamX, aPos.y + 0.055, 0)
      beam.castShadow = true
      dynamicGroup.add(beam)

      const colX = beamX - beamW / 2 + 0.08
      const colH = aPos.y - 0.14
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.042, colH, 14), materials.brushedSteel)
      col.position.set(colX, 0.14 + colH / 2, -0.06)
      dynamicGroup.add(col)

      const clampA = new THREE.Mesh(new THREE.SphereGeometry(0.055, 14, 12), materials.polishedChrome)
      clampA.position.copy(aPos)
      dynamicGroup.add(clampA)

      // Vertical reference line through knot
      addDashedSegment(
        dynamicGroup,
        new THREE.Vector3(knot.x, knot.y, -0.02),
        new THREE.Vector3(knot.x, aPos.y, -0.02),
        0x64748b,
        0.55,
      )

      // Fixed rope OA and rotating pull rope OB
      addRodBetween(dynamicGroup, aPos, knot, 0.017, materials.blueAccent)
      addRodBetween(dynamicGroup, knot, bPos, 0.017, materials.sageAccent)

      const gripB = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.19, 14), materials.warmCopper)
      gripB.position.copy(bPos)
      gripB.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), bPos.clone().sub(knot).normalize())
      dynamicGroup.add(gripB)

      addHangingWeight(dynamicGroup, knot, params.mass, materials)

      const angLbl = createLabelSprite(`θ=${params.thetaDeg.toFixed(0)}° · α=${params.alphaDeg.toFixed(0)}°`, palette, { scale: 0.46 })
      angLbl.position.set(beamX, aPos.y + 0.28, 0.12)
      dynamicGroup.add(angLbl)

      addForceWithLabel(dynamicGroup, knot, sol.fg.vector, forceScale, COLOR_G, `G=${sol.gravity.toFixed(1)}N`, palette, 0.24)
      addForceWithLabel(dynamicGroup, knot, sol.f1.vector, forceScale, COLOR_F1, `T_A=${sol.f1.magnitude.toFixed(1)}N`, palette, 0.24)
      addForceWithLabel(dynamicGroup, knot, sol.f2.vector, forceScale, COLOR_F2, `F=${sol.f2.magnitude.toFixed(1)}N`, palette, 0.24)
    }

    // ---- Model 3: Live-Knot Clothesline (Smooth Pulley Hook) ----
    else if (sol.id === 'dynamic-eq-live-knot') {
      const aPos = toWorld(sol.anchors['anchorA']!)
      const bPos = toWorld(sol.anchors['anchorB']!)
      const knot = toWorld(sol.bodyPos)
      const poleH = Math.max(aPos.y, bPos.y) + 0.26 - 0.14

      // Left & right vertical steel poles grounded on plinth
      for (const px of [aPos.x, bPos.x]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.042, poleH, 16), materials.brushedSteel)
        pole.position.set(px, 0.14 + poleH / 2, 0)
        pole.castShadow = true
        dynamicGroup.add(pole)
      }

      // Clamps A (fixed) & B (sliding collar)
      const clampA = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.072, 0.11, 16), materials.slateAccent)
      clampA.position.copy(aPos)
      const clampB = new THREE.Mesh(new THREE.CylinderGeometry(0.076, 0.076, 0.12, 16), materials.warmCopper)
      clampB.position.copy(bPos)
      dynamicGroup.add(clampA, clampB)

      const lblA = createLabelSprite('固定端 A', palette, { scale: 0.42 })
      lblA.position.set(aPos.x, aPos.y + 0.26, 0.12)
      const lblB = createLabelSprite(`滑动端 B (h=${params.heightDiff >= 0 ? '+' : ''}${params.heightDiff.toFixed(2)}m)`, palette, { accent: '#d97706', scale: 0.42 })
      lblB.position.set(bPos.x, bPos.y + 0.28, 0.12)
      dynamicGroup.add(lblA, lblB)

      // Taut two-segment rope passing over smooth pulley wheel
      addRodBetween(dynamicGroup, aPos, knot, 0.016, materials.warmCopper)
      addRodBetween(dynamicGroup, knot, bPos, 0.016, materials.warmCopper)

      const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.072, 0.02, 12, 24), materials.polishedChrome)
      wheel.position.copy(knot)
      dynamicGroup.add(wheel)

      // Vertical bisector through live knot showing equal angles θ₁ = θ₂
      addDashedSegment(
        dynamicGroup,
        new THREE.Vector3(knot.x, knot.y, -0.02),
        new THREE.Vector3(knot.x, Math.max(aPos.y, bPos.y), -0.02),
        0x64748b,
        0.55,
      )

      addHangingWeight(dynamicGroup, knot, params.mass, materials)

      addForceWithLabel(dynamicGroup, knot, sol.fg.vector, forceScale, COLOR_G, `G=${sol.gravity.toFixed(1)}N`, palette, 0.24)
      addForceWithLabel(dynamicGroup, knot, sol.f1.vector, forceScale, COLOR_F1, `T₁=${sol.f1.magnitude.toFixed(1)}N`, palette, 0.24)
      addForceWithLabel(dynamicGroup, knot, sol.f2.vector, forceScale, COLOR_F2, `T₂=${sol.f2.magnitude.toFixed(1)}N`, palette, 0.24)
    }

    // ---- Model 4: Smooth Hemisphere + Overhead Pulley (Similar Triangle △OAB) ----
    else if (sol.id === 'dynamic-eq-similar-triangle') {
      const centerO = toWorld(sol.anchors['centerO']!)
      const pulleyA = toWorld(sol.anchors['pulleyA']!)
      const ballB = toWorld(sol.bodyPos)
      const r3d = params.radiusR * appScale

      // Translucent smooth hemisphere dome
      const hemiGeo = new THREE.SphereGeometry(r3d, 36, 20, 0, Math.PI * 2, 0, Math.PI / 2)
      const hemiMat = new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        roughness: 0.2,
        metalness: 0.12,
        transparent: true,
        opacity: 0.34,
        side: THREE.DoubleSide,
      })
      const hemi = new THREE.Mesh(hemiGeo, hemiMat)
      hemi.position.copy(centerO)
      dynamicGroup.add(hemi)

      // Base rim ring of hemisphere
      const rim = new THREE.Mesh(new THREE.TorusGeometry(r3d, 0.02, 10, 48), materials.brushedSteel)
      rim.rotation.x = Math.PI / 2
      rim.position.copy(centerO)
      dynamicGroup.add(rim)

      // Vertical mast behind hemisphere supporting fixed pulley A
      const mastX = centerO.x - r3d - 0.18
      const mastH = pulleyA.y - 0.14
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, mastH, 14), materials.anodizedSlate)
      mast.position.set(mastX, 0.14 + mastH / 2, -0.06)
      dynamicGroup.add(mast)
      addRodBetween(
        dynamicGroup,
        new THREE.Vector3(mastX, pulleyA.y, -0.06),
        new THREE.Vector3(pulleyA.x, pulleyA.y, -0.06),
        0.026,
        materials.anodizedSlate,
      )

      const pulleyWheel = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.022, 12, 24), materials.polishedChrome)
      pulleyWheel.position.copy(pulleyA)
      dynamicGroup.add(pulleyWheel)

      // Highlighted Geometric Similar Triangle △OAB in gold!
      addRodBetween(dynamicGroup, centerO, pulleyA, 0.014, materials.amberAccent)
      addRodBetween(dynamicGroup, centerO, ballB, 0.014, materials.amberAccent)
      addRodBetween(dynamicGroup, pulleyA, ballB, 0.017, materials.warmCopper)

      // Smooth brass ball on hemisphere surface
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.115, 24, 18), materials.machinedBrass)
      ball.position.copy(ballB)
      ball.castShadow = true
      dynamicGroup.add(ball)

      const lblO = createLabelSprite('球心 O', palette, { accent: '#d97706', scale: 0.4 })
      lblO.position.set(centerO.x - 0.24, centerO.y + 0.16, 0.25)
      const lblA = createLabelSprite('定滑轮 A', palette, { accent: '#d97706', scale: 0.42 })
      lblA.position.set(pulleyA.x + 0.38, pulleyA.y + 0.1, 0.12)
      dynamicGroup.add(lblO, lblA)

      addForceWithLabel(dynamicGroup, ballB, sol.fg.vector, forceScale, COLOR_G, `G=${sol.gravity.toFixed(1)}N`, palette, 0.28)
      addForceWithLabel(dynamicGroup, ballB, sol.f1.vector, forceScale, COLOR_F1, `N=${sol.f1.magnitude.toFixed(1)}N(恒定)`, palette, 0.28)
      addForceWithLabel(dynamicGroup, ballB, sol.f2.vector, forceScale, COLOR_F2, `T=${sol.f2.magnitude.toFixed(1)}N`, palette, 0.28)
    }

    // ---- Model 5: Constant-Angle Coupled Ropes (Auxiliary Circle / Lami's Theorem) ----
    else {
      const knot = toWorld(sol.bodyPos)
      const aPos = toWorld(sol.anchors['anchorA']!)
      const bPos = toWorld(sol.anchors['anchorB']!)
      const trackR = 1.38 * appScale

      // Circular precision rail raised cleanly above plinth + grounded support stand
      const rail = new THREE.Mesh(new THREE.TorusGeometry(trackR, 0.025, 12, 64), materials.brushedSteel)
      rail.position.copy(knot)
      dynamicGroup.add(rail)

      const standTopY = knot.y - trackR
      if (standTopY > 0.15) {
        const standH = standTopY - 0.14
        const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.065, standH, 16), materials.anodizedSlate)
        stand.position.set(knot.x, 0.14 + standH / 2, 0)
        dynamicGroup.add(stand)
      }

      // Two coupled sliding clamps on rail maintaining exact angle γ
      const sliderA = new THREE.Mesh(new THREE.SphereGeometry(0.068, 16, 12), materials.blueAccent)
      sliderA.position.copy(aPos)
      const sliderB = new THREE.Mesh(new THREE.SphereGeometry(0.068, 16, 12), materials.sageAccent)
      sliderB.position.copy(bPos)
      dynamicGroup.add(sliderA, sliderB)

      // Highlighted constant-angle sector between OA and OB
      const startAng = Math.PI / 2 - (params.gammaDeg - params.phi1Deg) * DEG
      const sweepAng = params.gammaDeg * DEG
      const sectorGeo = new THREE.CircleGeometry(0.46, 28, startAng, sweepAng)
      const sector = new THREE.Mesh(
        sectorGeo,
        new THREE.MeshBasicMaterial({ color: COLOR_GOLD, transparent: true, opacity: 0.24, side: THREE.DoubleSide }),
      )
      sector.position.set(knot.x, knot.y, -0.02)
      dynamicGroup.add(sector)

      addRodBetween(dynamicGroup, aPos, knot, 0.016, materials.blueAccent)
      addRodBetween(dynamicGroup, bPos, knot, 0.016, materials.sageAccent)
      addHangingWeight(dynamicGroup, knot, params.mass, materials)

      const gammaLbl = createLabelSprite(`恒定夹角 γ = ${params.gammaDeg.toFixed(0)}°`, palette, { accent: '#d97706', scale: 0.46 })
      gammaLbl.position.set(knot.x, knot.y + 0.56, 0.14)
      dynamicGroup.add(gammaLbl)

      addForceWithLabel(dynamicGroup, knot, sol.fg.vector, forceScale, COLOR_G, `G=${sol.gravity.toFixed(1)}N`, palette, 0.24)
      addForceWithLabel(dynamicGroup, knot, sol.f1.vector, forceScale, COLOR_F1, `T₁=${sol.f1.magnitude.toFixed(1)}N`, palette, 0.24)
      addForceWithLabel(dynamicGroup, knot, sol.f2.vector, forceScale, COLOR_F2, `T₂=${sol.f2.magnitude.toFixed(1)}N`, palette, 0.24)
    }

    // ---- Synchronized Right-Side 3D Closed Force Vector Triangle / Auxiliary Circle ----
    buildVectorTrianglePanel(dynamicGroup, sol, materials, palette)
  }

  return {
    experimentId,
    cameraPresets: EQ_PRESETS,
    sync(snapshot: WorkspaceSnapshot) {
      const pSig = snapshot.inspector
        .flatMap(s => s.parameters ?? [])
        .map(p => `${p.id}:${p.value.toFixed(3)}`)
        .join('|')
      const cSig = snapshot.inspector
        .flatMap(s => s.choices ?? [])
        .map(c => `${c.id}:${c.value}`)
        .join('|')
      const sig = `${snapshot.sceneRevision}:${snapshot.clock.time.toFixed(3)}:${pSig}:${cSig}`
      if (sig !== lastSig) {
        lastSig = sig
        rebuild(snapshot)
        return true
      }
      return false
    },
    onThemeChange() {
      lastSig = ''
    },
    dispose() {
      core.root.remove(root)
      disposeObjectTree(root, sharedMats)
    },
  }
}
