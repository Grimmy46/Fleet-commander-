// Draws the fight: radar and gun rings, inbound missiles and boats, locks,
// interceptors, shells, the fleet rendezvous, off-screen markers and the
// short "KILL" / "MISS" call-outs.
import { worldToScreen } from './camera.js';
import { C, FONT_MONO, FONT_SANS } from './theme.js';
import { NM } from './units.js';
import { mapScaleAtY } from '../sim/geo.js';
import { RADAR_RANGE, GUN, engagedCount, shellsOn, timeToImpact, realDist, gunBears, gunHitChance } from '../sim/combat.js';
import { hoverProgress } from '../sim/firecontrol.js';
import { BOAT, drawBoat, drawBoatIcon, drawCarrierIcon } from './boatArt.js';
import { drawBurkeIcon } from './shipArt.js';

export const PICK_RADIUS = 28;      // px: how near the cursor must be to a missile

const HOSTILE = '#ff6b57';
const HOSTILE_RGB = '255, 107, 87';
const LOCK = '#ffffff';
const GUN_RGB = '255, 206, 138';
const BOAT_ICON = 20;               // px: boats never draw smaller than this

// "V07" for a missile (vampire), "S07" for a surface contact (skunk).
export function trackName(t) {
  return (t.kind === 'surface' ? 'S' : 'V') + String(t.track).padStart(2, '0');
}

export function createCombatView() {
  return { pops: [], ring: 0, gunRing: 0, lockedAt: new Map(), wrongId: 0, wrongAt: -9 };
}

// The detected missile or boat nearest the cursor, or null.
// `after` lists ids to pass over while anything else is in reach: with the
// locked ones there, a cursor resting on a tight group locks them in turn.
export function pickThreat(cam, combat, sx, sy, radius = PICK_RADIUS, keepId = 0, after = null) {
  let best = null, bestD = radius, spare = null, spareD = radius;
  for (const t of combat.threats) {
    if (!t.detected) continue;
    const p = worldToScreen(cam, t.x, t.y);
    const d = Math.hypot(p.x - sx, p.y - sy);
    if (t.id === keepId && d <= radius) return t;      // stay on the one being locked
    if (after && after.includes(t.id)) { if (d <= spareD) { spareD = d; spare = t; } }
    else if (d <= bestD) { bestD = d; best = t; }
  }
  return best || spare;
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
  // The gun ring shows while the gun is the weapon in hand.
  const gun = view.weapon === 'gun' && !world.ship.lost && !world.combat.over ? 1 : 0;
  view.gunRing += (gun - view.gunRing) * Math.min(1, dt * 5);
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
  // Sweep: one bright line with a short fading trail. Zoomed right in on
  // the ship it would only be stray lines across the deck, so it fades.
  const a = (realTime * (Math.PI * 2)) / 5;
  const near = closeFade(cam, r);
  for (let i = 0; i < 6 && near > 0.01; i++) {
    const b = a - i * 0.035;
    ctx.strokeStyle = `rgba(127, 216, 255, ${0.16 * (1 - i / 6) * near})`;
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

// 1 while a ring of radius r (px) is on the screen, falling to 0 once the
// view is so close that the ring is far outside it.
function closeFade(cam, r) {
  const d = Math.max(cam.w, cam.h);
  return Math.max(0, Math.min(1, 2.5 - r / d));
}

// How far the gun reaches, with a gap astern where it cannot bear.
export function drawGunRing(ctx, cam, world, view) {
  if (view.gunRing < 0.01) return;
  const ship = world.ship;
  const s = worldToScreen(cam, ship.x, ship.y);
  const r = (GUN.range * mapScaleAtY(ship.y)) / cam.mpp;
  if (r < 30) return;
  const stern = ship.heading + Math.PI - Math.PI / 2;      // canvas angle of dead astern
  ctx.save();
  ctx.globalAlpha = view.gunRing * (0.35 + 0.65 * closeFade(cam, r));
  ctx.strokeStyle = `rgba(${GUN_RGB}, 0.5)`;
  ctx.lineWidth = 1.25;
  ctx.setLineDash([10, 6]);
  ctx.beginPath(); ctx.arc(s.x, s.y, r, stern + GUN.blindArc, stern - GUN.blindArc + Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);
  // The blind wedge.
  const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r);
  g.addColorStop(0, 'rgba(255, 107, 87, 0.02)');
  g.addColorStop(1, 'rgba(255, 107, 87, 0.11)');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.arc(s.x, s.y, r, stern - GUN.blindArc, stern + GUN.blindArc); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(255, 107, 87, 0.3)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const a of [stern - GUN.blindArc, stern + GUN.blindArc]) { ctx.moveTo(s.x + Math.cos(a) * 26, s.y + Math.sin(a) * 26); ctx.lineTo(s.x + Math.cos(a) * r, s.y + Math.sin(a) * r); }
  ctx.stroke();
  if (r > 110) {
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '1.5px';
    ctx.fillStyle = 'rgba(255, 150, 135, 0.7)';
    ctx.fillText('GUN MASKED', s.x + Math.cos(stern) * r * 0.72, s.y + Math.sin(stern) * r * 0.72);
    // Range label just beside the wedge: boats seldom come in from there,
    // so it stays clear of their labels and of the course line ahead.
    const bow = stern + GUN.blindArc + 0.34;
    ctx.fillStyle = `rgba(${GUN_RGB}, 0.8)`;
    ctx.fillText(`GUN ${Math.round(GUN.range / NM)} NM`, s.x + Math.cos(bow) * (r + 14), s.y + Math.sin(bow) * (r + 14));
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  }
  ctx.restore();
}

