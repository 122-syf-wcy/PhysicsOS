/**
 * High-FPS Zero-Allocation 3D Laboratory Scenes for all 4 Fluid & 4 Thermal Experiments:
 * - Fluid: `buoyancy`, `solid-pressure`, `liquid-pressure`, `atmospheric-pressure`
 * - Thermal: `thermometer`, `crystal-melting`, `boiling-water`, `heat-capacity-comparison`
 *
 * Builds vessels, dial housings, burners, and labels ONCE per `sceneRevision`.
 * Per-frame 60 FPS playback mutates ONLY `.position`, `.scale`, 3D dial needle
 * rotation, mercury column heights, ice block melt scaling, and boiling bubble
 * positions — ZERO CanvasTexture redraws or geometry reallocations during motion!
 */

import * as THREE from 'three'
import type { WorkspaceSnapshot } from '../../../physics/workspace-runtime.ts'
import { createLabelSprite, createMeterFaceTexture } from '../materials.ts'
import {
  createSceneMapper,
  createVectorArrow3D,
  disposeObjectTree,
  type CameraPresetSpec,
  type Scene2DTo3DMapper,
} from '../studio-core.ts'
import type { GeminiSceneBuildContext, GeminiSceneController } from './types.ts'

const FLUID_THERMAL_PRESETS: readonly CameraPresetSpec[] = [
  { id: 'iso', label: '立体视角', position: [3.4, 2.55, 5.15], target: [0, 1.38, 0] },
  { id: 'front', label: '正视读数', position: [0, 1.48, 5.45], target: [0, 1.38, 0] },
  { id: 'dial', label: '刻度特写', position: [0.65, 2.05, 2.25], target: [0, 1.85, 0] },
  { id: 'vessel', label: '容器特写', position: [1.35, 1.05, 2.2], target: [0, 0.85, 0] },
]

interface ThermalAnimPair {
  readonly index: 0 | 1
  readonly beakerY: number
  readonly maxH: number
  readonly radius: number
  readonly liqMesh: THREE.Mesh
  readonly iceMesh: THREE.Mesh
  readonly mercMesh: THREE.Mesh | null
  readonly thH: number
  readonly bubbles: { mesh: THREE.Mesh; phase: number }[]
}

