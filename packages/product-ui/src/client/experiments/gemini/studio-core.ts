/**
 * PhysicsOS Gemini 3D — Three.js 0.180.0 Interactive Studio Core.
 *
 * Manages WebGLRenderer, RoomEnvironment PMREM reflections, 3-point warm/dark
 * studio lighting, PhysicsOS-harmonized floor grid & shadow catcher, OrbitControls,
 * smooth cubic-ease-out camera preset interpolation, dynamic dark-mode syncing via
 * MutationObserver on `body[data-ds-dark-theme]`, ResizeObserver, and full cleanup.
 */

import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import {
  createStudioFloorTexture,
  createStudioMaterialLibrary,
  getStudioPalette,
  type StudioMaterialLibrary,
  type StudioPalette,
} from './materials.ts'

export interface CameraPresetSpec {
  readonly id: string
  readonly label: string
  readonly position: readonly [number, number, number]
  readonly target: readonly [number, number, number]
}

export interface StudioCoreHandle {
  readonly renderer: THREE.WebGLRenderer
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  readonly controls: OrbitControls
  readonly materials: StudioMaterialLibrary
  readonly root: THREE.Group
  getPalette(): StudioPalette
  setCameraPreset(preset: CameraPresetSpec, instant?: boolean): void
  /** Return true when scene visuals changed and need a WebGL draw this frame. */
  setOnFrame(callback: (dt: number, elapsed: number) => boolean | void): void
  setOnThemeChange(callback: (palette: StudioPalette) => void): void
  markDirty(): void
  dispose(): void
}

function isDocumentDarkTheme(): boolean {
  try {
    return typeof document !== 'undefined' && document.body.hasAttribute('data-ds-dark-theme')
  } catch {
    return false
  }
}

