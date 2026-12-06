// Missile defence: inbound anti-ship missiles, the ship's SM-2 interceptors,
// and the waves that send them.
//
// No drawing and no browser. Everything random comes from world.rng, so a
// run replays exactly. Positions are map metres; speeds and ranges are real
// metres, converted with the local map scale the same way the ship is.
import { mapScaleAtY } from './geo.js';

const D2R = Math.PI / 180;

export const THREAT_TYPES = {
  cruise: { label: 'CRUISE', speed: 280 },   // m/s, subsonic sea-skimmer
  fast: { label: 'FAST', speed: 680 }        // m/s, supersonic
};

export const SM2 = {
  name: 'SM-2',
  speed: 1000,          // m/s once the booster has burned
  launchSpeed: 250,     // m/s leaving the cell
  accel: 320,           // m/s2
  pk: 0.8,              // chance one interceptor kills its target
  killRadius: 80,       // m, close enough to count as an intercept attempt
  launchInterval: 1.0,  // s between launches in one salvo
  maxFlight: 160        // s, then it destroys itself
};

export const RADAR_RANGE = 55000;     // m, where inbound missiles are first seen
export const HIT_RADIUS = 120;        // m, a missile this close has hit the ship
export const MAGAZINE = 32;           // SM-2 rounds carried
export const HULL = 3;                // hits the ship can take
export const COMBAT_MAX_SCALE = 5;    // fastest time allowed while missiles are inbound

// The attack. Each wave starts `delay` seconds after the one before is
// beaten (the first: after the game starts). A group is `count` missiles
// from about `bearing` degrees true, `spread` degrees apart, arriving
// `late` seconds after the first group.
export const WAVES = [
  { delay: 420, groups: [{ bearing: 15, count: 1 }] },
  { delay: 30, groups: [{ bearing: 345, count: 2, spread: 6 }] },
  { delay: 30, groups: [{ bearing: 40, count: 2, spread: 5 }, { bearing: 325, count: 2, spread: 5, late: 9 }] },
  { delay: 35, groups: [{ bearing: 5, count: 4, spread: 7 }, { bearing: 70, count: 1, type: 'fast', late: 14 }] },
  { delay: 35, groups: [{ bearing: 335, count: 3, spread: 6 }, { bearing: 30, count: 3, spread: 6, late: 7 }, { bearing: 85, count: 2, type: 'fast', spread: 8, late: 16 }] }
];

export function createCombat({ attack = true } = {}) {
  return {
    attack,               // false: no waves ever start
    threats: [],          // inbound missiles still flying
    interceptors: [],     // our missiles in the air
    queue: [],            // target ids waiting for a launch slot
    launchTimer: 0,
    nextId: 1,
    nextTrack: 1,
    wave: 0,              // waves started so far
    waveTimer: WAVES[0].delay,
    inbound: false,       // a wave is in the air
    magazine: MAGAZINE,
    over: null,           // null | 'won' | 'lost'
    stats: { threats: 0, killed: 0, fired: 0, missed: 0, hits: 0 }
  };
}

// Real metres between two map points.
export function realDist(ax, ay, bx, by) {
  return Math.hypot(bx - ax, by - ay) / mapScaleAtY((ay + by) / 2);
}

export function threatById(combat, id) {
  for (const t of combat.threats) if (t.id === id) return t;
  return null;
}

// Interceptors in the air or queued against a threat.
export function engagedCount(combat, id) {
  let n = 0;
  for (const m of combat.interceptors) if (m.targetId === id) n++;
  for (const q of combat.queue) if (q === id) n++;
  return n;
}

// Seconds until a threat reaches the ship at its present speed.
export function timeToImpact(world, t) {
  return Math.max(0, realDist(t.x, t.y, world.ship.x, world.ship.y) - HIT_RADIUS) / t.speed;
}

export function threatsActive(world) {
  for (const t of world.combat.threats) if (t.detected) return true;
  return false;
}

