import { useEffect, useRef } from 'react'
import css from './shell.module.css'

const VERTEX = `#version 300 es
void main() {
  vec2 corner = vec2(ivec2((gl_VertexID << 1) & 2, gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 resolution;
uniform float phase;
uniform float dark;
out vec4 pixel;

void main() {
  vec2 uv = gl_FragCoord.xy / resolution;
  vec2 p = (uv - 0.5) * vec2(resolution.x / resolution.y, 1.0);
  vec2 stream = vec2(dot(p, vec2(0.91, -0.42)), dot(p, vec2(0.42, 0.91)));
  float s = stream.x;
  float t = phase;
  // The two wave fronts travel at different rates along a bent current.
  float channel = stream.y + 0.16 * sin(3.2 * s - 2.0 * t)
                           + 0.05 * sin(8.0 * s + 3.0 * t + stream.y * 4.0);
  float deep = sin(8.9 * channel - t + 0.52 * cos(3.4 * s + 2.0 * t));
  float ripple = 26.0 * channel - 4.0 * t + 0.85 * sin(7.0 * s - 2.0 * t);
  float cross = 16.0 * stream.y - 6.1 * s + 3.0 * t + 1.45 * sin(3.2 * s - t);
  float crest = pow(0.5 + 0.5 * cos(ripple + 0.55 * sin(cross)), 9.0);
  float silver = pow(0.5 + 0.5 * cos(cross + 0.7 * sin(ripple)), 8.0);
  float glint = crest * (0.48 + 0.52 * smoothstep(-0.6, 1.0, cos(cross))) + silver * 0.19;
  float hue = smoothstep(-0.65, 0.92, stream.x + 0.26 * cos(3.0 * stream.y - t));
  float depth = 0.26 + 0.17 * deep + 0.10 * sin(ripple - 0.65);

  vec3 daylight = mix(vec3(0.973, 0.983, 0.986), vec3(0.991, 0.981, 0.944), uv.y);
  vec3 current = mix(vec3(0.67, 0.86, 0.83), vec3(0.69, 0.83, 0.93), hue);
  vec3 lightWater = mix(mix(daylight, current, depth), vec3(0.995, 1.0, 0.986), glint * 0.64);
  vec3 night = mix(vec3(0.081, 0.126, 0.148), vec3(0.126, 0.153, 0.155), uv.y);
  vec3 darkCurrent = mix(vec3(0.16, 0.36, 0.32), vec3(0.15, 0.31, 0.43), hue);
  vec3 darkWater = mix(night, darkCurrent, depth + glint * 0.18);
  pixel = vec4(mix(lightWater, darkWater, dark), 1.0);
}`

const CYCLE_SECONDS = 96

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader
  gl.deleteShader(shader)
  return null
}

function createWaterProgram(gl: WebGL2RenderingContext) {
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX)
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT)
  const program = vertex && fragment ? gl.createProgram() : null
  if (program && vertex && fragment) {
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.linkProgram(program)
  }
  if (vertex) gl.deleteShader(vertex)
  if (fragment) gl.deleteShader(fragment)
  if (!program) return null
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }
  return {
    program,
    resolution: gl.getUniformLocation(program, 'resolution'),
    phase: gl.getUniformLocation(program, 'phase'),
    dark: gl.getUniformLocation(program, 'dark'),
  }
}

function runWater(canvas: HTMLCanvasElement) {
  if (typeof ResizeObserver !== 'function') return
  const quiet = window.matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (forced-colors: active)')
  const compact = window.matchMedia('(max-width: 780px), (pointer: coarse)')
  const cover = document.getElementById('startup')
  let gl: WebGL2RenderingContext | null = null
  let water: ReturnType<typeof createWaterProgram> = null
  let failed = false
  let frame: number | undefined
  let previous: number | undefined
  let time = 0
  let bounds = canvas.getBoundingClientRect()

  const mayRender = () => !failed && !cover?.isConnected && !quiet.matches && !document.hidden && !document.fullscreenElement && bounds.width > 0 && bounds.height > 0

  const stop = () => {
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    frame = undefined
    previous = undefined
    canvas.removeAttribute('data-water-active')
  }

  function draw(now: number) {
    frame = undefined
    if (!mayRender()) { stop(); return }

    if (!water) {
      try {
        gl ??= canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true })
      } catch { failed = true; return }
      if (gl?.isContextLost()) return
      water = gl ? createWaterProgram(gl) : null
      if (!gl || !water) { failed = true; stop(); return }
    }
    if (!gl || gl.isContextLost()) { stop(); return }

    const interval = 1000 / (compact.matches ? 24 : 30)
    if (previous === undefined || now - previous >= interval - 0.1) {
      const pixels = compact.matches ? 130_000 : 360_000
      const scale = Math.min(1, (compact.matches ? 520 : 880) / Math.max(bounds.width, bounds.height), Math.sqrt(pixels / (bounds.width * bounds.height)))
      const width = Math.max(1, Math.floor(bounds.width * scale))
      const height = Math.max(1, Math.floor(bounds.height * scale))
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      // Preserve the phase while suspended instead of jumping on return.
      time = (time + (previous === undefined ? 0 : Math.min(now - previous, 80) / 1000)) % CYCLE_SECONDS
      gl.viewport(0, 0, width, height)
      gl.useProgram(water.program)
      gl.uniform2f(water.resolution, width, height)
      gl.uniform1f(water.phase, time * Math.PI * 2 / CYCLE_SECONDS)
      gl.uniform1f(water.dark, Number(document.body.hasAttribute('data-ds-dark-theme')))
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      if (previous === undefined) {
        if (gl.getError() !== gl.NO_ERROR) { failed = !gl.isContextLost(); stop(); return }
        canvas.setAttribute('data-water-active', '')
      }
      previous = now
    }
    frame = window.requestAnimationFrame(draw)
  }

  const sync = () => {
    if (!mayRender()) stop()
    else if (frame === undefined) frame = window.requestAnimationFrame(draw)
  }
  const measure = () => { bounds = canvas.getBoundingClientRect(); sync() }
  const lose = (event: Event) => { event.preventDefault(); stop(); water = null }
  const restore = () => { failed = false; sync() }
  const observer = new ResizeObserver(measure)
  observer.observe(canvas)
  const coverObserver = cover?.parentNode ? new MutationObserver(() => {
    if (cover.isConnected) return
    coverObserver?.disconnect()
    sync()
  }) : null
  if (cover?.parentNode) coverObserver?.observe(cover.parentNode, { childList: true })
  canvas.addEventListener('webglcontextlost', lose)
  canvas.addEventListener('webglcontextrestored', restore)
  quiet.addEventListener('change', sync)
  document.addEventListener('visibilitychange', sync)
  document.addEventListener('fullscreenchange', sync)
  sync()

  return () => {
    stop()
    observer.disconnect()
    coverObserver?.disconnect()
    canvas.removeEventListener('webglcontextlost', lose)
    canvas.removeEventListener('webglcontextrestored', restore)
    quiet.removeEventListener('change', sync)
    document.removeEventListener('visibilitychange', sync)
    document.removeEventListener('fullscreenchange', sync)
    if (gl && water) {
      gl.useProgram(null)
      gl.deleteProgram(water.program)
    }
  }
}

export function WorkspaceWaterBackdrop() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => ref.current ? runWater(ref.current) : undefined, [])
  return <canvas ref={ref} width={1} height={1} className={css.waterBackdrop} data-workspace-water aria-hidden="true" />
}
