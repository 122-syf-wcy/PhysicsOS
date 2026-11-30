import * as THREE from 'three'

type Vec3 = readonly [number, number, number]
type SceneObject = {
  id: string
  kind: string
  role: string
  position: Vec3
  rotation: Vec3
  size: Vec3
  vector?: Vec3
  direction?: Vec3
}
type Panel = { objects: readonly SceneObject[]; trail?: readonly Vec3[] }
type Frame = {
  width: number
  height: number
  time: number
  duration: number
  view: 'scene' | 'forces'
  orbit: readonly [yaw: number, pitch: number]
  panels: readonly Panel[]
}
type Rect = { x: number; y: number; width: number; height: number }

const SURFACE = 0xf6f8f7
const DIVIDER = 0xdce3df
const BLOCK_FACE = 0x95536c
// The platform legend uses the same fixed color and shape keys, independent of panel order.
const FORCES = ['normal', 'gravity', 'friction'] as const
const INK = { normal: 0x2a78d6, gravity: 0xeb6834, friction: 0x199e70 }
const MAX_TRAIL = 64
const up = new THREE.Vector3(0, 1, 0)
const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const

function pose(object: THREE.Object3D, value: SceneObject) {
  object.position.set(...value.position)
  object.rotation.set(...value.rotation)
  object.scale.set(...value.size)
}

function boxCorners(value: SceneObject, use: (p: THREE.Vector3, index: number) => void) {
  const rotation = new THREE.Euler(...value.rotation)
  const origin = new THREE.Vector3(...value.position)
  const p = new THREE.Vector3()
  for (const side of [-1, 1]) {
    for (const [i, [x, z]] of corners.entries()) {
      p.set(x * value.size[0] / 2, side * value.size[1] / 2, z * value.size[2] / 2)
      use(p.applyEuler(rotation).add(origin), i + (side > 0 ? 4 : 0))
    }
  }
}

function inputs(panel: Panel) {
  const plane = panel.objects.find((o) => o.kind === 'plane' && o.role === 'apparatus')
  const body = panel.objects.find((o) => o.role === 'body')
  const forces = new Map<(typeof FORCES)[number], SceneObject>()
  if (body) {
    const prefix = body.id + ':force:'
    for (const o of panel.objects) {
      if (o.role !== 'force' || o.kind !== 'arrow' || !o.vector || !o.id.startsWith(prefix)) continue
      const id = o.id.slice(prefix.length)
      const kind = id.endsWith(':normal') ? 'normal' : id.endsWith(':friction') ? 'friction' : 'gravity'
      if (!forces.has(kind)) forces.set(kind, o)
    }
  }
  return { plane, body, forces, trail: panel.trail }
}

function viewports(width: number, height: number, count: number): Rect[] {
  if (count < 2) return [{ x: 0, y: 0, width, height }]
  const horizontal = (width >= 640 && width >= 1.28 * height) || height < 2
  const extent = horizontal ? width : height
  if (extent < 2) return [{ x: 0, y: 0, width, height }]
  const gap = Math.min(2, extent - 2)
  const first = Math.floor((extent - gap) / 2)
  const second = extent - gap - first
  return horizontal
    ? [{ x: 0, y: 0, width: first, height }, { x: first + gap, y: 0, width: second, height }]
    : [{ x: 0, y: height - first, width, height: first }, { x: 0, y: 0, width, height: second }]
}

/**
 * Orthographic benchmark. Scene view adds a modest tilt and shows the trusted trail;
 * forces view starts front-on. Orbit is an offset from that base pose. The player
 * owns the clock, labels and controls; no animation, text, or I/O is created here.
 */