export function createStudioCore(container: HTMLElement): StudioCoreHandle {
  let palette = getStudioPalette(isDocumentDarkTheme())

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
  })
  // Cap DPR at 1.5x to cut Retina fragment fill work by ~44% while staying razor-sharp with MSAA.
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = palette.dark ? 1.08 : 1.06
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap

  const width = Math.max(1, container.clientWidth)
  const height = Math.max(1, container.clientHeight)
  renderer.setSize(width, height, false)
  renderer.domElement.style.display = 'block'
  renderer.domElement.style.width = '100%'
  renderer.domElement.style.height = '100%'
  renderer.domElement.style.touchAction = 'none'
  container.appendChild(renderer.domElement)

  const scene = new THREE.Scene()
  scene.background = new THREE.Color(palette.bgHex)
  scene.fog = new THREE.FogExp2(palette.fogHex, 0.022)

  // Physical studio IBL reflections
  const pmrem = new THREE.PMREMGenerator(renderer)
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  scene.environment = envTex

  const camera = new THREE.PerspectiveCamera(40, width / height, 0.05, 80)
  camera.position.set(2.9, 2.2, 4.4)

  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.065
  controls.minDistance = 0.75
  controls.maxDistance = 18
  controls.maxPolarAngle = Math.PI * 0.495
  controls.target.set(0, 1.15, 0)
  controls.update()

  // 3-point warm daylight / dark-studio lighting rig
  const hemiLight = new THREE.HemisphereLight(
    palette.dark ? 0xd9e8df : 0xfffdf6,
    palette.dark ? 0x1e2421 : 0xdad7c9,
    palette.dark ? 0.65 : 0.92,
  )
  scene.add(hemiLight)

  const keyLight = new THREE.DirectionalLight(palette.dark ? 0xfff6e8 : 0xfffcf2, palette.dark ? 1.55 : 1.68)
  keyLight.position.set(4.6, 7.8, 5.2)
  keyLight.castShadow = true
  keyLight.shadow.mapSize.set(1024, 1024)
  keyLight.shadow.camera.near = 0.5
  keyLight.shadow.camera.far = 26
  keyLight.shadow.camera.left = -5.5
  keyLight.shadow.camera.right = 5.5
  keyLight.shadow.camera.top = 5.5
  keyLight.shadow.camera.bottom = -5.5
  keyLight.shadow.bias = -0.0004
  keyLight.shadow.normalBias = 0.02
  scene.add(keyLight)

  const rimLight = new THREE.DirectionalLight(palette.dark ? 0x8bc19d : 0xdbeee3, palette.dark ? 0.75 : 0.55)
  rimLight.position.set(-5.2, 4.2, -4.4)
  scene.add(rimLight)

  // PhysicsOS studio bench floor + subtle architectural grid
  let floorTex = createStudioFloorTexture(palette)
  const floorGeo = new THREE.PlaneGeometry(32, 32)
  const floorMat = new THREE.MeshStandardMaterial({
    map: floorTex,
    roughness: 0.88,
    metalness: 0.02,
  })
  const floorMesh = new THREE.Mesh(floorGeo, floorMat)
  floorMesh.rotation.x = -Math.PI / 2
  floorMesh.position.y = 0
  floorMesh.receiveShadow = true
  scene.add(floorMesh)

  const materials = createStudioMaterialLibrary(palette)
  const root = new THREE.Group()
  scene.add(root)

  // Camera tween state
  let tween: {
    startTime: number
    duration: number
    fromPos: THREE.Vector3
    toPos: THREE.Vector3
    fromTarget: THREE.Vector3
    toTarget: THREE.Vector3
  } | null = null

  let dirty = true
  let controlsActive = false

  const cancelTween = () => {
    tween = null
    controlsActive = true
    dirty = true
  }
  const onControlChange = () => {
    dirty = true
  }
  const onControlEnd = () => {
    controlsActive = false
    dirty = true
  }
  controls.addEventListener('start', cancelTween)
  controls.addEventListener('change', onControlChange)
  controls.addEventListener('end', onControlEnd)

  let onFrameCallback: ((dt: number, elapsed: number) => boolean | void) | null = null
  let onThemeCallback: ((next: StudioPalette) => void) | null = null

  const applyTheme = (nextDark: boolean) => {
    if (nextDark === palette.dark) return
    palette = getStudioPalette(nextDark)
    scene.background = new THREE.Color(palette.bgHex)
    scene.fog = new THREE.FogExp2(palette.fogHex, 0.022)
    renderer.toneMappingExposure = palette.dark ? 1.08 : 1.06

    hemiLight.color.setHex(palette.dark ? 0xd9e8df : 0xfffdf6)
    hemiLight.groundColor.setHex(palette.dark ? 0x1e2421 : 0xdad7c9)
    hemiLight.intensity = palette.dark ? 0.65 : 0.92
    keyLight.color.setHex(palette.dark ? 0xfff6e8 : 0xfffcf2)
    keyLight.intensity = palette.dark ? 1.55 : 1.68
    rimLight.color.setHex(palette.dark ? 0x8bc19d : 0xdbeee3)
    rimLight.intensity = palette.dark ? 0.75 : 0.55

    const nextFloorTex = createStudioFloorTexture(palette)
    floorMat.map = nextFloorTex
    floorMat.needsUpdate = true
    floorTex.dispose()
    floorTex = nextFloorTex

    materials.updateTheme(palette)
    onThemeCallback?.(palette)
    dirty = true
  }

  const themeObserver =
    typeof MutationObserver !== 'undefined' && typeof document !== 'undefined'
      ? new MutationObserver(() => {
          applyTheme(isDocumentDarkTheme())
        })
      : null
  themeObserver?.observe(document.body, {
    attributes: true,
    attributeFilter: ['data-ds-dark-theme'],
  })

  const resize = () => {
    const w = Math.max(1, container.clientWidth)
    const h = Math.max(1, container.clientHeight)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    renderer.setSize(w, h, false)
    dirty = true
  }

  const resizeObserver =
    typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null
  resizeObserver?.observe(container)

  const handleContextLost = (event: Event) => {
    event.preventDefault()
  }
  renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false)

  let rafId = 0
  let lastNow = performance.now()
  let elapsed = 0
  let disposed = false

  const loop = (now: number) => {
    if (disposed) return
    const dt = Math.min(0.08, Math.max(0.0001, (now - lastNow) / 1000))
    lastNow = now
    elapsed += dt

    if (tween !== null) {
      const progress = Math.min(1, (now - tween.startTime) / tween.duration)
      const eased = 1 - Math.pow(1 - progress, 3)
      camera.position.lerpVectors(tween.fromPos, tween.toPos, eased)
      controls.target.lerpVectors(tween.fromTarget, tween.toTarget, eased)
      if (progress >= 1) tween = null
      dirty = true
    }

    const frameChanged = onFrameCallback?.(dt, elapsed)
    const damped = controls.update()
    if (frameChanged === true || damped || controlsActive || dirty) {
      renderer.render(scene, camera)
      dirty = false
    }
    if (!disposed) {
      rafId = requestAnimationFrame(loop)
    }
  }
  rafId = requestAnimationFrame(loop)

  return {
    renderer,
    scene,
    camera,
    controls,
    materials,
    root,
    getPalette: () => palette,
    markDirty() {
      dirty = true
    },
    setCameraPreset(preset: CameraPresetSpec, instant = false) {
      dirty = true
      if (instant) {
        tween = null
        camera.position.set(preset.position[0], preset.position[1], preset.position[2])
        controls.target.set(preset.target[0], preset.target[1], preset.target[2])
        controls.update()
        return
      }
      tween = {
        startTime: performance.now(),
        duration: 560,
        fromPos: camera.position.clone(),
        toPos: new THREE.Vector3(preset.position[0], preset.position[1], preset.position[2]),
        fromTarget: controls.target.clone(),
        toTarget: new THREE.Vector3(preset.target[0], preset.target[1], preset.target[2]),
      }
    },
    setOnFrame(callback) {
      onFrameCallback = callback
      dirty = true
    },
    setOnThemeChange(callback) {
      onThemeCallback = callback
    },
    dispose() {
      if (disposed) return
      disposed = true
      cancelAnimationFrame(rafId)
      controls.removeEventListener('start', cancelTween)
      controls.removeEventListener('change', onControlChange)
      controls.removeEventListener('end', onControlEnd)
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost)
      themeObserver?.disconnect()
      resizeObserver?.disconnect()
      disposeObjectTree(root)
      floorGeo.dispose()
      floorMat.dispose()
      floorTex.dispose()
      materials.dispose()
      envTex.dispose()
      pmrem.dispose()
      controls.dispose()
      renderer.dispose()
      try {
        renderer.forceContextLoss()
      } catch {
        /* ignore if context already lost */
      }
      if (renderer.domElement.parentElement === container) {
        container.removeChild(renderer.domElement)
      }
    },
  }
}

