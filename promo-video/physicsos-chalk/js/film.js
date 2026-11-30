// 《谁先落地？》 Which lands first? — a PhysicsOS film. The whole film as data: both boards, every stroke with its time,
// the chalk bodies that move and the law that moves them, the one wipe, the sliding panel, the camera, the texts for
// readcheck and the sound events.
// Units: world = the board's slate (x 0…6400, y 0…1700). Front-panel things are stored in panel-local units
// (layer 'FL'); the panel's offset slideX(t) moves them. Back-board things are in world units (layer 'BK').
// Three chalks, one meaning each: white = what the problem gives; pale yellow, a child's hand = what people imagine;
// orange = what can only be seen once it runs (equal heights; on the back board the forces, the field, the path).
import { clamp, lerp, eio, TAU } from '/core/lib.js';
import { Stroke, catmull, arc, head } from './chalk.js';
import { writeChar, writeLine, writeLatin, latinWidth } from './hand.js';
import { PW } from './stage.js';
import { dropFrac, incline, fieldLine, dipoleSwing, swingAt, circle } from './physics.js';

// voice-over (vo/, edge-tts zh-CN-XiaoxiaoNeural): lengths from vo/dur.json; the picture is timed to the voice
export const VO = { v01: 1.043, v02: 2.009, v03: 2.99, v04: 1.822, v05: 3.489, v06: 2.698, v07: 1.432, v08: 1.531, v09: 2.573, v10: 1.033, v11: 3.521, v12: 5.053, v13: 3.006, v14: 4.091 };
// subtitles: the voice as said, one cue per line; a number = where the next cue starts inside the line (vo/words.json)
export const SUB = {
  v01: [['谁先落地？']],
  v02: [['两个小球，在同一高度。']],
  v03: [['左边的自由下落，右边的水平抛出。']],
  v04: [['来，大家想象一下。']],
  v05: [['很多人猜：左边先。它走的路最短。']],
  v06: [['不用想象。让它运行起来。']],
  v07: [['听——只有一声。']],
  v08: [['放慢，再看一次。']],
  v09: [['每一个瞬间，它们都在同一高度。']],
  v10: [['同时落地。']],
  v11: [['想象会出错。让它运行，就看见了。']],
  v12: [['在 PhysicsOS，76 个物理实验，', 3.05], ['打开浏览器就能运行。']],
  v13: [['看不见的力、场和轨迹，都能看见。']],
  v14: [['PhysicsOS。让看不见的物理，被看见。']],
};
// where a word starts inside its line (vo/words.json), for the things that are drawn as they are named
const W = { v02_same: 1.04, v03_right: 1.6, v05_left: 1.14, v05_short: 2.3, v06_run: 1.44, v11_run: 1.64, v13_force: .56, v13_field: 1.04, v13_path: 1.36, v14_let: 1.9 };

const isCJK = c => /[\p{Script=Han}]/u.test(c);
export const needOf = txt => { let a = 0, b = 0; for (const c of txt) { if (/\s/.test(c)) continue; isCJK(c) ? a++ : b++; } return Math.max(1.5, a / 4.5 + b / 15 + 1.5); };

