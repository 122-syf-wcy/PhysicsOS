/**
 * Bespoke 3D Optical Bench Scenes for all 6 Optics Experiments:
 * - `convex-lens`: Biconvex physical glass lens, illuminated arrow object,
 *   frosted glass screen, F/2F markers, glowing 3D rays + virtual extensions
 * - `plane-mirror`, `concave-mirror`, `convex-mirror`: Precision curved/flat
 *   metallic mirrors on sliding bench mounts with real/virtual ray tracing
 * - `pinhole`: Dark-slate aperture barrier with glowing crossing light rays &
 *   inverted illuminated projection screen
 * - `total-reflection`: 360° graduated optical turntable, semi-cylindrical glass
 *   prism, brass laser pointer, incident/reflected/refracted & critical beams
 */

import * as THREE from 'three'
import type { WorkspaceSnapshot } from '../../../physics/workspace-runtime.ts'
import { createLabelSprite } from '../materials.ts'
import {
  createSceneMapper,
  disposeObjectTree,
  type CameraPresetSpec,
} from '../studio-core.ts'
import type { GeminiSceneBuildContext, GeminiSceneController } from './types.ts'

const OPTICS_PRESETS: readonly CameraPresetSpec[] = [
  { id: 'iso', label: '立体视角', position: [2.65, 2.08, 5.65], target: [0.05, 1.05, 0] },
  { id: 'front', label: '光路正视', position: [0, 1.28, 5.75], target: [0, 1.05, 0] },
  { id: 'top', label: '俯视光路', position: [0, 5.4, 1.2], target: [0, 0.9, 0] },
  { id: 'screen', label: '成像特写', position: [1.85, 1.35, 2.35], target: [0.65, 1.08, 0] },
]

