// Routing around land.
//
// The playable area is covered by a grid of 1 km cells. A cell is blocked
// if it holds land or lies within two cells of land, so routes keep about
// two kilometres off the coast. A route is found with A* on the grid and then
// straightened so the ship sails long clean legs instead of a staircase.
import { LAND, REGION, isLandXY } from './geo.js';

export const CELL = 1000;
const BUFFER = 2;   // cells of clearance kept from land

let grid = null;

function build() {
  const b = REGION.playable;
  const w = Math.ceil((b.maxX - b.minX) / CELL);
  const h = Math.ceil((b.maxY - b.minY) / CELL);
  const land = new Uint8Array(w * h);
  const xs = [];

  for (const p of LAND) {
    const a = p.xy, n = p.n;
    // Fill the inside, one grid row at a time.
    const j0 = Math.max(0, Math.floor((p.minY - b.minY) / CELL));
    const j1 = Math.min(h - 1, Math.floor((p.maxY - b.minY) / CELL));
    for (let j = j0; j <= j1; j++) {
      const y = b.minY + (j + 0.5) * CELL;
      xs.length = 0;
      for (let i = 0, k = n - 1; i < n; k = i++) {
        const yi = a[i * 2 + 1], yk = a[k * 2 + 1];
        if ((yi > y) !== (yk > y)) {
          xs.push(a[i * 2] + ((y - yi) / (yk - yi)) * (a[k * 2] - a[i * 2]));
        }
      }
      xs.sort((p1, p2) => p1 - p2);
      for (let q = 0; q + 1 < xs.length; q += 2) {
        const i0 = Math.max(0, Math.ceil((xs[q] - b.minX) / CELL - 0.5));
        const i1 = Math.min(w - 1, Math.floor((xs[q + 1] - b.minX) / CELL - 0.5));
        for (let i = i0; i <= i1; i++) land[j * w + i] = 1;
      }
    }
    // Mark every cell the coastline passes through, so small islands and
    // thin headlands are never missed.
    for (let i = 0, k = n - 1; i < n; k = i++) {
      const x0 = a[k * 2], y0 = a[k * 2 + 1], x1 = a[i * 2], y1 = a[i * 2 + 1];
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (CELL * 0.4)));
      for (let s = 0; s <= steps; s++) {
        const cx = Math.floor((x0 + ((x1 - x0) * s) / steps - b.minX) / CELL);
        const cy = Math.floor((y0 + ((y1 - y0) * s) / steps - b.minY) / CELL);
        if (cx >= 0 && cy >= 0 && cx < w && cy < h) land[cy * w + cx] = 1;
      }
    }
  }

  const blocked = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let v = i === 0 || j === 0 || i === w - 1 || j === h - 1 ? 1 : 0;
      for (let dj = -BUFFER; dj <= BUFFER && !v; dj++) {
        for (let di = -BUFFER; di <= BUFFER && !v; di++) {
          const ii = i + di, jj = j + dj;
          if (ii >= 0 && jj >= 0 && ii < w && jj < h && land[jj * w + ii]) v = 1;
        }
      }
      blocked[j * w + i] = v;
    }
  }

  grid = {
    w, h, blocked, x0: b.minX, y0: b.minY,
    g: new Float32Array(w * h), parent: new Int32Array(w * h),
    stamp: new Uint32Array(w * h), closed: new Uint32Array(w * h), run: 0
  };
  return grid;
}

function G() { return grid || build(); }

const cellX = (g, x) => Math.floor((x - g.x0) / CELL);
const cellY = (g, y) => Math.floor((y - g.y0) / CELL);
const centre = (g, idx) => ({
  x: g.x0 + ((idx % g.w) + 0.5) * CELL,
  y: g.y0 + (Math.floor(idx / g.w) + 0.5) * CELL
});

function blockedAt(g, x, y) {
  const i = cellX(g, x), j = cellY(g, y);
  if (i < 0 || j < 0 || i >= g.w || j >= g.h) return true;
  return g.blocked[j * g.w + i] === 1;
}

// True if the map point is too close to land (or off the map) for routing.
export function isBlockedXY(x, y) { return blockedAt(G(), x, y); }

function nearestFree(g, x, y, maxR = 25) {
  const ci = cellX(g, x), cj = cellY(g, y);
  let best = -1, bestD = Infinity;
  for (let r = 0; r <= maxR; r++) {
    for (let dj = -r; dj <= r; dj++) {
      for (let di = -r; di <= r; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
        const i = ci + di, j = cj + dj;
        if (i < 0 || j < 0 || i >= g.w || j >= g.h || g.blocked[j * g.w + i]) continue;
        const d = di * di + dj * dj;
        if (d < bestD) { bestD = d; best = j * g.w + i; }
      }
    }
    if (best >= 0 && r * r >= bestD) break;
  }
  return best;
}

function clearLine(g, ax, ay, bx, by) {
  const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (CELL * 0.35)));
  for (let s = 0; s <= steps; s++) {
    if (blockedAt(g, ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps)) return false;
  }
  return true;
}

