export const DECLARATIVE_RENDERER_BUILD_ID = 'physicsos-three-webgl:0.180.0-declarative.1'

const finitePositive = value => typeof value === 'number' && Number.isFinite(value) && value > 0

/**
 * Shared trusted renderer for the narrow magnetic declarative contract.
 * The browser and the eventual product player both consume this module; the
 * validator observes its actual WebGL2 pixels independently of this adapter.
 */
export function createMagneticRenderer(THREE, canvas, options) {
  if (THREE?.REVISION !== '180') throw new Error('THREE_REVISION_UNSUPPORTED')
  if (!(canvas instanceof HTMLCanvasElement) || typeof options !== 'object' || options === null) {
    throw new Error('RENDERER_INPUT_INVALID')
  }
  const { primitive, extent, width = 1024, height = 576, margin = 1.25 } = options
  if (typeof primitive !== 'object' || primitive === null || primitive.kind !== 'sphere'
    || primitive.semanticRole !== 'body' || typeof primitive.id !== 'string' || !primitive.id
    || typeof primitive.bindingId !== 'string' || primitive.bindingId !== primitive.id
    || !Array.isArray(primitive.dimensions) || primitive.dimensions.length !== 1
    || !finitePositive(primitive.dimensions[0]) || typeof extent !== 'object' || extent === null
    || !finitePositive(extent.width) || !finitePositive(extent.height)
    || !Number.isSafeInteger(width) || width < 256 || width > 2048
    || !Number.isSafeInteger(height) || height < 144 || height > 2048
    || !finitePositive(margin) || margin < 1.1 || margin > 2) {
    throw new Error('RENDERER_CONTRACT_INVALID')
  }

  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: false,
    antialias: false,
    preserveDrawingBuffer: true,
    powerPreference: 'low-power',
    failIfMajorPerformanceCaveat: false,
  })
  if (!renderer.capabilities.isWebGL2) {
    renderer.dispose()
    throw new Error('WEBGL2_REQUIRED')
  }
  renderer.setPixelRatio(1)
  renderer.setSize(width, height, false)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.NoToneMapping
  renderer.setClearColor('#edf0ea', 1)

  const scene = new THREE.Scene()
  scene.background = new THREE.Color('#edf0ea')
  const frustumWidth = extent.width * margin
  const frustumHeight = extent.height * margin
  const camera = new THREE.OrthographicCamera(
    -frustumWidth / 2,
    frustumWidth / 2,
    frustumHeight / 2,
    -frustumHeight / 2,
    0.1,
    200,
  )
  camera.position.set(0, 0, 100)
  camera.up.set(0, 1, 0)
  camera.lookAt(0, 0, 0)
  camera.updateProjectionMatrix()

  const geometry = new THREE.SphereGeometry(primitive.dimensions[0], 24, 16)
  const material = new THREE.MeshBasicMaterial({ color: '#c62828' })
  const particle = new THREE.Mesh(geometry, material)
  particle.name = primitive.id
  particle.userData.bindingId = primitive.bindingId
  scene.add(particle)

  let disposed = false
  return Object.freeze({
    buildId: DECLARATIVE_RENDERER_BUILD_ID,
    renderer,
    canvas,
    camera,
    extent: Object.freeze({ width: extent.width, height: extent.height }),
    primitive: Object.freeze({
      id: primitive.id,
      bindingId: primitive.bindingId,
      kind: primitive.kind,
      semanticRole: primitive.semanticRole,
      dimensions: Object.freeze([...primitive.dimensions]),
    }),
    renderParticle(frame) {
      if (disposed) throw new Error('RENDERER_DISPOSED')
      if (typeof frame !== 'object' || frame === null || frame.id !== primitive.bindingId
        || !finitePositive(frame.radius) || Math.abs(frame.radius - primitive.dimensions[0]) > 1e-6
        || typeof frame.x !== 'number' || !Number.isFinite(frame.x)
        || typeof frame.y !== 'number' || !Number.isFinite(frame.y)) {
        throw new Error('PARTICLE_BINDING_INVALID')
      }
      particle.position.set(frame.x - extent.width / 2, frame.y - extent.height / 2, 0)
      particle.updateMatrixWorld(true)
      renderer.render(scene, camera)
      return Object.freeze({ id: particle.name, bindingId: particle.userData.bindingId })
    },
    dispose() {
      if (disposed) return
      disposed = true
      geometry.dispose()
      material.dispose()
      renderer.dispose()
    },
  })
}
