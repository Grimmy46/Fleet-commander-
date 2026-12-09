/**
 * Top-down plan-view renderer for an Arleigh Burke-class destroyer (Flight IIA).
 *
 * All Path2D geometry is pre-built once at module load time (zero per-frame
 * allocations) so drawBurke() and drawBurkeIcon() stay lean and fast.
 *
 * Proportions and general arrangement derived from public reference material:
 *   - US Navy DDG-51 Fact File (LOA 155.29 m, Flight IIA dual MH-60R hangars):
 *     https://www.navy.mil/Resources/Fact-Files/Display-FactFiles/Article/2169871/destroyers-ddg-51/
 *   - Wikipedia, Arleigh Burke-class destroyer (Flight IIA: 155.3 m LOA, 20 m beam,
 *     Mk 45 5-in/62 gun, 32-cell fwd & 64-cell aft Mk 41 VLS, 4-face SPY-1D deckhouse
 *     with aft-facing arrays raised one deck on Flight IIA, raked tripod mast,
 *     dual shrouded stacks, outboard twin hangars, aft Phalanx CIWS):
 *     https://en.wikipedia.org/wiki/Arleigh_Burke-class_destroyer
 *   - Wikipedia, Mark 41 VLS (8-cell module 2.62 m x 3.43 m):
 *     https://en.wikipedia.org/wiki/Mark_41_vertical_launching_system
 *   - GlobalSecurity, DDG-51 Flight IIA general arrangement:
 *     https://www.globalsecurity.org/military/systems/ship/ddg-51-flt2a.htm
 *   - Destroyer History Foundation, Flight IIA overview:
 *     https://destroyerhistory.org/arleighburkeclass/flightiia/
 */

import { ARLEIGH_BURKE } from '../data/shipShapes.js';
import { C } from './theme.js';

export const BURKE = {
  lengthM: ARLEIGH_BURKE.lengthM,
  beamM: ARLEIGH_BURKE.beamM,
  gunX: 56.6,
};

// Palette anchored to theme.js (sea #050c16, own #7fd8ff, ink #e9f4ff)
const PAL = {
  hullFill: '#0e2439',
  flightDeckFill: '#091827',
  super01Fill: '#173854',
  super02Fill: '#214d71',
  super03Fill: '#2e6792',
  vlsPadFill: '#1b4260',
  uptakeFill: '#06111d',
  ownGlow: C.ownGlow || 'rgba(90, 200, 255, 0.22)',
  own: C.own || '#7fd8ff',
  ink: C.ink || '#e9f4ff',
  // Far-zoom icon palette (crisp, high contrast on near-black sea)
  iconHullFill: '#163a59',
  iconSuperFill: '#2c6896',
  iconTopFill: '#5aaee0',
  iconDeckFill: '#0a1b2d',
};

// ---------------------------------------------------------------------------
// Path2D builder helpers (executed once at module load)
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

function addGrid(p, x0, y0, x1, y1, cols, rows) {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  const dx = (maxX - minX) / cols;
  const dy = (maxY - minY) / rows;
  for (let i = 1; i < cols; i += 1) {
    const x = minX + i * dx;
    p.moveTo(x, minY);
    p.lineTo(x, maxY);
  }
  for (let j = 1; j < rows; j += 1) {
    const y = minY + j * dy;
    p.moveTo(minX, y);
    p.lineTo(maxX, y);
  }
}

function addCircle(p, cx, cy, r) {
  p.moveTo(cx + r, cy);
  p.arc(cx, cy, r, 0, Math.PI * 2);
}

