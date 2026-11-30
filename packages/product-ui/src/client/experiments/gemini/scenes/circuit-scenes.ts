/**
 * Bespoke 3D Electronics Breadboard Scenes for all 8 Circuit Experiments:
 * `series-circuit`, `parallel-circuit`, `mixed-circuit`, `short-circuit`,
 * `rheostat-circuit`, `va-resistance`, `bulb-power`, `emf-measurement`
 *
 * Renders physical 3D lab components mounted on a warm PhysicsOS electronics desk:
 * - DC voltage supply module with red/black binding posts
 * - Animated pivoting brass knife-switch (`closed` flag)
 * - Ceramic color-banded resistors & glowing glass incandescent lamps (`comp.glow`)
 * - Sliding coil rheostat with live movable brass wiper (`comp.sliderPosition`)
 * - Angled analog Ammeter (A) & Voltmeter (V) with live procedural dial needles
 * - 3D insulated wires + animated streaming glowing current pearls along `chargeFlows`
 */

import * as THREE from 'three'
import type { WorkspaceSnapshot } from '../../../physics/workspace-runtime.ts'
import { createLabelSprite, createMeterFaceTexture } from '../materials.ts'
import { disposeObjectTree, type CameraPresetSpec } from '../studio-core.ts'
import type { GeminiSceneBuildContext, GeminiSceneController } from './types.ts'

const CIRCUIT_PRESETS: readonly CameraPresetSpec[] = [
  { id: 'iso', label: '立体实验台', position: [3.1, 3.1, 3.85], target: [0, 0.35, 0] },
  { id: 'top', label: '电路俯视', position: [0, 5.4, 0.9], target: [0, 0.25, 0] },
  { id: 'front', label: '仪表正视', position: [0, 1.85, 4.65], target: [0, 0.45, 0] },
  { id: 'close', label: '元件特写', position: [1.55, 1.55, 2.15], target: [0, 0.38, 0] },
]

interface PearlTrack {
  readonly curve: THREE.CurvePath<THREE.Vector3>
  readonly current: number
  readonly pearls: readonly THREE.Mesh[]
}

