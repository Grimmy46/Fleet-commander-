// Draws the missile fight: radar ring, inbound missiles, locks, interceptors,
// off-screen markers and the short "KILL" / "MISS" call-outs.
import { worldToScreen } from './camera.js';
import { C, FONT_MONO, FONT_SANS } from './theme.js';
import { NM } from './units.js';
import { mapScaleAtY } from '../sim/geo.js';
import { RADAR_RANGE, engagedCount, timeToImpact, realDist } from '../sim/combat.js';
import { hoverProgress } from '../sim/firecontrol.js';

export const PICK_RADIUS = 28;      // px: how near the cursor must be to a missile

const HOSTILE = '#ff6b57';
const HOSTILE_RGB = '255, 107, 87';
const LOCK = '#ffffff';

export function createCombatView() {
  return { pops: [], ring: 0, lockedAt: new Map() };
}

// The detected missile nearest the cursor, or null.
export function pickThreat(cam, combat, sx, sy, radius = PICK_RADIUS, keepId = 0) {
  let best = null, bestD = radius;
  for (const t of combat.threats) {
    if (!t.detected) continue;
    const p = worldToScreen(cam, t.x, t.y);
    const d = Math.hypot(p.x - sx, p.y - sy);
    if (t.id === keepId && d <= radius) return t;      // stay on the one being locked
    if (d <= bestD) { bestD = d; best = t; }
  }
  return best;
}

export function addPop(view, x, y, text, color = C.ink) {
  if (view.pops.length > 24) view.pops.shift();
  view.pops.push({ x, y, text, color, age: 0, life: 1.5 });
}

export function noteLock(view, id, realTime) { view.lockedAt.set(id, realTime); }

export function updateCombatView(view, world, dt) {
  for (let i = view.pops.length - 1; i >= 0; i--) {
    view.pops[i].age += dt;
    if (view.pops[i].age >= view.pops[i].life) view.pops.splice(i, 1);
  }
  // The radar ring fades in with the first wave and stays.
  const want = world.combat.wave > 0 && !world.ship.lost ? 1 : 0;
  view.ring += (want - view.ring) * Math.min(1, dt * 2.5);
  if (view.lockedAt.size > 16) {
    for (const id of view.lockedAt.keys()) if (!world.combat.threats.some((t) => t.id === id)) view.lockedAt.delete(id);
  }
}

function fmtTti(s) {
  const m = Math.floor(s / 60), r = Math.floor(s % 60);
  return `${m}:${r < 10 ? '0' : ''}${r}`;
}

export function drawRadar(ctx, cam, world, view, realTime) {
  if (view.ring < 0.01) return;
  const ship = world.ship;
  const s = worldToScreen(cam, ship.x, ship.y);
  const r = (RADAR_RANGE * mapScaleAtY(ship.y)) / cam.mpp;
  if (r < 40) return;
  ctx.save();
  ctx.globalAlpha = view.ring;
  ctx.strokeStyle = 'rgba(127, 216, 255, 0.2)';
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 7]);
  ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);
  // Sweep: one bright line with a short fading trail.
  const a = (realTime * (Math.PI * 2)) / 5;
  for (let i = 0; i < 6; i++) {
    const b = a - i * 0.035;
    ctx.strokeStyle = `rgba(127, 216, 255, ${0.16 * (1 - i / 6)})`;
    ctx.beginPath();
    ctx.moveTo(s.x + Math.sin(b) * 30, s.y - Math.cos(b) * 30);
    ctx.lineTo(s.x + Math.sin(b) * r, s.y - Math.cos(b) * r);
    ctx.stroke();
  }
  if (r > 150 && s.y - r > 24) {
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.fillStyle = 'rgba(150, 200, 230, 0.55)';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '1.5px';
    ctx.fillText(`RADAR ${Math.round(RADAR_RANGE / NM)} NM`, s.x, s.y - r - 5);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  }
  ctx.restore();
}

const labels = new Float32Array(64);   // label positions used this frame (x, y pairs)
let nLabels = 0;

// Tail behind something that flies: fades from `rgb` to nothing.
function tail(ctx, p, heading, len, rgb, alpha, width) {
  const bx = p.x - Math.sin(heading) * len, by = p.y + Math.cos(heading) * len;
  const g = ctx.createLinearGradient(p.x, p.y, bx, by);
  g.addColorStop(0, `rgba(${rgb}, ${alpha})`);
  g.addColorStop(1, `rgba(${rgb}, 0)`);
  ctx.strokeStyle = g;
  ctx.lineWidth = width;
  ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(bx, by); ctx.stroke();
}

