// Draws the region: sea, coastal shelf, land, coastline, grid and labels.
import { LAND, REGION, ll2xy, xy2ll, mapScaleAtY } from '../sim/geo.js';
import { worldToScreen } from './camera.js';
import { C, FONT_MONO, FONT_SANS } from './theme.js';
import { NM, fmtLat, fmtLon } from './units.js';

// All land as one path in map metres (y flipped so north is up on screen).
let landPath = null;
function buildLandPath() {
  const path = new Path2D();
  for (const p of LAND) {
    const a = p.xy;
    path.moveTo(a[0], -a[1]);
    for (let i = 1; i < p.n; i++) path.lineTo(a[i * 2], -a[i * 2 + 1]);
    path.closePath();
  }
  return path;
}

// Coastal shelf: lighter water hugging the coast. Built once as a small
// blurred picture of the land (one pixel = SHELF_M metres) and stretched
// over the map, which costs almost nothing per frame at any zoom.
const SHELF_M = 1500;
let shelf = null;
function buildShelf(path) {
  const b = REGION.map;
  const w = Math.ceil((b.maxX - b.minX) / SHELF_M), h = Math.ceil((b.maxY - b.minY) / SHELF_M);
  const make = (cw, ch) => { const c = document.createElement('canvas'); c.width = cw; c.height = ch; return c; };
  const base = make(w, h);
  const g = base.getContext('2d');
  g.setTransform(1 / SHELF_M, 0, 0, 1 / SHELF_M, -b.minX / SHELF_M, b.maxY / SHELF_M);
  g.fillStyle = '#fff';
  g.fill(path);
  // Blur by shrinking in halves and growing back, which works in every browser.
  const blur = (src, halvings) => {
    const chain = [src];
    for (let i = 0; i < halvings; i++) {
      const prev = chain[chain.length - 1];
      const c = make(Math.max(1, Math.ceil(prev.width / 2)), Math.max(1, Math.ceil(prev.height / 2)));
      const cg = c.getContext('2d');
      cg.imageSmoothingEnabled = true; cg.imageSmoothingQuality = 'high';
      cg.drawImage(prev, 0, 0, c.width, c.height);
      chain.push(c);
    }
    let cur = chain[chain.length - 1];
    for (let i = chain.length - 2; i >= 0; i--) {
      const c = make(chain[i].width, chain[i].height);
      const cg = c.getContext('2d');
      cg.imageSmoothingEnabled = true; cg.imageSmoothingQuality = 'high';
      cg.drawImage(cur, 0, 0, c.width, c.height);
      cur = c;
    }
    return cur;
  };
  const out = make(w, h);
  const og = out.getContext('2d');
  og.globalAlpha = 0.5; og.drawImage(blur(base, 4), 0, 0);
  og.globalAlpha = 0.55; og.drawImage(blur(base, 2), 0, 0);
  og.globalAlpha = 1;
  og.globalCompositeOperation = 'source-in';
  og.fillStyle = C.shelf;
  og.fillRect(0, 0, w, h);
  return out;
}

function drawShelf(ctx, cam) {
  if (!shelf) shelf = buildShelf(landPath);
  const b = REGION.map;
  // Only the part of the picture that is on screen.
  const sx = (cam.x - (cam.w / 2) * cam.mpp - b.minX) / SHELF_M;
  const sy = (b.maxY - (cam.y + (cam.h / 2) * cam.mpp)) / SHELF_M;
  const sw = (cam.w * cam.mpp) / SHELF_M, sh = (cam.h * cam.mpp) / SHELF_M;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(shelf, sx, sy, sw, sh, 0, 0, cam.w, cam.h);
}

// Fictional names over real water. Shown at the zoom range where they help.
const WATER_LABELS = [
  { text: 'ZAFIR STRAIT', lat: 26.57, lon: 56.52, size: 15, min: 45, max: 420 },
  { text: 'INNER GULF', lat: 26.75, lon: 52.4, size: 22, min: 170, max: 1e9 },
  { text: 'OUTER GULF', lat: 24.55, lon: 59.4, size: 22, min: 170, max: 1e9 },
  { text: 'WESTERN APPROACH', lat: 26.02, lon: 55.35, size: 13, min: 45, max: 300 },
  { text: 'EASTERN APPROACH', lat: 25.6, lon: 57.25, size: 13, min: 45, max: 300 }
].map((l) => ({ ...l, ...ll2xy(l.lat, l.lon) }));

