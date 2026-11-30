/**
 * PhysicsOS Gemini 3D — PBR Material & Procedural High-DPI Texture Library.
 *
 * Palette is deliberately tuned to harmonize with PhysicsOS's warm sunlit notebook
 * aesthetic (`#f5f4ed` paper, `#3c6249` / `#497357` sage-forest green, machined
 * brass, brushed stainless steel, anodized slate) in light mode and PhysicsOS's
 * charcoal-olive studio surface (`#1d1f21`, `#7fb08f` soft sage) in dark mode.
 */

import * as THREE from 'three'

export interface StudioPalette {
  readonly dark: boolean
  readonly bgHex: number
  readonly fogHex: number
  readonly floorBase: string
  readonly floorGridMinor: string
  readonly floorGridMajor: string
  readonly floorAccentRing: string
  readonly accentHex: number
  readonly accentCss: string
  readonly accentSoftCss: string
  readonly warnHex: number
  readonly warnCss: string
  readonly inkCss: string
  readonly mutedCss: string
  readonly paperCss: string
}

export function getStudioPalette(dark: boolean): StudioPalette {
  if (dark) {
    return {
      dark: true,
      bgHex: 0x1b1d1e,
      fogHex: 0x1b1d1e,
      floorBase: '#212426',
      floorGridMinor: 'rgba(156, 200, 168, 0.08)',
      floorGridMajor: 'rgba(156, 200, 168, 0.19)',
      floorAccentRing: 'rgba(156, 200, 168, 0.28)',
      accentHex: 0x7fb08f,
      accentCss: '#8bc19d',
      accentSoftCss: 'rgba(127, 176, 143, 0.22)',
      warnHex: 0xf59e0b,
      warnCss: '#f7ad31',
      inkCss: '#e4ebe6',
      mutedCss: '#9aa79f',
      paperCss: '#282c2a',
    }
  }
  return {
    dark: false,
    bgHex: 0xf4f3eb,
    fogHex: 0xf4f3eb,
    floorBase: '#f6f5ee',
    floorGridMinor: 'rgba(73, 115, 87, 0.085)',
    floorGridMajor: 'rgba(73, 115, 87, 0.19)',
    floorAccentRing: 'rgba(60, 98, 73, 0.24)',
    accentHex: 0x3c6249,
    accentCss: '#3c6249',
    accentSoftCss: 'rgba(73, 115, 87, 0.18)',
    warnHex: 0xc97a16,
    warnCss: '#b45309',
    inkCss: '#1f2a23',
    mutedCss: '#5e6b62',
    paperCss: '#fcfbf7',
  }
}

export interface StudioMaterialLibrary {
  readonly anodizedSlate: THREE.MeshStandardMaterial
  readonly slateAccent: THREE.MeshStandardMaterial
  readonly brushedSteel: THREE.MeshStandardMaterial
  readonly polishedChrome: THREE.MeshStandardMaterial
  readonly machinedBrass: THREE.MeshStandardMaterial
  readonly warmCopper: THREE.MeshStandardMaterial
  readonly sageAccent: THREE.MeshStandardMaterial
  readonly amberAccent: THREE.MeshStandardMaterial
  readonly blueAccent: THREE.MeshStandardMaterial
  readonly crimsonAccent: THREE.MeshStandardMaterial
  readonly ceramicWhite: THREE.MeshStandardMaterial
  readonly rubberMatte: THREE.MeshStandardMaterial
  readonly warmWood: THREE.MeshStandardMaterial
  readonly opticalGlass: THREE.MeshPhysicalMaterial
  readonly frostedAcrylic: THREE.MeshStandardMaterial
  readonly waterSurface: THREE.MeshPhysicalMaterial
  readonly cordDark: THREE.MeshStandardMaterial
  updateTheme(palette: StudioPalette): void
  dispose(): void
}