function chevron(ctx, p, heading, size) {
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(heading);
  ctx.beginPath();
  ctx.moveTo(0, -size);
  ctx.lineTo(size * 0.78, size * 0.75);
  ctx.lineTo(0, size * 0.28);
  ctx.lineTo(-size * 0.78, size * 0.75);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function brackets(ctx, p, r, len) {
  ctx.beginPath();
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    ctx.moveTo(p.x + sx * r, p.y + sy * (r - len));
    ctx.lineTo(p.x + sx * r, p.y + sy * r);
    ctx.lineTo(p.x + sx * (r - len), p.y + sy * r);
  }
  ctx.stroke();
}

export function drawCombat(ctx, cam, world, fc, view, realTime, topInset = 0, bottomInset = 0) {
  const c = world.combat, ship = world.ship;
  const sp = worldToScreen(cam, ship.x, ship.y);
  const scale = mapScaleAtY(ship.y);

  // Lines from the ship to what is locked.
  if (fc.locked.length) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 6]);
    ctx.lineDashOffset = -realTime * 22;
    ctx.beginPath();
    for (const id of fc.locked) {
      const t = c.threats.find((q) => q.id === id);
      if (!t) continue;
      const p = worldToScreen(cam, t.x, t.y);
      ctx.moveTo(sp.x, sp.y); ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
    ctx.setLineDash([]); ctx.lineDashOffset = 0;
  }

  // Interceptors
  for (const m of c.interceptors) {
    const p = worldToScreen(cam, m.x, m.y);
    const len = Math.max(26, Math.min(120, (m.speed * 9 * scale) / cam.mpp));
    tail(ctx, p, m.heading, len, '127, 216, 255', 0.35, 5);
    tail(ctx, p, m.heading, len, '225, 245, 255', 1, 2);
    ctx.fillStyle = 'rgba(127, 216, 255, 0.3)';
    ctx.beginPath(); ctx.arc(p.x, p.y, 8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffffff';
    chevron(ctx, p, m.heading, 6);
  }

  // Inbound missiles
  ctx.textBaseline = 'middle';
  nLabels = 0;
  for (const t of c.threats) {
    if (!t.detected) continue;
    const p = worldToScreen(cam, t.x, t.y);
    const tti = timeToImpact(world, t);
    const close = tti < 12;
    const blink = close ? 0.65 + 0.35 * Math.sin(realTime * 14) : 1;
    const locked = fc.locked.includes(t.id);
    const hovering = fc.hoverId === t.id;
    const fast = t.type === 'fast';

    const len = Math.max(24, Math.min(120, (t.speed * 14 * scale) / cam.mpp));
    tail(ctx, p, t.heading, len, HOSTILE_RGB, 0.8 * blink, fast ? 2.8 : 2);

    ctx.fillStyle = `rgba(${HOSTILE_RGB}, ${0.2 * blink})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, 13, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = fast ? '#ffd0a8' : HOSTILE;
    ctx.globalAlpha = blink;
    chevron(ctx, p, t.heading, fast ? 10.5 : 9);
    ctx.globalAlpha = 1;

    // Dwell ring: fills while the cursor rests on the missile.
    if (hovering) {
      const k = hoverProgress(fc);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(p.x, p.y, 17, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = LOCK;
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(p.x, p.y, 17, -Math.PI / 2, -Math.PI / 2 + k * Math.PI * 2); ctx.stroke();
    }
    // Lock brackets: snap in from wide, then breathe a little.
    if (locked) {
      const since = realTime - (view.lockedAt.get(t.id) ?? -10);
      const snap = Math.max(0, 1 - since / 0.16);
      const r = 14 + snap * snap * 16 + Math.sin(realTime * 5) * 0.6;
      ctx.strokeStyle = LOCK;
      ctx.lineWidth = 2;
      brackets(ctx, p, r, 6);
    }
    // One small dot for each interceptor on its way to this missile.
    const eng = engagedCount(c, t.id);
    if (eng) {
      ctx.fillStyle = C.own;
      for (let i = 0; i < Math.min(eng, 4); i++) {
        ctx.beginPath(); ctx.arc(p.x - (Math.min(eng, 4) - 1) * 3.5 + i * 7, p.y + 22, 2.2, 0, Math.PI * 2); ctx.fill();
      }
    }

    // Track number and time to impact. Labels of missiles flying together
    // step down the screen instead of printing on top of each other.
    const strong = locked || hovering || close;
    const lx = p.x + 20;
    let ly = p.y;
    for (let k = 0; k < 6; k++) {
      let hit = false;
      for (let j = 0; j < nLabels; j++) {
        if (Math.abs(labels[j * 2] - lx) < 64 && Math.abs(labels[j * 2 + 1] - ly) < 30) { ly = labels[j * 2 + 1] + 30; hit = true; }
      }
      if (!hit) break;
    }
    if (nLabels < 32) { labels[nLabels * 2] = lx; labels[nLabels * 2 + 1] = ly; nLabels++; }
    if (ly !== p.y) {
      ctx.strokeStyle = `rgba(${HOSTILE_RGB}, 0.35)`; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(p.x + 12, p.y + 4); ctx.lineTo(lx - 3, ly - 6); ctx.stroke();
    }
    ctx.textAlign = 'left';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '1px';
    ctx.font = `600 12px ${FONT_SANS}`;
    ctx.fillStyle = strong ? '#ffe1da' : `rgba(${HOSTILE_RGB}, 0.95)`;
    ctx.fillText(`V${String(t.track).padStart(2, '0')}${fast ? ' FAST' : ''}`, lx, ly - 8);
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.fillStyle = close ? '#ffffff' : strong ? 'rgba(255, 215, 205, 0.95)' : `rgba(${HOSTILE_RGB}, 0.7)`;
    ctx.fillText(fmtTti(tti), lx, ly + 7);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  }

  drawEdgeMarkers(ctx, cam, world, sp, topInset, bottomInset);

  // Call-outs
  ctx.textAlign = 'center';
  ctx.font = `600 13px ${FONT_SANS}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '2px';
  for (const q of view.pops) {
    const k = q.age / q.life;
    const p = worldToScreen(cam, q.x, q.y);
    ctx.globalAlpha = k < 0.15 ? k / 0.15 : 1 - Math.max(0, (k - 0.55) / 0.45);
    ctx.fillStyle = q.color;
    ctx.fillText(q.text, p.x, p.y - 24 - 14 * (1 - Math.pow(1 - k, 3)));
  }
  ctx.globalAlpha = 1;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
}

// A missile that is off the screen gets an arrow on the screen edge.
function drawEdgeMarkers(ctx, cam, world, sp, topInset, bottomInset) {
  const pad = 30;
  const x0 = pad, x1 = cam.w - pad, y0 = topInset + pad, y1 = cam.h - bottomInset - pad;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  ctx.font = `500 11px ${FONT_MONO}`;
  ctx.textBaseline = 'middle';
  for (const t of world.combat.threats) {
    if (!t.detected) continue;
    const p = worldToScreen(cam, t.x, t.y);
    if (p.x >= 0 && p.x <= cam.w && p.y >= topInset && p.y <= cam.h - bottomInset) continue;
    const dx = p.x - cx, dy = p.y - cy;
    const k = Math.min(dx ? (dx > 0 ? x1 - cx : x0 - cx) / dx : Infinity, dy ? (dy > 0 ? y1 - cy : y0 - cy) / dy : Infinity);
    const ex = cx + dx * k, ey = cy + dy * k;
    const ang = Math.atan2(dx, -dy);
    ctx.fillStyle = HOSTILE;
    ctx.save();
    ctx.translate(ex, ey); ctx.rotate(ang);
    ctx.beginPath(); ctx.moveTo(0, -11); ctx.lineTo(8, 6); ctx.lineTo(-8, 6); ctx.closePath(); ctx.fill();
    ctx.restore();
    const range = realDist(t.x, t.y, world.ship.x, world.ship.y) / NM;
    const label = `V${String(t.track).padStart(2, '0')} ${range.toFixed(0)} NM`;
    const left = ex > cam.w / 2;
    ctx.textAlign = left ? 'right' : 'left';
    ctx.fillStyle = '#ffd0c8';
    ctx.fillText(label, ex + (left ? -16 : 16), Math.max(y0, Math.min(y1, ey - Math.sign(dy || 1) * -0)));
  }
}
