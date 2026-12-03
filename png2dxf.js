const fs = require('node:fs');
const { resolve } = require('node:path');
const { PNG } = require('pngjs');

const [inPath, outPath, checkPath, ...extra] = process.argv.slice(2);
const fail = message => { console.error(`png2dxf: ${message}`); process.exit(1); };
if (!inPath || !outPath || extra.length) fail('usage: node png2dxf.js in.png out.dxf [check.png]');

const outputs = checkPath ? [outPath, checkPath] : [outPath];
const pathKey = file => process.platform === 'win32' ? resolve(file).toLowerCase() : resolve(file);
if (new Set([inPath, ...outputs].map(pathKey)).size !== outputs.length + 1 || outputs.some(file => fs.existsSync(file))) {
  fail('output paths must be new, distinct files');
}

function readPng(file) {
  const info = fs.statSync(file);
  if (!info.isFile() || info.size > 32 * 1024 * 1024) throw new Error('input must be a PNG file no larger than 32 MiB');
  const data = fs.readFileSync(file);
  if (data.length < 33 || data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      data.readUInt32BE(8) !== 13 || data.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('invalid PNG header');
  }
  const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
  if (!width || !height || width * height > 4_000_000) throw new Error('PNG must contain 1 to 4,000,000 pixels');
  return PNG.sync.read(data);
}

let png;
try { png = readPng(inPath); }
catch (error) { fail(error.message); }
const W = png.width, H = png.height, N = W * H;
const Y = i => (H - 1) - ((i / W) | 0); // image row -> DXF y (flip)
const X = i => i % W;

// ---------- 1. binarize ----------
const ink = new Uint8Array(N);
const blue = new Uint8Array(N);
for (let i = 0; i < N; i++) {
  const r = png.data[i * 4], g = png.data[i * 4 + 1], b = png.data[i * 4 + 2], a = png.data[i * 4 + 3];
  if (a < 128) continue;
  const gray = 0.299 * r + 0.587 * g + 0.114 * b;
  if (gray < 250) ink[i] = 1;
  if (b > r + 30 && b > g + 30) blue[i] = 1;
}

// ---------- 2. Zhang-Suen thinning ----------
let changed = true;
while (changed) {
  changed = false;
  for (let step = 0; step < 2; step++) {
    const rm = [];
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!ink[i]) continue;
        const p2 = ink[i - W], p3 = ink[i - W + 1], p4 = ink[i + 1], p5 = ink[i + W + 1],
              p6 = ink[i + W], p7 = ink[i + W - 1], p8 = ink[i - 1], p9 = ink[i - W - 1];
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const s = [p2, p3, p4, p5, p6, p7, p8, p9];
        let A = 0;
        for (let k = 0; k < 8; k++) if (s[k] === 0 && s[(k + 1) % 8] === 1) A++;
        if (A !== 1) continue;
        if (step === 0) { if (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) continue; }
        else { if (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0) continue; }
        rm.push(i);
      }
    }
    if (rm.length) { changed = true; for (const i of rm) ink[i] = 0; }
  }
}

// ---------- neighbor cache ----------
let nbrs = new Array(N);
function getNbrs(i) {
  if (nbrs[i]) return nbrs[i];
  const x = i % W, y = (i / W) | 0, list = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dy) continue;
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
    const j = ny * W + nx;
    if (ink[j]) list.push(j);
  }
  return (nbrs[i] = list);
}
const deg = i => getNbrs(i).length;

// ---------- 2b. cleanup: drop redundant pixels (neighbors already locally connected) ----------
for (;;) {
  const rm = [];
  for (let i = 0; i < N; i++) {
    if (!ink[i]) continue;
    const ns = getNbrs(i);
    if (ns.length < 3) continue;
    // BFS over ns with 8-adjacency, without i
    const seen = new Set([ns[0]]);
    const queue = [ns[0]];
    while (queue.length) {
      const c = queue.pop();
      for (const o of ns) {
        if (seen.has(o)) continue;
        if (Math.abs((c % W) - (o % W)) <= 1 && Math.abs(((c / W) | 0) - ((o / W) | 0)) <= 1) { seen.add(o); queue.push(o); }
      }
    }
    if (seen.size === ns.length) rm.push(i);
  }
  if (!rm.length) break;
  for (const i of rm) ink[i] = 0;
  nbrs = new Array(N);
}