/** Recursively dispose geometries and unique textures/materials inside a dynamic Three.js group. */
export function disposeObjectTree(
  object: THREE.Object3D,
  sharedMaterials?: ReadonlySet<THREE.Material>,
): void {
  const children = [...object.children]
  for (const child of children) {
    disposeObjectTree(child, sharedMaterials)
    object.remove(child)
  }
  const mesh = object as THREE.Mesh
  if (mesh.geometry !== undefined) {
    mesh.geometry.dispose()
  }
  const mat = (mesh as { material?: THREE.Material | THREE.Material[] }).material
  if (mat !== undefined) {
    const list = Array.isArray(mat) ? mat : [mat]
    for (const m of list) {
      if (sharedMaterials?.has(m)) continue
      const withMap = m as { map?: THREE.Texture | null }
      if (withMap.map !== undefined && withMap.map !== null) {
        withMap.map.dispose()
      }
      m.dispose()
    }
  }
}

/** Build a smooth 3D vector arrow from `start` to `end` with crisp cone tip. */
export function createVectorArrow3D(
  start: THREE.Vector3,
  end: THREE.Vector3,
  colorHex: number,
  radius = 0.022,
): THREE.Group {
  const group = new THREE.Group()
  const dir = new THREE.Vector3().subVectors(end, start)
  const len = dir.length()
  if (len < 0.01) return group

  const unit = dir.clone().divideScalar(len)
  const headLen = Math.min(len * 0.34, radius * 7.2)
  const shaftLen = Math.max(0.005, len - headLen)
  const mat = new THREE.MeshStandardMaterial({
    color: colorHex,
    metalness: 0.22,
    roughness: 0.3,
    emissive: colorHex,
    emissiveIntensity: 0.12,
  })

  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, shaftLen, 12), mat)
  shaft.position.y = shaftLen / 2
  group.add(shaft)

  const head = new THREE.Mesh(new THREE.ConeGeometry(radius * 2.5, headLen, 14), mat)
  head.position.y = shaftLen + headLen / 2
  group.add(head)

  group.position.copy(start)
  group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), unit)
  return group
}

const UP_AXIS = new THREE.Vector3(0, 1, 0)
const TMP_DIR = new THREE.Vector3()
const TMP_UNIT = new THREE.Vector3()

/**
 * Zero-allocation reusable 3D vector arrow pool.
 * Lets dynamic physics scenes update live velocity/force/acceleration arrows at
 * 60–120 FPS without creating or disposing a single Geometry or Material.
 */
export class VectorArrowPool {
  private readonly items: {
    group: THREE.Group
    shaft: THREE.Mesh
    head: THREE.Mesh
    mat: THREE.MeshStandardMaterial
  }[] = []
  private readonly shaftGeo: THREE.CylinderGeometry
  private readonly headGeo: THREE.ConeGeometry
  private activeCount = 0

  constructor(private readonly parent: THREE.Group) {
    // Unit height geometries anchored at y ∈ [0, 1] so scaling y requires zero allocations
    this.shaftGeo = new THREE.CylinderGeometry(1, 1, 1, 10)
    this.shaftGeo.translate(0, 0.5, 0)
    this.headGeo = new THREE.ConeGeometry(2.4, 1, 12)
    this.headGeo.translate(0, 0.5, 0)
  }

  beginFrame(): void {
    this.activeCount = 0
  }

