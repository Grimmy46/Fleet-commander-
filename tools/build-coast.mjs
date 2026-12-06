#!/usr/bin/env node
/**
 * Fleet Command — Coastline Data Builder
 *
 * Source: Natural Earth 1:10m physical vectors (ne_10m_land + ne_10m_minor_islands)
 *         https://www.naturalearthdata.com / https://github.com/nvkelso/natural-earth-vector
 * Licence: Public domain (naturalearthdata.com/about/terms-of-use/)
 *
 * Clips outer land rings to lon 49.5..62.5 E, lat 21.5..29.5 N using exact
 * rectangle polygon clipping (Weiler-Atherton), drops interior holes, rounds
 * coordinates to 5 decimal places, sorts largest area first, and writes
 * src/data/coast.json.
 *
 * Usage: node tools/build-coast.mjs
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(REPO_ROOT, 'src', 'data', 'coast.json');
const CACHE_DIR = path.join(os.tmpdir(), 'fc2-ne-10m-cache');

const BBOX = [49.5, 21.5, 62.5, 29.5]; // [minLon, minLat, maxLon, maxLat]
const [MIN_X, MIN_Y, MAX_X, MAX_Y] = BBOX;

const SOURCES = [
  {
    name: 'ne_10m_land.geojson',
    url: 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_land.geojson',
  },
  {
    name: 'ne_10m_minor_islands.geojson',
    url: 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_minor_islands.geojson',
  },
];

const EPS = 1e-11;

async function fetchCachedJson(name, url) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const cachePath = path.join(CACHE_DIR, name);
  try {
    const raw = await fs.readFile(cachePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    console.log(`Downloading ${name} ...`);
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
    }
    const text = await res.text();
    await fs.writeFile(cachePath, text, 'utf8');
    return JSON.parse(text);
  }
}

function signedArea(ring) {
  let a = 0;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  }
  return -a * 0.5; // positive for CCW
}

function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if ((yi > y) !== (yj > y)) {
      const xInt = xi + ((y - yi) * (xj - xi)) / (yj - yi);
      if (x < xInt) inside = !inside;
    }
  }
  return inside;
}

function isInsideRect(x, y) {
  return x >= MIN_X - EPS && x <= MAX_X + EPS && y >= MIN_Y - EPS && y <= MAX_Y + EPS;
}

function isStrictlyInsideRect(x, y) {
  return x > MIN_X + EPS && x < MAX_X - EPS && y > MIN_Y + EPS && y < MAX_Y - EPS;
}

/**
 * Perimeter parameter t in [0, 4) walking CCW around the clip rectangle:
 *   0..1: bottom edge (MIN_X, MIN_Y) -> (MAX_X, MIN_Y)
 *   1..2: right  edge (MAX_X, MIN_Y) -> (MAX_X, MAX_Y)
 *   2..3: top    edge (MAX_X, MAX_Y) -> (MIN_X, MAX_Y)
 *   3..4: left   edge (MIN_X, MAX_Y) -> (MIN_X, MIN_Y)
 */
function rectParam(x, y) {
  const dxMin = Math.abs(x - MIN_X);
  const dxMax = Math.abs(x - MAX_X);
  const dyMin = Math.abs(y - MIN_Y);
  const dyMax = Math.abs(y - MAX_Y);
  const m = Math.min(dxMin, dxMax, dyMin, dyMax);
  if (m === dyMin) return (x - MIN_X) / (MAX_X - MIN_X);
  if (m === dxMax) return 1 + (y - MIN_Y) / (MAX_Y - MIN_Y);
  if (m === dyMax) return 2 + (MAX_X - x) / (MAX_X - MIN_X);
  return 3 + (MAX_Y - y) / (MAX_Y - MIN_Y);
}

/**
 * Liang-Barsky segment vs clip rectangle intersection.
 * Returns null if segment does not intersect the interior/boundary of rect,
 * otherwise { t0, t1, x0, y0, x1, y1 } with 0 <= t0 <= t1 <= 1.
 */
function clipSegmentToRect(ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  const checks = [
    [-dx, ax - MIN_X],
    [dx, MAX_X - ax],
    [-dy, ay - MIN_Y],
    [dy, MAX_Y - ay],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-15) {
      if (q < -EPS) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1 + EPS) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0 - EPS) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  t0 = Math.max(0, Math.min(1, t0));
  t1 = Math.max(0, Math.min(1, t1));
  if (t1 < t0) return null;
  return {
    t0,
    t1,
    x0: ax + t0 * dx,
    y0: ay + t0 * dy,
    x1: ax + t1 * dx,
    y1: ay + t1 * dy,
  };
}

function ptsNear(a, b, tol = 1e-9) {
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;
}

/**
 * Exact polygon-vs-rectangle clipping (Weiler-Atherton for CCW outer ring).
 * Returns an array of clean closed CCW rings (without repeated closing vertex),
 * splitting disconnected lobes cleanly along the rectangle edges with no bridges.
 */
