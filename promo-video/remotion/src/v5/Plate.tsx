/**
 * 「活的画板」：一张 3840×2160 的水彩画 + 它的深度图，用 WebGL 做 2.5D 视差。
 *
 * - 相机在画板坐标里（1920×1080 单位，= 画板像素 / 2）：(cx, cy) 对准画面中心，zoom = 1 时整幅画正好铺满。
 * - par / dolly：相机横移与前推时，近处比远处多动一点（按深度图位移采样，迭代 4 次求稳）。
 * - draw：每帧在一张与画板同分辨率的 2D 画布上画「叠加层」（铜球、指针、光的揭示……），
 *   它和画板一起进同一次位移采样，所以叠加物永远贴在画里，不会因为视差漂开。
 *
 * 逐帧纯函数：所有状态来自 props，渲染时每帧重画；贴图加载用 delayRender 挡住首帧。
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cancelRender, continueRender, delayRender, staticFile } from 'remotion'
import { T } from './theme'

export type Cam = { cx: number; cy: number; zoom: number }
export type OverlayDraw = (ctx: CanvasRenderingContext2D, images: Record<string, HTMLImageElement>) => void

export type PlateProps = {
  /** public/v5/plates/<name>.jpg */
  name: string
  /** public/v5/depth/<depth>.png，缺省同 name */
  depth?: string
  cam: Cam
  /** 相机横移量（画板单位）：最近与最远之间相差这么多 */
  par?: { x: number; y: number }
  /** 相机前推量：近处额外放大的比例 */
  dolly?: number
  /** 位移为零的深度（0 远 … 1 近） */
  focus?: number
  /** 深度图取样的模糊级别（mip 级；越大位移越柔、越不撕裂） */
  lod?: number
  /** 叠加层用到的其它图片：key → public 下的路径 */
  images?: Record<string, string>
  draw?: OverlayDraw
  /** 饱和度（1 = 原样） */
  sat?: number
  /** 向纸白淡出 0…1 */
  fade?: number
  /** 整体提亮（加在画上，0…1） */
  lift?: number
  /** 画布像素尺寸（缺省 1920×1080）；相机的 zoom 始终是「画板单位 → 画布像素」 */
  w?: number
  h?: number
  style?: React.CSSProperties
}

const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`

const FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uPlate;
uniform sampler2D uDepth;
uniform sampler2D uOver;
uniform vec2 uCenter;
uniform float uZoom;
uniform vec2 uView;
uniform vec2 uPar;
uniform float uDolly;
uniform float uFocus;
uniform float uLod;
uniform float uHasOver;
uniform float uSat;
uniform float uFade;
uniform float uLift;
uniform vec3 uPaper;
void main() {
  vec2 p = uCenter + (vUv - 0.5) * uView / uZoom;
  vec2 q = p;
  for (int i = 0; i < 4; i++) {
    float d = textureLod(uDepth, q, uLod).r - uFocus;
    q = p + (uPar + (uCenter - p) * uDolly) * d;
  }
  vec3 c = texture(uPlate, q).rgb;
  if (uHasOver > 0.5) {
    vec4 o = texture(uOver, q);
    c = c * (1.0 - o.a) + o.rgb;
  }
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, uSat);
  c = c + (vec3(1.0) - c) * uLift;
  c = mix(c, uPaper, uFade);
  outColor = vec4(c, 1.0);
}`

type GLState = {
  gl: WebGL2RenderingContext
  prog: WebGLProgram
  u: Record<string, WebGLUniformLocation | null>
  over: WebGLTexture
  overCanvas: HTMLCanvasElement
  overCtx: CanvasRenderingContext2D
  images: Record<string, HTMLImageElement>
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const im = new Image()
    im.onload = () => resolve(im)
    im.onerror = () => reject(new Error(`plate image failed: ${src}`))
    im.src = staticFile(src)
  })

const PW = 3840
const PH = 2160

