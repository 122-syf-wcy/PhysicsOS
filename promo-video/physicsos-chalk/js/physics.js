// The physics behind every moving thing in the film. Nothing here is a hand-set keyframe: positions come from
// closed-form kinematics or from a fixed-step integration done once at load (deterministic, so any frame can be
// rendered alone). Units are board units and seconds of film time; the constants (g, k, qB/m) are chosen so the
// motions last the time the film gives them, the laws are the real ones.

// ───────── 1. two balls released together from the same height (no air resistance)
// free fall and a horizontal throw share the vertical motion y = ½ g t²: after the fraction u of the fall time,
// both have dropped the fraction u² of the height; the thrown one has also moved u of its range (x = v₀ t).
export const dropFrac = u => u * u;

// ───────── 2. a block sliding down a rough incline from rest
// along the slope: m a = m g sin θ − μ m g cos θ, so s(t) = ½ a t² with a = g (sin θ − μ cos θ).
// Returns the forces as lengths relative to the weight (what the arrows are drawn from).
export function incline(theta, mu) {
  const N = Math.cos(theta), f = mu * N, a = Math.sin(theta) - f;          // in units of m g
  if (a <= 0) throw new Error('the block would not slide: tan θ must exceed μ');
  return { N, f, a };
}

// ───────── 3. the field of point charges (a 2D slice), E = Σ q (r − rᵢ) / |r − rᵢ|³
export function field(charges, x, y) {
  let ex = 0, ey = 0;
  for (const c of charges) { const dx = x - c.x, dy = y - c.y, r2 = dx * dx + dy * dy, r = Math.sqrt(r2) || 1e-9; ex += c.q * dx / (r2 * r); ey += c.q * dy / (r2 * r); }
  return [ex, ey];
}
// a field line through (x, y): steps of ds along E (dir = 1) or against it (dir = −1) until stop(x, y) is true
export function fieldLine(charges, x, y, { ds = 5, dir = 1, max = 3000, stop }) {
  const pts = [[x, y]];
  for (let i = 0; i < max; i++) {
    // midpoint step, so curved lines near a charge don't drift
    let [ex, ey] = field(charges, x, y), e = Math.hypot(ex, ey) || 1e-12;
    const mx = x + dir * ex / e * ds / 2, my = y + dir * ey / e * ds / 2;
    [ex, ey] = field(charges, mx, my); e = Math.hypot(ex, ey) || 1e-12;
    x += dir * ex / e * ds; y += dir * ey / e * ds;
    pts.push([x, y]);
    if (stop(x, y)) break;
  }
  return pts;
}

// ───────── 4. a positive test charge let go, at rest, on the perpendicular bisector of a +/− pair
// r'' = k E(r), integrated with RK4. The bisector is the zero of potential, so the charge can only stop on it again:
// it swings round the negative charge to the mirror point, stops, and swings back. Returns the half swing as
// samples at `hz` per second, with k scaled so that the half swing lasts exactly `half` seconds.
export function dipoleSwing(charges, x0, y0, half, hz = 240) {
  const run = k => {
    const dt = 1 / (hz * 8), acc = (x, y) => { const [ex, ey] = field(charges, x, y); return [k * ex, k * ey]; };
    let x = x0, y = y0, vx = 0, vy = 0, n = 0; const P = [[x, y]];
    for (let i = 0; i < hz * 8 * 60; i++) {
      const [a1x, a1y] = acc(x, y);
      const [a2x, a2y] = acc(x + vx * dt / 2, y + vy * dt / 2), v2x = vx + a1x * dt / 2, v2y = vy + a1y * dt / 2;
      const [a3x, a3y] = acc(x + v2x * dt / 2, y + v2y * dt / 2), v3x = vx + a2x * dt / 2, v3y = vy + a2y * dt / 2;
      const [a4x, a4y] = acc(x + v3x * dt, y + v3y * dt), v4x = vx + a3x * dt, v4y = vy + a3y * dt;
      const nx = x + dt / 6 * (vx + 2 * v2x + 2 * v3x + v4x), ny = y + dt / 6 * (vy + 2 * v2y + 2 * v3y + v4y);
      const pvx = vx;
      vx += dt / 6 * (a1x + 2 * a2x + 2 * a3x + a4x); vy += dt / 6 * (a1y + 2 * a2y + 2 * a3y + a4y);
      n++;
      // it touches the bisector without crossing it (it has no speed left there): the far end of the swing is where
      // its sideways velocity turns round, right at the bisector
      if (n > 8 && pvx < 0 && vx >= 0 && Math.abs(nx - x0) < 4) {
        const f = pvx / (pvx - vx); P.push([x + (nx - x) * f, y + (ny - y) * f]);
        return { P, T: (n - 1 + f) * dt };
      }
      x = nx; y = ny;
      if (n % 8 === 0) P.push([x, y]);
    }
    throw new Error('the test charge never came back to the bisector');
  };
  const k0 = 1e7, a = run(k0), k = k0 * (a.T / half) ** 2, b = run(k);       // time scales as 1/√k
  if (Math.abs(b.T - half) > 2e-3) throw new Error('dipoleSwing: could not match the half period');
  return { P: b.P, hz, half, k };
}
// where the charge is at time tau (it retraces its path on the way back)
export function swingAt(sw, tau) {
  const per = 2 * sw.half; let u = ((tau % per) + per) % per; if (u > sw.half) u = per - u;
  const f = Math.min(sw.P.length - 1.001, u * sw.hz), i = Math.floor(f), w = f - i, a = sw.P[i], b = sw.P[i + 1];
  return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
}

// ───────── 5. a charge moving at right angles to a uniform magnetic field
// the Lorentz force q v × B is always perpendicular to v: speed stays, direction turns, the path is a circle of
// radius r = m v / (q B) run at ω = q B / m. Seen with B into the board, a positive charge goes round anticlockwise.
export const circle = (cx, cy, r, phi) => [cx + r * Math.cos(phi), cy - r * Math.sin(phi)];   // phi grows anticlockwise on screen