function clipRingToRect(rawRing) {
  // Remove repeated closing point and duplicate consecutive vertices
  let ring = [];
  for (let i = 0; i < rawRing.length; i++) {
    const p = [rawRing[i][0], rawRing[i][1]];
    if (ring.length === 0 || !ptsNear(ring[ring.length - 1], p)) {
      ring.push(p);
    }
  }
  if (ring.length > 1 && ptsNear(ring[0], ring[ring.length - 1])) {
    ring.pop();
  }
  if (ring.length < 3) return [];

  // Ensure CCW orientation
  if (signedArea(ring) < 0) {
    ring.reverse();
  }

  // Fast bbox check
  let rMinX = Infinity, rMinY = Infinity, rMaxX = -Infinity, rMaxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < rMinX) rMinX = x;
    if (y < rMinY) rMinY = y;
    if (x > rMaxX) rMaxX = x;
    if (y > rMaxY) rMaxY = y;
  }
  if (rMaxX <= MIN_X || rMinX >= MAX_X || rMaxY <= MIN_Y || rMinY >= MAX_Y) {
    return [];
  }
  // Completely inside
  if (rMinX >= MIN_X && rMaxX <= MAX_X && rMinY >= MIN_Y && rMaxY <= MAX_Y) {
    return [ring];
  }

  // Trace maximal polylines ("chains") of the subject ring inside the rectangle.
  // Because any vertex strictly outside splits the ring, rotate the ring so index 0 is outside if any vertex is outside.
  let firstOutside = -1;
  for (let i = 0; i < ring.length; i++) {
    if (!isInsideRect(ring[i][0], ring[i][1])) {
      firstOutside = i;
      break;
    }
  }
  if (firstOutside === -1) {
    // All vertices are on/inside rect
    return [ring];
  }

  const ordered = ring.slice(firstOutside).concat(ring.slice(0, firstOutside));
  const chains = [];
  let current = null;

  for (let i = 0; i < ordered.length; i++) {
    const a = ordered[i];
    const b = ordered[(i + 1) % ordered.length];
    const seg = clipSegmentToRect(a[0], a[1], b[0], b[1]);
    if (!seg) {
      if (current && current.length >= 2) {
        chains.push(current);
      }
      current = null;
      continue;
    }
    const p0 = [seg.x0, seg.y0];
    const p1 = [seg.x1, seg.y1];
    // Ignore single-point touches on the boundary when both endpoints are outside
    if (ptsNear(p0, p1) && !isStrictlyInsideRect(p0[0], p0[1])) {
      continue;
    }
    if (!current) {
      current = [p0, p1];
    } else {
      if (!ptsNear(current[current.length - 1], p0)) {
        if (current.length >= 2) chains.push(current);
        current = [p0, p1];
      } else if (!ptsNear(current[current.length - 1], p1)) {
        current.push(p1);
      }
    }
    // If b is outside, the chain exits at p1
    if (!isInsideRect(b[0], b[1])) {
      if (current && current.length >= 2) {
        chains.push(current);
      }
      current = null;
    }
  }
  if (current && current.length >= 2) {
    chains.push(current);
  }

  // Filter out degenerate chains that lie wholly along the boundary
  const validChains = chains.filter((ch) => {
    if (ch.length < 2) return false;
    // Check if any vertex or midpoint is strictly inside the rectangle
    for (let i = 0; i < ch.length; i++) {
      if (isStrictlyInsideRect(ch[i][0], ch[i][1])) return true;
      if (i + 1 < ch.length) {
        const mx = (ch[i][0] + ch[i + 1][0]) * 0.5;
        const my = (ch[i][1] + ch[i + 1][1]) * 0.5;
        if (isStrictlyInsideRect(mx, my)) return true;
      }
    }
    return false;
  });

  if (validChains.length === 0) {
    // No boundary crossings into interior: either rect is completely inside subject ring or completely outside
    const cx = (MIN_X + MAX_X) * 0.5;
    const cy = (MIN_Y + MAX_Y) * 0.5;
    if (pointInRing(cx, cy, ring)) {
      return [[[MIN_X, MIN_Y], [MAX_X, MIN_Y], [MAX_X, MAX_Y], [MIN_X, MAX_Y]]];
    }
    return [];
  }

  // Build sorted list of boundary events around the CCW rectangle perimeter:
  // entries (start of each chain) and exits (end of each chain).
  const rectCorners = [
    { t: 0, pt: [MIN_X, MIN_Y] },
    { t: 1, pt: [MAX_X, MIN_Y] },
    { t: 2, pt: [MAX_X, MAX_Y] },
    { t: 3, pt: [MIN_X, MAX_Y] },
  ];

  const entries = validChains.map((ch, idx) => ({
    idx,
    t: rectParam(ch[0][0], ch[0][1]),
    pt: ch[0],
  }));
  const exits = validChains.map((ch, idx) => ({
    idx,
    t: rectParam(ch[ch.length - 1][0], ch[ch.length - 1][1]),
    pt: ch[ch.length - 1],
  }));

  entries.sort((a, b) => a.t - b.t);

  // For a given exit perimeter param tExit, find the next entry walking CCW around the rectangle.
  function findNextEntry(tExit) {
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].t > tExit + 1e-12) return entries[i];
    }
    return entries[0];
  }

  // Collect rectangle corners strictly between tFrom and tTo moving CCW
  function cornersBetween(tFrom, tTo) {
    const out = [];
    if (tTo >= tFrom) {
      for (const c of rectCorners) {
        if (c.t > tFrom + 1e-12 && c.t < tTo - 1e-12) out.push(c.pt);
      }
    } else {
      for (const c of rectCorners) {
        if (c.t > tFrom + 1e-12) out.push(c.pt);
      }
      for (const c of rectCorners) {
        if (c.t < tTo - 1e-12) out.push(c.pt);
      }
    }
    return out;
  }

  const visited = new Set();
  const resultRings = [];

  for (let startIdx = 0; startIdx < validChains.length; startIdx++) {
    if (visited.has(startIdx)) continue;
    const outRing = [];
    let cur = startIdx;
    let safety = 0;
    while (!visited.has(cur) && safety++ < validChains.length + 2) {
      visited.add(cur);
      const ch = validChains[cur];
      for (const p of ch) {
        if (outRing.length === 0 || !ptsNear(outRing[outRing.length - 1], p)) {
          outRing.push(p);
        }
      }
      const ex = exits[cur];
      const nextEnt = findNextEntry(ex.t);
      const corners = cornersBetween(ex.t, nextEnt.t);
      for (const c of corners) {
        if (!ptsNear(outRing[outRing.length - 1], c)) {
          outRing.push(c);
        }
      }
      cur = nextEnt.idx;
      if (cur === startIdx) break;
    }
    if (outRing.length > 1 && ptsNear(outRing[0], outRing[outRing.length - 1])) {
      outRing.pop();
    }
    if (outRing.length >= 3 && Math.abs(signedArea(outRing)) > 1e-10) {
      resultRings.push(outRing);
    }
  }

  return resultRings;
}

