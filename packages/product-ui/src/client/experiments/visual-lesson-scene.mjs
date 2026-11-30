import * as T from 'three'

const V = (arr) => new T.Vector3().fromArray(arr)
const up = new T.Vector3(0, 1, 0)
const matte = (color) => new T.MeshStandardMaterial({ color, roughness: .8, metalness: .02, fog: false })
const ink = (color, overlay = false) => new T.MeshBasicMaterial({ color, depthTest: !overlay, depthWrite: !overlay, fog: false })
const trailRadius = .0044, arrowRadius = .0058

export function releaseTree(root) {
  const assets = new Set()
  root.traverse((n) => {
    if (n.geometry) assets.add(n.geometry)
    for (const m of n.material ? [].concat(n.material) : []) { assets.add(m); if (m.map) assets.add(m.map) }
  })
  for (const asset of assets) asset.dispose()
  root.clear()
}

function canonicalEye(model) {
  let tilt = 0
  for (const o of model.objects) if (o.kind === 'plane') for (const v of model.byVariant.values()) {
    const [x, y, z] = v.apparatus?.[o.id]?.rotation ?? o.rotation
    if (Math.abs(x) + Math.abs(y) <= .01 && Math.abs(z) <= 1.49 && Math.abs(z) > Math.abs(tilt)) tilt = z
  }
  // Show the top of an incline without looking straight down on its vectors; screen up remains world up.
  if (Math.abs(tilt) > .005) return { eye: new T.Vector3(Math.sign(tilt) * .28, .30 + 1.28 * Math.sin(Math.abs(tilt)), -1).normalize(), tilted: true }
  const field = model.objects.find((o) => o.kind === 'field')
  const axis = field && model.byVariant.get('default').apparatus?.[field.id]?.direction
  if (axis && Math.hypot(...axis) > 0) {
    const dir = V(axis).normalize(), side = new T.Vector3().crossVectors(Math.abs(dir.y) < .9 ? up : new T.Vector3(0, 0, 1), dir).normalize()
    return { eye: side.addScaledVector(dir, .47).add(new T.Vector3(0, .28, 0)).normalize(), tilted: false }
  }
  return { eye: new T.Vector3(.85, .40, 1).normalize(), tilted: false }
}

const ranges = (axes) => axes.map(() => [Infinity, -Infinity])
function expand(range, min, max = min) {
  range[0] = Math.min(range[0], min); range[1] = Math.max(range[1], max)
}
function includePoint(bounds, axes, point) {
  for (let i = 0; i < axes.length; i++) expand(bounds[i], point.dot(axes[i]))
}
const vectorAt = (body, binding) => binding.quantity === 'force' ? body.forces[binding.forceId] : body[binding.quantity]
const scaleKey = (quantity) => quantity === 'velocity' ? 'velocity' : 'force'