// Straight open-water check against the real coastline (not the grid).
function clearOfLand(ax, ay, bx, by) {
  const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 150));
  for (let s = 0; s <= steps; s++) {
    if (isLandXY(ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps)) return false;
  }
  return true;
}

const SQ2 = Math.SQRT2;
const NB = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, SQ2], [1, -1, SQ2], [-1, 1, SQ2], [-1, -1, SQ2]];

function astar(g, start, goal) {
  const { w, h, blocked, parent, stamp, closed } = g;
  const gs = g.g;
  const run = ++g.run;
  const gi = goal % w, gj = Math.floor(goal / w);
  const heur = (idx) => {
    const dx = Math.abs((idx % w) - gi), dy = Math.abs(Math.floor(idx / w) - gj);
    return (dx + dy + (SQ2 - 2) * Math.min(dx, dy)) * 1.0005;
  };
  // Binary heap of [f, idx] pairs.
  const hf = [], hi = [];
  const push = (f, idx) => {
    let n = hf.length; hf.push(f); hi.push(idx);
    while (n > 0) {
      const p = (n - 1) >> 1;
      if (hf[p] <= f) break;
      hf[n] = hf[p]; hi[n] = hi[p]; n = p;
    }
    hf[n] = f; hi[n] = idx;
  };
  const pop = () => {
    const top = hi[0];
    const f = hf.pop(), idx = hi.pop();
    const len = hf.length;
    if (len > 0) {
      let n = 0;
      for (;;) {
        let c = n * 2 + 1;
        if (c >= len) break;
        if (c + 1 < len && hf[c + 1] < hf[c]) c++;
        if (hf[c] >= f) break;
        hf[n] = hf[c]; hi[n] = hi[c]; n = c;
      }
      hf[n] = f; hi[n] = idx;
    }
    return top;
  };

  gs[start] = 0; parent[start] = -1; stamp[start] = run;
  push(heur(start), start);
  while (hf.length) {
    const cur = pop();
    if (cur === goal) {
      const path = [];
      for (let c = cur; c !== -1; c = parent[c]) path.push(c);
      return path.reverse();
    }
    if (closed[cur] === run) continue;
    closed[cur] = run;
    const ci = cur % w, cj = Math.floor(cur / w);
    for (let k = 0; k < 8; k++) {
      const ni = ci + NB[k][0], nj = cj + NB[k][1];
      if (ni < 0 || nj < 0 || ni >= w || nj >= h) continue;
      const nidx = nj * w + ni;
      if (blocked[nidx] || closed[nidx] === run) continue;
      // No squeezing diagonally between two blocked cells.
      if (k >= 4 && (blocked[cj * w + ni] || blocked[nj * w + ci])) continue;
      const ng = gs[cur] + NB[k][2];
      if (stamp[nidx] !== run || ng < gs[nidx]) {
        gs[nidx] = ng; parent[nidx] = cur; stamp[nidx] = run;
        push(ng + heur(nidx), nidx);
      }
    }
  }
  return null;
}

// Route from (x0, y0) to (x1, y1) in map metres. Returns the list of points
// to sail through, ending at the destination, or null if there is no way.
export function findRoute(x0, y0, x1, y1) {
  const g = G();
  if (isLandXY(x1, y1)) return null;

  // Short hop in open water: go straight.
  if (!blockedAt(g, x0, y0) && !blockedAt(g, x1, y1) && clearLine(g, x0, y0, x1, y1)) {
    return [{ x: x1, y: y1 }];
  }

  const start = nearestFree(g, x0, y0);
  const goal = nearestFree(g, x1, y1, 8);   // inshore clicks end at safe water nearby, or are refused
  if (start < 0 || goal < 0) return null;

  const cells = start === goal ? [start] : astar(g, start, goal);
  if (!cells) return null;

  // Straighten: from each kept point, skip ahead as far as the line stays clear.
  const pts = cells.map((c) => centre(g, c));
  const goalOpen = !blockedAt(g, x1, y1);
  if (goalOpen) pts[pts.length - 1] = { x: x1, y: y1 };   // finish exactly where the player pointed
  const out = [];
  let ax = x0, ay = y0;
  let i = -1;
  if (blockedAt(g, x0, y0)) { out.push(pts[0]); ax = pts[0].x; ay = pts[0].y; i = 0; }   // first get clear of the coast
  while (i < pts.length - 1) {
    let j = i + 1;
    while (j + 1 < pts.length && clearLine(g, ax, ay, pts[j + 1].x, pts[j + 1].y)) j++;
    out.push(pts[j]);
    ax = pts[j].x; ay = pts[j].y;
    i = j;
  }
  // Destination close inshore: add it if it is open water all the way from the last point.
  if (!goalOpen && clearOfLand(ax, ay, x1, y1)) out.push({ x: x1, y: y1 });
  return out.length ? out : null;
}