function push(world, type, data) {
  world.events.push({ type, time: world.time, ...data });
}

// Put one wave in the air, just outside radar range.
export function spawnWave(world, index) {
  const c = world.combat, ship = world.ship, wave = WAVES[index];
  if (!wave || c.over) return 0;
  let count = 0;
  for (const g of wave.groups) {
    const type = THREAT_TYPES[g.type || 'cruise'];
    const centre = g.bearing + world.rng.range(-7, 7);
    for (let i = 0; i < g.count; i++) {
      const brg = (centre + (i - (g.count - 1) / 2) * (g.spread || 0)) * D2R;
      // Later groups start further out so they arrive later.
      const range = RADAR_RANGE + 1500 + (g.late || 0) * type.speed + i * 1800 + world.rng.range(0, 900);
      const s = mapScaleAtY(ship.y);
      const x = ship.x + Math.sin(brg) * range * s;
      const y = ship.y + Math.cos(brg) * range * s;
      c.threats.push({
        id: c.nextId++, track: c.nextTrack++, type: g.type || 'cruise', label: type.label,
        x, y, heading: Math.atan2(ship.x - x, ship.y - y), speed: type.speed,
        detected: false, wave: index + 1
      });
      count++;
    }
  }
  c.wave = index + 1;
  c.inbound = true;
  c.stats.threats += count;
  return count;
}

// Fire one SM-2 at each of the given threats. Launches leave one at a time.
// Returns how many were queued; fewer than asked means the magazine ran dry
// or a target is already gone.
export function orderFire(world, targetIds) {
  const c = world.combat;
  if (c.over) return 0;
  let n = 0;
  for (const id of targetIds) {
    const t = threatById(c, id);
    if (!t || !t.detected) continue;
    if (c.magazine - c.queue.length <= 0) { push(world, 'empty', {}); break; }
    c.queue.push(id);
    n++;
  }
  return n;
}

function launch(world, targetId) {
  const c = world.combat, ship = world.ship;
  const t = threatById(c, targetId);
  if (!t) return;                       // target died while this round waited
  c.magazine--;
  c.stats.fired++;
  const heading = Math.atan2(t.x - ship.x, t.y - ship.y);
  const m = { id: c.nextId++, targetId, track: t.track, x: ship.x, y: ship.y, heading, speed: SM2.launchSpeed, age: 0 };
  c.interceptors.push(m);
  push(world, 'launch', { id: m.id, targetId, track: t.track, x: m.x, y: m.y, heading });
}

// Where to aim so the interceptor meets a target flying straight: real metres,
// relative to the interceptor. Falls back to the target itself.
function leadPoint(m, t, s) {
  const rx = (t.x - m.x) / s, ry = (t.y - m.y) / s;
  const vx = Math.sin(t.heading) * t.speed, vy = Math.cos(t.heading) * t.speed;
  const sp = Math.max(m.speed, SM2.speed * 0.7);
  const a = vx * vx + vy * vy - sp * sp;
  const b = 2 * (rx * vx + ry * vy);
  const cc = rx * rx + ry * ry;
  const disc = b * b - 4 * a * cc;
  let time = 0;
  if (Math.abs(a) > 1e-6 && disc >= 0) {
    const r1 = (-b - Math.sqrt(disc)) / (2 * a), r2 = (-b + Math.sqrt(disc)) / (2 * a);
    time = Math.min(r1 > 0 ? r1 : Infinity, r2 > 0 ? r2 : Infinity);
    if (!Number.isFinite(time)) time = 0;
  }
  return { x: rx + vx * time, y: ry + vy * time };
}

function removeThreat(c, t) {
  const i = c.threats.indexOf(t);
  if (i >= 0) c.threats.splice(i, 1);
  // Rounds still waiting for this target go back in the magazine count.
  c.queue = c.queue.filter((id) => id !== t.id);
}