export function createStudioMaterialLibrary(initialPalette: StudioPalette): StudioMaterialLibrary {
  const anodizedSlate = new THREE.MeshStandardMaterial({
    color: 0x24312a,
    metalness: 0.42,
    roughness: 0.36,
  })
  const slateAccent = new THREE.MeshStandardMaterial({
    color: 0x34463d,
    metalness: 0.38,
    roughness: 0.42,
  })
  const brushedSteel = new THREE.MeshStandardMaterial({
    color: 0xcbd3ce,
    metalness: 0.86,
    roughness: 0.24,
  })
  const polishedChrome = new THREE.MeshStandardMaterial({
    color: 0xe6ece8,
    metalness: 0.94,
    roughness: 0.14,
  })
  const machinedBrass = new THREE.MeshStandardMaterial({
    color: 0xd49b38,
    metalness: 0.88,
    roughness: 0.22,
  })
  const warmCopper = new THREE.MeshStandardMaterial({
    color: 0xc26d3a,
    metalness: 0.84,
    roughness: 0.28,
  })
  const sageAccent = new THREE.MeshStandardMaterial({
    color: initialPalette.accentHex,
    metalness: 0.18,
    roughness: 0.34,
  })
  const amberAccent = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    metalness: 0.22,
    roughness: 0.32,
  })
  const blueAccent = new THREE.MeshStandardMaterial({
    color: 0x2563eb,
    metalness: 0.2,
    roughness: 0.34,
  })
  const crimsonAccent = new THREE.MeshStandardMaterial({
    color: 0xdc3b3b,
    metalness: 0.2,
    roughness: 0.34,
  })
  const ceramicWhite = new THREE.MeshStandardMaterial({
    color: 0xf7f6f0,
    metalness: 0.05,
    roughness: 0.48,
  })
  const rubberMatte = new THREE.MeshStandardMaterial({
    color: 0x1d2320,
    metalness: 0.04,
    roughness: 0.86,
  })
  const warmWood = new THREE.MeshStandardMaterial({
    color: 0xa67c52,
    metalness: 0.04,
    roughness: 0.68,
  })
  // Avoid `transmission > 0` on MeshPhysicalMaterial, which forces Three.js to run a
  // second full-scene render pass + mipmap blur every single frame. Clearcoat + IBL env
  // reflections produce crisp crystalline glass at 2x frame rate.
  const opticalGlass = new THREE.MeshPhysicalMaterial({
    color: 0xd9f0ec,
    metalness: 0.06,
    roughness: 0.08,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    reflectivity: 0.9,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  })
  const frostedAcrylic = new THREE.MeshStandardMaterial({
    color: 0xfaf9f4,
    metalness: 0.04,
    roughness: 0.24,
    transparent: true,
    opacity: 0.58,
    side: THREE.DoubleSide,
    depthWrite: false,
  })
  const waterSurface = new THREE.MeshPhysicalMaterial({
    color: 0x4ca69a,
    metalness: 0.06,
    roughness: 0.14,
    clearcoat: 0.85,
    clearcoatRoughness: 0.1,
    transparent: true,
    opacity: 0.52,
    side: THREE.DoubleSide,
    depthWrite: false,
  })
  const cordDark = new THREE.MeshStandardMaterial({
    color: 0x4b5750,
    metalness: 0.25,
    roughness: 0.52,
  })

  const all: THREE.Material[] = [
    anodizedSlate,
    slateAccent,
    brushedSteel,
    polishedChrome,
    machinedBrass,
    warmCopper,
    sageAccent,
    amberAccent,
    blueAccent,
    crimsonAccent,
    ceramicWhite,
    rubberMatte,
    warmWood,
    opticalGlass,
    frostedAcrylic,
    waterSurface,
    cordDark,
  ]

  return {
    anodizedSlate,
    slateAccent,
    brushedSteel,
    polishedChrome,
    machinedBrass,
    warmCopper,
    sageAccent,
    amberAccent,
    blueAccent,
    crimsonAccent,
    ceramicWhite,
    rubberMatte,
    warmWood,
    opticalGlass,
    frostedAcrylic,
    waterSurface,
    cordDark,
    updateTheme(palette: StudioPalette) {
      sageAccent.color.setHex(palette.accentHex)
      frostedAcrylic.color.setHex(palette.dark ? 0x2c3430 : 0xfaf9f4)
      frostedAcrylic.opacity = palette.dark ? 0.56 : 0.72
      ceramicWhite.color.setHex(palette.dark ? 0xd9dfd9 : 0xf7f6f0)
      cordDark.color.setHex(palette.dark ? 0x9aa9a0 : 0x4b5750)
    },
    dispose() {
      for (const mat of all) mat.dispose()
    },
  }
}

