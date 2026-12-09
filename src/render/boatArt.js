/**
 * Top-down plan-view renderers for hostile fast attack boats (Boghammar / Peykaap
 * style FAC/FIAC) and friendly Nimitz-class aircraft carrier fleet icon.
 *
 * Conventions match shipArt.js:
 *   - Ship space: 1 unit = 1 metre, origin (0, 0) at hull centre, +x bow, +y starboard.
 *   - All Path2D objects are pre-built once at module load (zero per-frame allocations).
 *   - Screen-constant stroke widths via pxPerMetre (lineWidth = screenPx / pxPerMetre).
 */

import { C } from './theme.js';

export const BOAT = {
  length: 17,
  beam: 4.5,
};

const HOSTILE = {
  glow: 'rgba(255, 107, 87, 0.26)',
  lockedGlow: 'rgba(255, 217, 210, 0.48)',
  outline: '#ff6b57',
  ink: '#ffd9d2',
  hullFill: 'rgba(70, 20, 16, 0.92)',
  cockpitFill: 'rgba(38, 10, 8, 0.95)',
  consoleFill: '#6e221b',
  topFill: '#963228',
  visorFill: '#1c0605',
  // Icon high-contrast fills
  iconHullFill: '#541812',
  iconCockpitFill: '#2b0a08',
  iconConsoleFill: '#a8392c',
};

const FRIENDLY = {
  glow: C.ownGlow || 'rgba(90, 200, 255, 0.24)',
  own: C.own || '#7fd8ff',
  ink: C.ink || '#e9f4ff',
  hullFill: '#163a59',
  runwayFill: '#0b1e31',
  superFill: '#2c6896',
  islandFill: '#5aaee0',
};

// ---------------------------------------------------------------------------
// Path2D helpers (run once at module load)
// ---------------------------------------------------------------------------

function polyPath(points, closed = true) {
  const p = new Path2D();
  if (!points.length) return p;
  p.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i += 1) {
    p.lineTo(points[i][0], points[i][1]);
  }
  if (closed) p.closePath();
  return p;
}

function addPoly(p, points, closed = true) {
  if (!points.length) return;
  p.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i += 1) {
    p.lineTo(points[i][0], points[i][1]);
  }
  if (closed) p.closePath();
}

function addRect(p, x0, y0, x1, y1) {
  p.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
}

function addCircle(p, cx, cy, r) {
  p.moveTo(cx + r, cy);
  p.arc(cx, cy, r, 0, Math.PI * 2);
}

function mirrorHull(bowX, starboardPoints) {
  const port = [];
  for (let i = starboardPoints.length - 1; i >= 0; i -= 1) {
    port.push([starboardPoints[i][0], -starboardPoints[i][1]]);
  }
  return [[bowX, 0], ...starboardPoints, ...port];
}