export function build(Wpx = 1920, Hpx = 1080) {
  const S = [], TX = [], EV = [], SUBS = [], BODIES = [], TRAILS = [], T = {}, heard = [];
  const add = (arr, layer, phase = 'pre') => { arr.forEach(s => { s.layer = layer; s.phase = phase; S.push(s); }); return arr; };
  const text = (id, txt, layer, strokes, t1 = 1e9, o = {}) => {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; const pad = o.pad ?? 6;
    for (const s of strokes) for (const [x, y] of s.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    TX.push({ id, text: txt, layer, box: [x0 - pad, y0 - pad, x1 + pad, y1 + pad], t0: strokes[0].t0, t1, ...(o.pass ? { pass: true } : {}) });
  };
  // a plain chalk line through points (o.smooth: a curve through them)
  const line = (pts, o, t0, dur) => { const s = new Stroke(o.smooth ? catmull(pts, 10) : pts, { kind: 'write', taper: .2, taperLen: .2, land: .6, skip: .14, endSpecks: true, specks: .6, ...o }); s.t0 = t0; s.t1 = t0 + dur; return s; };
  const ring = (cx, cy, r, t0, dur, o = {}) => { const a0 = o.a0 ?? -2.25, s = arc(cx, cy, r, a0, a0 + TAU + .18, { kind: 'write', w: 7.5, color: 'white', taper: .1, taperLen: .1, land: .6, skip: .1, specks: .5, endSpecks: true, rwob: .018, ...o }); s.t0 = t0; s.t1 = t0 + dur; return s; };
  const tip = (x, y, ang, size, o, t0, dur = .1) => { const s = head(x, y, ang, size, { kind: 'write', land: .5, skip: .1, specks: .4, endSpecks: true, ...o }); s.t0 = t0; s.t1 = t0 + dur; return s; };
  // an arrow from (x0, y0) to (x1, y1): shaft, then head. Returns [shaft, head]
  const arrow = (x0, y0, x1, y1, o, t0, dur = .22, hs = 26) => {
    const a = Math.atan2(y1 - y0, x1 - x0);
    return [line([[x0, y0], [x1 - Math.cos(a) * 4, y1 - Math.sin(a) * 4]], { taper: .05, ...o }, t0, dur), tip(x1, y1, a, hs, o, t0 + dur + .02, .09)];
  };
  const dashes = (x0, y0, x1, y1, n, o, t0, each = .05, gap = .035, fill = .6) => {
    const out = [];
    for (let i = 0; i < n; i++) { const a = i / n, b = (i + fill) / n; out.push(line([[lerp(x0, x1, a), lerp(y0, y1, a)], [lerp(x0, x1, b), lerp(y0, y1, b)]], { taper: .1, wob: .6, ...o }, t0 + i * (each + gap), each)); }
    out.end = t0 + n * (each + gap); return out;
  };
  const centred = (txt, cx, cy, size, t, o = {}) => { const w = writeLine(txt, 0, 0, size, 0, o).x; return writeLine(txt, cx - w / 2, cy, size, t, o); };
  const centredLatin = (txt, cx, by, cap, t, o = {}) => writeLatin(txt, cx - latinWidth(txt, cap) / 2, by, cap, t, o);
  // a body: strokes in its own units + where it is at time t. `at` returns null while it is not on the board
  const body = (layer, parts, at, o = {}) => { const b = { layer, parts, at, ...o }; BODIES.push(b); return b; };
  // a voice line and its subtitle; returns the earliest start of the next line (a subtitle stays at least 1.8 s)
  const vo = (id, t) => {
    EV.push({ t: +t.toFixed(3), type: 'vo', id });
    const parts = SUB[id], end = t + VO[id];
    parts.forEach((p, k) => {
      const a = k ? t + parts[k - 1][1] : t - .08;
      const b = k === parts.length - 1 ? Math.max(end + .6, a + 1.8) : t + p[1];
      SUBS.push({ id: id + (parts.length > 1 ? '-' + (k + 1) : ''), t0: a, t1: b, zh: p[0] });
    });
    T[id] = end; T[id + 's'] = t; return Math.max(end + .35, t + 1.82);
  };

  // ═════════ the problem (front panel) ═════════
  const R = 40, XA = 520, XB = 800, YB = 380, YG = 1290, YL = YG - R - 7, HH = YL - YB, RANGE = 1050;
  const T1 = 1.0, BEAT = .6, T2 = 4 * BEAT;                    // the fall at its own speed; the slow fall takes four beats
  const posA = u => [XA, YB + HH * dropFrac(u)], posB = u => [XB + RANGE * u, YB + HH * dropFrac(u)];
  const MED = [1473, 838, .78];                               // the whole problem, clear of the subtitle plate

  // ───────── S1 · two balls, the question asked aloud
  // a ball = a ring and a small highlight (so a ball reads differently from the plain rings it leaves behind)
  const ballParts = (t0, seed, th = null) => {
    const r = ring(0, 0, R, t0, .42, { seed }), hl = arc(-2, -2, R - 21, -2.95, -1.55, { kind: 'write', w: 4.6, color: 'white', taper: .25, land: .3, skip: .06, specks: 0, seed: seed + 1 });
    hl.t0 = th ?? t0 + .46; hl.t1 = hl.t0 + .09; return [r, hl];
  };
  let next = vo('v01', .25);
  next = vo('v02', next);
  const u1 = t => clamp((t - T.run) / T1);
  const A1 = ballParts(-.1, 21, T.v02s + .1), B1 = ballParts(.52, 22, T.v02s + .36);   // the first ring is already under way in frame 0
  body('FL', A1, t => { const [x, y] = posA(u1(t)); return { x, y, tl: t }; });
  body('FL', B1, t => { const [x, y] = posB(u1(t)); return { x, y, tl: t }; });
  heard.push([A1[0], XA, YB], [B1[0], XB, YB], [A1[1], XA, YB], [B1[1], XB, YB]);
  EV.push({ t: .32, type: 'ball', k: 0 }, { t: .94, type: 'ball', k: 1 });
  // the same height: a dashed line through both centres, drawn as the voice says it
  let t = T.v02s + W.v02_same - .08;
  const lvl = [...dashes(XA + R + 26, YB, XB - R - 14, YB, 4, { w: 5, color: 'white' }, t), ...dashes(XA - R - 14, YB, XA - R - 150, YB, 3, { w: 5, color: 'white' }, t + .36)];
  add(lvl, 'FL');
  next = vo('v03', next);
  // the ground, while the frame opens
  t = T.v03s + .45;
  add([line([[330, YG], [900, YG - 3], [1500, YG + 2], [2060, YG]], { w: 8, color: 'white', smooth: true, taper: .05 }, t, .62)], 'FL');
  const hat = []; for (let i = 0; i < 18; i++) hat.push(line([[392 + i * 95, YG + 12], [360 + i * 95, YG + 50]], { w: 5, color: 'white', taper: .25, wob: .4 }, t + .66 + i * .034, .028));
  add(hat, 'FL');
  // the throw: v0 along the horizontal
  t = T.v03s + W.v03_right + .1;
  const v0 = arrow(XB + R + 16, YB, XB + R + 172, YB, { w: 6.5, color: 'white' }, t, .2, 24);
  const v0l = [...writeLatin('v', XB + R + 62, YB - 26, 48, t + .34, { seed: 9, lspeed: 60 }), ...writeLatin('0', XB + R + 100, YB - 14, 30, t + .46, { seed: 10, lspeed: 60 })];
  add([...v0, ...v0l], 'FL'); text('v0', 'v0', 'FL', v0l, 1e9, { pass: true });

  // ───────── S2 · the question on the board; "imagine"; what most people say
  t = Math.max(v0l[v0l.length - 1].t1 + .12, T.v03 - .55);       // the question goes up while the last words are still in the air
  const ti = add(writeLine('谁先落地？', 1466, 300, 232, t, { seed: 4, speed: 15.5, gap: .012 }), 'FL');
  text('title', '谁先落地？', 'FL', ti);
  T.title = ti.end;
  next = vo('v04', Math.max(next, T.title - .4));
  T.quiet = T.v04;                                               // nothing moves: the class imagines
  next = vo('v05', T.quiet + 1.1);
  t = T.v05s + W.v05_left - .15;
  const kid = add(writeLine('左边先', 1962, 765, 186, t, { hand: 'child', seed: 7, speed: 30 }), 'FL');
  const kidX = add(writeChar('！', kid.x + 44, 760, 170, kid.end + .03, { hand: 'child', seed: 8, speed: 30 }), 'FL');
  t = Math.max(kidX.end + .1, T.v05s + W.v05_short + .1);
  const kidU = add([line([[1972, 884], [2110, 902], [2250, 880], [2400, 900], [2560, 878]], { w: 6.5, color: 'kid', smooth: true, taper: .2, wob: 2.2 }, t, .34)], 'FL');
  [...kid, ...kidX, ...kidU].forEach(s => s.wiped = true);

  // ───────── S3 · "no need to imagine: let it run" — the play mark; a held breath
  next = vo('v06', Math.max(next, kidU[0].t1 + .3));
  t = T.v06s + W.v06_run + .05;
  const PX = 626, PY = 196;
  const play = add([line([[PX, PY - 44], [PX, PY + 44]], { w: 7, color: 'white', taper: .05 }, t, .12), line([[PX, PY + 44], [PX + 76, PY]], { w: 7, color: 'white', taper: .05 }, t + .2, .12), line([[PX + 76, PY], [PX, PY - 44]], { w: 7, color: 'white', taper: .05 }, t + .4, .12)], 'FL');
  EV.push({ t: +(t + .52).toFixed(3), type: 'play' });
  T.cut = T.v06 + .45;                                           // back to the whole problem
  T.run = T.cut + .5;                                           // the two balls leave together
  T.land = T.run + T1;                                           // and land together: one sound
  EV.push({ t: +T.run.toFixed(3), type: 'release', k: 1 }, { t: +T.land.toFixed(3), type: 'knock', v: 1 });
  // the rubbed trails of the first run
  const pathA = [], pathB = []; for (let i = 0; i <= 60; i++) { const u = i / 60; pathA.push([XA, YB + HH * u]); pathB.push(posB(u)); }
  TRAILS.push({ layer: 'FL', path: pathA, w: 2 * R * .8, a: .05, prog: tt => dropFrac(u1(tt)) }, { layer: 'FL', path: pathB, w: 2 * R * .8, a: .05, prog: tt => u1(tt) });

  // ───────── S4 · again, slowly: a position kept every beat, the equal heights in orange
  next = vo('v07', T.land + .85);
  next = vo('v08', next);
  t = T.v08s + .3;
  const A2 = ballParts(t, 23), B2 = ballParts(t + .5, 24);
  T.rep = Math.max(T.v08 + .4, t + 1.25);                        // the slow fall starts: beat 0 of the score's grid
  const beat = k => T.rep + k * BEAT, bar = k => T.rep + k * 4 * BEAT;
  const beatUp = tt => beat(Math.ceil((tt - T.rep) / BEAT - 1e-6));
  const u2 = tt => clamp((tt - T.rep) / T2);
  body('FL', A2, tt => tt >= T.rep + T2 ? null : { x: posA(u2(tt))[0], y: posA(u2(tt))[1], tl: tt });
  body('FL', B2, tt => tt >= T.rep + T2 ? null : { x: posB(u2(tt))[0], y: posB(u2(tt))[1], tl: tt });
  heard.push([A2[0], XA, YB], [B2[0], XB, YB]);
  const ghosts = [];
  for (let k = 0; k < 4; k++) {
    const [ax, ay] = posA(k / 4), [bx, by] = posB(k / 4);
    ghosts.push(ring(ax, ay, R, beat(k), .09, { w: 5.2, press: .82, seed: 30 + k, specks: 0 }), ring(bx, by, R, beat(k) + .01, .09, { w: 5.2, press: .82, seed: 40 + k, specks: 0 }));
    EV.push({ t: +beat(k).toFixed(3), type: 'stamp', k });
  }
  ghosts.forEach(g => g.quiet = true); add(ghosts, 'FL');
  EV.push({ t: +T.rep.toFixed(3), type: 'release', k: 2 }, { t: +beat(4).toFixed(3), type: 'knock', v: .55 });
  next = vo('v09', beat(4) + .2);
  const lev = [];
  for (let k = 1; k <= 4; k++) {
    const y = posA(k / 4)[1], x1 = posB(k / 4)[0] - R - 16;
    const s = line([[XA + R + 16, y], [(XA + x1) / 2, y - 2], [x1, y]], { w: 5.5, color: 'orange', smooth: true, taper: .08, wob: 1 }, beat(4 + k), .2 + .06 * k);
    s.quiet = true; lev.push(s); EV.push({ t: +beat(4 + k).toFixed(3), type: 'level', k, d: +(.2 + .06 * k).toFixed(2) });
  }
  add(lev, 'FL');

  // ───────── S5 · the one wipe; the answer in the same place
  T.wipe0 = beatUp(Math.max(T.v09 + .2, beat(8.9))); T.wipe1 = T.wipe0 + .7;
  EV.push({ t: +T.wipe0.toFixed(3), type: 'wipe', d: .7 });
  const wipe = { t0: T.wipe0, t1: T.wipe1, w: 330, path: catmull([[1880, 812], [2110, 760], [2360, 800], [2560, 770], [2720, 790]], 12) };
  const ansProbe = writeLine('同时', 1940, 772, 285, 0, { seed: 31, speed: 9.5, gap: .014 });
  T.verdict = beatUp(T.wipe1 + .1 + ansProbe.end + .32);         // the last stroke of the answer lands on a beat
  t = T.verdict - ansProbe.end - .3;
  const ans = add(writeLine('同时', 1940, 772, 285, t, { seed: 31, speed: 9.5, gap: .014 }), 'FL', 'post');
  const ansX = add(writeChar('！', ans.x + 70, 766, 262, ans.end + .05, { seed: 32, speed: 9, w: .05 }), 'FL', 'post');
  T.verdict = ansX.end;
  text('kid', '左边先！', 'FL', [...kid, ...kidX], T.wipe0 + .3); text('ans', '同时！', 'FL', [...ans, ...ansX]);
  EV.push({ t: +T.verdict.toFixed(3), type: 'verdict' });
  next = vo('v10', t + .2);

  // ═════════ the back board: three experiments already running ═════════
  // (white = what a textbook draws, on the board before the panel moves: dated before the film, so never heard)
  const OLD = -5, old = (arr) => { arr.forEach(s => { s.t0 = OLD; s.t1 = OLD + .5; s.quiet = true; }); return add(arr, 'BK'); };
  // ── V1 · a block on a rough incline (斜面运动)
  const TH = Math.PI / 6, MU = .4, inc = incline(TH, MU), dx = Math.cos(TH), dy = Math.sin(TH), nx = Math.sin(TH), ny = -Math.cos(TH);
  const P0 = [170, 262], RUN = 800, P1 = [P0[0] + RUN, P0[1] + RUN * Math.tan(TH)], SL = RUN / Math.cos(TH);
  old([line([P0, P1], { w: 8, color: 'white', taper: .05 }, 0, 1), line([[P0[0], P1[1] + 2], [P1[0] + 6, P1[1]]], { w: 8, color: 'white', taper: .05 }, 0, 1), line([[P0[0], P0[1] - 4], [P0[0], P1[1]]], { w: 8, color: 'white', taper: .05 }, 0, 1),
    line([[P0[0] + 34, P1[1]], [P0[0] + 34, P1[1] - 34], [P0[0], P1[1] - 34]], { w: 4.5, color: 'white', taper: .1 }, 0, 1),
    (() => { const s = arc(P1[0], P1[1], 118, Math.PI, Math.PI + TH, { kind: 'write', w: 5, color: 'white', taper: .1, seed: 51 }); return s; })()]);
  const BW2 = 75, BH2 = 48, S0 = 150, TRAVEL = 400, CYC = 8 * BEAT, WR = .35, SLIDE0 = BEAT, SLIDE = 5 * BEAT;   // one run every two bars
  const blockAt = s => [P0[0] + dx * (S0 + s) + nx * (BH2 + 7), P0[1] + dy * (S0 + s) + ny * (BH2 + 7)];
  { const q = S0 + TRAVEL + BW2 + 9, sx = P0[0] + dx * q, sy = P0[1] + dy * q;                    // a stop on the slope
    old([line([[sx + nx * 4, sy + ny * 4], [sx + nx * 74, sy + ny * 74]], { w: 9, color: 'white', taper: .05, wob: .4 }, 0, 1)]); }
  const blockParts = [line([[-BW2, -BH2], [BW2, -BH2], [BW2, BH2], [-BW2, BH2], [-BW2, -BH2 - 3]], { w: 7, color: 'white', taper: .05, wob: 1.2 }, 0, WR)];
  // forces from the block's centre, lengths in proportion: weight 1, normal force cos θ, friction μ cos θ
  const WT = 170, FN = WT * inc.N, FF = WT * inc.f;
  const fo = { w: 6.5, color: 'orange' };
  const forceParts = [...arrow(0, 0, 0, WT, fo, 0, .2), ...writeLatin('mg', -92, WT + 2, 52, .3, { color: 'orange', seed: 61, lspeed: 70 }),
    ...arrow(0, 0, nx * FN, ny * FN, fo, .42, .2), ...writeLatin('N', nx * FN + 16, ny * FN + 14, 52, .7, { color: 'orange', seed: 62, lspeed: 70 }),
    ...arrow(0, 0, -dx * FF, -dy * FF, fo, .82, .12, 22), ...writeLatin('f', -dx * FF - 44, -dy * FF - 6, 52, 1.0, { color: 'orange', seed: 63, lspeed: 70 })];

  // ── V2 · two charges; a test charge let go on the bisector swings round the negative one (多点电荷电场)
  const CP = { x: 1330, y: 500, q: 1 }, CM = { x: 1870, y: 500, q: -1 }, CH = [CP, CM], CR = 46;
  old([ring(CP.x, CP.y, CR, 0, 1, { seed: 71 }), line([[CP.x - 22, CP.y], [CP.x + 22, CP.y]], { w: 6, color: 'white', taper: .05, wob: .3 }, 0, 1), line([[CP.x, CP.y - 22], [CP.x, CP.y + 22]], { w: 6, color: 'white', taper: .05, wob: .3 }, 0, 1),
    ring(CM.x, CM.y, CR, 0, 1, { seed: 72 }), line([[CM.x - 22, CM.y], [CM.x + 22, CM.y]], { w: 6, color: 'white', taper: .05, wob: .3 }, 0, 1)]);
  const SW = dipoleSwing(CH, 1600, 255, 4 * BEAT);
  const dotParts = [ring(0, 0, 11, OLD, .1, { w: 7.5, seed: 73, specks: 0 })];

  // ── V3 · a charge in a magnetic field pointing into the board (磁场中的带电粒子运动)
  const C3 = [2640, 500], RHO = 200, OM = TAU / (4 * BEAT), xs = [];
  for (const ix of [-285, -95, 95, 285]) for (const iy of [-285, -95, 95, 285]) {
    const x = C3[0] + ix, y = C3[1] + iy, q = 17;
    xs.push(line([[x - q, y - q], [x + q, y + q]], { w: 4.5, color: 'white', taper: .1, wob: .3 }, 0, 1), line([[x + q, y - q], [x - q, y + q]], { w: 4.5, color: 'white', taper: .1, wob: .3 }, 0, 1));
  }
  old(xs); old(writeLatin('B', C3[0] + 330, C3[1] - 246, 58, 0, { seed: 81 }));
  const phi = tt => Math.PI / 2 + OM * (tt - T.rep);            // at the top of its circle on every bar line
  const partParts = [ring(0, 0, 13, OLD, .1, { w: 7.5, seed: 82, specks: 0 }), ...arrow(0, -22, 0, -104, { w: 5.5, color: 'white' }, OLD, .1, 20)];
  partParts.forEach(s => { s.t0 = OLD; s.t1 = OLD + .1; });

  // ───────── S6 · "imagining goes wrong: let it run and you see" — the wall, the panel slides
  T.read = T.verdict + 1.55;                                     // the answer is read in silence
  T.slide1 = beatUp(Math.max(next, T.read - .3) + W.v11_run + 1.15); T.slide0 = T.slide1 - 1.2;      // the panel meets its stop on a beat
  const v11t = T.slide0 - W.v11_run + .1;                        // "…让它运行" is said as the panel starts to move
  next = vo('v11', v11t);
  EV.push({ t: +T.slide0.toFixed(3), type: 'slide', d: 1.2 });
  T.whip = Math.max(T.v11 + .3, T.slide1 + .9); T.v1 = T.whip + .42;
  EV.push({ t: +T.whip.toFixed(3), type: 'whip' });
  next = vo('v12', T.whip + .12);
  T.v2 = T.v1 + 2.2; T.v3 = T.v1 + 3.95; T.bk3 = Math.max(T.v12 + .15, T.v3 + 1.2);
  next = vo('v13', Math.max(next, T.bk3 - .45));
  T.force = T.v13s + W.v13_force; T.field = T.v13s + W.v13_field - .05; T.path = T.v13s + W.v13_path;
  EV.push({ t: +T.force.toFixed(3), type: 'force' }, { t: +T.field.toFixed(3), type: 'field' }, { t: +T.path.toFixed(3), type: 'path' });

  // the block: written at the top, slides for five beats, rests, is rubbed out and written again. Its cycle is
  // shifted by whole beats so that it is on its way down both when the camera arrives and when the forces are named
  let SH = 0, best = -1;
  for (let k = 0; k < 8; k++) {
    const ph = tt => (((tt - T.rep - k * BEAT) % CYC) + CYC) % CYC, a = ph(T.v1 + .2), b = ph(T.force);
    const sc = (a > SLIDE0 - .35 && a < SLIDE0 + 1.2 ? 2 : a > WR && a < SLIDE0 + SLIDE - .6 ? 1 : 0) + (b > SLIDE0 + .05 && b < SLIDE0 + 1.5 ? 2 : b > WR && b < SLIDE0 + SLIDE - 1.3 ? 1 : 0);
    if (sc > best) { best = sc; SH = k * BEAT; }
  }
  const cyc = tt => { const x = tt - T.rep - SH, n = Math.floor(x / CYC); return { n, tau: x - n * CYC, c0: T.rep + SH + n * CYC }; };
  const slideS = tau => { const u = clamp((tau - SLIDE0) / SLIDE); return TRAVEL * u * u; };                 // s = ½ a t²
  body('BK', blockParts, tt => { const c = cyc(tt), [x, y] = blockAt(slideS(c.tau)); return { x, y, rot: TH, tl: c.tau }; });
  const nF = cyc(T.force).n;
  body('BK', forceParts, tt => {                                 // the three forces act while it slides; at the stop they are rubbed out
    if (tt < T.force) return null;
    const c = cyc(tt), [x, y] = blockAt(slideS(c.tau));
    if (c.tau >= SLIDE0 + SLIDE) return null;
    return { x, y, tl: c.n === nF ? tt - T.force : c.tau - WR };
  });
  for (let k = 0; k < 6; k++) EV.push({ t: +(T.force + [0, .22, .42, .64, .82, .96][k]).toFixed(3), type: 'chalk', d: [.2, .09, .2, .09, .12, .09][k], len: 90, color: 'orange', pan: -.45, big: 0 });
  // the test charge and the field lines
  body('BK', dotParts, tt => { const [x, y] = swingAt(SW, tt - T.rep); return { x, y, tl: 0 }; });
  const inBox = (x, y) => x > 1128 && x < 2072 && y > 168 && y < 832;
  const flines = [];
  [0, 28, -28, 58, -58, 92, -92, 128, -128, 160, -160].forEach((deg, i) => {
    const a = deg * Math.PI / 180, x0 = CP.x + Math.cos(a) * (CR + 15), y0 = CP.y + Math.sin(a) * (CR + 15);
    const pts = fieldLine(CH, x0, y0, { ds: 6, stop: (x, y) => !inBox(x, y) || Math.hypot(x - CM.x, y - CM.y) < CR + 17 });
    const out = !inBox(...pts[pts.length - 1]);
    const mk = (p, t0) => { const st = new Stroke(p, { kind: 'write', w: 5, color: 'orange', taper: .1, taperLen: .1, land: .4, skip: .1, specks: 0, wob: .5, seed: 90 + i }); st.t0 = t0; st.t1 = t0 + clamp(st.len / 620, .25, 1.15); return st; };
    const t0 = T.field + Math.abs(deg) / 160 * .5, a1 = mk(pts, t0);
    if (i > 4) a1.quiet = true;                                  // five lines are heard; the rest would only be noise
    flines.push(a1);
    // direction: one small head where the line is well under way
    const hd = (st, f) => { const p = st.at(st.len * f), d = st.dir(st.len * f), h = tip(p[0] + d[0] * 9, p[1] + d[1] * 9, Math.atan2(d[1], d[0]), 17, { w: 4.5, color: 'orange' }, st.t0 + (st.t1 - st.t0) * f + .05, .07); h.quiet = true; return h; };
    if (a1.len > 150) flines.push(hd(a1, out ? .6 : .5));
    if (out) {                                                   // the same line coming back in on the other side, by symmetry
      const b = mk(pts.map(([x, y]) => [CP.x + CM.x - x, y]).reverse(), a1.t1 + .05);
      b.quiet = true; flines.push(b); if (b.len > 150) flines.push(hd(b, .4));
    }
  });
  add(flines, 'BK');
  // the charge in the magnetic field and the path it has been on all along
  body('BK', partParts, tt => { const p = phi(tt), [x, y] = circle(C3[0], C3[1], RHO, p); return { x, y, rot: -p, tl: 0 }; });
  { const p0 = phi(T.path), pts = []; for (let i = 0; i <= 120; i++) pts.push(circle(C3[0], C3[1], RHO, p0 + TAU * i / 120));
    const tr = new Stroke(pts, { kind: 'write', w: 5.5, color: 'orange', taper: 0, land: .3, skip: .08, specks: .3, wob: 0, ease: 0 }); tr.t0 = T.path; tr.t1 = T.path + TAU / OM; add([tr], 'BK'); }

  // ───────── S7 · the name, the line, the address
  next = vo('v14', Math.max(next, T.v13 + .35));
  const CAPW = 160, wmW = latinWidth('PhysicsOS', CAPW), LG = 104, gapL = 64, bx0 = 1600 - (wmW + gapL + 2 * LG) / 2, lcx = bx0 + LG, lcy = 1097, by = 1167;
  t = T.v14s - .1;
  const ell = (rot, seed) => { const p = []; for (let i = 0; i <= 64; i++) { const a = -1.9 + (TAU + .16) * i / 64, x = Math.cos(a) * LG, y = Math.sin(a) * LG * .4; p.push([lcx + x * Math.cos(rot) - y * Math.sin(rot), lcy + x * Math.sin(rot) + y * Math.cos(rot)]); } return p; };
  const logo = add([line(ell(-.62, 1), { w: 6, color: 'white', taper: .08, wob: .8, seed: 101 }, t, .3), line(ell(.62, 2), { w: 6, color: 'white', taper: .08, wob: .8, seed: 102 }, t + .34, .3), ring(lcx, lcy, 20, t + .68, .12, { w: 7, seed: 103, specks: 0 })], 'BK');
  const wm = add(writeLatin('PhysicsOS', bx0 + 2 * LG + gapL, by, CAPW, t + .2, { seed: 104, lspeed: 26, lw: .062 }), 'BK');
  text('brand', 'PhysicsOS', 'BK', wm);
  t = Math.max(wm.end + .2, T.v14s + W.v14_let - .15);
  const slo = add(centred('让看不见的物理被看见', 1600, 1356, 126, t, { seed: 110, speed: 58, cgap: .014 }), 'BK');
  text('slogan', '让看不见的物理被看见', 'BK', slo);
  const url = add(centredLatin('physics.dongsiwei.com', 1600, 1574, 54, Math.max(slo.end + .15, T.v14 + .7), { seed: 120, lspeed: 150 }), 'BK');   // where the subtitle was, once it has gone
  text('url', 'physics.dongsiwei.com', 'BK', url);
  T.card = url.end;
  T.pull = Math.max(T.card + 2.0, T.v14 + 1.2); T.wall2 = T.pull + 1.9;
  T.fin = T.wall2 + .1;                                          // the two balls drop once more
  const u3 = tt => clamp((tt - T.fin) / T1);
  const A3 = ballParts(OLD, 25), B3 = ballParts(OLD, 26); [...A3, ...B3].forEach(s => { s.t0 = OLD; s.t1 = OLD + .1; });
  body('FL', A3, tt => tt < T.fin || tt >= T.fin + T1 ? null : { x: posA(u3(tt))[0], y: posA(u3(tt))[1], tl: 0 });
  body('FL', B3, tt => tt < T.fin || tt >= T.fin + T1 ? null : { x: posB(u3(tt))[0], y: posB(u3(tt))[1], tl: 0 });
  EV.push({ t: +T.fin.toFixed(3), type: 'release', k: 3 }, { t: +(T.fin + T1).toFixed(3), type: 'knock', v: 1 });
  T.DUR = +(T.fin + T1 + 1.15).toFixed(2);

  // ───────── the sliding panel: away once, never back
  const slideX = tt => PW * eio(clamp((tt - T.slide0) / (T.slide1 - T.slide0)));

  // ───────── camera: keys [t, cx, cy, s] in world units, eased between keys; each shot cuts to its own keys
  const WALLV = [3200, 862, .283], BK3 = [1600, 838, .6], VY = 512, VS = 1.42;
  const shots = [
    { t0: 0, keys: [[0, 660, 384, 2.3], [1.5, 660, 386, 2.22], [T.v02s + .95, 664, 392, 1.75], [T.v03s - .1, 668, 398, 1.72], [T.v03s + 1.55, ...MED], [T.v06s - .25, ...MED], [T.v06s + .7, 664, 348, 1.52], [T.cut, 668, 350, 1.55]] },
    { t0: T.cut, keys: [[T.cut, ...MED], [T.wipe1 - .05, ...MED], [T.verdict, 2000, 950, 1.15], [v11t - .1, 2005, 950, 1.16], [T.slide0 - .1, ...WALLV], [T.whip, WALLV[0], WALLV[1] + 1, WALLV[2] + .002]] },
    { t0: T.whip, keys: [[T.whip, 2350, 640, .78], [T.v1, 560, VY, VS], [T.v1 + .85, 566, VY, VS], [T.v2, 1600, VY, VS], [T.v2 + .5, 1606, VY, VS], [T.v3, 2640, VY, VS], [T.v3 + .45, 2644, VY, VS], [T.bk3, ...BK3], [T.pull, BK3[0], BK3[1] + 2, BK3[2] + .004], [T.wall2, ...WALLV], [T.DUR, WALLV[0], WALLV[1], WALLV[2] + .003]] },
  ];
  shots.forEach((s, i) => s.t1 = i + 1 < shots.length ? shots[i + 1].t0 : 1e9);
  const camAt = tt => {
    let i = 0; while (i + 1 < shots.length && tt >= shots[i + 1].t0) i++;
    const K = shots[i].keys;
    let k = 0; while (k + 1 < K.length - 1 && tt > K[k + 1][0]) k++;
    const a = K[k], b = K[Math.min(K.length - 1, k + 1)], u = b[0] > a[0] ? eio(clamp((tt - a[0]) / (b[0] - a[0]))) : 1;
    return { cx: lerp(a[1], b[1], u), cy: lerp(a[2], b[2], u), s: lerp(a[3], b[3], u), shot: i };
  };

  // ───────── sound events: every stroke that is heard, with its length, colour and where it sits across the frame
  const hear = (st, x, t0) => {
    if (st.t1 <= 0 || st.t0 >= T.DUR || st.quiet) return;
    const c = camAt(Math.max(0, (st.t0 + st.t1) / 2)), sx = (x - c.cx) * c.s / Wpx * 2;
    if (Math.abs(sx) > 1.3) return;                              // off screen: not heard
    EV.push({ t: +t0.toFixed(3), type: 'chalk', d: +(st.t1 - st.t0).toFixed(3), len: Math.round(st.len * c.s), color: st.color, pan: +clamp(sx * .6, -.7, .7).toFixed(2), big: st.w > 12 ? 1 : 0 });
  };
  for (const st of S) { if (st.layer === 'BK' && st.t0 < T.slide0) continue; hear(st, st.at(st.len / 2)[0] + (st.layer === 'FL' ? slideX(st.t0) : 0), st.t0); }
  for (const [st, x] of heard) hear(st, x, st.t0);
  // the experiments on the back board keep the bar: the charge passes the top of its circle, the test charge turns round
  for (let k = Math.ceil((T.slide0 - 1.2 - T.rep) / (4 * BEAT)); bar(k) < T.DUR - 1.5; k++) EV.push({ t: +bar(k).toFixed(3), type: 'bar', k });
  for (let n = cyc(T.slide0).n; ; n++) { const ts = T.rep + SH + n * CYC + SLIDE0 + SLIDE; if (ts > T.DUR - 1) break; if (ts > T.slide0 + .6) EV.push({ t: +ts.toFixed(3), type: 'stop' }); }
  for (const [k, v] of Object.entries(T)) if (typeof v === 'number') T[k] = +v.toFixed(3);
  EV.push({ t: 0, type: 'T', T: { ...T, BEAT, SH } });
  for (let i = 0; i + 1 < SUBS.length; i++) SUBS[i].t1 = Math.min(SUBS[i].t1, SUBS[i + 1].t0);
  SUBS.forEach(q => EV.push({ t: +q.t0.toFixed(3), type: 'sub', t1: +q.t1.toFixed(3), zh: q.zh }));
  EV.sort((a, b) => a.t - b.t);
  return { S, TX, EV, SUBS, BODIES, TRAILS, T, wipe, slideX, camAt, shots, DUR: T.DUR };
}