function clamp01(v) {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// Pre-built Ship-Space Paths (metres, origin at hull centre, +x bow, +y stbd)
// ---------------------------------------------------------------------------

const P_HULL = polyPath(ARLEIGH_BURKE.hull, true);

// Flight deck non-skid area (stern -46.8 to -76.2)
const P_FLIGHT_DECK = polyPath([
  [-46.8, 7.2],
  [-76.2, 5.4],
  [-76.2, -5.4],
  [-46.8, -7.2],
], true);

// Level 1: Main 01 Superstructures (forward Aegis deckhouse + aft hangar deckhouse)
const P_SUPER_01 = (() => {
  const p = new Path2D();
  // Forward 01 deckhouse (chamfered octagonal bow + aft SPY-1D quarter chamfers)
  addPoly(p, [
    [38.2, 3.4],
    [33.4, 7.5],
    [27.2, 7.8],
    [16.0, 7.4],
    [6.2, 6.9],
    [2.6, 4.4],
    [2.6, -4.4],
    [6.2, -6.9],
    [16.0, -7.4],
    [27.2, -7.8],
    [33.4, -7.5],
    [38.2, -3.4],
  ], true);
  // Aft 01 deckhouse (aft stack, raised 64-cell VLS & Flight IIA twin hangars)
  addPoly(p, [
    [-3.0, 4.8],
    [-5.0, 6.4],
    [-14.2, 6.6],
    [-16.8, 7.5],
    [-32.0, 7.4],
    [-46.2, 6.9],
    [-46.2, 1.15],
    [-45.0, 1.15],
    [-45.0, -1.15],
    [-46.2, -1.15],
    [-46.2, -6.9],
    [-32.0, -7.4],
    [-16.8, -7.5],
    [-14.2, -6.6],
    [-5.0, -6.4],
    [-3.0, -4.8],
  ], true);
  return p;
})();

// Level 2: 02 Raised bridge deckhouse, bridge wings, VLS pads, twin hangar roofs
const P_SUPER_02 = (() => {
  const p = new Path2D();
  // Forward 02 octagonal Aegis bridge house
  addPoly(p, [
    [35.6, 2.7],
    [32.0, 5.7],
    [26.4, 5.7],
    [23.8, 4.1],
    [23.8, -4.1],
    [26.4, -5.7],
    [32.0, -5.7],
    [35.6, -2.7],
  ], true);
  // Bridge wings projecting port & starboard
  addRect(p, 30.8, 5.7, 33.4, 8.85);
  addRect(p, 30.8, -8.85, 33.4, -5.7);
  // Forward deckhouse 02 upper spine around mast & fwd stack
  addPoly(p, [
    [23.8, 4.1],
    [22.0, 5.3],
    [6.4, 5.0],
    [4.6, 3.6],
    [4.6, -3.6],
    [6.4, -5.0],
    [22.0, -5.3],
    [23.8, -4.1],
  ], true);
  // Aft 02 twin hangar roofs flanking & aft of the 64-cell VLS
  addPoly(p, [
    [-17.2, 4.2],
    [-18.8, 6.7],
    [-45.6, 6.3],
    [-45.6, 1.4],
    [-30.0, 1.4],
    [-29.2, 4.2],
  ], true);
  addPoly(p, [
    [-17.2, -4.2],
    [-18.8, -6.7],
    [-45.6, -6.3],
    [-45.6, -1.4],
    [-30.0, -1.4],
    [-29.2, -4.2],
  ], true);
  // 32-cell forward VLS pad + 64-cell aft VLS pad
  addRect(p, 41.4, -3.65, 48.2, 3.65);
  addRect(p, -29.0, -3.7, -17.4, 3.7);
  // Aft CIWS barbette base
  addCircle(p, -42.5, 0, 1.55);
  return p;
})();

// Level 3: Bridge pilothouse roof, forward & aft shrouded stacks, Mk 45 turret
const P_SUPER_03 = (() => {
  const p = new Path2D();
  // Pilothouse roof
  addPoly(p, [
    [33.8, 1.8],
    [32.1, 3.6],
    [28.0, 3.6],
    [26.6, 2.4],
    [26.6, -2.4],
    [28.0, -3.6],
    [32.1, -3.6],
    [33.8, -1.8],
  ], true);
  // Forward shrouded stack
  addPoly(p, [
    [14.2, 1.85],
    [12.4, 3.0],
    [7.0, 3.0],
    [7.0, -3.0],
    [12.4, -3.0],
    [14.2, -1.85],
  ], true);
  // Aft shrouded stack
  addPoly(p, [
    [-4.4, 1.85],
    [-6.2, 3.0],
    [-11.6, 3.0],
    [-11.6, -3.0],
    [-6.2, -3.0],
    [-4.4, -1.85],
  ], true);
  return p;
})();

// Mk 45 5-inch turret & barrel in local mount coordinates (pivot at BURKE.gunX = 56.6)
const P_GUN_TURRET_LOCAL = polyPath([
  [2.4, 0.9],
  [0.6, 1.55],
  [-2.0, 1.55],
  [-2.0, -1.55],
  [0.6, -1.55],
  [2.4, -0.9],
], true);

const P_GUN_BARREL_LOCAL = (() => {
  const p = new Path2D();
  p.moveTo(2.4, 0);
  p.lineTo(8.0, 0);
  return p;
})();

// Dark stack exhaust uptakes, clean bridge window strip, recessed hangar doors
const P_DARK_CUTOUTS = (() => {
  const p = new Path2D();
  // Forward stack twin uptakes
  addRect(p, 8.2, 0.5, 11.6, 2.05);
  addRect(p, 8.2, -2.05, 11.6, -0.5);
  // Aft stack twin uptakes
  addRect(p, -10.4, 0.5, -7.0, 2.05);
  addRect(p, -10.4, -2.05, -7.0, -0.5);
  // Clean armored bridge window wrap tucked along forward pilothouse rim
  addPoly(p, [
    [34.9, 2.1],
    [33.1, 4.1],
    [32.4, 3.7],
    [34.1, 1.8],
    [34.1, -1.8],
    [32.4, -3.7],
    [33.1, -4.1],
    [34.9, -2.1],
  ], true);
  // Twin recessed hangar door openings facing flight deck
  addRect(p, -46.2, 1.8, -45.2, 5.7);
  addRect(p, -46.2, -5.7, -45.2, -1.8);
  return p;
})();

// Tier 1 cyan line-work: deck-edge knuckle + helipad circle & line-up line
const P_MID_LINES = (() => {
  const p = new Path2D();
  // Deck-edge bow flare knuckle (port & starboard)
  const stbd = [
    [73.2, 0.55],
    [67.2, 2.05],
    [60.0, 3.65],
    [52.0, 5.25],
    [43.0, 6.7],
    [33.5, 7.85],
    [22.0, 8.65],
    [10.0, 9.05],
  ];
  addPoly(p, stbd, false);
  addPoly(p, stbd.map(([x, y]) => [x, -y]), false);
  // Helipad landing circle + centerline line-up line
  addCircle(p, -61.5, 0, 5.0);
  p.moveTo(-75.2, 0);
  p.lineTo(-47.4, 0);
  return p;
})();

// Four AN/SPY-1D phased-array faces (2 forward chamfered, 2 aft raised chamfered)
const P_SPY_ARRAYS = (() => {
  const p = new Path2D();
  // Forward port & starboard AN/SPY-1D phased-array faces (45° forward deckhouse chamfer)
  p.moveTo(37.4, 4.1);
  p.lineTo(34.0, 7.0);
  p.moveTo(37.4, -4.1);
  p.lineTo(34.0, -7.0);
  // Aft port & starboard AN/SPY-1D phased-array faces (45° aft chamfer, raised 1 deck on IIA)
  p.moveTo(5.8, 6.6);
  p.lineTo(2.9, 4.6);
  p.moveTo(5.8, -6.6);
  p.lineTo(2.9, -4.6);
  return p;
})();

const P_MAST_AND_CIWS = (() => {
  const p = new Path2D();
  // Raked tripod mainmast footprint + internal legs + yardarm + upper radar bar
  addPoly(p, [
    [23.4, 0],
    [19.2, 2.25],
    [17.6, 0],
    [19.2, -2.25],
  ], true);
  p.moveTo(23.4, 0);
  p.lineTo(19.9, 0);
  p.moveTo(19.2, 2.25);
  p.lineTo(19.9, 0);
  p.moveTo(19.2, -2.25);
  p.lineTo(19.9, 0);
  p.moveTo(20.4, -5.6);
  p.lineTo(20.4, 5.6);
  p.moveTo(21.6, -2.6);
  p.lineTo(21.6, 2.6);
  // CIWS radome & barrel tick
  addCircle(p, -42.5, 0, 0.72);
  p.moveTo(-43.2, 0);
  p.lineTo(-44.6, 0);
  return p;
})();

const P_CIWS_DOME_FILL = (() => {
  const p = new Path2D();
  addCircle(p, -42.5, 0, 0.72);
  return p;
})();

// Tier 2 solid small fittings (filled + stroked): bullnose, RHIBs, SPG-62 domes, SLQ-32, Mk 38
const P_FINE_SOLIDS = (() => {
  const p = new Path2D();
  // Bullnose chock at bow stem
  addPoly(p, [
    [76.8, 0.25],
    [74.6, 0.55],
    [74.6, -0.55],
    [76.8, -0.25],
  ], true);
  // Twin 7m RHIBs stowed port & starboard in the midships waist gap
  addPoly(p, [
    [2.0, 7.6],
    [0.2, 8.35],
    [-3.4, 8.35],
    [-3.4, 6.85],
    [0.2, 6.85],
  ], true);
  addPoly(p, [
    [2.0, -7.6],
    [0.2, -8.35],
    [-3.4, -8.35],
    [-3.4, -6.85],
    [0.2, -6.85],
  ], true);
  // 3 x AN/SPG-62 fire-control illuminator radar domes (1 fwd, 2 aft)
  addCircle(p, 30.2, 0, 0.92);
  addCircle(p, -13.4, 1.85, 0.88);
  addCircle(p, -13.4, -1.85, 0.88);
  // SLQ-32 EW sponsons flanking forward deckhouse
  addRect(p, 21.5, 7.5, 25.0, 8.45);
  addRect(p, 21.5, -8.45, 25.0, -7.5);
  // Twin Mk 38 25 mm mounts midships
  addCircle(p, 2.4, 6.2, 0.52);
  addCircle(p, 2.4, -6.2, 0.52);
  return p;
})();

// Tier 2 stroke-only fine line-art: VLS cell grids, anchors/chains, gun sweep ring, flight deck H/RAST/foul line
const P_FINE_STROKES = (() => {
  const p = new Path2D();
  // Forward 32-cell VLS grid (4 x 8)
  addGrid(p, 41.7, -3.4, 47.9, 3.4, 4, 8);
  // Aft 64-cell VLS grid (8 x 8)
  addGrid(p, -28.7, -3.45, -17.7, 3.45, 8, 8);
  // Anchor hawsepipes, chains & windlass capstans
  addCircle(p, 69.2, 1.55, 0.42);
  addCircle(p, 69.2, -1.55, 0.42);
  p.moveTo(68.8, 1.55);
  p.lineTo(64.8, 0.95);
  p.moveTo(68.8, -1.55);
  p.lineTo(64.8, -0.95);
  addCircle(p, 64.5, 0.95, 0.5);
  addCircle(p, 64.5, -0.95, 0.5);
  // 5-inch gun blast/training ring (unfilled so turret stays bright)
  addCircle(p, 56.6, 0, 3.15);
  // Flight deck perimeter foul line
  addPoly(p, [
    [-47.6, 6.5],
    [-75.0, 4.8],
    [-75.0, -4.8],
    [-47.6, -6.5],
  ], true);
  // Helipad 'H'
  p.moveTo(-63.2, -1.6);
  p.lineTo(-59.8, -1.6);
  p.moveTo(-63.2, 1.6);
  p.lineTo(-59.8, 1.6);
  p.moveTo(-61.5, -1.6);
  p.lineTo(-61.5, 1.6);
  // Twin RAST haul-down tracks splitting into port & starboard hangar doors
  p.moveTo(-56.5, 0);
  p.lineTo(-51.8, 3.6);
  p.lineTo(-46.2, 3.6);
  p.moveTo(-56.5, 0);
  p.lineTo(-51.8, -3.6);
  p.lineTo(-46.2, -3.6);
  return p;
})();

// ---------------------------------------------------------------------------
// Pre-built Far-Zoom Icon Paths (normalized to length = 1, beam widened 1.55x)
// ---------------------------------------------------------------------------

const ICON_BEAM_SCALE = 1.55;
const INV_L = 1 / BURKE.lengthM;

function normPt([x, y]) {
  return [x * INV_L, y * INV_L * ICON_BEAM_SCALE];
}

function normPoly(pts, closed = true) {
  return polyPath(pts.map(normPt), closed);
}

const I_HULL = normPoly(ARLEIGH_BURKE.hull, true);

const I_FLIGHT_DECK = normPoly([
  [-46.8, 7.0],
  [-75.8, 5.3],
  [-75.8, -5.3],
  [-46.8, -7.0],
], true);

const I_SUPER = (() => {
  const p = new Path2D();
  // Forward Aegis deckhouse
  addPoly(p, [
    [38.2, 3.5],
    [33.0, 7.6],
    [26.5, 7.8],
    [6.0, 6.7],
    [3.5, 4.8],
    [3.5, -4.8],
    [6.0, -6.7],
    [26.5, -7.8],
    [33.0, -7.6],
    [38.2, -3.5],
  ].map(normPt), true);
  // Aft deckhouse + hangars (clean waist gap from +3.5 to -4.0)
  addPoly(p, [
    [-4.0, 4.8],
    [-6.0, 6.6],
    [-16.8, 7.4],
    [-46.2, 6.8],
    [-46.2, -6.8],
    [-16.8, -7.4],
    [-6.0, -6.6],
    [-4.0, -4.8],
  ].map(normPt), true);
  return p;
})();

const I_TOP = (() => {
  const p = new Path2D();
  // Bridge top highlight
  addPoly(p, [
    [35.2, 2.5],
    [31.8, 5.4],
    [25.5, 5.4],
    [24.0, 3.8],
    [24.0, -3.8],
    [25.5, -5.4],
    [31.8, -5.4],
    [35.2, -2.5],
  ].map(normPt), true);
  // Forward & aft stacks
  addPoly(p, [
    [14.2, 2.0], [12.0, 3.2], [7.0, 3.2], [7.0, -3.2], [12.0, -3.2], [14.2, -2.0],
  ].map(normPt), true);
  addPoly(p, [
    [-4.8, 2.0], [-7.0, 3.2], [-12.0, 3.2], [-12.0, -3.2], [-7.0, -3.2], [-4.8, -2.0],
  ].map(normPt), true);
  // Forward 5-inch gun turret
  addPoly(p, [
    [59.5, 1.15], [54.2, 1.9], [54.2, -1.9], [59.5, -1.15],
  ].map(normPt), true);
  return p;
})();

const I_ACCENTS = (() => {
  const p = new Path2D();
  // Gun barrel
  const g0 = normPt([59.5, 0]);
  const g1 = normPt([66.8, 0]);
  p.moveTo(g0[0], g0[1]);
  p.lineTo(g1[0], g1[1]);
  // Mast yardarm crossbar
  const m0 = normPt([20.4, -5.6]);
  const m1 = normPt([20.4, 5.6]);
  p.moveTo(m0[0], m0[1]);
  p.lineTo(m1[0], m1[1]);
  // Helipad ring
  const hc = normPt([-61.5, 0]);
  const hr = 4.6 * INV_L * ICON_BEAM_SCALE;
  p.moveTo(hc[0] + hr, hc[1]);
  p.arc(hc[0], hc[1], hr, 0, Math.PI * 2);
  return p;
})();

// ---------------------------------------------------------------------------
// Public Draw Functions
// ---------------------------------------------------------------------------

/**
 * Draw the Arleigh Burke Flight IIA in ship space (1 unit = 1 metre;
 * origin at hull centre; +x toward bow; +y to starboard).
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} pxPerMetre - current pixels per metre for constant-width strokes
 * @param {{ detail?: number, gunBearing?: number }} [opts] - detail in [0, 1], gunBearing in radians CW from bow
 */
export function drawBurke(ctx, pxPerMetre, opts = {}) {
  const detail = opts && typeof opts.detail === 'number' ? clamp01(opts.detail) : 1;
  const gunBearing = opts && typeof opts.gunBearing === 'number' ? opts.gunBearing : 0;
  const px = 1 / Math.max(pxPerMetre || 1, 1e-4);

  const t1 = smoothstep(0.12, 0.48, detail); // mid detail (bridge, SPY, VLS pads, mast, helipad)
  const t2 = smoothstep(0.45, 0.88, detail); // high detail (VLS cell grids, RHIBs, anchors, RAST, H)

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Soft outer cyan halo
  ctx.strokeStyle = PAL.ownGlow;
  ctx.lineWidth = 4.2 * px;
  ctx.stroke(P_HULL);

  // Level 0: Main hull deck fill + flight deck inset
  ctx.fillStyle = PAL.hullFill;
  ctx.fill(P_HULL);

  ctx.fillStyle = PAL.flightDeckFill;
  ctx.fill(P_FLIGHT_DECK);

  // Level 1: Main 01 forward & aft deckhouses
  ctx.fillStyle = PAL.super01Fill;
  ctx.fill(P_SUPER_01);
  ctx.strokeStyle = PAL.own;
  ctx.globalAlpha = 0.55 + 0.3 * t1;
  ctx.lineWidth = 1.0 * px;
  ctx.stroke(P_SUPER_01);

  // Level 2: 02 Bridge house, wings, VLS pads, twin hangar roofs, CIWS base
  if (t1 > 0.01) {
    ctx.globalAlpha = t1;
    ctx.fillStyle = PAL.super02Fill;
    ctx.fill(P_SUPER_02);
    ctx.lineWidth = 0.95 * px;
    ctx.stroke(P_SUPER_02);
  }

  // Level 3: Pilothouse roof, shrouded stacks
  ctx.globalAlpha = 1;
  ctx.fillStyle = PAL.super03Fill;
  ctx.fill(P_SUPER_03);
  ctx.strokeStyle = PAL.own;
  ctx.globalAlpha = 0.7 + 0.25 * t1;
  ctx.lineWidth = 0.95 * px;
  ctx.stroke(P_SUPER_03);

  // Mk 45 5-inch gun turret + barrel (rotates about BURKE.gunX by opts.gunBearing)
  ctx.save();
  ctx.translate(BURKE.gunX, 0);
  if (gunBearing) ctx.rotate(gunBearing);
  ctx.globalAlpha = 1;
  ctx.fillStyle = PAL.super03Fill;
  ctx.fill(P_GUN_TURRET_LOCAL);
  ctx.strokeStyle = PAL.own;
  ctx.lineWidth = 0.95 * px;
  ctx.stroke(P_GUN_TURRET_LOCAL);
  ctx.strokeStyle = PAL.ink;
  ctx.lineWidth = 1.35 * px;
  ctx.stroke(P_GUN_BARREL_LOCAL);
  ctx.restore();

  // Mid-detail line-work & accents (t1)
  if (t1 > 0.01) {
    // Re-draw dark cutouts on top of Level 3 stacks (stack uptakes + hangar doors)
    ctx.globalAlpha = t1 * 0.95;
    ctx.fillStyle = PAL.uptakeFill;
    ctx.fill(P_DARK_CUTOUTS);
    ctx.strokeStyle = PAL.own;
    ctx.lineWidth = 0.75 * px;
    ctx.stroke(P_DARK_CUTOUTS);

    // Bow flare knuckle + helipad circle & line-up line
    ctx.globalAlpha = t1 * 0.72;
    ctx.lineWidth = 1.0 * px;
    ctx.stroke(P_MID_LINES);

    // Four AN/SPY-1D phased-array faces (thick crisp bright ink)
    ctx.globalAlpha = t1 * 0.95;
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = 1.85 * px;
    ctx.stroke(P_SPY_ARRAYS);

    // Tripod mainmast, yardarm, and CIWS radome
    ctx.fillStyle = PAL.ink;
    ctx.fill(P_CIWS_DOME_FILL);
    ctx.lineWidth = 1.05 * px;
    ctx.stroke(P_MAST_AND_CIWS);
  }

  // High-detail layer (t2)
  if (t2 > 0.01) {
    // Solid small fittings (bullnose, RHIBs, SPG-62 domes, SLQ-32, Mk 38)
    ctx.globalAlpha = t2 * 0.8;
    ctx.fillStyle = PAL.super02Fill;
    ctx.fill(P_FINE_SOLIDS);
    ctx.strokeStyle = PAL.own;
    ctx.lineWidth = 0.8 * px;
    ctx.stroke(P_FINE_SOLIDS);

    // Stroke-only fine markings (32/64 VLS grids, anchors, gun ring, foul line, H, RAST)
    ctx.globalAlpha = t2 * 0.56;
    ctx.strokeStyle = PAL.own;
    ctx.lineWidth = 0.72 * px;
    ctx.stroke(P_FINE_STROKES);
  }

  // Crisp outer hull perimeter stroke on top
  ctx.globalAlpha = 1;
  ctx.strokeStyle = PAL.own;
  ctx.lineWidth = 1.55 * px;
  ctx.stroke(P_HULL);

  ctx.restore();
}

/**
 * Draw the far-zoom destroyer icon in pixel space (bow toward +x, centre at 0,0).
 * Reads cleanly as a top-down Arleigh Burke at 40 to 70 px length.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} lengthPx - desired icon length in pixels
 * @param {{ glow?: boolean }} [opts]
 */
export function drawBurkeIcon(ctx, lengthPx, opts = {}) {
  const L = Math.max(lengthPx || 48, 12);
  const invL = 1 / L;

  ctx.save();
  ctx.scale(L, L);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (opts.glow !== false) {
    ctx.strokeStyle = PAL.ownGlow;
    ctx.lineWidth = 4.0 * invL;
    ctx.stroke(I_HULL);
  }

  ctx.fillStyle = PAL.iconHullFill;
  ctx.fill(I_HULL);

  ctx.fillStyle = PAL.iconDeckFill;
  ctx.fill(I_FLIGHT_DECK);

  ctx.fillStyle = PAL.iconSuperFill;
  ctx.fill(I_SUPER);

  ctx.fillStyle = PAL.iconTopFill;
  ctx.fill(I_TOP);

  ctx.strokeStyle = PAL.ink;
  ctx.lineWidth = 1.05 * invL;
  ctx.stroke(I_ACCENTS);

  ctx.strokeStyle = PAL.ink;
  ctx.lineWidth = 1.25 * invL;
  ctx.stroke(I_HULL);

  ctx.restore();
}