function clamp01(v) {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// Fast Attack Boat (17 m x 4.5 m) — Ship-Space Paths (metres)
// ---------------------------------------------------------------------------

const BOAT_HULL_PTS = mirrorHull(8.5, [
  [7.6, 0.42],
  [6.3, 1.02],
  [4.6, 1.58],
  [2.6, 1.98],
  [0.5, 2.2],
  [-1.8, 2.25],
  [-4.4, 2.2],
  [-6.8, 2.08],
  [-8.5, 1.92],
]);

const B_HULL = polyPath(BOAT_HULL_PTS, true);

// Recessed open cockpit well (midships to near transom)
const B_COCKPIT = polyPath([
  [0.6, 1.48],
  [-6.6, 1.48],
  [-7.2, 1.25],
  [-7.2, -1.25],
  [-6.6, -1.48],
  [0.6, -1.48],
], true);

// Forward cuddy / armored helm console
const B_CONSOLE = polyPath([
  [3.4, 0.85],
  [2.2, 1.38],
  [0.1, 1.38],
  [0.1, -1.38],
  [2.2, -1.38],
  [3.4, -0.85],
], true);

// Twin outboard motors / stern jet pods + aft 107mm rocket launcher mount + bow gun mount
const B_TOP_SOLIDS = (() => {
  const p = new Path2D();
  // Console roof / wheelhouse top
  addPoly(p, [
    [2.3, 0.72],
    [1.6, 1.05],
    [0.35, 1.05],
    [0.35, -1.05],
    [1.6, -1.05],
    [2.3, -0.72],
  ], true);
  // Aft multiple rocket launcher rack
  addRect(p, -5.8, -0.95, -2.5, 0.95);
  // Bow heavy machine gun shield
  addCircle(p, 4.9, 0, 0.52);
  // Twin outboard cowlings protruding at flat transom
  addRect(p, -9.25, 0.45, -8.35, 1.25);
  addRect(p, -9.25, -1.25, -8.35, -0.45);
  return p;
})();

// Dark wrap-around helm windshield visor
const B_VISOR = polyPath([
  [3.15, 0.72],
  [2.25, 1.18],
  [1.95, 0.96],
  [2.75, 0.58],
  [2.75, -0.58],
  [1.95, -0.96],
  [2.25, -1.18],
  [3.15, -0.72],
], true);

// High-contrast ink accents (always readable even at ~30 px): bow gun barrel + rocket rail bars
const B_ACCENTS = (() => {
  const p = new Path2D();
  // Bow MG barrel pointing forward
  p.moveTo(5.35, 0);
  p.lineTo(7.1, 0);
  // Aft rocket launcher twin rail highlights
  p.moveTo(-5.6, 0.55);
  p.lineTo(-2.4, 0.55);
  p.moveTo(-5.6, -0.55);
  p.lineTo(-2.4, -0.55);
  return p;
})();

// Mid-detail lines: bow deck chine, radar arch bar over console
const B_MID_LINES = (() => {
  const p = new Path2D();
  const stbd = [
    [7.4, 0.3],
    [5.2, 1.05],
    [2.8, 1.62],
    [0.4, 1.82],
    [-6.6, 1.72],
  ];
  addPoly(p, stbd, false);
  addPoly(p, stbd.map(([x, y]) => [x, -y]), false);
  // Small navigation radar crossbar on console roof
  p.moveTo(1.15, -1.15);
  p.lineTo(1.15, 1.15);
  addCircle(p, 1.15, 0, 0.32);
  return p;
})();

// High-detail lines: individual MLRS tubes, bow chock, cockpit bench ribs
const B_FINE_LINES = (() => {
  const p = new Path2D();
  // Individual rocket launch tubes inside rack
  for (const y of [-0.72, -0.36, 0, 0.36, 0.72]) {
    p.moveTo(-5.7, y);
    p.lineTo(-2.6, y);
  }
  // Bow mooring chock
  addPoly(p, [[8.2, 0.14], [7.4, 0.28], [7.4, -0.28], [8.2, -0.14]], true);
  // Cockpit side bench seams
  p.moveTo(-0.3, 1.12);
  p.lineTo(-6.2, 1.12);
  p.moveTo(-0.3, -1.12);
  p.lineTo(-6.2, -1.12);
  return p;
})();

// ---------------------------------------------------------------------------
// Fast Attack Boat Far-Zoom Icon (unit length = 1, beam widened 1.55x)
// Wide flat transom + twin stern outboard notches distinguish it from
// missile diamonds/darts even at 14-18 px.
// ---------------------------------------------------------------------------

const BI_BEAM_SCALE = 1.55;
const BI_INV_L = 1 / BOAT.length;

function boatNormPt([x, y]) {
  return [x * BI_INV_L, y * BI_INV_L * BI_BEAM_SCALE];
}

const BI_HULL = polyPath(BOAT_HULL_PTS.map(boatNormPt), true);

const BI_COCKPIT = polyPath([
  [0.4, 1.42],
  [-7.4, 1.42],
  [-7.4, -1.42],
  [0.4, -1.42],
].map(boatNormPt), true);

const BI_CONSOLE = polyPath([
  [3.8, 0.85],
  [2.2, 1.45],
  [0.2, 1.45],
  [0.2, -1.45],
  [2.2, -1.45],
  [3.8, -0.85],
].map(boatNormPt), true);

const BI_STERN_AND_GUN = (() => {
  const p = new Path2D();
  // Bold flat transom highlight bar (key visual cue separating boat from diamond missile)
  const s0 = boatNormPt([-8.4, -1.85]);
  const s1 = boatNormPt([-8.4, 1.85]);
  p.moveTo(s0[0], s0[1]);
  p.lineTo(s1[0], s1[1]);
  // Twin stern outboard ticks
  for (const y of [-0.95, 0.95]) {
    const a = boatNormPt([-8.4, y]);
    const b = boatNormPt([-9.6, y]);
    p.moveTo(a[0], a[1]);
    p.lineTo(b[0], b[1]);
  }
  // Short bow gun / rocket accent
  const g0 = boatNormPt([4.2, 0]);
  const g1 = boatNormPt([6.8, 0]);
  p.moveTo(g0[0], g0[1]);
  p.lineTo(g1[0], g1[1]);
  return p;
})();

// ---------------------------------------------------------------------------
// Friendly Nimitz-Class Aircraft Carrier Icon (unit length = 1, bow +x, stbd +y)
// Iconic asymmetric port angled flight deck + starboard island + runway stripes.
// ---------------------------------------------------------------------------

const CVN_DECK = polyPath([
  // Bow edge (narrow squared carrier bow)
  [0.50, -0.068],
  [0.50, 0.068],
  // Starboard (+y) forward flare & straight deck edge with elevator sponsor step
  [0.34, 0.118],
  [0.14, 0.122],
  [0.12, 0.132],
  [-0.36, 0.128],
  [-0.43, 0.105],
  // Flat transom stern
  [-0.50, 0.095],
  [-0.50, -0.108],
  // Port (-y) angled flight deck overhang (signature Nimitz silhouette!)
  [-0.22, -0.176],
  [0.09, -0.188],
  [0.18, -0.132],
  [0.34, -0.114],
], true);

// Darker angled landing runway strip
const CVN_RUNWAY = polyPath([
  [-0.48, -0.02],
  [-0.48, -0.10],
  [0.10, -0.172],
  [0.14, -0.092],
], true);

// Starboard superstructure island (aft of midships on +y side)
const CVN_ISLAND = polyPath([
  [-0.03, 0.072],
  [-0.05, 0.128],
  [-0.23, 0.128],
  [-0.25, 0.072],
], true);

// Deck elevators & bow catapult / angled runway centerlines
const CVN_MARKINGS = (() => {
  const p = new Path2D();
  // Angled landing runway centerline
  p.moveTo(-0.46, -0.056);
  p.lineTo(0.11, -0.120);
  // Two forward bow catapult tracks
  p.moveTo(0.47, 0.025);
  p.lineTo(0.16, 0.032);
  p.moveTo(0.47, -0.025);
  p.lineTo(0.16, -0.032);
  return p;
})();

// ---------------------------------------------------------------------------
// Public Draw Functions
// ---------------------------------------------------------------------------

/**
 * Draw a hostile fast attack craft in ship space (1 unit = 1 metre;
 * origin at hull centre; +x bow; +y starboard).
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} pxPerMetre
 * @param {{ detail?: number }} [opts]
 */
export function drawBoat(ctx, pxPerMetre, opts = {}) {
  const detail = opts && typeof opts.detail === 'number' ? clamp01(opts.detail) : 1;
  const px = 1 / Math.max(pxPerMetre || 1, 1e-4);

  const t1 = smoothstep(0.15, 0.5, detail);
  const t2 = smoothstep(0.45, 0.88, detail);

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Soft hostile glow
  ctx.strokeStyle = HOSTILE.glow;
  ctx.lineWidth = 3.8 * px;
  ctx.stroke(B_HULL);

  // Main planing hull fill
  ctx.fillStyle = HOSTILE.hullFill;
  ctx.fill(B_HULL);

  // Open recessed cockpit well
  ctx.fillStyle = HOSTILE.cockpitFill;
  ctx.fill(B_COCKPIT);
  ctx.strokeStyle = HOSTILE.outline;
  ctx.globalAlpha = 0.55 + 0.3 * t1;
  ctx.lineWidth = 0.9 * px;
  ctx.stroke(B_COCKPIT);

  // Forward helm console
  ctx.globalAlpha = 1;
  ctx.fillStyle = HOSTILE.consoleFill;
  ctx.fill(B_CONSOLE);
  ctx.strokeStyle = HOSTILE.outline;
  ctx.lineWidth = 0.95 * px;
  ctx.stroke(B_CONSOLE);

  // Upper fittings: console roof, aft rocket rack, bow gun mount, twin outboards
  ctx.fillStyle = HOSTILE.topFill;
  ctx.fill(B_TOP_SOLIDS);
  ctx.strokeStyle = HOSTILE.outline;
  ctx.lineWidth = 0.9 * px;
  ctx.stroke(B_TOP_SOLIDS);

  // Mid-detail: dark windshield visor + deck chine & radar bar
  if (t1 > 0.01) {
    ctx.globalAlpha = t1;
    ctx.fillStyle = HOSTILE.visorFill;
    ctx.fill(B_VISOR);
    ctx.strokeStyle = HOSTILE.outline;
    ctx.lineWidth = 0.75 * px;
    ctx.stroke(B_VISOR);

    ctx.globalAlpha = t1 * 0.65;
    ctx.lineWidth = 0.8 * px;
    ctx.stroke(B_MID_LINES);
  }

  // High-detail: individual rocket tubes, bow chock, cockpit benches
  if (t2 > 0.01) {
    ctx.globalAlpha = t2 * 0.65;
    ctx.strokeStyle = HOSTILE.ink;
    ctx.lineWidth = 0.72 * px;
    ctx.stroke(B_FINE_LINES);
  }

  // Crisp bright ink weapon accents (readable even at 30 px)
  ctx.globalAlpha = 1;
  ctx.strokeStyle = HOSTILE.ink;
  ctx.lineWidth = 1.2 * px;
  ctx.stroke(B_ACCENTS);

  // Crisp outer hostile hull outline
  ctx.strokeStyle = HOSTILE.outline;
  ctx.lineWidth = 1.45 * px;
  ctx.stroke(B_HULL);

  ctx.restore();
}

/**
 * Draw a simplified hostile fast attack boat icon in pixel space (bow +x, centre 0,0).
 * Reads cleanly as a small fast boat at 14-18 px and stays distinct from missile darts.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} lengthPx
 * @param {{ glow?: boolean, locked?: boolean }} [opts]
 */
export function drawBoatIcon(ctx, lengthPx, opts = {}) {
  const L = Math.max(lengthPx || 16, 10);
  const invL = 1 / L;
  const locked = Boolean(opts && opts.locked);

  ctx.save();
  ctx.scale(L, L);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (opts.glow !== false) {
    ctx.strokeStyle = locked ? HOSTILE.lockedGlow : HOSTILE.glow;
    ctx.lineWidth = (locked ? 4.5 : 3.2) * invL;
    ctx.stroke(BI_HULL);
  }

  // Solid dark red-brown hull
  ctx.fillStyle = HOSTILE.iconHullFill;
  ctx.fill(BI_HULL);

  // Dark recessed aft cockpit
  ctx.fillStyle = HOSTILE.iconCockpitFill;
  ctx.fill(BI_COCKPIT);

  // Bright forward console block
  ctx.fillStyle = HOSTILE.iconConsoleFill;
  ctx.fill(BI_CONSOLE);

  // Flat transom + outboard ticks + bow gun accent
  ctx.strokeStyle = HOSTILE.ink;
  ctx.lineWidth = 1.05 * invL;
  ctx.stroke(BI_STERN_AND_GUN);

  // High-contrast outer hull outline
  ctx.strokeStyle = locked ? HOSTILE.ink : HOSTILE.outline;
  ctx.lineWidth = (locked ? 1.5 : 1.25) * invL;
  ctx.stroke(BI_HULL);

  ctx.restore();
}

/**
 * Draw a friendly Nimitz-class aircraft carrier icon in pixel space (bow +x, centre 0,0).
 * Reads clearly at 40-70 px with angled port flight deck and starboard island.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} lengthPx
 * @param {{ glow?: boolean }} [opts]
 */
export function drawCarrierIcon(ctx, lengthPx, opts = {}) {
  const L = Math.max(lengthPx || 56, 20);
  const invL = 1 / L;

  ctx.save();
  ctx.scale(L, L);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (opts.glow !== false) {
    ctx.strokeStyle = FRIENDLY.glow;
    ctx.lineWidth = 4.2 * invL;
    ctx.stroke(CVN_DECK);
  }

  // Main flight deck fill
  ctx.fillStyle = FRIENDLY.hullFill;
  ctx.fill(CVN_DECK);

  // Darker angled landing runway strip
  ctx.fillStyle = FRIENDLY.runwayFill;
  ctx.fill(CVN_RUNWAY);

  // Angled runway centerline & bow catapult lines
  ctx.strokeStyle = FRIENDLY.ink;
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = 0.95 * invL;
  ctx.stroke(CVN_MARKINGS);
  ctx.globalAlpha = 1;

  // Starboard superstructure island
  ctx.fillStyle = FRIENDLY.own;
  ctx.fill(CVN_ISLAND);
  ctx.strokeStyle = FRIENDLY.ink;
  ctx.lineWidth = 0.95 * invL;
  ctx.stroke(CVN_ISLAND);

  // Crisp outer deck perimeter
  ctx.strokeStyle = FRIENDLY.ink;
  ctx.lineWidth = 1.25 * invL;
  ctx.stroke(CVN_DECK);

  ctx.restore();
}