export function createFluidThermalScene(ctx: GeminiSceneBuildContext): GeminiSceneController {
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
    materials.waterSurface,
    materials.cordDark,
  ])

  const plinth = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.14, 2.2), materials.anodizedSlate)
  plinth.position.set(0, 0.07, 0)
  plinth.castShadow = true
  plinth.receiveShadow = true
  root.add(plinth)

  const apparatusGroup = new THREE.Group()
  root.add(apparatusGroup)

  let cachedMapper: Scene2DTo3DMapper | null = null
  // Buoyancy live handles
  let buoyancyLiquid: { mesh: THREE.Mesh; floorY: number } | null = null
  let buoyancyBlock: { mesh: THREE.Mesh; halfH: number; cord: THREE.Mesh | null; needle: THREE.Group | null } | null = null
  // Thermal live handles
  let thermalPairs: ThermalAnimPair[] = []

  let lastStructSig = ''
  let lastFrameTime = Number.NaN

  const rebuildStructure = (snapshot: WorkspaceSnapshot) => {
    const v = snapshot.view
    const palette = core.getPalette()
    disposeObjectTree(apparatusGroup, sharedMats)
    buoyancyLiquid = null
    buoyancyBlock = null
    thermalPairs = []

    const mapper = createSceneMapper(v.origin, v.extent, 4.8, 2.75, 0.24)
    cachedMapper = mapper

    // ---- 1. Buoyancy / Archimedes Stand (`buoyancy`) ----
    if (v.fluidLiquid !== undefined) {
      const fl = v.fluidLiquid
      const left = mapper.map(fl.left, fl.floor, 0).x
      const right = mapper.map(fl.right, fl.floor, 0).x
      const floorY = mapper.map(fl.left, fl.floor, 0).y
      const surfY = mapper.map(fl.left, fl.surface, 0).y
      const cx = (left + right) / 2
      const radius = Math.max(0.45, (right - left) / 2)
      const liqH = Math.max(0.2, surfY - floorY)
      const beakerH = liqH + 0.56

      const glassWall = new THREE.Mesh(
        new THREE.CylinderGeometry(radius, radius, beakerH, 32, 1, true),
        materials.opticalGlass,
      )
      glassWall.position.set(cx, floorY + beakerH / 2, 0)
      apparatusGroup.add(glassWall)

      // Unit-height liquid column scaled smoothly in Y every frame!
      const liquid = new THREE.Mesh(
        new THREE.CylinderGeometry(radius * 0.94, radius * 0.94, 1, 28),
        materials.waterSurface,
      )
      liquid.position.set(cx, floorY + liqH / 2, 0)
      liquid.scale.y = liqH
      apparatusGroup.add(liquid)
      buoyancyLiquid = { mesh: liquid, floorY }

      if (v.fluidBlock !== undefined) {
        const fb = v.fluidBlock
        const at = mapper.map(fb.at.x, fb.at.y, 0)
        const bw = Math.max(0.24, mapper.mapLen(fb.halfWidth) * 2)
        const bh = Math.max(0.28, mapper.mapLen(fb.halfHeight) * 2)
        const block = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bw), materials.machinedBrass)
        block.position.copy(at)
        block.castShadow = true
        apparatusGroup.add(block)

        let cord: THREE.Mesh | null = null
        let needle: THREE.Group | null = null

        if (v.fluidScale !== undefined) {
          const sc = mapper.map(v.fluidScale.at.x, v.fluidScale.at.y, 0)
          cord = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 1, 10), materials.cordDark)
          apparatusGroup.add(cord)

          // Static scale face (blank reading — live 3D needle rotates cleanly at 60 FPS with 0 redraws!)
          const dialTex = createMeterFaceTexture('N', '', 0, palette)
          const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.1, 26), materials.anodizedSlate)
          housing.rotation.x = Math.PI / 2
          housing.position.set(sc.x, sc.y + 0.34, 0)
          apparatusGroup.add(housing)
          const dial = new THREE.Mesh(new THREE.CircleGeometry(0.22, 26), new THREE.MeshBasicMaterial({ map: dialTex }))
          dial.position.set(sc.x, sc.y + 0.34, 0.056)
          apparatusGroup.add(dial)

          // Real 3D rotating crimson pointer needle on top of dial
          needle = new THREE.Group()
          needle.position.set(sc.x, sc.y + 0.34, 0.064)
          const pointer = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.014, 0.01), materials.crimsonAccent)
          pointer.position.x = 0.065
          const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.016, 12), materials.anodizedSlate)
          hub.rotation.x = Math.PI / 2
          needle.add(pointer, hub)
          apparatusGroup.add(needle)
        }
        buoyancyBlock = { mesh: block, halfH: bh / 2, cord, needle }
      }
      return
    }

    // ---- 2. Solid Pressure (`solid-pressure`) ----
    if (v.pressureSolid !== undefined) {
      const ps = v.pressureSolid
      for (const face of ps.faces) {
        const p = mapper.map(face.at.x, face.at.y, 0)
        const fw = Math.max(0.45, mapper.mapLen(face.halfWidth) * 2)
        const foam = new THREE.Mesh(
          new THREE.BoxGeometry(fw + 0.35, 0.24, 1.05),
          face.loaded ? materials.sageAccent : materials.slateAccent,
        )
        foam.position.set(p.x, 0.26, 0)
        foam.receiveShadow = true
        apparatusGroup.add(foam)

        const blockH = face.loaded ? 0.85 : 0.45
        const block = new THREE.Mesh(new THREE.BoxGeometry(fw, blockH, fw * 0.85), materials.machinedBrass)
        block.position.set(p.x, 0.38 + blockH / 2 - (face.loaded ? 0.05 : 0), 0)
        block.castShadow = true
        apparatusGroup.add(block)

        const lbl = createLabelSprite(face.pressureText, palette, { scale: 0.56 })
        lbl.position.set(p.x, 0.38 + blockH + 0.32, 0.1)
        apparatusGroup.add(lbl)
      }
      return
    }

    // ---- 3. Liquid Pressure (`liquid-pressure`) ----
    if (v.pressureLiquid !== undefined) {
      const vessels = [v.pressureLiquid, ...(v.pressureComparisonLiquid ? [v.pressureComparisonLiquid] : [])]
      for (const vessel of vessels) {
        const l = mapper.map(vessel.left, vessel.floor, 0).x
        const r = mapper.map(vessel.right, vessel.floor, 0).x
        const fY = mapper.map(vessel.left, vessel.floor, 0).y
        const sY = mapper.map(vessel.left, vessel.surface, 0).y
        const rimY = mapper.map(vessel.left, vessel.rim, 0).y
        const w = Math.max(0.8, r - l)
        const cx = (l + r) / 2
        const liqH = Math.max(0.3, sY - fY)
        const wallH = Math.max(liqH + 0.2, rimY - fY)

        const glass = new THREE.Mesh(new THREE.BoxGeometry(w, wallH, 1.0), materials.opticalGlass)
        glass.position.set(cx, fY + wallH / 2, 0)
        apparatusGroup.add(glass)

        const liq = new THREE.Mesh(new THREE.BoxGeometry(w * 0.94, liqH, 0.92), materials.waterSurface)
        liq.position.set(cx, fY + liqH / 2, 0)
        apparatusGroup.add(liq)
      }
      for (const probe of v.pressureProbes ?? []) {
        const p = mapper.map(probe.at.x, probe.at.y, 0.05)
        const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.05, 18), materials.machinedBrass)
        disc.rotation.x = Math.PI / 2
        disc.position.copy(p)
        apparatusGroup.add(disc)
        const lbl = createLabelSprite(probe.readingText, palette, { scale: 0.52 })
        lbl.position.set(p.x, p.y + 0.34, 0.22)
        apparatusGroup.add(lbl)
      }
      return
    }

    // ---- 4. Atmospheric Pressure (`atmospheric-pressure`) ----
    if (v.pressureBarometer !== undefined) {
      const pb = v.pressureBarometer
      const dish = mapper.map(pb.at.x, pb.surface, 0)
      const colTop = mapper.map(pb.at.x, pb.columnTop, 0).y
      const tubeTop = mapper.map(pb.at.x, pb.tubeTop, 0).y
      const dishR = Math.max(0.42, mapper.mapLen(pb.dishHalfWidth))

      const basin = new THREE.Mesh(new THREE.CylinderGeometry(dishR, dishR * 0.92, 0.28, 28), materials.opticalGlass)
      basin.position.set(dish.x, 0.28, 0)
      const mercuryPool = new THREE.Mesh(new THREE.CylinderGeometry(dishR * 0.9, dishR * 0.85, 0.16, 26), materials.polishedChrome)
      mercuryPool.position.set(dish.x, 0.26, 0)
      apparatusGroup.add(basin, mercuryPool)

      const tubeH = Math.max(1.4, tubeTop - 0.26)
      const glassTube = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, tubeH, 22), materials.opticalGlass)
      glassTube.position.set(dish.x, 0.26 + tubeH / 2, 0)
      const colH = Math.max(0.3, colTop - 0.26)
      const mercuryCol = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.062, colH, 20), materials.polishedChrome)
      mercuryCol.position.set(dish.x, 0.26 + colH / 2, 0)
      apparatusGroup.add(glassTube, mercuryCol)

      const lbl = createLabelSprite(`${pb.columnText} · ${pb.pressureText}`, palette, { scale: 0.56 })
      lbl.position.set(dish.x, tubeTop + 0.28, 0.1)
      apparatusGroup.add(lbl)
    }

    if (v.pressureHemispheres !== undefined) {
      const ph = v.pressureHemispheres
      const at = mapper.map(ph.at.x, ph.at.y, 0)
      const r = Math.max(0.36, mapper.mapLen(ph.radius))
      const leftHemi = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 18, Math.PI / 2, Math.PI), materials.machinedBrass)
      leftHemi.position.set(at.x - 0.01, at.y, 0)
      const rightHemi = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 18, -Math.PI / 2, Math.PI), materials.warmCopper)
      rightHemi.position.set(at.x + 0.01, at.y, 0)
      apparatusGroup.add(leftHemi, rightHemi)
      apparatusGroup.add(
        createVectorArrow3D(new THREE.Vector3(at.x - r, at.y, 0), new THREE.Vector3(at.x - r - 0.55, at.y, 0), 0xdc3b3b, 0.025),
        createVectorArrow3D(new THREE.Vector3(at.x + r, at.y, 0), new THREE.Vector3(at.x + r + 0.55, at.y, 0), 0xdc3b3b, 0.025),
      )
      const fLbl = createLabelSprite(`拉力 ${ph.forceText}`, palette, { scale: 0.52 })
      fLbl.position.set(at.x, at.y + r + 0.34, 0.1)
      apparatusGroup.add(fLbl)
    }

    // ---- 5. Thermometer Calibration (`thermometer`) ----
    if (v.thermometer !== undefined) {
      const th = v.thermometer
      const foot = mapper.map(th.at.x, th.at.y, 0)
      const colTopY = mapper.map(th.at.x, th.columnTop, 0).y
      const stemH = Math.max(2.0, mapper.mapLen(th.span) * 1.25)

      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.18, 22, 16), materials.crimsonAccent)
      bulb.position.set(foot.x, 0.42, 0)
      const glassStem = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, stemH, 20), materials.opticalGlass)
      glassStem.position.set(foot.x, 0.48 + stemH / 2, 0)
      const colH = Math.max(0.15, colTopY - 0.42)
      const liqCol = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, colH, 16), materials.crimsonAccent)
      liqCol.position.set(foot.x, 0.42 + colH / 2, 0)
      apparatusGroup.add(bulb, glassStem, liqCol)

      const tLbl = createLabelSprite(`${th.temperatureText} · ${th.columnText}`, palette, { scale: 0.6 })
      tLbl.position.set(foot.x + 0.72, 0.42 + colH, 0.1)
      apparatusGroup.add(tLbl)
      return
    }

    // ---- 6. Thermal Heating / Melting / Boiling / Heat Capacity Comparison ----
    const pairs = [
      { index: 0 as const, sample: v.thermalSample, therm: v.thermalThermometer },
      { index: 1 as const, sample: v.thermalComparisonSample, therm: v.thermalComparisonThermometer },
    ]
    const bGeo = new THREE.SphereGeometry(0.042, 10, 8)
    const bMat = new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.65, roughness: 0.1 })

    for (const pair of pairs) {
      if (pair.sample === undefined) continue
      const s = pair.sample
      const at = mapper.map(s.at.x, s.at.y, 0)
      const r = Math.max(0.42, mapper.mapLen(s.halfWidth))
      const h = Math.max(0.82, mapper.mapLen(s.halfHeight) * 2)

      const burner = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.86, r * 0.96, 0.18, 24), materials.anodizedSlate)
      burner.position.set(at.x, 0.23, 0)
      const coil = new THREE.Mesh(
        new THREE.TorusGeometry(r * 0.56, 0.032, 10, 28),
        new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xf97316, emissiveIntensity: 0.95 }),
      )
      coil.rotation.x = Math.PI / 2
      coil.position.set(at.x, 0.34, 0)
      apparatusGroup.add(burner, coil)

      const beakerY = 0.36
      const glass = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h + 0.25, 28, 1, true), materials.opticalGlass)
      glass.position.set(at.x, beakerY + (h + 0.25) / 2, 0)
      apparatusGroup.add(glass)

      // Unit-height liquid scaled smoothly every frame!
      const liqMesh = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.93, r * 0.93, 1, 24), materials.waterSurface)
      liqMesh.position.set(at.x, beakerY + 0.3, 0)
      apparatusGroup.add(liqMesh)

      const iceMesh = new THREE.Mesh(new THREE.BoxGeometry(r * 0.58, r * 0.58, r * 0.58), materials.frostedAcrylic)
      iceMesh.position.set(at.x - 0.08, beakerY + 0.4, 0.04)
      iceMesh.rotation.set(0.25, 0.4, 0.15)
      apparatusGroup.add(iceMesh)

      // Pre-allocated bubble pool (toggled visible when boiling!)
      const bubbles: { mesh: THREE.Mesh; phase: number }[] = []
      for (let i = 0; i < 8; i++) {
        const b = new THREE.Mesh(bGeo, bMat)
        const ang = (i / 8) * Math.PI * 2
        const rad = r * 0.45 * ((i % 2) * 0.5 + 0.4)
        b.position.set(at.x + Math.cos(ang) * rad, beakerY + 0.1, Math.sin(ang) * rad)
        b.visible = false
        apparatusGroup.add(b)
        bubbles.push({ mesh: b, phase: i / 8 })
      }

      const thH = 1.45
      let mercMesh: THREE.Mesh | null = null
      if (pair.therm !== undefined) {
        const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, thH, 12), materials.opticalGlass)
        tube.position.set(at.x + r * 0.42, beakerY + 0.25 + thH / 2, 0)
        mercMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 1, 10), materials.crimsonAccent)
        mercMesh.position.set(at.x + r * 0.42, beakerY + 0.25, 0)
        apparatusGroup.add(tube, mercMesh)
      }

      thermalPairs.push({
        index: pair.index,
        beakerY,
        maxH: h,
        radius: r,
        liqMesh,
        iceMesh,
        mercMesh,
        thH,
        bubbles,
      })
    }
  }

  const updateDynamicFrame = (snapshot: WorkspaceSnapshot, elapsed: number): boolean => {
    const mapper = cachedMapper
    if (mapper === null) return false
    const v = snapshot.view
    let animated = false

    // 1. Buoyancy smooth descent + 3D spring dial needle rotation
    if (buoyancyLiquid !== null && v.fluidLiquid !== undefined) {
      const surfY = mapper.map(v.fluidLiquid.left, v.fluidLiquid.surface, 0).y
      const liqH = Math.max(0.15, surfY - buoyancyLiquid.floorY)
      buoyancyLiquid.mesh.scale.y = liqH
      buoyancyLiquid.mesh.position.y = buoyancyLiquid.floorY + liqH / 2
    }
    if (buoyancyBlock !== null && v.fluidBlock !== undefined) {
      const at = mapper.map(v.fluidBlock.at.x, v.fluidBlock.at.y, 0)
      buoyancyBlock.mesh.position.copy(at)
      if (buoyancyBlock.cord !== null && v.fluidScale !== undefined) {
        const sc = mapper.map(v.fluidScale.at.x, v.fluidScale.at.y, 0)
        const cordBottom = at.y + buoyancyBlock.halfH
        const cordLen = Math.max(0.06, sc.y - cordBottom)
        buoyancyBlock.cord.scale.y = cordLen
        buoyancyBlock.cord.position.set(at.x, cordBottom + cordLen / 2, 0)
      }
      if (buoyancyBlock.needle !== null && v.fluidScale !== undefined) {
        const frac = Math.max(0, Math.min(1, v.fluidScale.dialFraction ?? 0.5))
        // Matches dial scale arc (-210° to +30° clockwise)
        buoyancyBlock.needle.rotation.z = Math.PI * 1.15 - frac * Math.PI * 1.3
      }
    }

    // 2. Thermal liquid level, melting ice cube, mercury column, & rising bubbles
    for (const pair of thermalPairs) {
      const sample = pair.index === 0 ? v.thermalSample : v.thermalComparisonSample
      const therm = pair.index === 0 ? v.thermalThermometer : v.thermalComparisonThermometer
      if (sample === undefined) continue

      const liqH = Math.max(0.06, pair.maxH * 0.78 * Math.max(0.15, sample.meltedFraction))
      pair.liqMesh.scale.y = liqH
      pair.liqMesh.position.y = pair.beakerY + liqH / 2

      if (sample.meltedFraction < 0.98) {
        const s = Math.max(0.24, Math.cbrt(1 - sample.meltedFraction))
        pair.iceMesh.scale.setScalar(s)
        pair.iceMesh.position.y = pair.beakerY + liqH * 0.65
        pair.iceMesh.visible = true
      } else {
        pair.iceMesh.visible = false
      }

      if (pair.mercMesh !== null && therm !== undefined) {
        const colH = Math.max(0.12, Math.min(pair.thH * 0.85, mapper.mapLen(therm.columnHeight)))
        pair.mercMesh.scale.y = colH
        pair.mercMesh.position.y = pair.beakerY + 0.25 + colH / 2
      }

      const isBoiling = sample.phase === 'boiling'
      for (const b of pair.bubbles) {
        b.mesh.visible = isBoiling
        if (isBoiling) {
          const u = (elapsed * 0.72 + b.phase) % 1
          b.mesh.position.y = pair.beakerY + 0.08 + u * (liqH + 0.1)
          animated = true
        }
      }
    }

    return animated
  }

  return {
    experimentId,
    cameraPresets: FLUID_THERMAL_PRESETS,
    sync(snapshot: WorkspaceSnapshot, elapsed: number) {
      const structSig = `${snapshot.sceneRevision}:${JSON.stringify(snapshot.view.visible)}`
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
      lastStructSig = ''
    },
    dispose() {
      core.root.remove(root)
      disposeObjectTree(root, sharedMats)
    },
  }
}