// ---------- 3. prune short spurs (endpoint -> junction within 5px) ----------
{
  const rm = new Set();
  for (let i = 0; i < N; i++) {
    if (!ink[i] || deg(i) !== 1) continue;
    const path = [i];
    let prev = -1, cur = i;
    for (let s = 0; s < 5; s++) {
      const nx = getNbrs(cur).filter(j => j !== prev);
      if (nx.length !== 1) break;
      prev = cur; cur = nx[0];
      if (deg(cur) >= 3) { for (const p of path) rm.add(p); break; }
      if (deg(cur) === 1) break;
      path.push(cur);
    }
  }
  if (rm.size) { for (const i of rm) ink[i] = 0; nbrs = new Array(N); }
}

// ---------- 4. trace skeleton into paths ----------
const visited = new Set();
const ekey = (a, b) => (a < b ? a * N + b : b * N + a);
const paths = []; // {pts:[idx...], closed:bool}

function walk(start, first) {
  const pts = [start];
  let prev = start, cur = first;
  visited.add(ekey(start, first));
  while (deg(cur) === 2) {
    pts.push(cur);
    const nx = getNbrs(cur).filter(j => j !== prev);
    if (nx.length !== 1) break;
    visited.add(ekey(cur, nx[0]));
    prev = cur; cur = nx[0];
  }
  pts.push(cur);
  visited.add(ekey(prev, cur));
  paths.push({ pts, closed: false });
}

for (let i = 0; i < N; i++) {
  if (!ink[i]) continue;
  const d = deg(i);
  if (d === 2) continue;
  for (const n of getNbrs(i)) if (!visited.has(ekey(i, n))) walk(i, n);
}
// closed loops
for (let i = 0; i < N; i++) {
  if (!ink[i] || deg(i) !== 2) continue;
  const ns = getNbrs(i);
  if (visited.has(ekey(i, ns[0])) && visited.has(ekey(i, ns[1]))) continue;
  const start = i, pts = [i];
  let prev = -1, cur = i;
  for (;;) {
    const nx = getNbrs(cur).filter(j => j !== prev && !visited.has(ekey(cur, j)));
    if (!nx.length) break;
    visited.add(ekey(cur, nx[0]));
    prev = cur; cur = nx[0];
    if (cur === start) break;
    pts.push(cur);
  }
  if (pts.length >= 4) paths.push({ pts, closed: true });
}
// isolated pixels -> points
const isolated = [];
for (let i = 0; i < N; i++) if (ink[i] && deg(i) === 0) isolated.push(i);