function setup(canvas: HTMLCanvasElement, plate: HTMLImageElement, depth: HTMLImageElement): Omit<GLState, 'images'> {
  const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false, alpha: false, premultipliedAlpha: true })
  if (!gl) throw new Error('WebGL2 unavailable')
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
    return s
  }
  const prog = gl.createProgram()!
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT))
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG))
  gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link')
  gl.useProgram(prog)
  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  const loc = gl.getAttribLocation(prog, 'aPos')
  gl.enableVertexAttribArray(loc)
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)

  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
  const tex = (unit: number, source: TexImageSource | null, premultiply: boolean) => {
    const t = gl.createTexture()!
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply)
    if (source) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]))
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.generateMipmap(gl.TEXTURE_2D)
    return t
  }
  tex(0, plate, false)
  tex(1, depth, false)
  const over = tex(2, null, true)
  const u: GLState['u'] = {}
  for (const n of ['uPlate', 'uDepth', 'uOver', 'uCenter', 'uZoom', 'uView', 'uPar', 'uDolly', 'uFocus', 'uLod', 'uHasOver', 'uSat', 'uFade', 'uLift', 'uPaper']) u[n] = gl.getUniformLocation(prog, n)
  gl.uniform1i(u.uPlate, 0)
  gl.uniform1i(u.uDepth, 1)
  gl.uniform1i(u.uOver, 2)
  const overCanvas = document.createElement('canvas')
  overCanvas.width = PW
  overCanvas.height = PH
  const overCtx = overCanvas.getContext('2d')!
  return { gl, prog, u, over, overCanvas, overCtx }
}

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255) as [number, number, number]

export const Plate: React.FC<PlateProps> = (props) => {
  const { name, depth, images } = props
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const st = useRef<GLState | null>(null)
  const [ready, setReady] = useState(false)
  const [handle] = useState(() => delayRender(`v5 plate ${name}`, { timeoutInMilliseconds: 180_000 }))
  const released = useRef(false)
  const release = () => {
    if (!released.current) {
      released.current = true
      continueRender(handle)
    }
  }

  useEffect(() => {
    let dead = false
    const extra = Object.entries(images ?? {})
    Promise.all([loadImage(`v5/plates/${name}.jpg`), loadImage(`v5/depth/${depth ?? name}.png`), ...extra.map(([, src]) => loadImage(src))])
      .then(([plate, dep, ...rest]) => {
        if (dead || !canvasRef.current) return
        const base = setup(canvasRef.current, plate, dep)
        st.current = { ...base, images: Object.fromEntries(extra.map(([k], i) => [k, rest[i]])) }
        setReady(true)
      })
      .catch((e) => cancelRender(e))
    return () => {
      dead = true
      st.current?.gl.getExtension('WEBGL_lose_context')?.loseContext()
      st.current = null
      release()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, depth])

  useLayoutEffect(() => {
    const s = st.current
    if (!ready || !s) return
    const { gl, u } = s
    const { cam, par, dolly = 0, focus = 0.45, lod = 3.5, draw, sat = 1, fade = 0, lift = 0, w = 1920, h = 1080 } = props
    if (draw) {
      const ctx = s.overCtx
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      ctx.clearRect(0, 0, PW, PH)
      draw(ctx, s.images)
      gl.activeTexture(gl.TEXTURE2)
      gl.bindTexture(gl.TEXTURE_2D, s.over)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, s.overCanvas)
      gl.generateMipmap(gl.TEXTURE_2D)
    }
    gl.viewport(0, 0, w, h)
    gl.uniform2f(u.uView, w / 1920, h / 1080)
    gl.uniform2f(u.uCenter, cam.cx / 1920, cam.cy / 1080)
    gl.uniform1f(u.uZoom, cam.zoom)
    gl.uniform2f(u.uPar, (par?.x ?? 0) / 1920, (par?.y ?? 0) / 1080)
    gl.uniform1f(u.uDolly, dolly)
    gl.uniform1f(u.uFocus, focus)
    gl.uniform1f(u.uLod, lod)
    gl.uniform1f(u.uHasOver, draw ? 1 : 0)
    gl.uniform1f(u.uSat, sat)
    gl.uniform1f(u.uFade, fade)
    gl.uniform1f(u.uLift, lift)
    gl.uniform3f(u.uPaper, ...hex(T.paper))
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    gl.flush()
    release()
  })

  const cw = props.w ?? 1920
  const ch = props.h ?? 1080
  return <canvas ref={canvasRef} width={cw} height={ch} style={{ position: 'absolute', left: 0, top: 0, width: cw, height: ch, display: 'block', ...props.style }} />
}

/** 画板单位 → 屏幕像素（与着色器同一套换算，不含视差）。 */
export const plateToScreen = (cam: Cam, x: number, y: number) => ({ x: 960 + (x - cam.cx) * cam.zoom, y: 540 + (y - cam.cy) * cam.zoom })