// Fit once to the union of actual projected foreground, never to the corners of its enclosing world box.
export function measureLesson(model) {
  const { eye, tilted } = canonicalEye(model)
  const right = new T.Vector3().crossVectors(up, eye).normalize(), vertical = new T.Vector3().crossVectors(eye, right)
  const screen = [right, vertical], axes = [new T.Vector3(1, 0, 0), up, new T.Vector3(0, 0, 1), ...screen]
  const bounds = ranges(axes), trails = ranges(screen), floors = new Map(), fields = [], arrows = []
  const forceMax = { velocity: 0, force: 0 }, p = new T.Vector3()
  for (const v of model.byVariant.values()) {
    const positions = new Map()
    function bodyBounds(id) {
      if (!positions.has(id)) {
        const range = ranges(axes)
        for (const f of v.frames) includePoint(range, axes, p.fromArray(f.bodies[id].position))
        positions.set(id, range)
      }
      return positions.get(id)
    }
    for (const o of model.objects) {
      const b = model.bindings.get(o.id)
      if (o.kind === 'arrow' || o.kind === 'trajectory') {
        if (!b) continue
        const origin = bodyBounds(b.bodyId)
        for (let i = 0; i < axes.length; i++) expand(bounds[i], ...origin[i])
        if (o.kind === 'trajectory') {
          for (let i = 0; i < screen.length; i++) expand(trails[i], ...origin[i + 3])
        } else {
          const key = scaleKey(b.quantity)
          for (const f of v.frames) forceMax[key] = Math.max(forceMax[key], Math.hypot(...vectorAt(f.bodies[b.bodyId], b)))
          arrows.push({ frames: v.frames, binding: b, key })
        }
        continue
      }
      const a = v.apparatus?.[o.id], size = a?.size ?? o.size, rotation = a?.rotation ?? o.rotation
      const rot = new T.Quaternion().setFromEuler(new T.Euler(...rotation))
      const shape = solidGeometry(o.kind, size, rotation), local = ranges(axes), vertices = shape.attributes.position
      for (let i = 0; i < vertices.count; i++) includePoint(local, axes, p.fromBufferAttribute(vertices, i).applyQuaternion(rot))
      shape.dispose()
      // The support of a rigid shape can be added to its sampled translation extrema, without walking its mesh per sample.
      p.fromArray(a?.position ?? o.position)
      const origin = b ? bodyBounds(b.bodyId) : axes.map((axis) => { const n = p.dot(axis); return [n, n] })
      for (let i = 0; i < axes.length; i++) expand(bounds[i], local[i][0] + origin[i][0], local[i][1] + origin[i][1])
      if (o.kind === 'plane') floors.set(v.id, Math.min(floors.get(v.id) ?? Infinity, local[1][0] + origin[1][0]))
      if (o.kind === 'field') fields.push({ size, rotation, direction: a?.direction, origin: origin.slice(3), rot })
    }
  }
  const [x, y, z] = bounds
  const box = new T.Box3(new T.Vector3(x[0], y[0], z[0]), new T.Vector3(x[1], y[1], z[1]))
  if (box.isEmpty()) throw new Error('作品没有可观察的物理对象')
  const size = box.getSize(p), span = Math.max(size.x, size.y, size.z, 1e-28)
  const scale = { force: .23 * span / (forceMax.force || 1), velocity: .20 * span / (forceMax.velocity || 1) }
  const projected = bounds.slice(3), direction = new T.Vector3()
  for (let i = 0; i < screen.length; i++) if (trails[i][0] <= trails[i][1]) {
    expand(projected[i], trails[i][0] - span * trailRadius, trails[i][1] + span * trailRadius)
  }
  for (const { frames, binding, key } of arrows) for (const f of frames) {
    const body = f.bodies[binding.bodyId], vector = vectorAt(body, binding), length = Math.hypot(...vector)
    if (length) includeArrow(projected, screen, p.fromArray(body.position), direction.fromArray(vector).divideScalar(length), length * scale[key], span * arrowRadius)
  }
  for (const field of fields) visitFieldGlyphs(field, span, (at, dir, length, radius) => {
    includeArrow(projected, screen, at.applyQuaternion(field.rot), direction.copy(dir).applyQuaternion(field.rot), length, radius, field.origin)
  })
  const center = box.getCenter(new T.Vector3()), viewCenter = center.clone()
  for (let i = 0; i < screen.length; i++) {
    const [min, max] = projected[i]
    viewCenter.addScaledVector(screen[i], (min + max) / 2 - center.dot(screen[i]))
  }
  const step = 10 ** Math.floor(Math.log10(span / 5))
  return { box, span, gridStep: step * ([1, 2, 5, 10].find((n) => n * step >= span / 8) ?? 10),
    center, viewCenter, eye, tilted, projected, floors, scale }
}

export function lessonFrustum(metric, width, height) {
  const [x, y] = metric.projected, side = Math.min(28, width * .065)
  const top = Math.min(28, height * .12), bottom = Math.min(24, height * .10)
  const unitPerPixel = Math.max((x[1] - x[0]) / (width - 2 * side), (y[1] - y[0]) / (height - top - bottom), metric.span * .4 / height)
  return { left: -width * unitPerPixel / 2, right: width * unitPerPixel / 2,
    top: (height + top - bottom) * unitPerPixel / 2, bottom: (-height + top - bottom) * unitPerPixel / 2 }
}