// The fleet rendezvous: a carrier and two escorts inside the zone to reach.
export function drawFleet(ctx, cam, world, realTime, topInset = 0, bottomInset = 0) {
  const f = world.combat.fleet;
  if (!f) return;
  const p = worldToScreen(cam, f.x, f.y);
  const k = mapScaleAtY(f.y) / cam.mpp;
  const r = f.radius * k;
  const range = realDist(world.ship.x, world.ship.y, f.x, f.y) / NM;
  const onScreen = p.x > -r && p.x < cam.w + r && p.y > topInset - r && p.y < cam.h - bottomInset + r;
  ctx.save();
  if (onScreen) {
    const pulse = 0.5 + 0.5 * Math.sin(realTime * 2.2);
    ctx.fillStyle = 'rgba(127, 216, 255, 0.05)';
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = `rgba(127, 216, 255, ${0.5 + 0.3 * pulse})`;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([8, 6]); ctx.lineDashOffset = -realTime * 10;
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]); ctx.lineDashOffset = 0;
    // Ships of the group, steaming west-south-west in loose formation.
    const hdg = 250 * (Math.PI / 180);
    const place = (dxNm, dyNm, draw) => {
      ctx.save();
      ctx.translate(p.x + dxNm * NM * k, p.y - dyNm * NM * k);
      ctx.rotate(hdg - Math.PI / 2);
      draw();
      ctx.restore();
    };
    const big = Math.max(34, Math.min(70, 333 * k)), small = Math.max(20, Math.min(40, 155 * k));
    if (r > 30) {
      place(0, 0, () => drawCarrierIcon(ctx, big, { glow: true }));
      if (r > 55) {
        place(1.1, 1.2, () => drawBurkeIcon(ctx, small, { glow: false }));
        place(-0.4, -1.5, () => drawBurkeIcon(ctx, small, { glow: false }));
      }
    } else {
      ctx.fillStyle = C.own;
      ctx.beginPath(); ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.font = `600 12px ${FONT_SANS}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '2px';
    ctx.fillStyle = '#cfefff';
    ctx.fillText('FLEET', p.x, p.y - Math.max(r, 14) - 6);
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.textBaseline = 'top';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '1px';
    ctx.fillStyle = 'rgba(160, 215, 245, 0.85)';
    ctx.fillText(`${range.toFixed(range < 10 ? 1 : 0)} NM`, p.x, p.y + Math.max(r, 14) + 6);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  } else {
    // Off the screen: a friendly arrow on the edge that points the way.
    const pad = 34;
    const x0 = pad, x1 = cam.w - pad, y0 = topInset + pad, y1 = cam.h - bottomInset - pad;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const dx = p.x - cx, dy = p.y - cy;
    const q = Math.min(dx ? (dx > 0 ? x1 - cx : x0 - cx) / dx : Infinity, dy ? (dy > 0 ? y1 - cy : y0 - cy) / dy : Infinity);
    const ex = cx + dx * q, ey = cy + dy * q;
    ctx.fillStyle = C.own;
    ctx.save();
    ctx.translate(ex, ey); ctx.rotate(Math.atan2(dx, -dy));
    ctx.beginPath(); ctx.moveTo(0, -12); ctx.lineTo(9, 7); ctx.lineTo(0, 3); ctx.lineTo(-9, 7); ctx.closePath(); ctx.fill();
    ctx.restore();
    const left = ex > cam.w / 2;
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = left ? 'right' : 'left';
    ctx.fillStyle = '#cfefff';
    ctx.fillText(`FLEET ${range.toFixed(0)} NM`, ex + (left ? -17 : 17), ey);
  }
  ctx.restore();
}

const edge = new Float32Array(32);     // edge-arrow label positions used this frame
const labelAt = new Map();              // contact id -> where its label goes this frame
const spots = [];                       // scratch: contacts on screen, top to bottom

// Decide where every contact's label goes before anything is drawn.
// Contacts that travel together get their labels in one column to the right
// of the whole group, top to bottom in the order the contacts sit, so no
// label lies across a neighbour's icon or another label.
function placeLabels(cam, threats) {
  labelAt.clear();
  spots.length = 0;
  for (const t of threats) {
    if (!t.detected) continue;
    const p = worldToScreen(cam, t.x, t.y);
    spots.push({ id: t.id, x: p.x, y: p.y, wide: t.kind === 'surface', lx: 0, ly: 0 });
  }
  spots.sort((a, b) => a.y - b.y || a.x - b.x);
  for (let i = 0; i < spots.length; i++) {
    const s = spots[i];
    // Clear of every icon near this one.
    let right = s.x;
    for (const o of spots) if (Math.abs(o.x - s.x) < 60 && Math.abs(o.y - s.y) < 60) right = Math.max(right, o.x);
    s.lx = right + 20;
    s.ly = s.y;
    for (let k = 0; k < 8; k++) {
      let hit = false;
      for (let j = 0; j < i; j++) {
        const o = spots[j];
        const w = s.wide || o.wide ? 132 : 64;
        if (Math.abs(o.lx - s.lx) < w && Math.abs(o.ly - s.ly) < 30) { s.ly = o.ly + 30; hit = true; }
      }
      if (!hit) break;
    }
    labelAt.set(s.id, { x: s.lx, y: s.ly });
  }
}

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

  // Gun rounds in the air
  for (const sh of c.shells) {
    const p = worldToScreen(cam, sh.x, sh.y);
    tail(ctx, p, sh.heading, 22, GUN_RGB, 0.9, 1.6);
    ctx.fillStyle = '#fff4dc';
    ctx.beginPath(); ctx.arc(p.x, p.y, 1.9, 0, Math.PI * 2); ctx.fill();
  }

  // Inbound missiles and boats
  ctx.textBaseline = 'middle';
  placeLabels(cam, c.threats);
  for (const t of c.threats) {
    if (!t.detected) continue;
    const p = worldToScreen(cam, t.x, t.y);
    const surface = t.kind === 'surface';
    const range = realDist(t.x, t.y, ship.x, ship.y);
    const tti = timeToImpact(world, t);
    const close = surface ? range < 2800 : tti < 12;
    const blink = close ? 0.65 + 0.35 * Math.sin(realTime * 14) : 1;
    const locked = fc.locked.includes(t.id);
    const hovering = fc.hoverId === t.id;
    const fast = t.type === 'fast';

    if (surface) {
      // A white wake, then the boat: its plan when zoomed in, an icon otherwise.
      const truePx = BOAT.length / cam.mpp;
      tail(ctx, p, t.heading, Math.max(20, Math.min(90, truePx * 3)), '235, 245, 255', 0.5 * blink, Math.max(2, Math.min(7, truePx * 0.2)));
      ctx.fillStyle = `rgba(${HOSTILE_RGB}, ${0.16 * blink})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, 14, 0, Math.PI * 2); ctx.fill();
      ctx.save();
      ctx.globalAlpha = blink;
      ctx.translate(p.x, p.y);
      ctx.rotate(t.heading - Math.PI / 2);
      if (truePx > BOAT_ICON * 1.3) { ctx.scale(1 / cam.mpp, 1 / cam.mpp); drawBoat(ctx, 1 / cam.mpp, { detail: Math.min(1, truePx / 160) }); }
      else drawBoatIcon(ctx, BOAT_ICON, { glow: true, locked });
      ctx.restore();
    } else {
      const len = Math.max(24, Math.min(120, (t.speed * 14 * scale) / cam.mpp));
      tail(ctx, p, t.heading, len, HOSTILE_RGB, 0.8 * blink, fast ? 2.8 : 2);

      ctx.fillStyle = `rgba(${HOSTILE_RGB}, ${0.2 * blink})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, 13, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = fast ? '#ffd0a8' : HOSTILE;
      ctx.globalAlpha = blink;
      chevron(ctx, p, t.heading, fast ? 10.5 : 9);
      ctx.globalAlpha = 1;
    }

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
    // One small dot for each interceptor or gun round on its way to it.
    const eng = surface ? shellsOn(c, t.id) : engagedCount(c, t.id);
    if (eng) {
      ctx.fillStyle = surface ? `rgb(${GUN_RGB})` : C.own;
      for (let i = 0; i < Math.min(eng, 4); i++) {
        ctx.beginPath(); ctx.arc(p.x - (Math.min(eng, 4) - 1) * 3.5 + i * 7, p.y + 22, 2.2, 0, Math.PI * 2); ctx.fill();
      }
    }

    // Track number and time to impact. Labels of missiles flying together
    // step down the screen instead of printing on top of each other.
    const strong = locked || hovering || close;
    const at = labelAt.get(t.id);
    const lx = at.x, ly = at.y;
    if (ly !== p.y || lx > p.x + 21) {
      // A leader ties a label that had to move back to its contact.
      ctx.strokeStyle = `rgba(${HOSTILE_RGB}, 0.4)`; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(p.x + 11, p.y + (ly > p.y ? 3 : ly < p.y ? -3 : 0)); ctx.lineTo(lx - 4, ly); ctx.stroke();
    }
    ctx.textAlign = 'left';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '1px';
    ctx.font = `600 12px ${FONT_SANS}`;
    ctx.fillStyle = strong ? '#ffe1da' : `rgba(${HOSTILE_RGB}, 0.95)`;
    ctx.fillText(`${trackName(t)}${fast ? ' FAST' : ''}`, lx, ly - 8);
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.fillStyle = close ? '#ffffff' : strong ? 'rgba(255, 215, 205, 0.95)' : `rgba(${HOSTILE_RGB}, 0.7)`;
    if (surface) {
      // Range, and with the gun in hand what a round is worth from here.
      let line = `${(range / NM).toFixed(1)} NM`;
      if (view.weapon === 'gun') {
        const bears = gunBears(world, t);
        if (bears === 'ok') {
          // Dim while a round is a long shot, bright once it is worth firing.
          const pc = Math.round(gunHitChance(range) * 100);
          line += ` · ${pc}% HIT`;
          if (pc >= 18) ctx.fillStyle = '#ffffff';
          else if (!close) ctx.fillStyle = `rgba(${HOSTILE_RGB}, 0.6)`;
        }
        else { line += bears === 'masked' ? ' · MASKED' : ' · FAR'; ctx.fillStyle = 'rgba(255, 170, 150, 0.75)'; }
      }
      ctx.fillText(line, lx, ly + 7);
    } else ctx.fillText(fmtTti(tti), lx, ly + 7);
    // The cursor is on something the weapon in hand cannot engage.
    if (view.wrongId === t.id && realTime - view.wrongAt < 0.25) {
      ctx.font = `600 11px ${FONT_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(surface ? 'GUN TARGET · PRESS TAB' : 'SM-2 TARGET · PRESS TAB', p.x, p.y - 26);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)'; ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.arc(p.x, p.y, 17, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
    }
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
  let nEdge = 0;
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
    const label = `${trackName(t)} ${range.toFixed(0)} NM`;
    const left = ex > cam.w / 2;
    ctx.textAlign = left ? 'right' : 'left';
    ctx.fillStyle = '#ffd0c8';
    // Arrows that sit together stack their labels instead of printing over each other.
    let ly = Math.max(y0, Math.min(y1, ey));
    for (let j = 0; j < nEdge; j++) if (Math.abs(edge[j * 2] - ex) < 90 && Math.abs(edge[j * 2 + 1] - ly) < 13) ly = edge[j * 2 + 1] + (ey < cy ? 13 : -13);
    if (nEdge < 16) { edge[nEdge * 2] = ex; edge[nEdge * 2 + 1] = ly; nEdge++; }
    ctx.fillText(label, ex + (left ? -16 : 16), ly);
  }
}
