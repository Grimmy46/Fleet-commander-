// Combat: inbound anti-ship missiles and fast attack boats, the ship's SM-2
// interceptors and 5-inch gun, the waves that send the attackers, and the
// order to fall back to the fleet.
//
// No drawing and no browser. Everything random comes from world.rng, so a
// run replays exactly. Positions are map metres; speeds and ranges are real
// metres, converted with the local map scale the same way the ship is.
import { mapScaleAtY, isLandXY, inPlayable } from './geo.js';
import { isBlockedXY, findRoute } from './nav.js';

const D2R = Math.PI / 180;
const KTS = 0.514444;
const NM = 1852;

// kind 'air' is engaged with SM-2, kind 'surface' with the gun.
export const THREAT_TYPES = {
  cruise: { label: 'CRUISE', speed: 280, kind: 'air' },        // m/s, subsonic sea-skimmer
  fast: { label: 'FAST', speed: 680, kind: 'air' },            // m/s, supersonic
  boat: { label: 'BOAT', speed: 45 * KTS, kind: 'surface' }    // fast attack craft packed with explosives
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

// Mk 45 5-inch gun. Faster and more forgiving than the real mount: this is a game.
export const GUN = {
  name: '5-INCH',
  range: 24000,         // m (13 NM)
  shellSpeed: 1200,     // m/s: quicker than the real round, so a burst shows its result sooner
  interval: 1.5,        // s between rounds
  burst: 3,             // rounds per fire order, per target
  rounds: 240,          // ready-service rounds carried
  blindArc: 25 * D2R,   // each side of dead astern the superstructure masks the gun
  pNear: 0.85,          // chance one round hits a boat alongside
  pFar: 0.20,           // the same at maximum range
  falloff: 1.2          // how quickly the chance drops with range
};

export const RADAR_RANGE = 55000;     // m, where inbound missiles are first seen
export const SURFACE_RANGE = 22000;   // m, where small boats show up through the sea clutter (12 NM)
export const HIT_RADIUS = 120;        // m, a missile this close has hit the ship
export const BOAT_HIT_RADIUS = 220;   // m, a boat this close rams and detonates
export const MAGAZINE = 32;           // SM-2 rounds carried
export const HULL = 3;                // hits the ship can take
export const COMBAT_MAX_SCALE = 5;    // fastest time allowed while missiles are inbound
export const SURFACE_MAX_SCALE = 20;  // fastest time allowed while only boats are in sight
export const FLEET = { distance: 25 * NM, radius: 3 * NM, bearing: 235 };

// The attack. Each wave starts `delay` seconds after the one before is
// beaten (the first: after the game starts). A group is `count` attackers
// from about `bearing` degrees true, `spread` degrees apart, arriving
// `late` seconds after the first group. With `rel` the bearing is measured
// from the course to the fleet instead of from north (0 = dead ahead).
//
// The first OPENING waves are missiles only. When they are beaten the ship
// is ordered back to the fleet, and the rest come while it runs: boats from
// the islands and the coast, then boats and missiles together. `atFleetNm`
// starts a wave early once the ship is that close to the fleet, even with
// the wave before still alive. The first boats wait until the ship is under
// way for the fleet (or ORDERS_GRACE seconds have gone by), so the order,
// the new weapon and the new enemy do not all land in the same breath; and
// they come in forward of the beam, where the gun bears.
export const WAVES = [
  { delay: 420, groups: [{ bearing: 15, count: 1 }] },
  { delay: 30, groups: [{ bearing: 345, count: 2, spread: 6 }] },
  { delay: 30, groups: [{ bearing: 40, count: 2, spread: 5 }, { bearing: 325, count: 2, spread: 5, late: 9 }] },
  { delay: 50, groups: [{ type: 'boat', rel: true, bearing: 70, count: 3 }] },
  { delay: 45, atFleetNm: 16, groups: [
    { type: 'boat', rel: true, bearing: 60, count: 3 },
    { type: 'boat', rel: true, bearing: -100, count: 2, late: 60 },
    { bearing: 10, count: 2, spread: 6, late: 3 }] },
  { delay: 45, atFleetNm: 8, groups: [
    { type: 'boat', rel: true, bearing: -45, count: 4 },
    { type: 'boat', rel: true, bearing: 95, count: 4, late: 40 },
    { bearing: 350, count: 2, spread: 6, late: 4 },
    { bearing: 60, count: 1, type: 'fast', late: 14 }] }
];
export const OPENING = 3;             // waves before the order to fall back
export const ORDERS_GRACE = 300;      // seconds the boats wait for a ship that has not turned for the fleet
export const BOAT_SPACING = 2600;     // metres between boats in a group, line abreast

export function createCombat({ attack = true } = {}) {
  return {
    attack,               // false: no waves ever start
    threats: [],          // inbound missiles and boats still coming
    interceptors: [],     // our missiles in the air
    queue: [],            // target ids waiting for a launch slot
    launchTimer: 0,
    shells: [],           // gun rounds in the air
    gunQueue: [],         // [{id, rounds}] bursts waiting for the gun
    gunTimer: 0,
    gunRounds: GUN.rounds,
    gunBearing: null,     // true bearing the gun last fired on (radians), for drawing
    phase: 'defend',      // 'defend' | 'fallback'
    underWay: true,       // false from the order to fall back until the ship starts for the fleet
    orderAge: 0,
    orderDist: 0,
    fleet: null,          // {x, y, radius} once the ship is ordered back
    nextId: 1,
    nextTrack: 1,
    wave: 0,              // waves started so far
    waveTimer: WAVES[0].delay,
    inbound: false,       // a wave is in the air
    magazine: MAGAZINE,
    over: null,           // null | 'won' | 'lost'
    stats: { threats: 0, killed: 0, fired: 0, missed: 0, hits: 0, boats: 0, boatsKilled: 0, gunFired: 0, gunHits: 0 }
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

// Fastest time compression allowed right now: missiles in sight hold the
// clock at COMBAT_MAX_SCALE, boats alone at SURFACE_MAX_SCALE.
export function maxTimeScale(world, top = 120) {
  let cap = top;
  for (const t of world.combat.threats) {
    if (!t.detected) continue;
    if (t.kind === 'air') return Math.min(cap, COMBAT_MAX_SCALE);
    cap = Math.min(cap, SURFACE_MAX_SCALE);
  }
  return cap;
}

// Chance that one gun round hits a boat at this range (real metres).
export function gunHitChance(range) {
  const k = Math.max(0, 1 - range / GUN.range);
  return GUN.pFar + (GUN.pNear - GUN.pFar) * Math.pow(k, GUN.falloff);
}

// Can the gun engage this contact now? 'ok' | 'range' | 'masked'.
export function gunBears(world, t) {
  const ship = world.ship;
  if (realDist(ship.x, ship.y, t.x, t.y) > GUN.range) return 'range';
  let rel = Math.atan2(t.x - ship.x, t.y - ship.y) - ship.heading;
  while (rel > Math.PI) rel -= 2 * Math.PI;
  while (rel < -Math.PI) rel += 2 * Math.PI;
  return Math.abs(rel) > Math.PI - GUN.blindArc ? 'masked' : 'ok';
}

// Rounds in the air or queued against a boat.
export function shellsOn(combat, id) {
  let n = 0;
  for (const sh of combat.shells) if (sh.targetId === id) n++;
  for (const q of combat.gunQueue) if (q.id === id) n += q.rounds;
  return n;
}

// Real metres from the ship to the fleet, or Infinity before the order.
export function fleetDistance(world) {
  const f = world.combat.fleet;
  return f ? realDist(world.ship.x, world.ship.y, f.x, f.y) : Infinity;
}

function push(world, type, data) {
  world.events.push({ type, time: world.time, ...data });
}

// Open water near (x, y) with a way through to the ship, searching outward
// from the wanted bearing. Returns null if the sea is closed all round.
function openWater(world, bearingDeg, range) {
  const ship = world.ship, s = mapScaleAtY(ship.y);
  for (const k of [1, 0.85, 1.15, 0.7]) {
    for (let step = 0; step <= 12; step++) {
      for (const sign of step ? [1, -1] : [1]) {
        const brg = (bearingDeg + sign * step * 8) * D2R;
        const x = ship.x + Math.sin(brg) * range * k * s;
        const y = ship.y + Math.cos(brg) * range * k * s;
        if (!inPlayable(x, y) || isBlockedXY(x, y)) continue;
        if (findRoute(x, y, ship.x, ship.y)) return { x, y, brg };
      }
    }
  }
  return null;
}

// True bearing (degrees) from the ship to the fleet, or the fleet's default.
function courseToFleet(world) {
  const f = world.combat.fleet, ship = world.ship;
  if (!f) return FLEET.bearing;
  return Math.atan2(f.x - ship.x, f.y - ship.y) / D2R;
}

// Put one wave in play: missiles just outside radar range, boats just
// beyond where they can be seen.
export function spawnWave(world, index) {
  const c = world.combat, ship = world.ship, wave = WAVES[index];
  if (!wave || c.over) return 0;
  let count = 0;
  for (const g of wave.groups) {
    const key = g.type || 'cruise';
    const type = THREAT_TYPES[key];
    const centre = (g.rel ? courseToFleet(world) : 0) + g.bearing + world.rng.range(-7, 7);
    if (type.kind === 'surface') {
      const range = SURFACE_RANGE + 1500 + (g.late || 0) * type.speed;
      const at = openWater(world, centre, range);
      if (!at) continue;
      // Line abreast, well spread, across the line of approach.
      for (let i = 0; i < g.count; i++) {
        const off = (i - (g.count - 1) / 2) * BOAT_SPACING * mapScaleAtY(at.y);
        let x = at.x + Math.cos(at.brg) * off, y = at.y - Math.sin(at.brg) * off;
        if (isBlockedXY(x, y)) { x = at.x; y = at.y; }
        c.threats.push({
          id: c.nextId++, track: c.nextTrack++, type: key, kind: 'surface', label: type.label,
          x, y, heading: Math.atan2(ship.x - x, ship.y - y), speed: type.speed,
          detected: false, wave: index + 1, path: null, replan: i * 0.7, weave: world.rng.range(0, 6.28)
        });
        c.stats.boats++;
        count++;
      }
      continue;
    }
    for (let i = 0; i < g.count; i++) {
      const brg = (centre + (i - (g.count - 1) / 2) * (g.spread || 0)) * D2R;
      // Later groups start further out so they arrive later.
      const range = RADAR_RANGE + 1500 + (g.late || 0) * type.speed + i * 1800 + world.rng.range(0, 900);
      const s = mapScaleAtY(ship.y);
      const x = ship.x + Math.sin(brg) * range * s;
      const y = ship.y + Math.cos(brg) * range * s;
      c.threats.push({
        id: c.nextId++, track: c.nextTrack++, type: key, kind: 'air', label: type.label,
        x, y, heading: Math.atan2(ship.x - x, ship.y - y), speed: type.speed,
        detected: false, wave: index + 1
      });
      c.stats.threats++;
      count++;
    }
  }
  c.wave = index + 1;
  c.inbound = true;
  return count;
}

// Order the ship back to the fleet: pick a rendezvous in open water about
// FLEET.distance away (south-west if the sea allows) and start the boats.
export function beginFallback(world) {
  const c = world.combat;
  if (c.over || c.phase === 'fallback') return false;
  const at = openWater(world, FLEET.bearing, FLEET.distance) || { x: world.ship.x, y: world.ship.y };
  c.phase = 'fallback';
  c.fleet = { x: at.x, y: at.y, radius: FLEET.radius };
  if (c.wave < OPENING) c.wave = OPENING;
  c.waveTimer = WAVES[c.wave] ? WAVES[c.wave].delay : 0;
  c.underWay = false;
  c.orderAge = 0;
  c.orderDist = fleetDistance(world);
  push(world, 'orders', { phase: 'fallback', x: at.x, y: at.y });
  return true;
}

// Fire the chosen weapon at each of the given contacts.
//   'sm2': one interceptor at each missile; launches leave one at a time.
//   'gun': a burst at each boat in turn; a boat already being shot at is
//          topped up to one full burst, not stacked.
// Returns how many targets were taken. Contacts of the wrong kind are
// skipped; a boat the gun cannot reach raises 'masked' or 'outOfRange'.
export function orderFire(world, targetIds, weapon = 'sm2') {
  const c = world.combat;
  if (c.over) return 0;
  let n = 0;
  for (const id of targetIds) {
    const t = threatById(c, id);
    if (!t || !t.detected) continue;
    if (weapon === 'gun') {
      if (t.kind !== 'surface') continue;
      const queued = c.gunQueue.reduce((a, q) => a + q.rounds, 0);
      if (c.gunRounds - queued <= 0) { push(world, 'gunEmpty', {}); break; }
      const bears = gunBears(world, t);
      if (bears !== 'ok') { push(world, bears === 'masked' ? 'masked' : 'outOfRange', { targetId: id, track: t.track }); continue; }
      // One burst at a boat at a time: a new order only tops up to GUN.burst
      // rounds on the way, so firing again before they land wastes nothing.
      const q = c.gunQueue.find((e) => e.id === id);
      const waiting = q ? q.rounds : 0;
      const want = GUN.burst - (shellsOn(c, id) - waiting);
      if (want <= waiting) { push(world, 'onTheWay', { targetId: id, track: t.track }); continue; }
      const rounds = Math.min(want, c.gunRounds - queued + waiting);
      if (q) q.rounds = rounds; else c.gunQueue.push({ id, rounds });
      n++;
      continue;
    }
    if (t.kind !== 'air') continue;
    if (c.magazine - c.queue.length <= 0) { push(world, 'empty', {}); break; }
    c.queue.push(id);
    n++;
  }
  return n;
}

// One round leaves the gun at a boat.
function shoot(world, t) {
  const c = world.combat, ship = world.ship;
  const range = realDist(ship.x, ship.y, t.x, t.y);
  const heading = Math.atan2(t.x - ship.x, t.y - ship.y);
  c.gunRounds--;
  c.stats.gunFired++;
  c.gunBearing = heading;
  // The mount sits about 55 m forward of the middle of the ship.
  const s = mapScaleAtY(ship.y);
  const gx = ship.x + Math.sin(ship.heading) * 55 * s, gy = ship.y + Math.cos(ship.heading) * 55 * s;
  c.shells.push({
    id: c.nextId++, targetId: t.id, track: t.track, x: gx, y: gy, tx: t.x, ty: t.y, heading,
    hit: world.rng.next() < gunHitChance(range),
    scatter: world.rng.range(70, 240), scatterBrg: world.rng.range(0, 2 * Math.PI)
  });
  push(world, 'gunFire', { x: gx, y: gy, heading, targetId: t.id, track: t.track, range });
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
  const time = meetTime(rx, ry, vx, vy, sp);
  return { x: rx + vx * time, y: ry + vy * time };
}

function removeThreat(c, t) {
  const i = c.threats.indexOf(t);
  if (i >= 0) c.threats.splice(i, 1);
  // Rounds still waiting for this target go back in the magazine count.
  c.queue = c.queue.filter((id) => id !== t.id);
  c.gunQueue = c.gunQueue.filter((q) => q.id !== t.id);
}

// The ship takes a hit. Returns true if that sank her.
function hitShip(world, t, by) {
  const c = world.combat, ship = world.ship;
  removeThreat(c, t);
  c.stats.hits++;
  ship.hull = Math.max(0, ship.hull - 1);
  push(world, 'shipHit', { x: ship.x, y: ship.y, hull: ship.hull, track: t.track, by });
  if (ship.hull > 0) return false;
  ship.lost = true;
  ship.speed = 0;
  ship.waypoints.length = 0;
  c.over = 'lost';
  c.lostTo = by;
  c.threats.length = 0;
  c.queue.length = 0;
  c.gunQueue.length = 0;
  c.interceptors.length = 0;
  c.shells.length = 0;
  push(world, 'shipLost', { x: ship.x, y: ship.y });
  return true;
}

// Open water all the way between two points?
function clearRun(ax, ay, bx, by) {
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 700));
  for (let i = 1; i < n; i++) {
    const k = i / n;
    if (isBlockedXY(ax + (bx - ax) * k, ay + (by - ay) * k)) return false;
  }
  return true;
}

// Seconds until something moving at speed `sp` can meet a target at
// (rx, ry) real metres away moving at (vx, vy). 0 if it never can.
function meetTime(rx, ry, vx, vy, sp) {
  const a = vx * vx + vy * vy - sp * sp;
  const b = 2 * (rx * vx + ry * vy);
  const cc = rx * rx + ry * ry;
  const disc = b * b - 4 * a * cc;
  if (Math.abs(a) < 1e-6 || disc < 0) return 0;
  const r1 = (-b - Math.sqrt(disc)) / (2 * a), r2 = (-b + Math.sqrt(disc)) / (2 * a);
  const time = Math.min(r1 > 0 ? r1 : Infinity, r2 > 0 ? r2 : Infinity);
  return Number.isFinite(time) ? time : 0;
}

const BOAT_TURN = 14 * D2R;     // rad/s
const BOAT_REPLAN = 18;         // s between route checks

// Steer one boat at the ship, round the land if it is in the way.
function driveBoat(world, t, dt) {
  const ship = world.ship;
  t.replan -= dt;
  if (t.replan <= 0) {
    t.replan = BOAT_REPLAN;
    t.path = clearRun(t.x, t.y, ship.x, ship.y) ? null : findRoute(t.x, t.y, ship.x, ship.y);
  }
  const s = mapScaleAtY(t.y);
  let ax = ship.x, ay = ship.y;
  if (t.path && t.path.length > 1) {
    const wp = t.path[0];
    if (Math.hypot(wp.x - t.x, wp.y - t.y) < 500) t.path.shift();
    ax = t.path[0].x; ay = t.path[0].y;
  } else if (ship.speed > 1) {
    // Open water: cut the corner and meet the ship where it will be,
    // rather than falling in behind it for a long stern chase.
    const rx = (ship.x - t.x) / s, ry = (ship.y - t.y) / s;
    const vx = Math.sin(ship.heading) * ship.speed, vy = Math.cos(ship.heading) * ship.speed;
    const time = Math.min(meetTime(rx, ry, vx, vy, t.speed), 1500);
    const px = ship.x + vx * time * s, py = ship.y + vy * time * s;
    if (!isBlockedXY(px, py)) { ax = px; ay = py; }
  }
  const range = Math.hypot(ax - t.x, ay - t.y) / s;
  // A lazy weave on the way in; straight for the last mile.
  const weave = range > 1800 ? Math.sin(world.time * 0.22 + t.weave) * 14 * D2R : 0;
  let err = Math.atan2(ax - t.x, ay - t.y) + weave - t.heading;
  while (err > Math.PI) err -= 2 * Math.PI;
  while (err < -Math.PI) err += 2 * Math.PI;
  const turn = BOAT_TURN * dt;
  t.heading += Math.max(-turn, Math.min(turn, err));
  const nx = t.x + Math.sin(t.heading) * t.speed * dt * s;
  const ny = t.y + Math.cos(t.heading) * t.speed * dt * s;
  if (isLandXY(nx, ny)) { t.replan = 0; t.heading += turn * 2; return; }   // nose off the beach, think again
  t.x = nx; t.y = ny;
}


export function updateCombat(world, dt) {
  const c = world.combat, ship = world.ship;
  if (c.over) return;

  // ── Waves ──
  if (c.attack) {
    const next = WAVES[c.wave];
    if (next && c.phase === 'defend' && c.wave >= OPENING) {
      // Opening beaten: wait out the pause, then the order comes.
      if (!c.inbound) { c.waveTimer -= dt; if (c.waveTimer <= 0) beginFallback(world); }
    } else if (next) {
      if (c.phase === 'fallback' && !c.underWay) {
        // Hold the boats until the ship has made a start for the fleet.
        c.orderAge += dt;
        if (c.orderAge >= ORDERS_GRACE || fleetDistance(world) < c.orderDist - 250) {
          c.underWay = true;
          push(world, 'underWay', {});
        }
      } else if (!c.inbound) c.waveTimer -= dt;
      const early = next.atFleetNm && fleetDistance(world) <= next.atFleetNm * NM;
      if ((!c.inbound && c.waveTimer <= 0) || early) spawnWave(world, c.wave);
    }
  }

  // ── Back with the fleet ──
  if (c.phase === 'fallback' && fleetDistance(world) <= c.fleet.radius) {
    c.over = 'won';
    c.threats.length = 0;
    c.interceptors.length = 0;
    c.shells.length = 0;
    c.queue.length = 0;
    c.gunQueue.length = 0;
    push(world, 'fleetReached', { x: c.fleet.x, y: c.fleet.y });
    return;
  }

  // ── Inbound missiles and boats ──
  let newAir = 0, newSurface = 0, bearingAir = 0, bearingSurface = 0;
  for (let i = c.threats.length - 1; i >= 0; i--) {
    const t = c.threats[i];
    const surface = t.kind === 'surface';
    if (surface) driveBoat(world, t, dt);
    else {
      const s = mapScaleAtY(t.y);
      t.heading = Math.atan2(ship.x - t.x, ship.y - t.y);
      t.x += Math.sin(t.heading) * t.speed * dt * s;
      t.y += Math.cos(t.heading) * t.speed * dt * s;
    }
    const d = realDist(t.x, t.y, ship.x, ship.y);
    if (!t.detected && d <= (surface ? SURFACE_RANGE : RADAR_RANGE)) {
      t.detected = true;
      const brg = Math.atan2(t.x - ship.x, t.y - ship.y);
      if (surface) { newSurface++; bearingSurface = brg; } else { newAir++; bearingAir = brg; }
    }
    if (d <= (surface ? BOAT_HIT_RADIUS : HIT_RADIUS)) {
      if (hitShip(world, t, surface ? 'boat' : 'missile')) return;
    }
  }
  if (newAir || newSurface) {
    // New contacts: the clock drops so the player sees them arrive.
    if (world.timeScale > COMBAT_MAX_SCALE) world.timeScale = COMBAT_MAX_SCALE;
    if (newAir) push(world, 'detected', { kind: 'air', count: newAir, bearing: bearingAir, wave: c.wave });
    if (newSurface) push(world, 'detected', { kind: 'surface', count: newSurface, bearing: bearingSurface, wave: c.wave });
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

  // ── Gun ──
  c.gunTimer = Math.max(0, c.gunTimer - dt);
  if (c.gunQueue.length && c.gunTimer <= 0) {
    const q = c.gunQueue[0];
    const t = threatById(c, q.id);
    const bears = t ? gunBears(world, t) : 'gone';
    if (bears !== 'ok') {
      // Slipped out of the arc or out of range: drop the rest of this burst.
      c.gunQueue.shift();
      if (t) push(world, bears === 'masked' ? 'masked' : 'outOfRange', { targetId: t.id, track: t.track });
    } else {
      shoot(world, t);
      c.gunTimer = GUN.interval;
      if (--q.rounds <= 0) c.gunQueue.shift();
      if (c.gunRounds <= 0) { c.gunQueue.length = 0; push(world, 'gunEmpty', {}); }
    }
  }

  // ── Shells ──
  for (let i = c.shells.length - 1; i >= 0; i--) {
    const sh = c.shells[i];
    const t = threatById(c, sh.targetId);
    if (t) { sh.tx = t.x; sh.ty = t.y; }
    const s = mapScaleAtY(sh.y);
    const step = GUN.shellSpeed * dt * s;
    const dx = sh.tx - sh.x, dy = sh.ty - sh.y;
    const dist = Math.hypot(dx, dy);
    if (dist > step) {
      sh.heading = Math.atan2(dx, dy);
      sh.x += (dx / dist) * step;
      sh.y += (dy / dist) * step;
      continue;
    }
    c.shells.splice(i, 1);
    if (t && sh.hit) {
      removeThreat(c, t);
      c.stats.gunHits++;
      c.stats.boatsKilled++;
      push(world, 'boatKill', { x: t.x, y: t.y, heading: t.heading, track: t.track, targetId: t.id });
    } else {
      // Short, over or wide: a splash near where the boat is (or was).
      const k = t ? sh.scatter * s : 0;
      push(world, 'splash', { x: sh.tx + Math.sin(sh.scatterBrg) * k, y: sh.ty + Math.cos(sh.scatterBrg) * k, track: sh.track, targetId: sh.targetId });
    }
  }

  // ── Wave beaten? ──
  if (c.inbound && c.threats.length === 0) {
    c.inbound = false;
    c.queue.length = 0;
    c.gunQueue.length = 0;
    if (c.wave >= WAVES.length) {
      // Nothing left to send. The ship still has to rejoin the fleet.
      push(world, 'allClear', { wave: c.wave });
    } else {
      c.waveTimer = WAVES[c.wave].delay;
      push(world, 'waveClear', { wave: c.wave, of: WAVES.length });
    }
  }
}
