// Page: every frame is Canvas 2D (wall, slates, chalk, moving chalk bodies, wipe, light), then a WebGL2 post pass
// (camera motion blur, vignette, grade). window.render(t) depends on t only.
// Compositor for 《谁先落地？》: the library's chalkboard compositor without the wet streak and the painted grids,
// plus two things this film needs: bodies (chalk drawings that move: rubbed out and redrawn where the physics puts them)
// and the faint rubbed trails they leave.
import { clamp } from '/core/lib.js';
import { bake, drawStroke } from './chalk.js';
import { installDeposit, grainTile } from './r2d.js';
import { Post } from './post.js';
import { loadSvgFont } from './hand.js';
import { bakeWall, bakeSlate, WALL, PW, BH } from './stage.js';
import { drawFront } from './props.js';

const Q = new URLSearchParams(location.search), W = innerWidth, H = innerHeight;
const cv = document.getElementById('c');
cv.width = W; cv.height = H;
await loadSvgFont('fonts/EMSDelight.svg');
await loadSvgFont('fonts/EMSCasualHand.svg', 'child');
installDeposit();

if (Q.has('lab')) { await import('./lab.js').then(m => m.run(cv, W, H, Q)); }
else {
  const { build } = await import('./film.js');
  const F = build(W, H);
  for (const s of F.S) bake(s, s.o.R || 2);
  for (const b of F.BODIES) for (const s of b.parts) bake(s, s.o.R || 2);
  window.DUR = F.DUR; window.EV = F.EV;

  // ───────── static pictures
  const WALLI = bakeWall();
  { // one more thing in the tray: the pupil's yellow chalk
    const c = WALLI.cv.getContext('2d'), col = [236, 214, 140], len = 58, r = 9;
    c.save(); c.scale(.5, .5); c.translate(-WALL[0] + 1196, -WALL[1] + BH + 70 + 19); c.rotate(-.05);
    c.save(); c.filter = 'blur(3px)'; c.fillStyle = 'rgba(0,0,0,.35)'; c.beginPath(); c.ellipse(4, r * .9, len / 2, r * .45, 0, 0, 6.29); c.fill(); c.restore();
    const g = c.createLinearGradient(0, -r, 0, r), k = (m, a = 1) => `rgba(${col.map(v => Math.min(255, Math.round(v * m))).join(',')},${a})`;
    g.addColorStop(0, k(1.08)); g.addColorStop(.45, k(1)); g.addColorStop(1, k(.62));
    c.fillStyle = g; c.beginPath(); c.roundRect(-len / 2, -r, len, 2 * r, r * .5); c.fill(); c.restore();
  }
  const BACK = bakeSlate(PW + 140, BH, 61), FR = bakeSlate(PW, BH, 71, true), FL = bakeSlate(PW, BH, 81, true);
  const TILE = grainTile();

  const post = new Post(cv, W, H);
  const main = new OffscreenCanvas(W, H), mx = main.getContext('2d');
  const la = new OffscreenCanvas(W, H), lx = la.getContext('2d');
  const PAT = mx.createPattern(TILE, 'repeat');
  const KS = W / 1920;                                    // camera scales are given for a 1920-wide frame
  const view = c0 => { const c = { ...c0, s: c0.s * KS }; return { ...c, m: [c.s, 0, 0, c.s, W / 2 - c.cx * c.s, H / 2 - c.cy * c.s], toScreen: (x, y) => [W / 2 + (x - c.cx) * c.s, H / 2 + (y - c.cy) * c.s], W, H }; };
  const DT = 1 / 30;

  function wipePath(t, ox) {
    const w = F.wipe; if (!w || t <= w.t0) return null;
    const P = w.path, n = Math.max(2, Math.round(P.length * clamp((t - w.t0) / (w.t1 - w.t0))));
    const p = new Path2D(); P.slice(0, n).forEach(([x, y], i) => i ? p.lineTo(x + ox, y) : p.moveTo(x + ox, y));
    return p;
  }

  // a body: chalk strokes in the body's own units, placed by at(t) → { x, y, rot, tl } (tl = the time its strokes are
  // written against), or null while it is not on the board. A fast body is drawn at a few moments inside the frame.
  function drawBody(ctx, b, t, s) {
    const a = b.at(t); if (!a) return;
    const p = b.at(t - DT * .5), sp = p ? Math.hypot(a.x - p.x, a.y - p.y) * s * 2 : 0;       // px per frame on screen
    const taps = sp > 6 ? Math.min(4, 1 + Math.round(sp / 9)) : 1;
    for (let k = 0; k < taps; k++) {
      const q = k ? b.at(t - DT * .4 * k / taps) : a; if (!q) continue;
      ctx.save(); ctx.translate(q.x, q.y); if (q.rot) ctx.rotate(q.rot);
      if (taps > 1) { ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 1 / taps; }
      for (const st of b.parts) if (q.tl > st.t0) drawStroke(ctx, st, q.tl);
      ctx.restore();
    }
  }
  // the rubbed trail behind a body: a very thin, even haze along where it has been (the same haze the wipe leaves)
  function drawTrail(ctx, tr, t, s) {
    const f = tr.prog(t); if (f <= 0) return;
    const P = tr.path, n = Math.max(2, Math.round(P.length * f)), p = new Path2D();
    P.slice(0, n).forEach(([x, y], i) => i ? p.lineTo(x, y) : p.moveTo(x, y));
    ctx.save(); ctx.filter = `blur(${Math.max(1, 10 * s)}px)`; ctx.strokeStyle = `rgba(168,182,174,${tr.a ?? .05})`;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = tr.w; ctx.stroke(p); ctx.restore();
  }
  const dyn = (ctx, layer, t, s) => {
    for (const tr of F.TRAILS) if (tr.layer === layer) drawTrail(ctx, tr, t, s);
    for (const b of F.BODIES) if (b.layer === layer) drawBody(ctx, b, t, s);
  };

  function frame(t) {
    const c = F.camAt(t), v = view(c), ox = F.slideX(t);
    mx.setTransform(1, 0, 0, 1, 0, 0); mx.globalCompositeOperation = 'source-over'; mx.globalAlpha = 1; mx.filter = 'none';
    mx.fillStyle = '#000'; mx.fillRect(0, 0, W, H);
    mx.setTransform(...v.m); mx.imageSmoothingQuality = 'high';
    mx.drawImage(WALLI.cv, WALL[0], WALL[1], WALL[2], WALL[3]);
    // back board and its chalk (only ever seen once the panel has moved)
    if (ox > 1) {
      mx.drawImage(BACK.cv, -BACK.m, 0, BACK.cv.width, BH);
      for (const s of F.S) if (s.layer === 'BK' && t > s.t0) drawStroke(mx, s, t);
      dyn(mx, 'BK', t, v.s);
    }
    // FR (static), then FL on its offset with a soft occlusion shadow on what is behind its left edge
    mx.drawImage(FR.cv, PW - FR.m, 0, FR.cv.width, BH);
    if (ox > 1) { const g = mx.createLinearGradient(ox - 60, 0, ox, 0); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.45)'); mx.fillStyle = g; mx.fillRect(ox - 60, 0, 60, BH); }
    mx.drawImage(FL.cv, ox - FL.m, 0, FL.cv.width, BH);
    // front-panel chalk: kept strokes straight onto the frame; wiped ones on their own layer
    const PM = [v.m[0], 0, 0, v.m[3], v.m[4] + ox * v.s, v.m[5]];
    lx.setTransform(1, 0, 0, 1, 0, 0); lx.clearRect(0, 0, W, H); lx.filter = 'none'; lx.globalCompositeOperation = 'source-over';
    lx.setTransform(...PM);
    const hp = wipePath(t, 0);
    for (const s of F.S) if (s.layer === 'FL' && s.phase === 'pre' && (!hp || s.wiped) && t > s.t0) drawStroke(lx, s, t);
    if (hp) {
      const ww = F.wipe.w;
      lx.globalCompositeOperation = 'destination-out'; lx.filter = `blur(${Math.max(1, 16 * v.s)}px)`; lx.lineCap = 'round'; lx.lineJoin = 'round'; lx.lineWidth = ww; lx.strokeStyle = '#000';
      lx.stroke(hp); lx.globalCompositeOperation = 'source-over'; lx.filter = 'none';
      for (const s of F.S) if (s.layer === 'FL' && s.phase === 'pre' && !s.wiped && t > s.t0) drawStroke(lx, s, t);   // the eraser went round what it kept
    }
    mx.setTransform(1, 0, 0, 1, 0, 0); mx.drawImage(la, 0, 0);
    if (hp) {
      mx.save(); mx.setTransform(...PM); mx.filter = `blur(${Math.max(1, 12 * v.s)}px)`;
      mx.strokeStyle = 'rgba(160,176,168,.024)'; mx.lineCap = 'round'; mx.lineJoin = 'round'; mx.lineWidth = F.wipe.w * .9; mx.stroke(hp); mx.restore();
    }
    mx.setTransform(...PM);
    for (const s of F.S) if (s.layer === 'FL' && s.phase === 'post' && t > s.t0) drawStroke(mx, s, t);
    dyn(mx, 'FL', t, v.s);
    mx.setTransform(...v.m); mx.globalAlpha = 1; mx.globalCompositeOperation = 'source-over';
    // slate micro grain where it can be seen
    if (v.s / KS > .6) {
      mx.save(); mx.beginPath(); mx.rect(0, 0, 6400, BH); mx.clip();
      PAT.setTransform(new DOMMatrix([.25, 0, 0, .25, 0, 0])); mx.globalCompositeOperation = 'soft-light'; mx.globalAlpha = Math.min(.2, (v.s / KS - .6) * .3);
      mx.fillStyle = PAT; mx.fillRect(0, 0, 6400, BH); mx.restore();
    }
    // light from the windows on the left: a soft falloff and a slanted patch low on the left
    mx.save(); mx.setTransform(...v.m);
    const lg = mx.createLinearGradient(-1500, 0, 7900, 0); lg.addColorStop(0, 'rgb(255,250,240)'); lg.addColorStop(.45, 'rgb(236,236,232)'); lg.addColorStop(1, 'rgb(196,198,200)');
    mx.globalCompositeOperation = 'multiply'; mx.fillStyle = lg; mx.fillRect(-1500, -1500, 9400, 4900);
    mx.globalCompositeOperation = 'screen'; mx.filter = `blur(${Math.max(3, 40 * v.s)}px)`;
    const pane = (x, y, w, h, a) => { mx.fillStyle = `rgba(255,212,150,${a})`; mx.beginPath(); mx.moveTo(x, y); mx.lineTo(x + w, y + w * .28); mx.lineTo(x + w, y + w * .28 + h); mx.lineTo(x, y + h); mx.closePath(); mx.fill(); };
    for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) pane(-260 + i * 400, 1060 + j * 330 + i * 400 * .28, 360, 300, .07 - i * .018);
    mx.restore();
    // the chalk's front: a few bright grains where the writing is now (drawn in screen pixels)
    mx.setTransform(1, 0, 0, 1, 0, 0); mx.globalAlpha = 1; mx.globalCompositeOperation = 'source-over'; mx.filter = 'none';
    for (const s of F.S) {
      if (t <= s.t0 || t >= s.t1) continue;
      if (s.layer === 'BK' && ox <= 1) continue;
      const f = s.prog(t), p = s.at(f * s.len), o = s.layer === 'FL' ? ox : 0;
      drawFront(mx, t, v, p[0] + o, p[1], s.color, Math.min(s.w, 9), .5);
    }
    for (const b of F.BODIES) {
      if (b.layer === 'BK' && ox <= 1) continue;
      const a = b.at(t); if (!a) continue;
      const o = b.layer === 'FL' ? ox : 0, co = Math.cos(a.rot || 0), si = Math.sin(a.rot || 0);
      for (const s of b.parts) {
        if (a.tl <= s.t0 || a.tl >= s.t1) continue;
        const p = s.at(s.prog(a.tl) * s.len);
        drawFront(mx, t, v, a.x + p[0] * co - p[1] * si + o, a.y + p[0] * si + p[1] * co, s.color, Math.min(s.w, 9), .5);
      }
    }
    return c;
  }

  // ───────── subtitles: the voice line in Chinese on a soft dark plate above the bottom safe area
  await document.fonts.load('40px SubKai');
  const sc = document.getElementById('s'); sc.width = W; sc.height = H; const sx = sc.getContext('2d');
  const SZ = { zh: Math.round(42 * KS), zhY: H - Math.round(78 * KS) };
  const subAt = t => F.SUBS.find(q => t >= q.t0 && t < q.t1);
  const NOSUBS = Q.has('nosubs');                          // ?nosubs: picture only (poster)
  function subtitle(t) {
    sx.clearRect(0, 0, W, H); if (NOSUBS) return;
    const q = subAt(t); if (!q) return;
    const a = Math.min(1, (t - q.t0) / .12, (q.t1 - t) / .12);
    sx.font = `${SZ.zh}px SubKai`; const wz = sx.measureText(q.zh).width;
    const w = wz + 60 * KS, x0 = (W - w) / 2, y0 = SZ.zhY - SZ.zh - 12 * KS, y1 = SZ.zhY + 22 * KS;
    sx.globalAlpha = a * .62; sx.fillStyle = '#0a0f0c'; sx.beginPath(); sx.roundRect(x0, y0, w, y1 - y0, 10 * KS); sx.fill();
    sx.globalAlpha = a; sx.textAlign = 'center'; sx.textBaseline = 'alphabetic';
    sx.fillStyle = '#f3efe4'; sx.fillText(q.zh, W / 2, SZ.zhY);
    sx.globalAlpha = 1;
  }
  const shotOf = t => F.camAt(t).shot;
  window.render = t => {
    const c = frame(t);
    const tp = t - .5 / 30, pc = shotOf(tp) === c.shot ? F.camAt(tp) : c, k = pc.s / c.s;
    const bl = [k, 0, 0, 0, k, 0, W / 2 - k * W / 2 + pc.s * KS * (c.cx - pc.cx), H / 2 - k * H / 2 + pc.s * KS * (c.cy - pc.cy), 1];
    post.draw(main, bl, t, .3);
    subtitle(t);
  };
  window.TEXTS = t => {
    const c = F.camAt(t), v = view(c), ox = F.slideX(t), out = [];
    for (const q of F.TX) {
      if (t < q.t0 || t >= q.t1) continue;
      if (q.layer === 'BK' && ox <= 1) continue;
      const o = q.layer === 'FL' ? ox : 0, [a, b] = v.toScreen(q.box[0] + o, q.box[1]), [d, e] = v.toScreen(q.box[2] + o, q.box[3]);
      out.push({ id: q.id, text: q.text, x0: a, y0: b, x1: d, y1: e, ...(q.pass ? { pass: true } : {}) });
    }
    return out;                                               // subtitles follow the voice; they are checked by their .srt
  };
  window.F = F; if (Q.has('dbg')) for (const [k, v] of Object.entries(F.T)) console.warn('T', k, JSON.stringify(v, (a, b) => typeof b === 'number' ? +b.toFixed(2) : b));
  window.render(+(Q.get('t') || 0));
}
window.READY = true;