// ---------- 5. Douglas-Peucker simplification ----------
function dpSimplify(pts, eps) {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1e-9;
    let maxD = -1, maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / len;
      if (d > maxD) { maxD = d; maxI = i; }
    }
    if (maxD > eps) { keep[maxI] = 1; stack.push([a, maxI], [maxI, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// ---------- 6. circle / arc fitting (Kasa, mean-centered) ----------
function fitCircle(pts) {
  const n = pts.length;
  if (n < 5) return null;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sx = 0, sy = 0;
  for (const [x0, y0] of pts) {
    const x = x0 - mx, y = y0 - my, z = x * x + y * y;
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    sxz += x * z; syz += y * z;
  }
  const M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], rhs = [-sxz, -syz, -sz];
  const det = m => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
                 - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
                 + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(M);
  if (Math.abs(D) < 1e-9) return null;
  const sol = [0, 1, 2].map(c => {
    const Mc = M.map((row, r) => row.map((v, k) => (k === c ? rhs[r] : v)));
    return det(Mc) / D;
  });
  const cx = -sol[0] / 2 + mx, cy = -sol[1] / 2 + my;
  let r = 0;
  for (const [x, y] of pts) r += Math.hypot(x - cx, y - cy);
  r /= n;
  if (r < 2) return null;
  let res = 0;
  for (const [x, y] of pts) res = Math.max(res, Math.abs(Math.hypot(x - cx, y - cy) - r));
  // angular span
  const angs = pts.map(([x, y]) => Math.atan2(y - cy, x - cx));
  angs.sort((a, b) => a - b);
  let maxGap = 0;
  for (let i = 0; i < angs.length; i++) {
    const gap = (i === angs.length - 1 ? angs[0] + 2 * Math.PI : angs[i + 1]) - angs[i];
    maxGap = Math.max(maxGap, gap);
  }
  const span = (2 * Math.PI - maxGap) * 180 / Math.PI;
  return { cx, cy, r, res, span };
}

// ---------- 7. build entities (DXF coords, y up) ----------
const entities = [];
let nCircle = 0, nArc = 0, nPoly = 0, nPoint = 0, nVerts = 0;
for (const { pts: idxs, closed } of paths) {
  const raw = idxs.map(i => [X(i), Y(i)]);
  let blueCount = 0;
  for (const i of idxs) if (blue[i]) blueCount++;
  const layer = blueCount > idxs.length / 2 ? 'TEXT' : 'WIREFRAME';
  const fit = fitCircle(raw);
  if (closed && fit && fit.res < 1.2 && fit.r < 2000) {
    entities.push({ type: 'CIRCLE', layer, cx: fit.cx, cy: fit.cy, r: fit.r });
    nCircle++;
    continue;
  }
  if (!closed && fit && fit.res < 0.8 && fit.r >= 4 && fit.r <= 1500 && fit.span >= 25 && fit.span <= 340 && raw.length >= 8) {
    const a0 = Math.atan2(raw[0][1] - fit.cy, raw[0][0] - fit.cx);
    const a1 = Math.atan2(raw[raw.length - 1][1] - fit.cy, raw[raw.length - 1][0] - fit.cx);
    const deg360 = a => ((a * 180 / Math.PI) % 360 + 360) % 360;
    const sweep = (deg360(a1) - deg360(a0) + 360) % 360;
    const [sa, ea] = Math.abs(sweep - fit.span) <= Math.abs(360 - sweep - fit.span) ? [a0, a1] : [a1, a0];
    entities.push({ type: 'ARC', layer, cx: fit.cx, cy: fit.cy, r: fit.r, sa: deg360(sa), ea: deg360(ea) });
    nArc++;
    continue;
  }
  const simp = dpSimplify(raw, 0.9);
  if (simp.length < 2) continue;
  entities.push({ type: 'POLYLINE', layer, closed, pts: simp });
  nPoly++; nVerts += simp.length;
}
for (const i of isolated) {
  entities.push({ type: 'POINT', layer: 'WIREFRAME', x: X(i), y: Y(i) });
  nPoint++;
}
if (!entities.length) fail('no usable strokes detected');

// ---------- 8. write DXF R12 ----------
const f3 = v => (Math.round(v * 1000) / 1000).toString();
const out = [];
const g = (code, val) => { out.push(String(code), String(val)); };
g(0, 'SECTION'); g(2, 'HEADER');
g(9, '$ACADVER'); g(1, 'AC1009');
let xmin = 1e9, ymin = 1e9, xmax = -1e9, ymax = -1e9;
for (const e of entities) {
  const ps = e.type === 'POLYLINE' ? e.pts : e.type === 'POINT' ? [[e.x, e.y]] : [[e.cx - (e.r || 0), e.cy - (e.r || 0)], [e.cx + (e.r || 0), e.cy + (e.r || 0)]];
  for (const [x, y] of ps) { xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); ymin = Math.min(ymin, y); ymax = Math.max(ymax, y); }
}
g(9, '$EXTMIN'); g(10, f3(xmin)); g(20, f3(ymin)); g(30, 0);
g(9, '$EXTMAX'); g(10, f3(xmax)); g(20, f3(ymax)); g(30, 0);
g(0, 'ENDSEC');
g(0, 'SECTION'); g(2, 'TABLES');
g(0, 'TABLE'); g(2, 'LTYPE'); g(70, 1);
g(0, 'LTYPE'); g(2, 'CONTINUOUS'); g(70, 0); g(3, 'Solid line'); g(72, 65); g(73, 0); g(40, 0);
g(0, 'ENDTAB');
g(0, 'TABLE'); g(2, 'LAYER'); g(70, 3);
for (const [name, color] of [['0', 7], ['WIREFRAME', 7], ['TEXT', 5]]) {
  g(0, 'LAYER'); g(2, name); g(70, 0); g(62, color); g(6, 'CONTINUOUS');
}
g(0, 'ENDTAB');
g(0, 'ENDSEC');
g(0, 'SECTION'); g(2, 'BLOCKS'); g(0, 'ENDSEC');
g(0, 'SECTION'); g(2, 'ENTITIES');
for (const e of entities) {
  if (e.type === 'POLYLINE') {
    g(0, 'POLYLINE'); g(8, e.layer); g(66, 1); g(10, 0); g(20, 0); g(30, 0); g(70, e.closed ? 1 : 0);
    for (const [x, y] of e.pts) { g(0, 'VERTEX'); g(8, e.layer); g(10, f3(x)); g(20, f3(y)); g(30, 0); }
    g(0, 'SEQEND'); g(8, e.layer);
  } else if (e.type === 'CIRCLE') {
    g(0, 'CIRCLE'); g(8, e.layer); g(10, f3(e.cx)); g(20, f3(e.cy)); g(30, 0); g(40, f3(e.r));
  } else if (e.type === 'ARC') {
    g(0, 'ARC'); g(8, e.layer); g(10, f3(e.cx)); g(20, f3(e.cy)); g(30, 0); g(40, f3(e.r)); g(50, f3(e.sa)); g(51, f3(e.ea));
  } else if (e.type === 'POINT') {
    g(0, 'POINT'); g(8, e.layer); g(10, f3(e.x)); g(20, f3(e.y)); g(30, 0);
  }
}
g(0, 'ENDSEC'); g(0, 'EOF');
try { fs.writeFileSync(outPath, out.join('\r\n') + '\r\n', { flag: 'wx' }); }
catch (error) { fail(error.message); }

// ---------- 9. optional render-back check ----------
if (checkPath) {
  const chk = new PNG({ width: W, height: H });
  chk.data.fill(255);
  const put = (x, y) => {
    x = Math.round(x); y = Math.round((H - 1) - y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const o = (y * W + x) * 4;
    chk.data[o] = chk.data[o + 1] = chk.data[o + 2] = 0;
  };
  const line = (x0, y0, x1, y1) => {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1) | 0;
    for (let s = 0; s <= steps; s++) put(x0 + (x1 - x0) * s / steps, y0 + (y1 - y0) * s / steps);
  };
  for (const e of entities) {
    if (e.type === 'POLYLINE') {
      for (let i = 0; i < e.pts.length - 1; i++) line(e.pts[i][0], e.pts[i][1], e.pts[i + 1][0], e.pts[i + 1][1]);
      if (e.closed) line(e.pts[e.pts.length - 1][0], e.pts[e.pts.length - 1][1], e.pts[0][0], e.pts[0][1]);
    } else if (e.type === 'CIRCLE') {
      const st = Math.max(16, Math.ceil(2 * Math.PI * e.r));
      for (let s = 0; s < st; s++) line(e.cx + e.r * Math.cos(2 * Math.PI * s / st), e.cy + e.r * Math.sin(2 * Math.PI * s / st), e.cx + e.r * Math.cos(2 * Math.PI * (s + 1) / st), e.cy + e.r * Math.sin(2 * Math.PI * (s + 1) / st));
    } else if (e.type === 'ARC') {
      let sa = e.sa * Math.PI / 180, ea = e.ea * Math.PI / 180;
      if (ea <= sa) ea += 2 * Math.PI;
      const st = Math.max(8, Math.ceil((ea - sa) * e.r));
      for (let s = 0; s < st; s++) line(e.cx + e.r * Math.cos(sa + (ea - sa) * s / st), e.cy + e.r * Math.sin(sa + (ea - sa) * s / st), e.cx + e.r * Math.cos(sa + (ea - sa) * (s + 1) / st), e.cy + e.r * Math.sin(sa + (ea - sa) * (s + 1) / st));
    } else if (e.type === 'POINT') put(e.x, e.y);
  }
  try { fs.writeFileSync(checkPath, PNG.sync.write(chk), { flag: 'wx' }); }
  catch (error) { fail(error.message); }
}

console.log(JSON.stringify({ file: outPath, entities: entities.length, circles: nCircle, arcs: nArc, polylines: nPoly, points: nPoint, vertices: nVerts, extents: [xmin, ymin, xmax, ymax].map(f3) }, null, 1));