function round5(v) {
  return Math.round(v * 1e5) / 1e5;
}

function finalizeRing(ring) {
  const cleaned = [];
  for (const [x, y] of ring) {
    const rx = round5(Math.max(MIN_X, Math.min(MAX_X, x)));
    const ry = round5(Math.max(MIN_Y, Math.min(MAX_Y, y)));
    if (cleaned.length === 0 || cleaned[cleaned.length - 1][0] !== rx || cleaned[cleaned.length - 1][1] !== ry) {
      cleaned.push([rx, ry]);
    }
  }
  if (cleaned.length > 1 && cleaned[0][0] === cleaned[cleaned.length - 1][0] && cleaned[0][1] === cleaned[cleaned.length - 1][1]) {
    cleaned.pop();
  }
  if (cleaned.length < 3) return null;

  const area = Math.abs(signedArea(cleaned));
  if (area < 1e-10) return null;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const flat = new Array(cleaned.length * 2);
  for (let i = 0; i < cleaned.length; i++) {
    const [x, y] = cleaned[i];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    flat[i * 2] = x;
    flat[i * 2 + 1] = y;
  }

  return {
    area,
    bbox: [minX, minY, maxX, maxY],
    ring: flat,
  };
}

async function main() {
  const polygons = [];

  for (const src of SOURCES) {
    const fc = await fetchCachedJson(src.name, src.url);
    for (const feature of fc.features || []) {
      const geom = feature.geometry;
      if (!geom) continue;
      let outerRings = [];
      if (geom.type === 'Polygon') {
        if (geom.coordinates && geom.coordinates[0]) {
          outerRings.push(geom.coordinates[0]);
        }
      } else if (geom.type === 'MultiPolygon') {
        for (const poly of geom.coordinates || []) {
          if (poly && poly[0]) outerRings.push(poly[0]);
        }
      }
      for (const outer of outerRings) {
        const clippedList = clipRingToRect(outer);
        for (const clipped of clippedList) {
          const item = finalizeRing(clipped);
          if (item) polygons.push(item);
        }
      }
    }
  }

  // Sort largest area first
  polygons.sort((a, b) => b.area - a.area);

  const output = {
    source: 'Natural Earth 1:10m land + minor islands (public domain), naturalearthdata.com',
    bbox: BBOX,
    polygons: polygons.map(({ bbox, ring }) => ({ bbox, ring })),
  };

  await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
  const json = JSON.stringify(output);
  await fs.writeFile(OUT_FILE, json, 'utf8');

  const totalVertices = polygons.reduce((s, p) => s + p.ring.length / 2, 0);
  console.log(`Wrote ${OUT_FILE}`);
  console.log(`Polygons: ${polygons.length}, Vertices: ${totalVertices}, Size: ${(Buffer.byteLength(json) / 1024).toFixed(1)} KB`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