export function createOpticsScene(ctx: GeminiSceneBuildContext): GeminiSceneController {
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
    materials.sageAccent,
    materials.amberAccent,
    materials.blueAccent,
    materials.crimsonAccent,
    materials.ceramicWhite,
    materials.opticalGlass,
    materials.frostedAcrylic,
  ])

  // Precision optical bench rail
  const rail = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.14, 0.56), materials.anodizedSlate)
  rail.position.set(0, 0.24, 0)
  rail.castShadow = true
  rail.receiveShadow = true
  root.add(rail)

  for (const lx of [-2.65, 2.65]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.24, 0.72), materials.slateAccent)
    leg.position.set(lx, 0.12, 0)
    leg.castShadow = true
    root.add(leg)
  }

  const dynamicGroup = new THREE.Group()
  root.add(dynamicGroup)
  let lastSig = ''

  const addRayPath = (
    points: readonly THREE.Vector3[],
    colorHex: number,
    dashed = false,
  ) => {
    if (points.length < 2) return
    if (dashed) {
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([...points]),
        new THREE.LineDashedMaterial({
          color: colorHex,
          dashSize: 0.08,
          gapSize: 0.05,
          transparent: true,
          opacity: 0.72,
        }),
      )
      line.computeLineDistances()
      dynamicGroup.add(line)
      return
    }
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i]
      const b = points[i + 1]
      if (a === undefined || b === undefined) continue
      const len = a.distanceTo(b)
      if (len < 0.005) continue
      const cyl = new THREE.Mesh(
        new THREE.CylinderGeometry(0.011, 0.011, len, 8),
        new THREE.MeshBasicMaterial({ color: colorHex }),
      )
      cyl.position.copy(a).add(b).multiplyScalar(0.5)
      cyl.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        b.clone().sub(a).normalize(),
      )
      dynamicGroup.add(cyl)
    }
  }

  const addMountPost = (x: number, axisY: number) => {
    const carriage = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.14, 0.62), materials.slateAccent)
    carriage.position.set(x, 0.34, 0)
    carriage.castShadow = true
    dynamicGroup.add(carriage)

    const postH = Math.max(0.2, axisY - 0.38)
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, postH, 14), materials.brushedSteel)
    post.position.set(x, 0.38 + postH / 2, 0)
    dynamicGroup.add(post)
  }

  const rebuild = (snapshot: WorkspaceSnapshot) => {
    const v = snapshot.view
    const palette = core.getPalette()
    disposeObjectTree(dynamicGroup, sharedMats)
    const mapper = createSceneMapper(v.origin, v.extent, 5.4, 2.35, 0.52)

    // ---- Case A: Total Internal Reflection (`total-reflection`) ----
    if (v.lightRefraction !== undefined) {
      const lr = v.lightRefraction
      const hit = mapper.map(lr.at.x, lr.at.y, 0)

      // Graduated acrylic optical disc & semi-cylindrical glass prism
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.45, 1.45, 0.06, 48), materials.frostedAcrylic)
      disc.rotation.x = Math.PI / 2
      disc.position.set(hit.x, hit.y, -0.08)
      dynamicGroup.add(disc)

      const prismShape = new THREE.Shape()
      prismShape.absarc(0, 0, 0.88, Math.PI, Math.PI * 2, false)
      prismShape.closePath()
      const prismGeo = new THREE.ExtrudeGeometry(prismShape, { depth: 0.36, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.015 })
      prismGeo.translate(0, 0, -0.18)
      const prism = new THREE.Mesh(prismGeo, materials.opticalGlass)
      prism.position.set(hit.x, hit.y, 0)
      dynamicGroup.add(prism)

      const nFrom = mapper.map(lr.normalFrom.x, lr.normalFrom.y, 0.02)
      const nTo = mapper.map(lr.normalTo.x, lr.normalTo.y, 0.02)
      addRayPath([nFrom, nTo], palette.dark ? 0x9bb5a4 : 0x5c7365, true)

      const incFrom = mapper.map(lr.incidentFrom.x, lr.incidentFrom.y, 0.03)
      const refTo = mapper.map(lr.reflectedTo.x, lr.reflectedTo.y, 0.03)
      addRayPath([incFrom, hit.clone().setZ(0.03)], 0xe11d48, false)
      addRayPath([hit.clone().setZ(0.03), refTo], 0xf59e0b, false)

      // Brass laser barrel at incidentFrom
      const laser = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.052, 0.34, 18), materials.machinedBrass)
      laser.position.copy(incFrom)
      laser.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        hit.clone().sub(incFrom).normalize(),
      )
      dynamicGroup.add(laser)

      if (lr.refractedTo !== undefined) {
        const rTo = mapper.map(lr.refractedTo.x, lr.refractedTo.y, 0.03)
        addRayPath([hit.clone().setZ(0.03), rTo], 0x2563eb, false)
      }
      if (lr.criticalTo !== undefined) {
        const cTo = mapper.map(lr.criticalTo.x, lr.criticalTo.y, 0.02)
        addRayPath([hit.clone().setZ(0.02), cTo], 0x497357, true)
      }

      const tag = createLabelSprite(lr.total ? '发生全反射' : `${lr.incidentText} → ${lr.refractedText}`, palette, { scale: 0.62 })
      tag.position.set(hit.x, hit.y + 1.35, 0.1)
      dynamicGroup.add(tag)
      return
    }

    // ---- Case B: Pinhole Camera (`pinhole`) ----
    if (v.lightRig !== undefined) {
      const rig = v.lightRig
      const hole = mapper.map(rig.at.x, rig.at.y, 0)
      const obj = mapper.map(rig.objectAt.x, rig.objectAt.y, 0)
      const scr = mapper.map(rig.screenAt.x, rig.screenAt.y, 0)
      const objH = Math.max(0.28, mapper.mapLen(rig.objectHalfHeight) * 2)
      const scrH = Math.max(0.7, mapper.mapLen(rig.screenHalfHeight) * 2)

      addMountPost(obj.x, obj.y)
      addMountPost(hole.x, hole.y)
      addMountPost(scr.x, scr.y)

      // Glowing candle / LED arrow object
      const objShaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.028, 0.028, objH, 16),
        new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xd97706, emissiveIntensity: 0.65 }),
      )
      objShaft.position.set(obj.x, obj.y, 0)
      dynamicGroup.add(objShaft)

      // Aperture card with slit/hole
      const cardTop = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.62, 0.92), materials.anodizedSlate)
      cardTop.position.set(hole.x, hole.y + 0.35, 0)
      const cardBot = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.62, 0.92), materials.anodizedSlate)
      cardBot.position.set(hole.x, hole.y - 0.35, 0)
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.01, 10, 20), materials.machinedBrass)
      ring.rotation.y = Math.PI / 2
      ring.position.copy(hole)
      dynamicGroup.add(cardTop, cardBot, ring)

      // Translucent projection screen
      const screenMesh = new THREE.Mesh(new THREE.BoxGeometry(0.045, scrH, 0.96), materials.frostedAcrylic)
      screenMesh.position.set(scr.x, scr.y, 0)
      dynamicGroup.add(screenMesh)

      const imgFrom = mapper.map(rig.imageFrom.x, rig.imageFrom.y, 0.03)
      const imgTo = mapper.map(rig.imageTo.x, rig.imageTo.y, 0.03)
      addRayPath([imgFrom, imgTo], 0xd97706, false)

      for (const ray of rig.rays) {
        addRayPath(
          ray.points.map(p => mapper.map(p.x, p.y, 0.03)),
          0xf59e0b,
          false,
        )
      }
      return
    }

    // ---- Case C: Optical Bench (Convex Lens / Plane, Concave, Convex Mirrors) ----
    const axisY =
      v.opticalElements?.[0] !== undefined
        ? mapper.map(v.opticalElements[0].at.x, v.opticalElements[0].at.y, 0).y
        : 1.35

    // Principal optical axis dashed line
    addRayPath(
      [new THREE.Vector3(-2.9, axisY, 0), new THREE.Vector3(2.9, axisY, 0)],
      palette.dark ? 0x8ea396 : 0x627368,
      true,
    )

    // Focal markers F / 2F
    for (const mark of v.opticalAxisMarks ?? []) {
      const m = mapper.map(mark.at.x, mark.at.y, 0)
      const pin = new THREE.Mesh(new THREE.SphereGeometry(0.032, 12, 10), materials.machinedBrass)
      pin.position.set(m.x, axisY, 0)
      dynamicGroup.add(pin)
      const lbl = createLabelSprite(mark.label, palette, { scale: 0.36 })
      lbl.position.set(m.x, axisY - 0.24, 0.06)
      dynamicGroup.add(lbl)
    }

    // Imaging Elements (Lens / Mirror)
    for (const elem of v.opticalElements ?? []) {
      const at = mapper.map(elem.at.x, elem.at.y, 0)
      const halfH = Math.max(0.45, Math.min(0.85, mapper.mapLen(elem.halfAperture)))
      addMountPost(at.x, at.y - halfH * 0.85)

      if (elem.kind === 'thin_lens') {
        const lens = new THREE.Mesh(new THREE.SphereGeometry(halfH, 32, 24), materials.opticalGlass)
        lens.scale.set(0.18, 1.0, 1.0)
        lens.position.copy(at)
        dynamicGroup.add(lens)

        const rim = new THREE.Mesh(new THREE.TorusGeometry(halfH, 0.028, 16, 42), materials.anodizedSlate)
        rim.rotation.y = Math.PI / 2
        rim.position.copy(at)
        dynamicGroup.add(rim)
      } else {
        const mirror = new THREE.Mesh(
          new THREE.BoxGeometry(0.055, halfH * 2, 0.78),
          materials.polishedChrome,
        )
        mirror.position.copy(at)
        dynamicGroup.add(mirror)
        const backing = new THREE.Mesh(
          new THREE.BoxGeometry(0.03, halfH * 2 + 0.04, 0.82),
          materials.anodizedSlate,
        )
        backing.position.set(at.x + 0.035, at.y, 0)
        dynamicGroup.add(backing)
      }
    }

    // Illuminated Object Arrows
    for (const obj of v.opticalObjects ?? []) {
      const foot = mapper.map(obj.at.x, obj.at.y, 0)
      const h = Math.max(0.28, mapper.mapLen(obj.height))
      addMountPost(foot.x, foot.y)

      const mat = new THREE.MeshStandardMaterial({
        color: 0xd97706,
        emissive: 0xd97706,
        emissiveIntensity: 0.45,
        roughness: 0.28,
      })
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, h * 0.76, 14), mat)
      shaft.position.set(foot.x, foot.y + h * 0.38, 0)
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.062, h * 0.24, 16), mat)
      tip.position.set(foot.x, foot.y + h * 0.88, 0)
      dynamicGroup.add(shaft, tip)
    }

    // Translucent Screen
    for (const scr of v.opticalScreens ?? []) {
      const at = mapper.map(scr.at.x, scr.at.y, 0)
      const halfH = Math.max(0.48, Math.min(0.88, mapper.mapLen(scr.halfHeight)))
      addMountPost(at.x, at.y - halfH * 0.85)

      const screenMat = new THREE.MeshStandardMaterial({
        color: scr.lit ? 0xfff8e6 : 0xe9e7dd,
        emissive: scr.lit ? 0xf59e0b : 0x000000,
        emissiveIntensity: scr.lit ? 0.32 : 0,
        roughness: 0.45,
        transparent: true,
        opacity: 0.88,
      })
      const plate = new THREE.Mesh(new THREE.BoxGeometry(0.04, halfH * 2, 0.82), screenMat)
      plate.position.copy(at)
      dynamicGroup.add(plate)
    }

    // Formed Images
    if (v.visible.image !== false) {
      for (const img of v.opticalImages ?? []) {
        const foot = mapper.map(img.at.x, img.at.y, 0.04)
        const signedH = mapper.mapLen(img.height) * (img.height < 0 ? -1 : 1)
        const isVirtual = img.nature === 'virtual'
        const mat = new THREE.MeshStandardMaterial({
          color: isVirtual ? 0x3b82f6 : 0x3c6249,
          emissive: isVirtual ? 0x3b82f6 : 0x3c6249,
          emissiveIntensity: 0.35,
          transparent: isVirtual,
          opacity: isVirtual ? 0.58 : 0.96,
        })
        const absH = Math.max(0.18, Math.abs(signedH))
        const dir = signedH < 0 ? -1 : 1
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, absH * 0.76, 14), mat)
        shaft.position.set(foot.x, foot.y + dir * absH * 0.38, 0.04)
        const tip = new THREE.Mesh(new THREE.ConeGeometry(0.058, absH * 0.24, 16), mat)
        tip.position.set(foot.x, foot.y + dir * absH * 0.88, 0.04)
        if (dir < 0) tip.rotation.z = Math.PI
        dynamicGroup.add(shaft, tip)
      }
    }

    // Principal Light Rays
    if (v.visible.rays !== false) {
      for (const ray of v.opticalRays ?? []) {
        const color =
          ray.kind === 'parallel'
            ? 0xe07a1f
            : ray.kind === 'central'
              ? 0x3c6249
              : 0x2563eb
        addRayPath(
          ray.points.map(p => mapper.map(p.x, p.y, 0.03)),
          color,
          false,
        )
        if (ray.extension !== undefined && ray.extension.length >= 2) {
          addRayPath(
            ray.extension.map(p => mapper.map(p.x, p.y, 0.02)),
            color,
            true,
          )
        }
      }
    }
  }

  return {
    experimentId,
    cameraPresets: OPTICS_PRESETS,
    sync(snapshot: WorkspaceSnapshot) {
      // Optics bench changes ONLY when parameters (sceneRevision) or visibility layers change.
      const sig = `${snapshot.sceneRevision}:${JSON.stringify(snapshot.view.visible)}`
      if (sig === lastSig) return false
      lastSig = sig
      rebuild(snapshot)
      return true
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