// Make a solid support beneath the authored inclined top face; its low edge anchors to a level base.
function slope(size, rotation) {
  const [x,y,z] = size, angle = rotation[2]
  if (Math.abs(angle) < .005 || Math.abs(rotation[0]) + Math.abs(rotation[1]) > .01 || Math.abs(angle) > 1.49) return new T.BoxGeometry(x, y, z)
  const low = Math.min(-x / 2 * Math.sin(angle), x / 2 * Math.sin(angle)) - y / 2 * Math.cos(angle)
  const positions = [], back = new T.Euler(0, 0, -angle)
  for (const side of [-1, 1]) for (const [sx, top] of [[-1, false], [1, false], [1, true], [-1, true]]) {
    const topPoint = new T.Vector3(sx * x / 2, y / 2, side * z / 2).applyEuler(new T.Euler(0, 0, angle))
    if (!top) topPoint.y = low
    positions.push(...topPoint.applyEuler(back).toArray())
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.setIndex([0,2,1,0,3,2, 4,5,6,4,6,7, 0,1,5,0,5,4, 1,2,6,1,6,5, 2,3,7,2,7,6, 3,0,4,3,4,7])
  const flat = g.toNonIndexed(); g.dispose(); flat.computeVertexNormals(); return flat
}

function solidGeometry(kind, size, rotation) {
  if (kind === 'plane') return slope(size, rotation)
  if (kind === 'sphere') return new T.SphereGeometry(.5, 24, 16).scale(...size)
  if (kind === 'cylinder') return new T.CylinderGeometry(.5, .5, 1, 28).scale(...size)
  return new T.BoxGeometry(...size)
}

function glyphDimensions(length, radius) {
  const shaft = Math.min(radius, length * .07)
  return { shaft, head: shaft * 2.65, joint: length - Math.min(length * .32, shaft * 5.6) }
}

function includeArrow(bounds, axes, origin, direction, length, radius, translation) {
  const { shaft, head, joint } = glyphDimensions(length, radius)
  for (let i = 0; i < axes.length; i++) {
    const axis = axes[i], a = origin.dot(axis), t = direction.dot(axis)
    // Support of the shaft base, the wider cone base, and the tip.
    const normal = Math.sqrt(Math.max(0, 1 - t * t)), b = a + t * joint, c = a + t * length
    expand(bounds[i], Math.min(a - shaft * normal, b - head * normal, c) + (translation?.[i][0] ?? 0),
      Math.max(a + shaft * normal, b + head * normal, c) + (translation?.[i][1] ?? 0))
  }
}

function glyph(color, overlay) {
  const group = new T.Group(), material = ink(color, overlay)
  const shaft = new T.Mesh(new T.CylinderGeometry(1, 1, 1, 10), material), head = new T.Mesh(new T.ConeGeometry(1, 1, 14), material)
  if (overlay) { shaft.renderOrder = 5; head.renderOrder = 6 }
  group.add(shaft, head)
  group.userData.arrow = (direction, len, thickness) => {
    group.visible = len > 0 && direction.lengthSq() > 0
    if (!group.visible) return
    group.quaternion.setFromUnitVectors(up, direction.clone().normalize())
    const dimensions = glyphDimensions(len, thickness), { shaft: r, head: h, joint } = dimensions
    shaft.position.y = joint / 2; shaft.scale.set(r, joint, r)
    head.position.y = (len + joint) / 2; head.scale.set(h, len - joint, h)
    group.userData.dimensions = { length: len, ...dimensions }
  }
  return group
}

function makeLabel(text, group) {
  const canvas = document.createElement('canvas'), context = canvas.getContext('2d')
  if (!context) return null
  const string = [...text].slice(0, 16).join('') + ([...text].length > 16 ? '…' : '')
  const font = '600 40px system-ui, sans-serif'
  context.font = font; canvas.width = Math.ceil(context.measureText(string).width + 18); canvas.height = 64
  context.font = font; context.textBaseline = 'middle'; context.lineJoin = 'round'; context.lineWidth = 7
  context.strokeStyle = 'rgba(250,252,250,.96)'; context.strokeText(string, 9, 32)
  context.fillStyle = '#18352e'; context.fillText(string, 9, 32)
  const texture = new T.CanvasTexture(canvas); texture.colorSpace = T.SRGBColorSpace
  const sprite = new T.Sprite(new T.SpriteMaterial({ map: texture, depthTest: false, depthWrite: false, transparent: true, fog: false, toneMapped: false }))
  const geometry = new T.BufferGeometry(), vertices = new T.Float32BufferAttribute(6, 3).setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('position', vertices)
  const leader = new T.Line(geometry, new T.LineBasicMaterial({ color: '#607269', opacity: .58, transparent: true, depthTest: false, depthWrite: false, fog: false }))
  sprite.renderOrder = 12; leader.renderOrder = 10; leader.frustumCulled = false
  sprite.visible = leader.visible = false; group.add(sprite, leader)
  return { sprite, leader, aspect: canvas.width / canvas.height }
}

function angleMark(object, span, group) {
  const angle = object.rotation[2], degrees = Math.abs(angle) * 180 / Math.PI
  if (degrees < 3 || degrees > 86 || Math.abs(object.rotation[0]) + Math.abs(object.rotation[1]) > .01) return null
  const [x,y,z] = object.size, radius = Math.min(span*.095, x*.16), sign = -Math.sign(angle)
  const rot = new T.Euler(...object.rotation), offset = V(object.position)
  const ends = []
  for (const face of [-1,1]) {
    const corner = new T.Vector3(sign*x/2,y/2,face*(z/2+span*.0003)).applyEuler(rot).add(offset)
    const at = (a,r) => new T.Vector3(-sign*r*Math.cos(a),r*Math.sin(a),0).add(corner)
    const points = Array.from({length:24},(_,i)=>at(Math.abs(angle)*i/23,radius))
    const line = new T.Line(new T.BufferGeometry().setFromPoints(points),new T.LineBasicMaterial({color:'#42564e'})); group.add(line)
    ends.push({ anchor: at(Math.abs(angle) / 2, radius), corner, line })
  }
  const label = makeLabel(`${Number(degrees.toFixed(1))}°`, group)
  return { label, ends }
}

function visitFieldGlyphs(object, span, visit) {
  const [x,y,z] = object.size
  // The solver's field direction is world-space; position sample arrows within the authored rotated region.
  const rot = new T.Quaternion().setFromEuler(new T.Euler(...object.rotation)), dir = V(object.direction ?? [0, 0, 1]).normalize().applyQuaternion(rot.invert())
  if (!dir.lengthSq()) return
  const len = Math.min(x, y, z, span * .32) * .43, radius = Math.min(len * .022, span * .0028)
  for (const a of [-.30, .30]) for (const b of [-.30, .30]) for (const c of [-.30, .30]) {
    visit(new T.Vector3(a * x, b * y, c * z).addScaledVector(dir, -len / 2), dir, len, radius)
  }
}

function fieldVolume(group, object, span, arrows) {
  const shape = solidGeometry('field', object.size, object.rotation), edges = new T.EdgesGeometry(shape); shape.dispose()
  const frame = new T.LineSegments(edges, new T.LineBasicMaterial({ color: object.color, transparent: true, opacity: .25 })); group.add(frame)
  const pale = new T.Color(object.color).lerp(new T.Color(0xeef3f3), .55)
  let sample = 0
  visitFieldGlyphs(object, span, (origin, dir, len, radius) => {
    const arrow = glyph(pale, false); arrow.name = `${object.id}:sample:${sample++}`
    arrow.position.copy(origin); arrow.userData.arrow(dir, len, radius)
    group.add(arrow); arrows.push(arrow)
  })
}

// Piecewise-linear tube follows only the actual sample polyline. Prefix draw ranges avoid reallocating it on every seek.
function trajectory(group, frames, bodyId, color, span) {
  const count = Math.min(frames.length, 1600), points = [], indices = [], vertices = [], framesUsed = []
  for (let i = 0; i < count; i++) { const at = Math.round(i * (frames.length-1) / (count-1)); framesUsed.push(at); points.push(V(frames[at].bodies[bodyId].position)) }
  const pathInk = new T.Color(color).lerp(new T.Color('#243e36'), .42)
  const guide = new T.Line(new T.BufferGeometry().setFromPoints(points), new T.LineDashedMaterial({ color: pathInk, opacity: .57, transparent: true, depthWrite: false, fog: false, dashSize: span*.025, gapSize: span*.017 }))
  guide.computeLineDistances(); group.add(guide)
  const radial = 6, thickness = span * trailRadius, prev = new T.Vector3(0, 0, 1)
  for (let i = 0; i < count; i++) {
    const tangent = points[Math.min(count-1,i+1)].clone().sub(points[Math.max(0,i-1)])
    if (tangent.lengthSq() < (span*1e-12)**2) tangent.copy(prev); else tangent.normalize(); prev.copy(tangent)
    const side = new T.Vector3().crossVectors(tangent, Math.abs(tangent.y) < .85 ? up : new T.Vector3(1,0,0)).normalize()
    const side2 = new T.Vector3().crossVectors(tangent, side)
    for (let j = 0; j < radial; j++) {
      const phase = j * 2 * Math.PI / radial
      vertices.push(...points[i].clone().addScaledVector(side, thickness*Math.cos(phase)).addScaledVector(side2, thickness*Math.sin(phase)).toArray())
      if (i) { const a=(i-1)*radial+j, b=(i-1)*radial+(j+1)%radial; indices.push(a,b,a+radial,b,b+radial,a+radial) }
    }
  }
  const geo = new T.BufferGeometry(); geo.setAttribute('position', new T.Float32BufferAttribute(vertices, 3)); geo.setIndex(indices)
  const m = ink(pathInk); m.side = T.DoubleSide
  const tube = new T.Mesh(geo, m); tube.userData.projectedTrail = points; tube.userData.trailRadius = thickness; group.add(tube)
  return (at) => {
    let lo = 0, hi = framesUsed.length
    while (lo+1 < hi) { const mid = (lo+hi)>>>1; if (framesUsed[mid] <= at) lo=mid; else hi=mid }
    geo.setDrawRange(0, lo * radial * 6); tube.userData.trailEnd = lo
  }
}

const labelDirections = [[1,0], [1,-1], [0,-1], [-1,-1], [-1,0], [-1,1], [0,1], [1,1]]
const labelGaps = [5, 10, 18, 30, 46, 64]
const clamp = T.MathUtils.clamp

function overlaps(a, b, gap) {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap
}

// Intersect a segment with the rectangle inflated by its projected radius; handles end-on vectors too.
function hitsRect({ a, b, pad = 0 }, rect, gap) {
  const r = pad + gap, left = rect.x - r, right = rect.x + rect.w + r, top = rect.y - r, bottom = rect.y + rect.h + r
  if (Math.max(a.x, b.x) < left || Math.min(a.x, b.x) > right || Math.max(a.y, b.y) < top || Math.min(a.y, b.y) > bottom) return false
  const dx = b.x - a.x, dy = b.y - a.y
  let enter = 0, exit = 1
  if (dx) {
    const tx = (left - a.x) / dx, ux = (right - a.x) / dx
    enter = Math.max(enter, Math.min(tx, ux)); exit = Math.min(exit, Math.max(tx, ux))
  }
  if (dy) {
    const ty = (top - a.y) / dy, uy = (bottom - a.y) / dy
    enter = Math.max(enter, Math.min(ty, uy)); exit = Math.min(exit, Math.max(ty, uy))
  }
  return enter <= exit
}

function clearLeader(placement, placed, obstacles) {
  const { anchor, end, distance, tipPad } = placement
  const start = Math.max(5, tipPad + 3), length = distance - start - 2
  if (distance < 14 || distance > 46 || length < 5) return null
  const dx = (end.x - anchor.x) / distance, dy = (end.y - anchor.y) / distance
  const along = (n) => ({ x: anchor.x + dx * n, y: anchor.y + dy * n })
  const a = along(start), leader = { a, b: along(distance - 2) }
  if (placed.some((other) => other !== placement && hitsRect(leader, other.rect, 2))) return null
  // Check the connector's thin strip in its own coordinate system without moving any arrow geometry.
  const local = (p) => ({ x: (p.x - a.x) * dx + (p.y - a.y) * dy, y: (p.y - a.y) * dx - (p.x - a.x) * dy })
  const strip = { x: 0, y: 0, w: length, h: 0 }
  if (obstacles.some((o) => hitsRect({ a: local(o.a), b: local(o.b), pad: o.pad }, strip, 1.5))) return null
  return leader
}

/** Pure CSS-pixel layout. Requests have {id, anchor, awayFrom, w, h, tipPad}; obstacles have {a, b, pad}. */
export function layoutLessonLabels(labels, obstacles, width, height) {
  const placed = [], edge = 5
  for (const { id, anchor, awayFrom, w, h, tipPad = 0 } of labels) {
    const { x, y } = anchor
    if (x < 0 || x > width || y < 0 || y > height || w > width - edge * 2 || h > height - edge * 2) continue
    const dx = awayFrom ? x - awayFrom.x : 1, dy = awayFrom ? y - awayFrom.y : 0, toward = Math.hypot(dx, dy) || 1
    let best, bestCost = Infinity
    for (const gap of labelGaps) for (const [sx, sy] of labelDirections) {
      const rect = { x: clamp(x - w/2 + sx * (w/2 + gap), edge, width - edge - w),
        y: clamp(y - h/2 + sy * (h/2 + gap), edge, height - edge - h), w, h }
      const end = { x: clamp(x, rect.x, rect.x + w), y: clamp(y, rect.y, rect.y + h) }
      const ex = end.x - x, ey = end.y - y, distance = Math.hypot(ex, ey)
      if (distance < 4) continue
      const cost = distance + 7 * (1 - (dx * ex + dy * ey) / (toward * distance))
      if (cost >= bestCost || placed.some((p) => overlaps(rect, p.rect, 3)) || obstacles.some((o) => hitsRect(o, rect, 2))) continue
      best = { rect, id, anchor, end, distance, tipPad }; bestCost = cost
    }
    // In a crowded frame prefer a missing annotation (the readout remains) to covering a real vector.
    if (best) placed.push(best)
  }
  const reserved = [...obstacles]
  return placed.map((placement) => {
    const leader = clearLeader(placement, placed, reserved)
    if (leader) reserved.push(leader)
    return { id: placement.id, ...placement.rect, leader }
  })
}

export function buildObjects(scene, model, frame, metric) {
  const group = new T.Group(), nodes = new Map(), variant = model.byVariant.get(frame.variantId), labels = [], angles = [], arrows = []
  const addLabel = (id, label, glyph) => { if (label) labels.push({ id, ...label, glyph }) }
  scene.add(group)
  for (const o of frame.objects) {
    const root = new T.Group(); root.name = o.id; group.add(root)
    const item = { root }; nodes.set(o.id, item)
    if (o.kind === 'trajectory') { item.updateTrail = trajectory(root, variant.frames, o.bodyId, o.color, metric.span); continue }
    root.position.fromArray(o.position); root.rotation.set(...o.rotation)
    if (o.kind === 'arrow') {
      item.glyph = glyph(o.color, true); item.glyph.name = o.id; root.add(item.glyph); arrows.push(item.glyph)
      addLabel(o.id, makeLabel(o.symbol, group), item.glyph)
    } else if (o.kind === 'field') fieldVolume(root, o, metric.span, arrows)
    else {
      const shape = solidGeometry(o.kind, o.size, o.rotation)
      const color = new T.Color(o.color)
      if (o.kind === 'plane') color.multiplyScalar(.82)
      const solid = new T.Mesh(shape, matte(color))
      solid.castShadow=true; solid.receiveShadow=true
      if (o.kind === 'plane') {
        const mark = angleMark(o, metric.span, group)
        if (mark) { mark.id = o.id; angles.push(mark); addLabel(o.id, mark.label) }
      }
      if (['box','plane','cylinder'].includes(o.kind)) {
        const edges = new T.LineSegments(new T.EdgesGeometry(shape, 24), new T.LineBasicMaterial({ color: '#58665f', opacity: .40, transparent: true, fog: false })); solid.add(edges)
      }
      root.add(solid)
    }
  }
  function update(state) {
    for (const o of state.objects) {
      const n = nodes.get(o.id)
      if (n.updateTrail) { n.updateTrail(state.frameIndex); continue }
      n.root.position.fromArray(o.position)
      if (!n.glyph) continue
      // Arrow origins stay at the solver's centre of mass; world-space vectors must not inherit apparatus rotation.
      n.root.rotation.set(0,0,0)
      const dir = V(o.vector), length = Math.hypot(...o.vector) * metric.scale[scaleKey(o.quantity)]
      n.glyph.userData.arrow(dir, length, metric.span * arrowRadius)
    }
  }
  update(frame)
  function arrangeLabels(camera, width, height) {
    group.updateMatrixWorld(true)
    const glyphs = [], obstacles = [], tips = new Map(), angleAnchors = new Map(), requests = []
    const unitPerPixel = (camera.top - camera.bottom) / (height * camera.zoom), p = new T.Vector3()
    const point = (world) => {
      const ndc = p.copy(world).project(camera)
      return { x: (ndc.x + 1) * width / 2, y: (1 - ndc.y) * height / 2, z: ndc.z }
    }
    const face = camera.matrixWorld.elements[10] < 0 ? 0 : 1
    for (const { id, ends } of angles) {
      const { anchor, corner } = ends[face]
      ends[0].line.visible = face === 0; ends[1].line.visible = face === 1
      angleAnchors.set(id, { anchor: point(anchor), awayFrom: point(corner) })
    }
    const local = new T.Vector3()
    for (const arrow of arrows) {
      if (!arrow.visible) continue
      const { length, shaft, head, joint } = arrow.userData.dimensions
      const at = (y) => point(local.set(0, y, 0).applyMatrix4(arrow.matrixWorld))
      const origin = at(0), join = at(joint), tip = at(length), tipPad = head / unitPerPixel
      const shaftBounds = { a: origin, b: join, pad: shaft / unitPerPixel }, headBounds = { a: join, b: tip, pad: tipPad }
      obstacles.push(shaftBounds, headBounds)
      // The AABB is for inspection; collision checks use the two tighter segment footprints.
      const [x, y] = ['x', 'y'].map((axis) => {
        const dir = (tip[axis] - origin[axis]) * unitPerPixel / length
        const r = Math.sqrt(Math.max(0, 1 - dir * dir))
        return [Math.min(origin[axis] - shaftBounds.pad * r, join[axis] - tipPad * r, tip[axis]),
          Math.max(origin[axis] + shaftBounds.pad * r, join[axis] + tipPad * r, tip[axis])]
      })
      glyphs.push({ id: arrow.name, shaft: shaftBounds, head: headBounds, rect: { x: x[0], y: y[0], w: x[1] - x[0], h: y[1] - y[0] } })
      tips.set(arrow, { anchor: tip, awayFrom: origin, tipPad })
    }
    const h = 28, byId = new Map()
    for (const label of labels) {
      label.sprite.visible = label.leader.visible = false
      const target = label.glyph ? tips.get(label.glyph) : angleAnchors.get(label.id)
      if (!target || Math.abs(target.anchor.z) > 1) continue
      requests.push({ id: label.id, ...target, w: h * label.aspect, h }); byId.set(label.id, { label, z: target.anchor.z })
    }
    const placed = layoutLessonLabels(requests, obstacles, width, height)
    const unproject = (x, y, z) => p.set(x*2/width-1, 1-y*2/height, z).unproject(camera)
    for (const rect of placed) {
      const { label: { sprite, leader }, z } = byId.get(rect.id)
      sprite.position.copy(unproject(rect.x + rect.w / 2, rect.y + rect.h / 2, z))
      sprite.scale.set(rect.w * unitPerPixel, rect.h * unitPerPixel, 1)
      sprite.userData.pixelRect = rect; sprite.visible = true
      if (rect.leader) {
        const vertices = leader.geometry.attributes.position
        for (const [i, endpoint] of [rect.leader.a, rect.leader.b].entries()) {
          unproject(endpoint.x, endpoint.y, z); vertices.setXYZ(i, p.x, p.y, p.z)
        }
        vertices.needsUpdate = true; leader.visible = true
      }
    }
    return { labels: placed, glyphs }
  }
  return { update, arrangeLabels, dispose() { group.removeFromParent(); releaseTree(group) } }
}