  place(start: THREE.Vector3, end: THREE.Vector3, colorHex: number, radius = 0.022): void {
    TMP_DIR.subVectors(end, start)
    const len = TMP_DIR.length()
    if (len < 0.03) return

    let slot = this.items[this.activeCount]
    if (slot === undefined) {
      const mat = new THREE.MeshStandardMaterial({
        color: colorHex,
        metalness: 0.22,
        roughness: 0.3,
        emissive: colorHex,
        emissiveIntensity: 0.12,
      })
      const group = new THREE.Group()
      const shaft = new THREE.Mesh(this.shaftGeo, mat)
      const head = new THREE.Mesh(this.headGeo, mat)
      group.add(shaft, head)
      this.parent.add(group)
      slot = { group, shaft, head, mat }
      this.items.push(slot)
    }

    this.activeCount += 1
    TMP_UNIT.copy(TMP_DIR).divideScalar(len)
    const headLen = Math.min(len * 0.34, radius * 7.2)
    const shaftLen = Math.max(0.004, len - headLen)

    slot.mat.color.setHex(colorHex)
    slot.mat.emissive.setHex(colorHex)
    slot.shaft.scale.set(radius, shaftLen, radius)
    slot.head.scale.set(radius, headLen, radius)
    slot.head.position.y = shaftLen
    slot.group.position.copy(start)
    slot.group.quaternion.setFromUnitVectors(UP_AXIS, TMP_UNIT)
    slot.group.visible = true
  }

  endFrame(): void {
    for (let i = this.activeCount; i < this.items.length; i++) {
      const item = this.items[i]
      if (item !== undefined) item.group.visible = false
    }
  }

  dispose(): void {
    for (const item of this.items) {
      this.parent.remove(item.group)
      item.mat.dispose()
    }
    this.items.length = 0
    this.shaftGeo.dispose()
    this.headGeo.dispose()
  }
}

/** Build a realistic 3D helical spring coil between `start` and `end`. */
export function createHelicalSpring3D(
  start: THREE.Vector3,
  end: THREE.Vector3,
  turns: number,
  coilRadius: number,
  wireRadius: number,
  material: THREE.Material,
): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(end, start)
  const len = Math.max(0.08, dir.length())
  const samples = Math.max(36, turns * 14)
  const pts: THREE.Vector3[] = []
  const endStub = Math.min(0.08, len * 0.1)
  const coilSpan = Math.max(0.02, len - 2 * endStub)

  pts.push(new THREE.Vector3(0, 0, 0))
  pts.push(new THREE.Vector3(0, endStub, 0))
  for (let i = 0; i <= samples; i++) {
    const f = i / samples
    const angle = f * turns * Math.PI * 2
    pts.push(
      new THREE.Vector3(
        Math.cos(angle) * coilRadius,
        endStub + f * coilSpan,
        Math.sin(angle) * coilRadius,
      ),
    )
  }
  pts.push(new THREE.Vector3(0, len - endStub, 0))
  pts.push(new THREE.Vector3(0, len, 0))

  const curve = new THREE.CatmullRomCurve3(pts)
  const geo = new THREE.TubeGeometry(curve, samples + 10, wireRadius, 8, false)
  const mesh = new THREE.Mesh(geo, material)
  mesh.position.copy(start)
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize())
  mesh.castShadow = true
  return mesh
}

/** Map 2D authoritative `SceneVisualModel` coordinates cleanly into a centered 3D tabletop box. */
export interface Scene2DTo3DMapper {
  readonly scale: number
  readonly floorY: number
  map(x: number, y: number, z?: number): THREE.Vector3
  mapLen(len: number): number
}

export function createSceneMapper(
  origin: { x: number; y: number },
  extent: { width: number; height: number },
  targetSpanX = 5.4,
  targetSpanY = 3.0,
  floorY = 0.24,
): Scene2DTo3DMapper {
  const safeW = Math.max(1e-4, extent.width)
  const safeH = Math.max(1e-4, extent.height)
  const scale = Math.min(targetSpanX / safeW, targetSpanY / safeH)
  const cx = origin.x + safeW / 2
  const minY = origin.y
  return {
    scale,
    floorY,
    map(x: number, y: number, z = 0) {
      return new THREE.Vector3((x - cx) * scale, floorY + (y - minY) * scale, z)
    },
    mapLen(len: number) {
      return Math.max(0.01, Math.abs(len) * scale)
    },
  }
}

export function semanticRoleColor(role: string): number {
  switch (role) {
    case 'velocity':
    case 'velocity-component':
      return 0x2e8555
    case 'force':
    case 'net-force':
      return 0x2563eb
    case 'gravity':
      return 0x64748b
    case 'normal':
      return 0x0d9488
    case 'friction':
      return 0xd97706
    case 'acceleration':
      return 0xe67e22
    case 'electric-force':
      return 0x2563eb
    case 'magnetic-force':
      return 0x7c3aed
    case 'spring':
      return 0x059669
    case 'tension':
      return 0xb45309
    case 'trajectory':
      return 0x3c6249
    case 'field':
      return 0x3b82f6
    default:
      return 0x3c6249
  }
}