/**
 * Create a high-DPI laboratory floor texture matching PhysicsOS's warm parchment
 * or charcoal-olive studio floor.
 */
export function createStudioFloorTexture(palette: StudioPalette): THREE.CanvasTexture {
  const size = 1024
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (ctx !== null) {
    ctx.fillStyle = palette.floorBase
    ctx.fillRect(0, 0, size, size)

    // Subtle radial vignette glow centered on the workbench
    const rad = ctx.createRadialGradient(size / 2, size / 2, 40, size / 2, size / 2, size * 0.52)
    rad.addColorStop(0, palette.dark ? 'rgba(127, 176, 143, 0.08)' : 'rgba(255, 255, 250, 0.65)')
    rad.addColorStop(1, 'rgba(0, 0, 0, 0)')
    ctx.fillStyle = rad
    ctx.fillRect(0, 0, size, size)

    // Minor grid (16 divisions)
    const minorStep = size / 16
    ctx.strokeStyle = palette.floorGridMinor
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let i = 0; i <= 16; i++) {
      const p = i * minorStep
      ctx.moveTo(p, 0)
      ctx.lineTo(p, size)
      ctx.moveTo(0, p)
      ctx.lineTo(size, p)
    }
    ctx.stroke()

    // Major grid (4 divisions)
    const majorStep = size / 4
    ctx.strokeStyle = palette.floorGridMajor
    ctx.lineWidth = 1.6
    ctx.beginPath()
    for (let i = 0; i <= 4; i++) {
      const p = i * majorStep
      ctx.moveTo(p, 0)
      ctx.lineTo(p, size)
      ctx.moveTo(0, p)
      ctx.lineTo(size, p)
    }
    ctx.stroke()
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(7, 7)
  texture.anisotropy = 8
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

/**
 * High-DPI semi-circular protractor texture (0° at straight-down, ±80° symmetric ticks)
 * with shaded `≤5° 小摆角区` wedge matching PhysicsOS's sage-green palette.
 */
export function createProtractorTexture(palette: StudioPalette): THREE.CanvasTexture {
  const width = 1024
  const height = 560
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')

  if (ctx !== null) {
    ctx.clearRect(0, 0, width, height)
    const cx = width / 2
    const cy = 44
    const outerR = 468
    const innerR = 112

    // Frosted disc backdrop
    ctx.save()
    ctx.beginPath()
    ctx.arc(cx, cy, outerR, 0, Math.PI, false)
    ctx.closePath()
    ctx.fillStyle = palette.dark ? 'rgba(34, 42, 38, 0.74)' : 'rgba(252, 251, 246, 0.86)'
    ctx.fill()
    ctx.lineWidth = 4
    ctx.strokeStyle = palette.dark ? 'rgba(156, 200, 168, 0.35)' : 'rgba(60, 98, 73, 0.28)'
    ctx.stroke()
    ctx.restore()

    // Inner cutout subtle arc
    ctx.save()
    ctx.beginPath()
    ctx.arc(cx, cy, innerR, 0, Math.PI, false)
    ctx.strokeStyle = palette.dark ? 'rgba(156, 200, 168, 0.2)' : 'rgba(60, 98, 73, 0.16)'
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.restore()

    // Small-angle zone (≤ 5°) highlight wedge around 0° (straight down = Math.PI/2)
    const fiveRad = (5 * Math.PI) / 180
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.arc(cx, cy, outerR - 8, Math.PI / 2 - fiveRad, Math.PI / 2 + fiveRad, false)
    ctx.closePath()
    ctx.fillStyle = palette.dark ? 'rgba(127, 176, 143, 0.34)' : 'rgba(73, 115, 87, 0.22)'
    ctx.fill()
    ctx.restore()

    // Degree tick marks from -85° to +85°
    for (let deg = -85; deg <= 85; deg += 1) {
      const a = Math.PI / 2 - (deg * Math.PI) / 180
      const isMajor = deg % 10 === 0
      const isMid = deg % 5 === 0
      const len = isMajor ? 34 : isMid ? 22 : 12
      const r0 = outerR - 4
      const r1 = outerR - 4 - len

      ctx.beginPath()
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0)
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1)
      ctx.lineWidth = deg === 0 ? 3.5 : isMajor ? 2.6 : isMid ? 1.8 : 1.1
      ctx.strokeStyle =
        deg === 0
          ? palette.accentCss
          : Math.abs(deg) <= 5
            ? palette.accentCss
            : palette.dark
              ? 'rgba(226, 235, 229, 0.72)'
              : 'rgba(38, 63, 47, 0.68)'
      ctx.stroke()

      if (isMajor && Math.abs(deg) <= 80) {
        const labelR = outerR - 66
        const lx = cx + Math.cos(a) * labelR
        const ly = cy + Math.sin(a) * labelR
        ctx.save()
        ctx.translate(lx, ly)
        ctx.font = deg === 0 ? '800 30px ui-monospace, SFMono-Regular, monospace' : '700 25px ui-monospace, SFMono-Regular, monospace'
        ctx.fillStyle = deg === 0 ? palette.accentCss : palette.inkCss
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(`${Math.abs(deg)}°`, 0, 0)
        ctx.restore()
      }
    }

    // Center badge pill so text stays razor sharp behind the pendulum cord
    ctx.save()
    const pillW = 204
    const pillH = 40
    const px = cx - pillW / 2
    const py = cy + 272
    ctx.fillStyle = palette.dark ? 'rgba(32, 40, 36, 0.88)' : 'rgba(252, 251, 246, 0.92)'
    ctx.beginPath()
    ctx.roundRect(px, py, pillW, pillH, 20)
    ctx.fill()
    ctx.strokeStyle = palette.dark ? 'rgba(156, 200, 168, 0.42)' : 'rgba(60, 98, 73, 0.32)'
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.font = '700 22px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
    ctx.fillStyle = palette.accentCss
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('≤ 5° 小摆角区', cx, py + pillH / 2 + 1)
    ctx.restore()
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.anisotropy = 8
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

/**
 * High-DPI vertical metric scale ruler texture (0.0 m at top down to `maxMeters` m).
 */
export function createVerticalRulerTexture(
  palette: StudioPalette,
  maxMeters = 2.6,
): THREE.CanvasTexture {
  const width = 256
  const height = 1024
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')

  if (ctx !== null) {
    ctx.fillStyle = palette.dark ? '#262b28' : '#fbfaf4'
    ctx.fillRect(0, 0, width, height)

    ctx.strokeStyle = palette.dark ? 'rgba(156, 200, 168, 0.3)' : 'rgba(60, 98, 73, 0.25)'
    ctx.lineWidth = 4
    ctx.strokeRect(2, 2, width - 4, height - 4)

    const padTop = 30
    const padBottom = 30
    const usableH = height - padTop - padBottom
    const totalDeci = Math.round(maxMeters * 10)

    for (let i = 0; i <= totalDeci * 2; i++) {
      const m = i * 0.05
      const y = padTop + (m / maxMeters) * usableH
      const isHalf = i % 10 === 0
      const isDeci = i % 2 === 0
      const tickW = isHalf ? 72 : isDeci ? 46 : 26

      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(tickW, y)
      ctx.lineWidth = isHalf ? 3.2 : isDeci ? 2 : 1.2
      ctx.strokeStyle = isHalf ? palette.accentCss : palette.mutedCss
      ctx.stroke()

      if (isHalf) {
        ctx.font = '700 28px ui-monospace, SFMono-Regular, monospace'
        ctx.fillStyle = palette.inkCss
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.fillText(`${m.toFixed(1)}m`, tickW + 12, y)
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.anisotropy = 8
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

/**
 * High-DPI circular analog meter face texture (Ammeter `A`, Voltmeter `V`, Dynamometer `N`).
 */
export function createMeterFaceTexture(
  symbol: string,
  reading: string,
  fraction: number,
  palette: StudioPalette,
  accentColor?: string,
): THREE.CanvasTexture {
  const size = 512
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')

  if (ctx !== null) {
    const cx = size / 2
    const cy = size / 2
    const r = size * 0.45
    const accent = accentColor ?? palette.accentCss

    ctx.fillStyle = palette.dark ? '#232825' : '#fdfcf7'
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.lineWidth = 10
    ctx.strokeStyle = palette.dark ? '#3f4b44' : '#324239'
    ctx.stroke()

    // Scale arc (-135° to -45° -> actually -210° to +30° in canvas coords)
    const startA = Math.PI * 0.85
    const endA = Math.PI * 2.15
    const steps = 20
    for (let i = 0; i <= steps; i++) {
      const f = i / steps
      const a = startA + f * (endA - startA)
      const major = i % 5 === 0
      const r0 = r - 22
      const r1 = r - (major ? 56 : 38)
      ctx.beginPath()
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0)
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1)
      ctx.lineWidth = major ? 5 : 2.5
      ctx.strokeStyle = major ? palette.inkCss : palette.mutedCss
      ctx.stroke()
    }

    // Symbol
    ctx.font = '800 72px Inter, system-ui, sans-serif'
    ctx.fillStyle = accent
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(symbol, cx, cy - 36)

    // Reading pill
    ctx.font = '700 40px ui-monospace, SFMono-Regular, monospace'
    ctx.fillStyle = palette.inkCss
    ctx.fillText(reading, cx, cy + 112)

    // Needle
    const clamped = Math.max(0, Math.min(1, fraction))
    const needleA = startA + clamped * (endA - startA)
    ctx.save()
    ctx.strokeStyle = '#dc3b3b'
    ctx.lineWidth = 7
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(cx - Math.cos(needleA) * 28, cy - Math.sin(needleA) * 28)
    ctx.lineTo(cx + Math.cos(needleA) * (r - 64), cy + Math.sin(needleA) * (r - 64))
    ctx.stroke()
    ctx.fillStyle = '#26332b'
    ctx.beginPath()
    ctx.arc(cx, cy, 16, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.anisotropy = 4
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

/**
 * Create a crisp floating 3D label sprite matching PhysicsOS's warm glass pill style.
 */
export function createLabelSprite(
  text: string,
  palette: StudioPalette,
  options?: { accent?: string; scale?: number },
): THREE.Sprite {
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  if (ctx !== null) {
    ctx.clearRect(0, 0, 512, 128)
    ctx.font = '650 38px "PingFang SC", "Microsoft YaHei", ui-monospace, sans-serif'
    const textW = Math.min(460, Math.max(110, ctx.measureText(text).width + 54))
    const x = (512 - textW) / 2
    const y = 26
    const h = 76
    const r = 38

    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.lineTo(x + textW - r, y)
    ctx.quadraticCurveTo(x + textW, y, x + textW, y + r)
    ctx.quadraticCurveTo(x + textW, y + h, x + textW - r, y + h)
    ctx.lineTo(x + r, y + h)
    ctx.quadraticCurveTo(x, y + h, x, y + r)
    ctx.quadraticCurveTo(x, y, x + r, y)
    ctx.closePath()

    ctx.fillStyle = palette.dark ? 'rgba(35, 39, 37, 0.88)' : 'rgba(255, 254, 249, 0.92)'
    ctx.fill()
    ctx.lineWidth = 3
    ctx.strokeStyle = options?.accent ?? (palette.dark ? 'rgba(156, 200, 168, 0.45)' : 'rgba(60, 98, 73, 0.35)')
    ctx.stroke()

    ctx.fillStyle = options?.accent ?? palette.inkCss
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, 256, y + h / 2 + 2)
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  const mat = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
  })
  const sprite = new THREE.Sprite(mat)
  const s = options?.scale ?? 1.0
  sprite.scale.set(1.25 * s, 0.3125 * s, 1)
  sprite.renderOrder = 20
  return sprite
}