export function createScene(canvas: OffscreenCanvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: false, antialias: true })
  renderer.autoClear = false
  renderer.setPixelRatio(1)
  const resources: { dispose(): void }[] = []
  const own = <T extends { dispose(): void }>(resource: T) => {
    resources.push(resource)
    return resource
  }
  const unit = own(new THREE.BoxGeometry(1, 1, 1))
  const inset = new THREE.Shape()
  inset.moveTo(-0.46, -0.46)
  inset.lineTo(0.46, -0.46)
  inset.lineTo(0.46, 0.46)
  inset.lineTo(-0.46, 0.46)
  inset.closePath()
  const blockShape = own(new THREE.ExtrudeGeometry(inset, {
    depth: 0.92, bevelThickness: 0.04, bevelSize: 0.04, bevelSegments: 2, steps: 1,
  }).translate(0, 0, -0.46))
  const sphere = own(new THREE.SphereGeometry(0.5, 24, 16))
  const cylinder = own(new THREE.CylinderGeometry(0.5, 0.5, 1, 24))
  const edges = own(new THREE.EdgesGeometry(unit))
  const line = (color: number) => own(new THREE.LineBasicMaterial({ color, toneMapped: false }))
  const matte = (color: number, roughness = 0.72) => own(new THREE.MeshStandardMaterial({ color, roughness }))
  const slabMat = matte(0xc5d8ce), supportMat = matte(0xa0b3ac), stageMat = matte(0xd9e3de)
  const railMat = matte(0xe1ebe4), blockMat = matte(0x664756, 0.48)
  const faceMat = own(new THREE.MeshBasicMaterial({ color: BLOCK_FACE, toneMapped: false }))
  const outlineMat = line(0x78948c), trailMat = line(0x49675f)
  const shaftGeom = own(new THREE.CylinderGeometry(1, 1, 1, 10))
  const tipGeom = own(new THREE.ConeGeometry(1, 1, 12))
  const arrowInk = FORCES.map((key) => own(new THREE.MeshBasicMaterial({
    color: INK[key], depthTest: false, depthWrite: false, toneMapped: false,
  })))

  function makePanel() {
    const scene = new THREE.Scene()
    const camera = new THREE.OrthographicCamera()
    scene.add(new THREE.HemisphereLight(0xf9fffc, 0x94a8a0, 1.55))
    const key = new THREE.DirectionalLight(0xfff4e5, 1.6)
    key.position.set(-3, 6, 4)
    scene.add(key)
    const rim = new THREE.DirectionalLight(0xe2f3ff, 0.55)
    rim.position.set(2, 4, -5)
    scene.add(rim)

    const deck = new THREE.Group()
    deck.add(new THREE.Mesh(unit, slabMat), new THREE.LineSegments(edges, outlineMat))
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(unit, railMat)
      rail.scale.set(0.988, 0.07, 0.022)
      rail.position.set(0, 0.522, side * 0.471)
      deck.add(rail)
    }
    const stage = new THREE.Mesh(unit, stageMat)
    // The support sits underneath, never above, the trusted contact slab.
    const wedgeGeom = own(new THREE.BufferGeometry())
    const vertices = new THREE.BufferAttribute(new Float32Array(24), 3).setUsage(THREE.DynamicDrawUsage)
    wedgeGeom.setAttribute('position', vertices)
    wedgeGeom.setIndex([
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5,
      2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
    ])
    const wedge = new THREE.Mesh(wedgeGeom, supportMat)
    wedge.frustumCulled = false
    scene.add(stage, wedge, deck)

    const block = new THREE.Group()
    const bodyMesh = new THREE.Mesh(blockShape, blockMat)
    block.add(bodyMesh)
    const faces = new THREE.Group()
    for (const side of [-1, 1]) {
      const face = new THREE.Mesh(unit, faceMat)
      face.position.z = side * 0.503
      face.scale.set(0.76, 0.68, 0.012)
      faces.add(face)
    }
    block.add(faces)
    scene.add(block)

    const trailGeom = own(new THREE.BufferGeometry())
    const points = new THREE.BufferAttribute(new Float32Array(3 * MAX_TRAIL), 3).setUsage(THREE.DynamicDrawUsage)
    trailGeom.setAttribute('position', points)
    const trail = new THREE.Line(trailGeom, trailMat)
    trail.frustumCulled = false
    scene.add(trail)

    const arrows = FORCES.map((kind, i) => {
      const root = new THREE.Group()
      const shaft = new THREE.Mesh(shaftGeom, arrowInk[i])
      const second = new THREE.Mesh(shaftGeom, arrowInk[i])
      const tip = new THREE.Mesh(tipGeom, arrowInk[i])
      root.add(shaft, second, tip)
      shaft.renderOrder = second.renderOrder = tip.renderOrder = 4 + i
      scene.add(root)
      return { kind, root, shaft, second, tip }
    })

    let planeKey = ''
    const world = new THREE.Vector3()
    function update(panel: ReturnType<typeof inputs>, span: number, forceScale: number, inForces: boolean) {
      const { plane, body } = panel
      deck.visible = wedge.visible = !!plane
      stage.visible = !!plane && !inForces
      if (plane) {
        const next = `${plane.position}:${plane.rotation}:${plane.size}`
        if (planeKey !== next) {
          planeKey = next
          pose(deck, plane)
          const bounds = new THREE.Box3()
          boxCorners(plane, (p, i) => {
            if (i >= 4) return
            vertices.setXYZ(i, p.x, p.y, p.z)
            bounds.expandByPoint(p)
          })
          const floor = bounds.min.y - 0.03 * plane.size[1]
          for (let i = 0; i < 4; i++) vertices.setXYZ(i + 4, vertices.getX(i), floor, vertices.getZ(i))
          vertices.needsUpdate = true
          wedgeGeom.computeVertexNormals()
          const pad = Math.max(plane.size[2] * 0.08, plane.size[0] * 0.018)
          const thickness = Math.min(plane.size[2] * 0.065, plane.size[0] * 0.028)
          stage.position.copy(bounds.getCenter(world))
          stage.position.y = floor - thickness / 2
          stage.scale.copy(bounds.getSize(world)).addScalar(pad * 2)
          stage.scale.y = thickness
        }
      }
      block.visible = !!body
      if (body) {
        pose(block, body)
        bodyMesh.geometry = body.kind === 'sphere' ? sphere : body.kind === 'cylinder' ? cylinder : blockShape
        faces.visible = bodyMesh.geometry === blockShape
      }
      const count = Math.min(panel.trail?.length ?? 0, MAX_TRAIL)
      trail.visible = !inForces && count >= 2
      if (trail.visible && panel.trail) {
        for (let i = 0; i < count; i++) points.setXYZ(i, ...panel.trail[i])
        points.needsUpdate = true
        trailGeom.setDrawRange(0, count)
      }
      for (const { kind, root, shaft, second, tip } of arrows) {
        const force = panel.forces.get(kind)
        root.visible = false
        if (!inForces || !force?.vector) continue
        const vector = world.set(...force.vector)
        const magnitude = vector.length()
        if (!magnitude) continue
        root.visible = true
        root.position.set(...force.position)
        root.quaternion.setFromUnitVectors(up, vector.divideScalar(magnitude))
        // All vectors in this comparison share one linear scale and keep their true direction.
        const length = magnitude * forceScale
        const head = Math.min(length * 0.31, span * 0.038)
        const width = Math.min(length * 0.11, span * (kind === 'gravity' ? 0.0055 : 0.008))
        const stem = length - head
        tip.position.y = stem + head / 2
        const radius = width * (kind === 'gravity' ? 3 : 2.15)
        tip.scale.set(radius, head, radius)
        const split = kind === 'friction'
        const first = stem * (split ? 0.40 : 1)
        shaft.position.y = first / 2
        shaft.scale.set(width, first, width)
        second.visible = split
        second.position.y = stem * 0.79
        second.scale.set(width, stem * 0.42, width)
      }
    }
    return { scene, camera, update }
  }

  const slots = [makePanel(), makePanel()]
  const bounds = new THREE.Box3(), center = new THREE.Vector3(), size = new THREE.Vector3()
  const eye = new THREE.Vector3(), right = new THREE.Vector3(), vertical = new THREE.Vector3()
  const spread = (axis: THREE.Vector3) => Math.abs(axis.x) * size.x + Math.abs(axis.y) * size.y + Math.abs(axis.z) * size.z
  let width = 0, height = 0

  function render(frame: Frame) {
    if (width !== frame.width || height !== frame.height) {
      width = frame.width
      height = frame.height
      renderer.setSize(width, height, false)
    }
    const rects = viewports(width, height, frame.panels.length)
    const data = frame.panels.slice(0, rects.length).map(inputs)
    const inForces = frame.view === 'forces'
    bounds.makeEmpty()
    let maxForce = 0
    for (const panel of data) {
      const anchor = panel.plane ?? panel.body
      if (anchor) boxCorners(anchor, (p) => bounds.expandByPoint(p))
      for (const { vector } of panel.forces.values()) if (vector) maxForce = Math.max(maxForce, Math.hypot(...vector))
    }
    if (bounds.isEmpty()) bounds.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1))
    bounds.getCenter(center)
    bounds.getSize(size)
    const span = Math.max(size.x, size.y, size.z, 1e-9)
    const yaw = THREE.MathUtils.clamp(frame.orbit[0] + (inForces ? 0 : -0.37), -1.15, 1.15)
    const pitch = THREE.MathUtils.clamp(frame.orbit[1] + (inForces ? 0 : 0.36), -0.60, 0.90)
    eye.setFromSphericalCoords(1, Math.PI / 2 - pitch, yaw)
    right.crossVectors(up, eye).normalize()
    vertical.crossVectors(eye, right).normalize()
    const scale = Math.max(
      (spread(right) + 0.28 * span) / Math.min(...rects.map((r) => r.width)),
      (spread(vertical) + 0.36 * span) / Math.min(...rects.map((r) => r.height)),
    )
    const forceScale = maxForce ? 0.20 * span / maxForce : 0

    renderer.setScissorTest(false)
    renderer.setViewport(0, 0, width, height)
    renderer.setClearColor(DIVIDER)
    renderer.clear()
    renderer.setScissorTest(true)
    renderer.setClearColor(SURFACE)
    for (const [i, rect] of rects.entries()) {
      const { scene, camera, update } = slots[i]
      camera.position.copy(center).addScaledVector(eye, span * 3)
      camera.lookAt(center)
      camera.left = -rect.width * scale / 2
      camera.right = -camera.left
      camera.top = rect.height * scale / 2
      camera.bottom = -camera.top
      camera.near = span / 1000
      camera.far = span * 8
      camera.updateProjectionMatrix()
      if (data[i]) update(data[i], span, forceScale, inForces)
      renderer.setViewport(rect.x, rect.y, rect.width, rect.height)
      renderer.setScissor(rect.x, rect.y, rect.width, rect.height)
      renderer.clear()
      if (data[i]) renderer.render(scene, camera)
    }
    renderer.setScissorTest(false)
  }

  function dispose() {
    for (const item of resources) item.dispose()
    renderer.dispose()
  }

  return { render, dispose }
}
