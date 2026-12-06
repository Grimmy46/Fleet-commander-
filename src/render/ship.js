// Draws the player's ship, its wake, its ordered course, and click feedback.
import { ARLEIGH_BURKE } from '../data/shipShapes.js';
import { mapScaleAtY, xy2ll } from '../sim/geo.js';
import { KTS } from '../sim/ship.js';
import { worldToScreen } from './camera.js';
import { C, FONT_MONO, FONT_SANS } from './theme.js';
import { fmtTravel, fmtRangeNm } from './units.js';

const ICON_LEN = 34;        // px: the ship never draws shorter than this
const TRAIL_STEP = 140;     // map metres between wake samples
const TRAIL_MAX = 520;

function shapePath(points, closed) {
  const p = new Path2D();
  p.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) p.lineTo(points[i][0], points[i][1]);
  if (closed) p.closePath();
  return p;
}
const HULL = shapePath(ARLEIGH_BURKE.hull, true);
const DETAILS = ARLEIGH_BURKE.details.map((d) => ({ kind: d.kind, closed: d.closed !== false, path: shapePath(d.points, d.closed !== false) }));
const HALF_LEN = ARLEIGH_BURKE.lengthM / 2;

const DETAIL_STYLE = {
  gun: 'rgba(255, 214, 140, 0.95)',
  vls: 'rgba(140, 235, 190, 0.9)',
  ciws: 'rgba(255, 190, 140, 0.9)',
  mast: 'rgba(235, 245, 255, 0.95)',
  helipad: 'rgba(150, 205, 235, 0.55)',
  stack: 'rgba(150, 205, 235, 0.7)',
  superstructure: 'rgba(170, 220, 245, 0.8)'
};

export function createShipView() {
  return { trail: [], pings: [] };
}

// Call once per frame: remembers where the ship has been, for the wake.
export function trackShip(view, ship) {
  const t = view.trail;
  const last = t[t.length - 1];
  if (!last || Math.hypot(ship.x - last.x, ship.y - last.y) >= TRAIL_STEP) {
    t.push({ x: ship.x, y: ship.y });
    if (t.length > TRAIL_MAX) t.shift();
  }
}

export function addPing(view, x, y, ok) {
  view.pings.push({ x, y, ok, age: 0 });
}

export function updatePings(view, dt) {
  for (const p of view.pings) p.age += dt;
  view.pings = view.pings.filter((p) => p.age < (p.ok ? 0.7 : 0.9));
}

