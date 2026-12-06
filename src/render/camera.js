// The map camera. Position is the map point at the centre of the screen;
// zoom is metres per pixel. Movement is smoothed on real time, so it keeps
// working while the simulation is paused.
import { REGION } from '../sim/geo.js';

// The view stops a little inside the edge of the map data.
const EDGE = 4000;
const BOUNDS = {
  minX: REGION.map.minX + EDGE, maxX: REGION.map.maxX - EDGE,
  minY: REGION.map.minY + EDGE, maxY: REGION.map.maxY - EDGE
};

export const MIN_MPP = 0.5;

export function createCamera() {
  const b = BOUNDS;
  return {
    x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, mpp: 600,     // now
    tx: (b.minX + b.maxX) / 2, ty: (b.minY + b.maxY) / 2, tmpp: 600,  // where it is heading
    w: 1280, h: 720,
    maxMpp: 600,
    follow: false,
    anchor: null,   // {sx, sy, wx, wy}: map point pinned under the cursor while zooming
    fly: null       // scripted move, used by the intro
  };
}

export function resizeCamera(cam, w, h) {
  cam.w = w; cam.h = h;
  const b = BOUNDS;
  // Never zoom out past the edge of the map data.
  cam.maxMpp = Math.min((b.maxX - b.minX) / w, (b.maxY - b.minY) / h);
  cam.tmpp = clampMpp(cam, cam.tmpp);
  cam.mpp = clampMpp(cam, cam.mpp);
  clampCentre(cam);
}

export function clampMpp(cam, mpp) { return Math.max(MIN_MPP, Math.min(cam.maxMpp, mpp)); }

function clampAxis(v, lo, hi) { return lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, v)); }

function clampCentre(cam) {
  const b = BOUNDS;
  const hw = (cam.w / 2) * cam.mpp, hh = (cam.h / 2) * cam.mpp;
  cam.x = clampAxis(cam.x, b.minX + hw, b.maxX - hw);
  cam.y = clampAxis(cam.y, b.minY + hh, b.maxY - hh);
  const thw = (cam.w / 2) * cam.tmpp, thh = (cam.h / 2) * cam.tmpp;
  cam.tx = clampAxis(cam.tx, b.minX + thw, b.maxX - thw);
  cam.ty = clampAxis(cam.ty, b.minY + thh, b.maxY - thh);
}

export function screenToWorld(cam, sx, sy) {
  return { x: cam.x + (sx - cam.w / 2) * cam.mpp, y: cam.y - (sy - cam.h / 2) * cam.mpp };
}

export function worldToScreen(cam, x, y) {
  return { x: (x - cam.x) / cam.mpp + cam.w / 2, y: (cam.y - y) / cam.mpp + cam.h / 2 };
}

// Zoom by a factor, keeping the map point under (sx, sy) where it is.
export function zoomAt(cam, factor, sx, sy) {
  cam.fly = null;
  const w = screenToWorld(cam, sx, sy);
  cam.tmpp = clampMpp(cam, cam.tmpp * factor);
  cam.anchor = cam.follow ? null : { sx, sy, wx: w.x, wy: w.y };
}

export function panBy(cam, dxPx, dyPx) {
  cam.fly = null; cam.anchor = null; cam.follow = false;
  cam.x -= dxPx * cam.mpp; cam.y += dyPx * cam.mpp;
  cam.tx = cam.x; cam.ty = cam.y;
  clampCentre(cam);
}

// Jump straight to a view (used by tests and the Home key target).
export function setView(cam, x, y, mpp) {
  cam.fly = null; cam.anchor = null;
  cam.mpp = cam.tmpp = clampMpp(cam, mpp);
  cam.x = cam.tx = x; cam.y = cam.ty = y;
  clampCentre(cam);
}

export function flyTo(cam, x, y, mpp, seconds = 1.6) {
  cam.anchor = null;
  cam.fly = { x0: cam.x, y0: cam.y, m0: cam.mpp, x1: x, y1: y, m1: clampMpp(cam, mpp), t: 0, dur: seconds };
}

export function regionView(cam) {
  const b = BOUNDS;
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, mpp: cam.maxMpp };
}

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// dt is real seconds. followPos is the ship position, used when follow is on.
export function updateCamera(cam, dt, followPos) {
  if (cam.fly) {
    const f = cam.fly;
    f.t = Math.min(1, f.t + dt / f.dur);
    const e = easeInOut(f.t);
    cam.mpp = Math.exp(Math.log(f.m0) + (Math.log(f.m1) - Math.log(f.m0)) * e);
    // Shrink the offset to the target in step with the zoom, so the target
    // glides to the centre of the screen instead of swinging in at the end.
    const k = Math.abs(f.m0 - f.m1) < 1e-6 ? 1 - e : (cam.mpp - f.m1) / (f.m0 - f.m1);
    cam.x = f.x1 + (f.x0 - f.x1) * k;
    cam.y = f.y1 + (f.y0 - f.y1) * k;
    cam.tx = f.x1; cam.ty = f.y1; cam.tmpp = f.m1;
    if (f.t >= 1) { cam.fly = null; cam.x = f.x1; cam.y = f.y1; cam.mpp = f.m1; }
    clampCentre(cam);
    return;
  }

  const k = 1 - Math.exp(-dt * 14);
  const lm = Math.log(cam.mpp) + (Math.log(cam.tmpp) - Math.log(cam.mpp)) * k;
  cam.mpp = Math.abs(Math.log(cam.tmpp) - lm) < 0.0005 ? cam.tmpp : Math.exp(lm);

  if (cam.follow && followPos) {
    cam.anchor = null;
    cam.tx = followPos.x; cam.ty = followPos.y;
    const kf = 1 - Math.exp(-dt * 8);
    cam.x += (cam.tx - cam.x) * kf; cam.y += (cam.ty - cam.y) * kf;
    if (Math.hypot(cam.tx - cam.x, cam.ty - cam.y) < cam.mpp * 0.5) { cam.x = cam.tx; cam.y = cam.ty; }
  } else if (cam.anchor) {
    const a = cam.anchor;
    cam.x = a.wx - (a.sx - cam.w / 2) * cam.mpp;
    cam.y = a.wy + (a.sy - cam.h / 2) * cam.mpp;
    cam.tx = a.wx - (a.sx - cam.w / 2) * cam.tmpp;
    cam.ty = a.wy + (a.sy - cam.h / 2) * cam.tmpp;
    if (cam.mpp === cam.tmpp) cam.anchor = null;
  } else {
    cam.x += (cam.tx - cam.x) * k; cam.y += (cam.ty - cam.y) * k;
  }
  clampCentre(cam);
}