export function createCircuitScene(ctx: GeminiSceneBuildContext): GeminiSceneController {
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
  ])

  // Warm laboratory circuit board tray
  const board = new THREE.Mesh(new THREE.BoxGeometry(6.0, 0.14, 4.1), materials.anodizedSlate)
  board.position.set(0, 0.07, 0)
  board.castShadow = true
  board.receiveShadow = true
  root.add(board)

  const deckMat = new THREE.MeshStandardMaterial({
    color: core.getPalette().dark ? 0x262c29 : 0xe9e6da,
    roughness: 0.78,
    metalness: 0.04,
  })
  const deck = new THREE.Mesh(new THREE.BoxGeometry(5.76, 0.03, 3.86), deckMat)
  deck.position.set(0, 0.155, 0)
  deck.receiveShadow = true
  root.add(deck)

  const dynamicGroup = new THREE.Group()
  root.add(dynamicGroup)

  let pearlTracks: PearlTrack[] = []
  let lastSig = ''
  const tmpPt = new THREE.Vector3()

  const rebuild = (snapshot: WorkspaceSnapshot) => {
    const v = snapshot.view
    const palette = core.getPalette()
    disposeObjectTree(dynamicGroup, sharedMats)
    pearlTracks = []

    const safeW = Math.max(1e-4, v.extent.width)
    const safeH = Math.max(1e-4, v.extent.height)
    const scale = Math.min(4.9 / safeW, 3.2 / safeH)
    const cx = v.origin.x + safeW / 2
    const cy = v.origin.y + safeH / 2
    const boardY = 0.18

    // Map 2D schematic (x, y) onto horizontal bench (x, boardY, -z)
    const toDesk = (x: number, y: number, lift = 0) =>
      new THREE.Vector3((x - cx) * scale, boardY + lift, -(y - cy) * scale)

    // ---- 1. Insulated 3D Circuit Wires ----
    for (const wire of v.circuitWires ?? []) {
      if (wire.points.length < 2) continue
      for (let i = 0; i < wire.points.length - 1; i++) {
        const pA = wire.points[i]
        const pB = wire.points[i + 1]
        if (pA === undefined || pB === undefined) continue
        const a = toDesk(pA.x, pA.y, 0.05)
        const b = toDesk(pB.x, pB.y, 0.05)
        const len = a.distanceTo(b)
        if (len < 0.004) continue
        const cyl = new THREE.Mesh(
          new THREE.CylinderGeometry(0.018, 0.018, len, 10),
          materials.warmCopper,
        )
        cyl.position.copy(a).add(b).multiplyScalar(0.5)
        cyl.quaternion.setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          b.clone().sub(a).normalize(),
        )
        cyl.castShadow = true
        dynamicGroup.add(cyl)
      }
    }

    // ---- 2. Brass Junction Binding Posts ----
    for (const junc of v.circuitJunctions ?? []) {
      const p = toDesk(junc.at.x, junc.at.y, 0.05)
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.048, 0.11, 14), materials.machinedBrass)
      post.position.copy(p)
      dynamicGroup.add(post)
    }

    // ---- 3. Circuit Components ----
    for (const comp of v.circuitComponents ?? []) {
      const group = new THREE.Group()
      group.position.copy(toDesk(comp.at.x, comp.at.y, 0))
      group.rotation.y = (comp.rotation * Math.PI) / 180

      // Common plinth pad
      const pad = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.06, 0.42), materials.slateAccent)
      pad.position.y = 0.03
      pad.castShadow = true
      group.add(pad)

      // Left/right binding terminals
      for (const tx of [-0.24, 0.24]) {
        const term = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.032, 0.09, 12), materials.machinedBrass)
        term.position.set(tx, 0.08, 0)
        group.add(term)
      }

      if (comp.kind === 'voltage_source') {
        const housing = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.34, 0.34), materials.anodizedSlate)
        housing.position.y = 0.22
        housing.castShadow = true
        group.add(housing)
        const posCap = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.08, 14), materials.crimsonAccent)
        posCap.position.set(0.14, 0.42, 0)
        const negCap = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.08, 14), materials.rubberMatte)
        negCap.position.set(-0.14, 0.42, 0)
        group.add(posCap, negCap)
      } else if (comp.kind === 'switch') {
        const pivot = new THREE.Group()
        pivot.position.set(-0.18, 0.11, 0)
        pivot.rotation.z = comp.closed === true ? 0 : 0.62
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.03, 0.05), materials.machinedBrass)
        blade.position.x = 0.18
        const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.12, 12), materials.crimsonAccent)
        handle.rotation.z = Math.PI / 2
        handle.position.set(0.38, 0.03, 0)
        pivot.add(blade, handle)
        group.add(pivot)
      } else if (comp.kind === 'ammeter' || comp.kind === 'voltmeter') {
        const isA = comp.kind === 'ammeter'
        const readingNum = Number.parseFloat((comp.reading ?? '0').replace(/[^0-9.-]/g, ''))
        const frac = Number.isFinite(readingNum) ? Math.min(1, Math.abs(readingNum) / (isA ? 3 : 12)) : 0.2
        const faceTex = createMeterFaceTexture(
          isA ? 'A' : 'V',
          comp.reading ?? (isA ? '0.00 A' : '0.00 V'),
          frac,
          palette,
          isA ? '#2563eb' : '#3c6249',
        )
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.28, 0.42), materials.anodizedSlate)
        body.position.y = 0.2
        body.castShadow = true
        group.add(body)
        // Always orient the sloped meter dial toward the front-top camera regardless of component wiring rotation
        const dialMount = new THREE.Group()
        dialMount.position.set(0, 0.355, 0)
        dialMount.rotation.y = -(comp.rotation * Math.PI) / 180
        const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.4), materials.slateAccent)
        bezel.rotation.x = 0.52
        const dial = new THREE.Mesh(
          new THREE.PlaneGeometry(0.36, 0.36),
          new THREE.MeshBasicMaterial({ map: faceTex }),
        )
        dial.rotation.x = -Math.PI / 2 + 0.52
        dial.position.set(0, 0.024, 0.01)
        dialMount.add(bezel, dial)
        group.add(dialMount)
      } else if (comp.kind === 'variable_resistor') {
        // Ceramic core wound with nichrome coil + movable brass slider
        const coil = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.46, 20), materials.warmCopper)
        coil.rotation.z = Math.PI / 2
        coil.position.y = 0.18
        coil.castShadow = true
        group.add(coil)
        const topRail = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.5, 12), materials.brushedSteel)
        topRail.rotation.z = Math.PI / 2
        topRail.position.y = 0.34
        group.add(topRail)
        const pos = Math.max(0, Math.min(1, comp.sliderPosition ?? 0.5))
        const wiper = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 0.16), materials.sageAccent)
        wiper.position.set(-0.2 + pos * 0.4, 0.34, 0)
        wiper.castShadow = true
        group.add(wiper)
      } else if (comp.glow !== undefined) {
        // Glowing glass incandescent bulb
        const glow = Math.max(0, Math.min(1, comp.glow))
        const socket = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 0.14, 20), materials.machinedBrass)
        socket.position.y = 0.12
        const bulb = new THREE.Mesh(
          new THREE.SphereGeometry(0.17, 24, 18),
          new THREE.MeshStandardMaterial({
            color: glow > 0.05 ? 0xfff0b3 : 0xe9ece8,
            emissive: 0xf59e0b,
            emissiveIntensity: glow * 1.45,
            transparent: true,
            opacity: 0.85,
            roughness: 0.16,
          }),
        )
        bulb.position.y = 0.31
        group.add(socket, bulb)
      } else {
        // Ceramic axial resistor with metallic color bands
        const body = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.082, 0.34, 20), materials.ceramicWhite)
        body.rotation.z = Math.PI / 2
        body.position.y = 0.16
        body.castShadow = true
        group.add(body)
        const bandColors = [materials.sageAccent, materials.amberAccent, materials.crimsonAccent]
        for (let b = 0; b < 3; b++) {
          const band = new THREE.Mesh(new THREE.CylinderGeometry(0.086, 0.086, 0.032, 18), bandColors[b])
          band.rotation.z = Math.PI / 2
          band.position.set(-0.08 + b * 0.08, 0.16, 0)
          group.add(band)
        }
      }

      const tagText = [comp.label, comp.reading ?? comp.value].filter(Boolean).join(' · ')
      if (tagText !== '') {
        const lbl = createLabelSprite(tagText, palette, { scale: 0.46 })
        lbl.position.set(0, 0.62, 0)
        group.add(lbl)
      }

      dynamicGroup.add(group)
    }

    // ---- 4. Streaming Current Pearls (`chargeFlows`) ----
    if (v.visible.current !== false) {
      for (const flow of v.chargeFlows ?? []) {
        if (flow.path.length < 2 || Math.abs(flow.current) < 1e-4) continue
        const curvePath = new THREE.CurvePath<THREE.Vector3>()
        for (let i = 0; i < flow.path.length - 1; i++) {
          const pA = flow.path[i]
          const pB = flow.path[i + 1]
          if (pA === undefined || pB === undefined) continue
          const a = toDesk(pA.x, pA.y, 0.075)
          const b = toDesk(pB.x, pB.y, 0.075)
          if (a.distanceTo(b) > 0.005) {
            curvePath.add(new THREE.LineCurve3(a, b))
          }
        }
        if (curvePath.curves.length === 0) continue
        const count = Math.min(14, Math.max(4, Math.round(curvePath.getLength() * 2.2)))
        const pearlGeo = new THREE.SphereGeometry(0.032, 10, 8)
        const pearlMat = new THREE.MeshStandardMaterial({
          color: 0xf59e0b,
          emissive: 0xf59e0b,
          emissiveIntensity: 0.85,
          roughness: 0.2,
        })
        const pearls: THREE.Mesh[] = []
        for (let i = 0; i < count; i++) {
          const p = new THREE.Mesh(pearlGeo, pearlMat)
          dynamicGroup.add(p)
          pearls.push(p)
        }
        pearlTracks.push({ curve: curvePath, current: flow.current, pearls })
      }
    }
  }

  return {
    experimentId,
    cameraPresets: CIRCUIT_PRESETS,
    sync(snapshot: WorkspaceSnapshot, elapsed: number) {
      // Rebuild ONLY on structural sceneRevision or visibility changes — NEVER on clock tick!
      const sig = `${snapshot.sceneRevision}:${JSON.stringify(snapshot.view.visible)}`
      let changed = false
      if (sig !== lastSig) {
        lastSig = sig
        rebuild(snapshot)
        changed = true
      }
      // Continuously stream current pearls along wires with zero allocations!
      if (pearlTracks.length > 0) {
        for (const track of pearlTracks) {
          const speed = Math.sign(track.current) * Math.min(0.65, 0.12 + Math.abs(track.current) * 0.18)
          const n = track.pearls.length
          for (let i = 0; i < n; i++) {
            const pearl = track.pearls[i]
            if (pearl === undefined) continue
            const raw = (i / n + elapsed * speed) % 1
            const u = raw < 0 ? raw + 1 : raw
            track.curve.getPointAt(u, tmpPt)
            pearl.position.copy(tmpPt)
          }
        }
        changed = true
      }
      return changed
    },
    onThemeChange(palette) {
      deckMat.color.setHex(palette.dark ? 0x262c29 : 0xe9e6da)
      lastSig = ''
    },
    dispose() {
      core.root.remove(root)
      deckMat.dispose()
      disposeObjectTree(root, sharedMats)
    },
  }
}