export function updateCombat(world, dt) {
  const c = world.combat, ship = world.ship;
  if (c.over) return;

  // ── Waves ──
  if (!c.inbound && c.attack) {
    c.waveTimer -= dt;
    if (c.waveTimer <= 0 && c.wave < WAVES.length) spawnWave(world, c.wave);
  }

  // ── Inbound missiles ──
  let newContacts = 0, bearing = 0;
  for (let i = c.threats.length - 1; i >= 0; i--) {
    const t = c.threats[i];
    const s = mapScaleAtY(t.y);
    t.heading = Math.atan2(ship.x - t.x, ship.y - t.y);
    t.x += Math.sin(t.heading) * t.speed * dt * s;
    t.y += Math.cos(t.heading) * t.speed * dt * s;
    const d = realDist(t.x, t.y, ship.x, ship.y);
    if (!t.detected && d <= RADAR_RANGE) {
      t.detected = true;
      newContacts++;
      bearing = Math.atan2(t.x - ship.x, t.y - ship.y);
    }
    if (d <= HIT_RADIUS) {
      removeThreat(c, t);
      c.stats.hits++;
      ship.hull = Math.max(0, ship.hull - 1);
      push(world, 'shipHit', { x: ship.x, y: ship.y, hull: ship.hull, track: t.track });
      if (ship.hull <= 0) {
        ship.lost = true;
        ship.speed = 0;
        ship.waypoints.length = 0;
        c.over = 'lost';
        c.threats.length = 0;
        c.queue.length = 0;
        push(world, 'shipLost', { x: ship.x, y: ship.y });
        return;
      }
    }
  }
  if (newContacts) {
    // Missiles in the air: no fast-forwarding through an attack.
    if (world.timeScale > COMBAT_MAX_SCALE) world.timeScale = COMBAT_MAX_SCALE;
    push(world, 'detected', { count: newContacts, bearing, wave: c.wave });
  }

  // ── Launches ──
  c.launchTimer = Math.max(0, c.launchTimer - dt);
  if (c.queue.length && c.launchTimer <= 0) {
    launch(world, c.queue.shift());
    c.launchTimer = SM2.launchInterval;
  }

  // ── Interceptors ──
  for (let i = c.interceptors.length - 1; i >= 0; i--) {
    const m = c.interceptors[i];
    const t = threatById(c, m.targetId);
    m.age += dt;
    if (!t || m.age > SM2.maxFlight) {
      // Target already destroyed, or out of fuel: self-destruct.
      c.interceptors.splice(i, 1);
      push(world, 'abort', { x: m.x, y: m.y, track: m.track });
      continue;
    }
    const s = mapScaleAtY(m.y);
    m.speed = Math.min(SM2.speed, m.speed + SM2.accel * dt);
    const aim = leadPoint(m, t, s);
    m.heading = Math.atan2(aim.x, aim.y);
    m.x += Math.sin(m.heading) * m.speed * dt * s;
    m.y += Math.cos(m.heading) * m.speed * dt * s;
    if (realDist(m.x, m.y, t.x, t.y) <= SM2.killRadius) {
      c.interceptors.splice(i, 1);
      if (world.rng.next() < SM2.pk) {
        removeThreat(c, t);
        c.stats.killed++;
        push(world, 'intercept', { x: t.x, y: t.y, track: t.track, targetId: t.id });
      } else {
        c.stats.missed++;
        push(world, 'miss', { x: m.x, y: m.y, track: t.track, targetId: t.id });
      }
    }
  }

  // ── Wave beaten? ──
  if (c.inbound && c.threats.length === 0) {
    c.inbound = false;
    c.queue.length = 0;
    if (c.wave >= WAVES.length) {
      c.over = 'won';
      push(world, 'allClear', { wave: c.wave });
    } else {
      c.waveTimer = WAVES[c.wave].delay;
      push(world, 'waveClear', { wave: c.wave, of: WAVES.length });
    }
  }
}