const GRID_STEPS = [5, 2, 1, 0.5, 0.25, 1 / 6, 1 / 12, 1 / 30, 1 / 60, 1 / 120, 1 / 600];   // degrees

function fade(v, lo, hi, band) {
  // 1 inside [lo, hi], easing to 0 over `band` (as a ratio) outside it.
  if (v < lo) return Math.max(0, 1 - (lo / v - 1) / band);
  if (v > hi) return Math.max(0, 1 - (v / hi - 1) / band);
  return 1;
}

// The sea, shelf and land are the slow part to draw, so they are painted
// into a spare canvas a little bigger than the screen and reused. It is
// repainted only when the view moves past its edge, zooms by more than
// about a fifth, or comes to rest slightly out of focus.
const MARGIN = 0.2;
const cache = { canvas: null, x: 0, y: 0, mpp: 0, w: 0, h: 0, vw: 0, vh: 0, dpr: 0, paints: 0 };
const lastCam = { x: NaN, y: NaN, mpp: NaN };

function paintLand(view, dpr) {
  if (!cache.canvas) cache.canvas = document.createElement('canvas');
  const w = Math.ceil(view.w * (1 + 2 * MARGIN)), h = Math.ceil(view.h * (1 + 2 * MARGIN));
  const cv = cache.canvas;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d', { alpha: false });
  const v = { x: view.x, y: view.y, mpp: view.mpp, w, h };

  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = C.sea;
  g.fillRect(0, 0, w, h);
  drawShelf(g, v);

  // Land is drawn in map metres.
  const s = dpr / v.mpp;
  g.setTransform(s, 0, 0, s, dpr * (w / 2) - v.x * s, dpr * (h / 2) + v.y * s);
  g.lineJoin = 'round';
  g.fillStyle = C.land;
  g.fill(landPath);
  // Coastline: a wide dim stroke under a thin bright one reads as glow.
  g.strokeStyle = C.coastGlow;
  g.lineWidth = 6 * v.mpp;
  g.stroke(landPath);
  g.strokeStyle = C.coast;
  g.lineWidth = 1.15 * v.mpp;
  g.stroke(landPath);

  Object.assign(cache, { x: v.x, y: v.y, mpp: v.mpp, w, h, vw: view.w, vh: view.h, dpr });
  cache.paints++;
}