export function drawWake(ctx, cam, view, ship) {
  const t = view.trail;
  if (t.length < 1) return;
  const pts = t.concat([{ x: ship.x, y: ship.y }]);
  const n = pts.length;

  // Track: a thin line showing where the ship has been.
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1.4;
  const BANDS = 8;
  for (let b = 0; b < BANDS; b++) {
    const i0 = Math.floor((n - 1) * (b / BANDS)), i1 = Math.floor((n - 1) * ((b + 1) / BANDS));
    if (i1 <= i0) continue;
    const a = Math.pow((b + 1) / BANDS, 2);
    ctx.strokeStyle = `rgba(${C.wake}, ${(0.05 + 0.25 * a).toFixed(3)})`;
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) {
      const s = worldToScreen(cam, pts[i].x, pts[i].y);
      if (i === i0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y);
    }
    ctx.stroke();
  }

  // Foam: a ribbon behind the stern that widens and fades. Only up close.
  if (cam.mpp > 45 || ship.speed < 1 || n < 2) return;
  const kts = ship.speed / KTS;
  const LEN = 700 + 70 * kts;                      // metres of visible foam
  const strength = Math.min(1, kts / 18) * Math.min(1, (45 - cam.mpp) / 20);
  const SUB = 4;
  let d = 0;
  let prev = null;
  for (let i = n - 1; i > 0 && d < LEN; i--) {
    const a = pts[i], b = pts[i - 1];
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (seg < 1e-6) continue;
    const nx = -(b.y - a.y) / seg, ny = (b.x - a.x) / seg;   // unit normal in map space
    for (let k = 0; k < SUB && d < LEN; k++) {
      const f0 = k / SUB, f1 = (k + 1) / SUB;
      const d0 = d, d1 = d + seg / SUB;
      const edge = (f, dist) => {
        const half = (5 + 13 * Math.min(1, dist / LEN)) / 2;
        const cx = a.x + (b.x - a.x) * f, cy = a.y + (b.y - a.y) * f;
        return [worldToScreen(cam, cx + nx * half, cy + ny * half), worldToScreen(cam, cx - nx * half, cy - ny * half)];
      };
      const e0 = prev || edge(f0, d0);
      const e1 = edge(f1, d1);
      const fadeOut = Math.pow(Math.max(0, 1 - (d0 + d1) / 2 / LEN), 1.6);
      ctx.fillStyle = `rgba(${C.wake}, ${(0.34 * fadeOut * strength).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(e0[0].x, e0[0].y); ctx.lineTo(e1[0].x, e1[0].y);
      ctx.lineTo(e1[1].x, e1[1].y); ctx.lineTo(e0[1].x, e0[1].y);
      ctx.closePath(); ctx.fill();
      prev = e1;
      d = d1;
    }
  }
}

export function drawCourse(ctx, cam, ship, realTime) {
  const wps = ship.waypoints;
  if (!wps.length) return;
  const start = worldToScreen(cam, ship.x, ship.y);

  ctx.strokeStyle = C.course;
  ctx.lineWidth = 1.4;
  ctx.setLineDash([9, 7]);
  ctx.lineDashOffset = -((realTime * 14) % 16);   // dashes drift toward the destination
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  let px = ship.x, py = ship.y, dist = 0;
  for (const wp of wps) {
    const s = worldToScreen(cam, wp.x, wp.y);
    ctx.lineTo(s.x, s.y);
    dist += Math.hypot(wp.x - px, wp.y - py) / mapScaleAtY((wp.y + py) / 2);
    px = wp.x; py = wp.y;
  }
  ctx.stroke();
  ctx.setLineDash([]);

  // Turning points
  ctx.fillStyle = C.sea;
  ctx.lineWidth = 1.2;
  for (let i = 0; i < wps.length - 1; i++) {
    const s = worldToScreen(cam, wps[i].x, wps[i].y);
    ctx.beginPath();
    ctx.rect(Math.round(s.x) - 3.5, Math.round(s.y) - 3.5, 7, 7);
    ctx.fill(); ctx.stroke();
  }

  // Destination
  const end = wps[wps.length - 1];
  const e = worldToScreen(cam, end.x, end.y);
  ctx.strokeStyle = C.ownGlow; ctx.lineWidth = 6;
  ctx.beginPath(); ctx.arc(e.x, e.y, 10, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(e.x, e.y, 10, 0, Math.PI * 2);
  ctx.moveTo(e.x - 16, e.y); ctx.lineTo(e.x - 5, e.y); ctx.moveTo(e.x + 5, e.y); ctx.lineTo(e.x + 16, e.y);
  ctx.moveTo(e.x, e.y - 16); ctx.lineTo(e.x, e.y - 5); ctx.moveTo(e.x, e.y + 5); ctx.lineTo(e.x, e.y + 16);
  ctx.stroke();

  const eta = ship.orderedSpeed > 0.1 ? dist / ship.orderedSpeed : Infinity;
  const label = `${fmtRangeNm(dist)}  ·  ${Number.isFinite(eta) ? fmtTravel(eta) : 'ENGINES STOPPED'}`;
  drawTag(ctx, cam, e.x, e.y - 9, 22, label, C.ink);
}

// A small label beside a point; flips to the left side near the screen edge.
function drawTag(ctx, cam, px, y, gap, text, colour) {
  ctx.font = `500 13px ${FONT_MONO}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const wd = ctx.measureText(text).width;
  const x = px + gap + wd + 10 > cam.w && px - gap - wd > 4 ? px - gap - wd : px + gap;
  ctx.fillStyle = 'rgba(4, 10, 18, 0.78)';
  ctx.fillRect(Math.round(x - 6), Math.round(y - 11), Math.round(wd + 12), 22);
  ctx.fillStyle = colour;
  ctx.fillText(text, x, y + 0.5);
}

export function drawShip(ctx, cam, ship, realTime) {
  const s = worldToScreen(cam, ship.x, ship.y);
  const trueLen = ARLEIGH_BURKE.lengthM / cam.mpp;                 // px at true scale
  const icon = trueLen < ICON_LEN;
  const scale = icon ? ICON_LEN / ARLEIGH_BURKE.lengthM : 1 / cam.mpp;
  // Far away the hull is drawn fatter so it still reads as a ship.
  const fat = 1 + 1.25 * Math.max(0, Math.min(1, (ICON_LEN * 3 - trueLen) / (ICON_LEN * 2)));
  const far = Math.max(0, Math.min(1, (ICON_LEN * 1.7 - trueLen) / (ICON_LEN * 0.7)));   // 1 = icon view, 0 = close up

  // Marker ring so the ship is easy to find on the wide map.
  if (far > 0) {
    const r = 26 + Math.sin(realTime * 2.2) * 1.5;
    ctx.globalAlpha = far;
    ctx.strokeStyle = C.ownGlow; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(127, 216, 255, 0.75)'; ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let q = 0; q < 4; q++) {
      const a0 = q * (Math.PI / 2) + 0.28;
      ctx.moveTo(s.x + Math.cos(a0) * r, s.y + Math.sin(a0) * r);
      ctx.arc(s.x, s.y, r, a0, a0 + Math.PI / 2 - 0.56);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // Heading line: where the ship will be in three minutes.
  if (ship.speed > 0.3) {
    const ahead = Math.min(Math.max(ship.speed * 180 * mapScaleAtY(ship.y) / cam.mpp, 18), 150);
    const bow = HALF_LEN * scale;
    const dx = Math.sin(ship.heading), dy = -Math.cos(ship.heading);
    ctx.strokeStyle = 'rgba(127, 216, 255, 0.7)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(s.x + dx * (bow + 3), s.y + dy * (bow + 3));
    ctx.lineTo(s.x + dx * (bow + 3 + ahead), s.y + dy * (bow + 3 + ahead));
    ctx.stroke();
  }

  // Bow wave lines when close and moving.
  if (!icon && ship.speed > 1) {
    const k = Math.min(1, ship.speed / (30 * KTS));
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(ship.heading - Math.PI / 2);
    ctx.scale(scale, scale);
    ctx.lineWidth = 1.4 / scale;
    for (const side of [1, -1]) {
      const g = ctx.createLinearGradient(70, 0, -150 - 260 * k, 0);
      g.addColorStop(0, `rgba(${C.wake}, ${0.5 * k + 0.1})`);
      g.addColorStop(1, `rgba(${C.wake}, 0)`);
      ctx.strokeStyle = g;
      ctx.beginPath();
      ctx.moveTo(72, side * 2.5);
      ctx.quadraticCurveTo(10, side * 16, -150 - 260 * k, side * (26 + 78 * k));
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.save();
  ctx.translate(s.x, s.y);
  ctx.rotate(ship.heading - Math.PI / 2);
  ctx.scale(scale, scale * fat);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = C.ownGlow;
  ctx.lineWidth = 7 / scale;
  ctx.stroke(HULL);
  ctx.fillStyle = icon ? '#cfeeff' : 'rgba(16, 38, 54, 0.96)';
  ctx.fill(HULL);
  ctx.strokeStyle = icon ? '#ffffff' : C.own;
  ctx.lineWidth = (icon ? 1 : 1.6) / scale;
  ctx.stroke(HULL);

  // Deck detail fades in as the ship gets big enough to show it.
  const detail = Math.max(0, Math.min(1, (trueLen - 110) / 110));
  if (detail > 0) {
    ctx.globalAlpha = detail;
    ctx.lineWidth = 1.1 / scale;
    for (const d of DETAILS) {
      ctx.strokeStyle = DETAIL_STYLE[d.kind] || DETAIL_STYLE.superstructure;
      if (d.closed && (d.kind === 'superstructure' || d.kind === 'stack')) {
        ctx.fillStyle = 'rgba(40, 80, 105, 0.35)';
        ctx.fill(d.path);
      }
      ctx.stroke(d.path);
    }
    ctx.globalAlpha = 1;
  }
  ctx.restore();

  // Name tag
  const off = icon ? 34 : Math.min(HALF_LEN * scale * 0.5 + 40, 120);
  const kts = ship.speed / KTS;
  ctx.font = `600 13px ${FONT_SANS}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  if ('letterSpacing' in ctx) ctx.letterSpacing = '1.5px';
  const name = ship.name;
  const sub = ship.aground ? 'STOPPED · LAND AHEAD' : kts >= 0.5 ? `${kts.toFixed(0)} KTS` : ship.waypoints.length ? 'GETTING UNDER WAY' : 'HOLDING';
  const wName = ctx.measureText(name).width;
  ctx.font = `500 12px ${FONT_MONO}`;
  const wSub = ctx.measureText(sub).width;
  const bx = s.x + off, by = s.y - off * 0.7;
  ctx.fillStyle = 'rgba(4, 10, 18, 0.78)';
  ctx.fillRect(Math.round(bx - 7), Math.round(by - 20), Math.round(Math.max(wName, wSub) + 14), 40);
  ctx.fillStyle = C.own;
  ctx.fillRect(Math.round(bx - 7), Math.round(by - 20), 2, 40);
  ctx.font = `600 13px ${FONT_SANS}`;
  ctx.fillStyle = C.ink;
  ctx.fillText(name, bx, by - 9);
  ctx.font = `500 12px ${FONT_MONO}`;
  ctx.fillStyle = ship.aground ? C.warn : 'rgba(170, 215, 240, 0.9)';
  ctx.fillText(sub, bx, by + 9);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
}

export function drawPings(ctx, cam, view) {
  for (const p of view.pings) {
    const s = worldToScreen(cam, p.x, p.y);
    if (p.ok) {
      const t = p.age / 0.7;
      const r = 8 + 34 * (1 - Math.pow(1 - t, 3));
      ctx.strokeStyle = `rgba(160, 230, 255, ${(1 - t) * 0.9})`;
      ctx.lineWidth = 2 * (1 - t) + 0.5;
      ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.stroke();
    } else {
      const t = p.age / 0.9;
      const a = t < 0.6 ? 1 : 1 - (t - 0.6) / 0.4;
      const shake = t < 0.25 ? Math.sin(t * 80) * 3 : 0;
      ctx.strokeStyle = `rgba(255, 122, 102, ${a})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(s.x - 8 + shake, s.y - 8); ctx.lineTo(s.x + 8 + shake, s.y + 8);
      ctx.moveTo(s.x + 8 + shake, s.y - 8); ctx.lineTo(s.x - 8 + shake, s.y + 8);
      ctx.stroke();
    }
  }
}

export { xy2ll };