export function drawMap(ctx, cam, dpr) {
  if (!landPath) landPath = buildLandPath();
  const moving = cam.x !== lastCam.x || cam.y !== lastCam.y || cam.mpp !== lastCam.mpp;
  lastCam.x = cam.x; lastCam.y = cam.y; lastCam.mpp = cam.mpp;

  const c = cache;
  const r = c.mpp ? cam.mpp / c.mpp : 0;
  const fits = c.canvas && c.dpr === dpr && c.vw === cam.w && c.vh === cam.h && r > 0.8 && r < 1.25 &&
    Math.abs(cam.x - c.x) + (cam.w / 2) * cam.mpp <= (c.w / 2) * c.mpp &&
    Math.abs(cam.y - c.y) + (cam.h / 2) * cam.mpp <= (c.h / 2) * c.mpp;
  const sharp = fits && Math.abs(r - 1) < 1e-9;
  if (!fits || (!sharp && !moving)) paintLand(cam, dpr);

  // Copy the spare canvas to the screen, shifted and scaled to the view.
  const k = c.mpp / cam.mpp;
  let left = ((c.x - (c.w / 2) * c.mpp - (cam.x - (cam.w / 2) * cam.mpp)) / cam.mpp) * dpr;
  let top = ((cam.y + (cam.h / 2) * cam.mpp - (c.y + (c.h / 2) * c.mpp)) / cam.mpp) * dpr;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (Math.abs(k - 1) < 1e-9) {
    ctx.drawImage(c.canvas, Math.round(left), Math.round(top));
  } else {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(c.canvas, left, top, c.canvas.width * k, c.canvas.height * k);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawGrid(ctx, cam);
  drawWaterLabels(ctx, cam);
}

export function mapPaintCount() { return cache.paints; }

function drawGrid(ctx, cam) {
  const { w, h, mpp } = cam;
  const metresPerDeg = 111320 * Math.cos((25.5 * Math.PI) / 180);
  let step = GRID_STEPS[0];
  for (const g of GRID_STEPS) { if ((g * metresPerDeg) / mpp >= 120) step = g; else break; }

  const tl = xy2ll(cam.x - (w / 2) * mpp, cam.y + (h / 2) * mpp);
  const br = xy2ll(cam.x + (w / 2) * mpp, cam.y - (h / 2) * mpp);
  const dec = step >= 1 / 60 - 1e-9 ? 0 : 1;

  ctx.strokeStyle = C.grid;
  ctx.lineWidth = 1;
  ctx.fillStyle = C.gridLabel;
  ctx.font = `12px ${FONT_MONO}`;
  ctx.textBaseline = 'top';
  ctx.beginPath();
  const lon0 = Math.ceil(tl.lon / step - 1e-9) * step;
  for (let lon = lon0; lon <= br.lon; lon += step) {
    const x = Math.round(worldToScreen(cam, ll2xy(25.5, lon).x, 0).x) + 0.5;
    ctx.moveTo(x, 0); ctx.lineTo(x, h);
  }
  const lat0 = Math.ceil(br.lat / step - 1e-9) * step;
  for (let lat = lat0; lat <= tl.lat; lat += step) {
    const y = Math.round(worldToScreen(cam, 0, ll2xy(lat, 56).y).y) + 0.5;
    ctx.moveTo(0, y); ctx.lineTo(w, y);
  }
  ctx.stroke();

  ctx.textAlign = 'left';
  for (let lon = lon0; lon <= br.lon; lon += step) {
    const x = worldToScreen(cam, ll2xy(25.5, lon).x, 0).x;
    if (x > 330 && x < w - 70) ctx.fillText(fmtLon(lon + 1e-9, dec), x + 5, 8);
  }
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  for (let lat = lat0; lat <= tl.lat; lat += step) {
    const y = worldToScreen(cam, 0, ll2xy(lat, 56).y).y;
    if (y > 40 && y < h - 90) ctx.fillText(fmtLat(lat + 1e-9, dec), w - 10, y - 4);
  }
}

function drawWaterLabels(ctx, cam) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const l of WATER_LABELS) {
    const a = fade(cam.mpp, l.min, l.max, 0.5);
    if (a <= 0) continue;
    const p = worldToScreen(cam, l.x, l.y);
    if (p.x < -200 || p.x > cam.w + 200 || p.y < -40 || p.y > cam.h + 40) continue;
    ctx.globalAlpha = a;
    ctx.fillStyle = C.waterLabel;
    ctx.font = `500 ${l.size}px ${FONT_SANS}`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = Math.round(l.size * 0.42) + 'px';
    ctx.fillText(l.text, p.x, p.y);
  }
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  ctx.globalAlpha = 1;
}

// Scale bar in nautical miles, bottom left, and a soft vignette.
const SCALE_NM = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200];

export function drawMapOverlay(ctx, cam, bottomInset) {
  const { w, h } = cam;
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.hypot(w, h) * 0.62);
  g.addColorStop(0, 'rgba(0, 0, 0, 0)');
  g.addColorStop(1, 'rgba(0, 3, 8, 0.5)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // Real metres per pixel at the centre of the view.
  const real = cam.mpp / mapScaleAtY(cam.y);
  let nm = SCALE_NM[0];
  for (const v of SCALE_NM) { if ((v * NM) / real <= 190) nm = v; }
  const len = (nm * NM) / real;
  const x = 24, y = h - bottomInset - 22;
  ctx.strokeStyle = 'rgba(190, 225, 250, 0.8)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x + 0.5, y - 6); ctx.lineTo(x + 0.5, y + 0.5); ctx.lineTo(x + len, y + 0.5); ctx.lineTo(x + len, y - 6);
  ctx.moveTo(x + len / 2, y + 0.5); ctx.lineTo(x + len / 2, y - 3);
  ctx.stroke();
  ctx.fillStyle = 'rgba(190, 225, 250, 0.85)';
  ctx.font = `12px ${FONT_MONO}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`${nm} NM`, x + len + 8, y + 5);
}

export { REGION };
