// ═══════════════════════════════════════════════════════════════
//  SIMULATION TESTS (0.30) — pure Node, no browser, no extra deps.
//  Run:  node tests/sim.test.mjs      (or: npm run test:sim)
//
//  Covers src/sim/geo.js, ship.js and world.js:
//    - projection round-trip and scale
//    - known land / water points of the strait
//    - ship acceleration, speed cap, turning, reaching waypoints
//    - move orders onto land are refused; ships never end up on land
//    - time compression, determinism / replay, step-chunking
//    - src/sim must not read the wall clock or Math.random
//  0.31 adds combat.js / firecontrol.js: waves, loss, auto-player balance,
//  replay with combat, Pk, aborts, magazine, tunnelling, time cap, locks.
// ═══════════════════════════════════════════════════════════════
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SIM = path.join(ROOT, 'src', 'sim');
const load = (f) => import(pathToFileURL(path.join(SIM, f)).href);

const geo = await load('geo.js');
const shipMod = await load('ship.js');
const worldMod = await load('world.js');
const { ll2xy, xy2ll, isLand, REGION } = geo;
const { createShip, updateShip, MAX_SPEED_KTS, KTS } = shipMod;
const { createWorld, stepWorld, orderMove, orderSpeed, setTimeScale } = worldMod;

const STEP = 1 / 30;               // sim sub-step used by the game
const OPEN_WATER = { lat: 25.0, lon: 57.5 };   // Gulf of Oman, far from any coast

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const shipLL = (s) => xy2ll(s.x, s.y);

// Run a ship by itself for `seconds` of sim time in fixed sub-steps.
// `each` is called after every step (return true to stop early).
function runShip(ship, seconds, each) {
  const n = Math.round(seconds / STEP);
  for (let i = 0; i < n; i++) {
    updateShip(ship, STEP);
    if (each && each(ship, i)) return i + 1;
  }
  return n;
}

// Stable hash of everything serialisable in the world.
function hashState(world) {
  const json = JSON.stringify(world, (k, v) => (typeof v === 'function' ? undefined : v));
  let h = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) { h ^= json.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16) + ':' + json.length;
}

// ── geo ────────────────────────────────────────────────────────
test('REGION describes the playable area', () => {
  assert.equal(typeof REGION, 'object');
  assert.equal(typeof REGION.name, 'string');
  assert.ok(REGION.name.length > 0);
});

test('ll2xy / xy2ll round-trip within a millimetre-ish', () => {
  const pts = [[26.5, 56.4], [25.0, 58.5], [27.2, 55.0], [24.5, 57.0], [26.35, 56.38]];
  for (const [lat, lon] of pts) {
    const p = ll2xy(lat, lon);
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `finite xy for ${lat},${lon}`);
    const q = xy2ll(p.x, p.y);
    assert.ok(Math.abs(q.lat - lat) < 1e-6 && Math.abs(q.lon - lon) < 1e-6,
      `round-trip ${lat},${lon} -> ${q.lat},${q.lon}`);
  }
});

test('projection axes and scale: x east, y north, metres', () => {
  const a = ll2xy(26.0, 56.5);
  const north = ll2xy(27.0, 56.5);
  const east = ll2xy(26.0, 57.5);
  assert.ok(north.y > a.y, 'north increases y');
  assert.ok(east.x > a.x, 'east increases x');
  const dLat = dist(a, north);
  assert.ok(dLat > 108000 && dLat < 113000, `1 deg latitude ~111 km, got ${(dLat / 1000).toFixed(1)} km`);
  const dLon = dist(a, east);
  // cos(26 deg) * 111.3 km ~ 100 km
  assert.ok(dLon > 95000 && dLon < 105000, `1 deg longitude at 26N ~100 km, got ${(dLon / 1000).toFixed(1)} km`);
});

test('known land and water points', () => {
  assert.equal(isLand(26.35, 56.38), true, 'Musandam is land');
  assert.equal(isLand(26.79, 55.82), true, 'Qeshm island is land');
  assert.equal(isLand(26.55, 56.45), false, 'strait north of Musandam is water');
  assert.equal(isLand(25.0, 58.5), false, 'Gulf of Oman is water');
  assert.equal(isLand(OPEN_WATER.lat, OPEN_WATER.lon), false, 'test start point is water');
});

// ── ship ───────────────────────────────────────────────────────
test('ship constants', () => {
  assert.equal(MAX_SPEED_KTS, 30);
  assert.ok(Math.abs(KTS - 1852 / 3600) < 1e-5, `KTS should be 1852/3600 m/s, got ${KTS}`);
});

test('createShip places the ship and starts stopped', () => {
  const s = createShip({ ...OPEN_WATER, headingDeg: 90 });
  const p = ll2xy(OPEN_WATER.lat, OPEN_WATER.lon);
  assert.ok(Math.abs(s.x - p.x) < 1 && Math.abs(s.y - p.y) < 1, 'position matches lat/lon');
  assert.ok(Math.abs(s.heading - Math.PI / 2) < 1e-9, 'heading 90 deg = PI/2 rad');
  assert.equal(s.speed, 0);
  assert.ok(Array.isArray(s.waypoints));
  assert.equal(s.aground, false);
});

// The ship only gets under way when it has somewhere to go, so speed
// tests give it a far-off waypoint (~150 km east, open water).
const farEast = () => { const p = ll2xy(25.0, 59.0); return { x: p.x, y: p.y }; };

test('ship with no waypoints stays put', () => {
  const s = createShip({ ...OPEN_WATER, headingDeg: 90 });
  const x0 = s.x, y0 = s.y;
  runShip(s, 60);
  assert.equal(s.speed, 0);
  assert.equal(s.x, x0); assert.equal(s.y, y0);
});

test('ship accelerates to ordered speed and never exceeds max', () => {
  const s = createShip({ ...OPEN_WATER, headingDeg: 90 });
  s.waypoints.push(farEast());
  s.orderedSpeed = 20 * KTS;
  let maxSeen = 0;
  runShip(s, 600, (sh) => { maxSeen = Math.max(maxSeen, sh.speed); });
  assert.ok(Math.abs(s.speed - 20 * KTS) < 0.05 * KTS, `reaches 20 kts, got ${(s.speed / KTS).toFixed(2)}`);
  assert.ok(maxSeen <= 20 * KTS + 1e-6, 'does not overshoot ordered speed');

  s.orderedSpeed = 99 * KTS;  // set directly, bypassing orderSpeed's clamp
  maxSeen = 0;
  runShip(s, 900, (sh) => { maxSeen = Math.max(maxSeen, sh.speed); });
  assert.ok(maxSeen <= MAX_SPEED_KTS * KTS + 1e-6, `never above ${MAX_SPEED_KTS} kts, saw ${(maxSeen / KTS).toFixed(2)}`);
});

test('ship does not reach full speed instantly (has inertia)', () => {
  const s = createShip({ ...OPEN_WATER, headingDeg: 90 });
  s.waypoints.push(farEast());
  s.orderedSpeed = MAX_SPEED_KTS * KTS;
  runShip(s, 2);
  assert.ok(s.speed > 0, 'starts moving');
  assert.ok(s.speed < MAX_SPEED_KTS * KTS * 0.5, 'not at full speed after 2 s');
});

test('ship turns toward and reaches a waypoint', () => {
  const s = createShip({ ...OPEN_WATER, headingDeg: 0 });  // facing north, target is east
  const target = ll2xy(25.0, 57.8);                         // ~30 km east, open water
  s.waypoints.push({ x: target.x, y: target.y });
  s.orderedSpeed = 25 * KTS;
  let closest = Infinity, turnedEast = false, headingOk = true;
  const steps = runShip(s, 3 * 3600, (sh) => {
    closest = Math.min(closest, dist(sh, target));
    if (Math.abs(sh.heading - Math.PI / 2) < 0.2) turnedEast = true;
    if (!(sh.heading >= -Math.PI - 1e-9 && sh.heading <= Math.PI + 1e-9)) headingOk = false;
    return sh.waypoints.length === 0;
  });
  assert.ok(headingOk, 'heading stays normalised to [-PI, PI]');
  assert.ok(turnedEast, 'ship turned to face the waypoint');
  assert.equal(s.waypoints.length, 0, `waypoint consumed (closest approach ${closest.toFixed(0)} m, ${(steps * STEP / 60).toFixed(1)} min)`);
  assert.ok(dist(s, target) < 1000, `ends near the waypoint, ${dist(s, target).toFixed(0)} m away`);
});

test('ship follows several waypoints in order', () => {
  const s = createShip({ ...OPEN_WATER, headingDeg: 90 });
  const a = ll2xy(25.0, 57.7), b = ll2xy(25.2, 57.7);
  s.waypoints.push({ x: a.x, y: a.y }, { x: b.x, y: b.y });
  s.orderedSpeed = 25 * KTS;
  let hitA = false;
  runShip(s, 3 * 3600, (sh) => {
    if (sh.waypoints.length === 1) hitA = true;
    return sh.waypoints.length === 0;
  });
  assert.ok(hitA, 'passed through first waypoint');
  assert.equal(s.waypoints.length, 0, 'reached second waypoint');
  assert.ok(dist(s, b) < 1000);
});

test('ship steered straight at land never ends up on land', () => {
  // Start in the strait north of Musandam and aim directly into the peninsula.
  const s = createShip({ lat: 26.55, lon: 56.45, headingDeg: 200 });
  const inland = ll2xy(26.10, 56.25);
  assert.equal(isLand(26.10, 56.25), true, 'target is land');
  s.waypoints.push({ x: inland.x, y: inland.y });
  s.orderedSpeed = MAX_SPEED_KTS * KTS;
  let onLandAt = -1;
  runShip(s, 2 * 3600, (sh, i) => {
    const p = shipLL(sh);
    if (isLand(p.lat, p.lon)) { onLandAt = i; return true; }
    return false;
  });
  assert.equal(onLandAt, -1, `ship position was on land at step ${onLandAt}`);
  assert.ok(s.aground || s.speed < 0.5 * KTS, 'ship has stopped or is aground at the coast');
});

// ── world ──────────────────────────────────────────────────────
test('createWorld shape', () => {
  const w = createWorld();
  for (const k of ['time', 'timeScale', 'paused', 'ship']) assert.ok(k in w, `world.${k}`);
  assert.equal(w.time, 0);
  assert.equal(typeof w.timeScale, 'number');
  assert.ok('seed' in w, 'world.seed (seeded RNG owned by the world)');
  const p = shipLL(w.ship);
  assert.equal(isLand(p.lat, p.lon), false, 'ship spawns on water');
});

test('orderMove onto land is refused and leaves waypoints alone', () => {
  const w = createWorld();
  const before = JSON.stringify(w.ship.waypoints);
  assert.equal(orderMove(w, 26.35, 56.38, { append: false }), false, 'Musandam refused');
  assert.equal(orderMove(w, 26.79, 55.82, { append: true }), false, 'Qeshm refused');
  assert.equal(JSON.stringify(w.ship.waypoints), before);
});

test('orderMove onto water is accepted; append adds, replace resets', () => {
  const w = createWorld();
  const p = shipLL(w.ship);
  // Two water points near the spawn, chosen by searching a small grid.
  const near = [];
  for (let d = 0.02; d < 0.3 && near.length < 2; d += 0.02) {
    for (const [dy, dx] of [[d, 0], [-d, 0], [0, d], [0, -d]]) {
      if (near.length < 2 && !isLand(p.lat + dy, p.lon + dx)) near.push([p.lat + dy, p.lon + dx]);
    }
  }
  assert.equal(near.length, 2, 'found water near spawn');
  assert.equal(orderMove(w, near[0][0], near[0][1], { append: false }), true);
  assert.equal(w.ship.waypoints.length, 1);
  assert.equal(orderMove(w, near[1][0], near[1][1], { append: true }), true);
  assert.equal(w.ship.waypoints.length, 2);
  assert.equal(orderMove(w, near[0][0], near[0][1], { append: false }), true);
  assert.equal(w.ship.waypoints.length, 1);
});

test('orderSpeed sets ordered speed in knots and clamps to max', () => {
  const w = createWorld();
  orderSpeed(w, 15);
  assert.ok(Math.abs(w.ship.orderedSpeed - 15 * KTS) < 1e-9);
  orderSpeed(w, 99);
  assert.ok(w.ship.orderedSpeed <= MAX_SPEED_KTS * KTS + 1e-9, 'clamped to max');
  orderSpeed(w, -5);
  assert.ok(w.ship.orderedSpeed >= 0, 'no negative speed');
});

test('time scale multiplies sim progress', () => {
  const frames = (w, n) => { for (let i = 0; i < n; i++) stepWorld(w, 1 / 60); };
  const a = createWorld(), b = createWorld();
  setTimeScale(a, 1); setTimeScale(b, 4);
  orderSpeed(a, 20); orderSpeed(b, 20);
  const p = shipLL(a.ship);
  assert.ok(orderMove(a, p.lat - 0.2, p.lon + 0.2) && orderMove(b, p.lat - 0.2, p.lon + 0.2), 'move ordered');
  frames(a, 600); frames(b, 600);                 // 10 real seconds each
  assert.ok(Math.abs(a.time - 10) < 0.1, `1x: ~10 s sim, got ${a.time}`);
  assert.ok(Math.abs(b.time - 40) < 0.2, `4x: ~40 s sim, got ${b.time}`);
  const sa = Math.hypot(a.ship.x - createWorld().ship.x, a.ship.y - createWorld().ship.y);
  const sb = Math.hypot(b.ship.x - createWorld().ship.x, b.ship.y - createWorld().ship.y);
  assert.ok(sb > sa * 3, `4x ship travelled further (${sb.toFixed(0)} m vs ${sa.toFixed(0)} m)`);
});

test('paused world does not advance', () => {
  const w = createWorld();
  orderSpeed(w, 20);
  w.paused = true;
  const before = hashState(w);
  stepWorld(w, 5);
  assert.equal(w.time, 0);
  assert.equal(hashState(w), before);
});

// Scripted scenario used by the replay tests.
function scenario(chunks) {
  const w = createWorld();
  const p = shipLL(w.ship);
  orderSpeed(w, 25);
  // first water point found heading roughly away from spawn
  for (let d = 0.05; d < 0.5; d += 0.05) {
    if (!isLand(p.lat - d, p.lon + d)) { orderMove(w, p.lat - d, p.lon + d, { append: false }); break; }
  }
  setTimeScale(w, 1);
  for (const dt of chunks) stepWorld(w, dt);
  return w;
}

test('determinism: same seed and orders give an identical final state', () => {
  const chunks = Array(600).fill(0.1);
  const a = scenario(chunks), b = scenario(chunks);
  assert.equal(a.seed, b.seed, 'default seed is fixed, not time-based');
  assert.equal(hashState(a), hashState(b));
  assert.ok(a.time > 59, 'scenario actually ran');
});

test('step chunking does not change the result (60 x 1 s == 1 x 60 s == 600 x 0.1 s)', () => {
  const fine = scenario(Array(600).fill(0.1));
  const sec = scenario(Array(60).fill(1));
  const one = scenario([60]);
  const view = (w) => ({ time: +w.time.toFixed(6), x: +w.ship.x.toFixed(3), y: +w.ship.y.toFixed(3),
    heading: +w.ship.heading.toFixed(6), speed: +w.ship.speed.toFixed(6), wps: w.ship.waypoints.length });
  assert.deepEqual(view(sec), view(fine), '60 x 1 s matches 600 x 0.1 s');
  assert.deepEqual(view(one), view(fine), '1 x 60 s matches 600 x 0.1 s (sub-step cap must not drop time)');
});

test('long route inner gulf -> outer gulf goes around land and arrives', () => {
  const w = createWorld({ attack: false });
  // Put the ship in the inner gulf, stopped.
  const start = ll2xy(26.05, 55.75);
  assert.equal(isLand(26.05, 55.75), false, 'inner gulf start is water');
  Object.assign(w.ship, { x: start.x, y: start.y, speed: 0, waypoints: [], aground: false });
  assert.equal(orderMove(w, 25.0, 58.5, { append: false }), true, 'route accepted');
  const wps = w.ship.waypoints;
  assert.ok(wps.length >= 3, `route has several waypoints (got ${wps.length})`);
  // Every waypoint and every leg sampled every ~200 m must be on water.
  let prev = { x: w.ship.x, y: w.ship.y }, badLeg = null;
  for (const wp of wps) {
    const n = Math.ceil(dist(prev, wp) / 200);
    for (let i = 0; i <= n && !badLeg; i++) {
      const q = xy2ll(prev.x + (wp.x - prev.x) * i / n, prev.y + (wp.y - prev.y) * i / n);
      if (isLand(q.lat, q.lon)) badLeg = `${q.lat.toFixed(4)},${q.lon.toFixed(4)}`;
    }
    prev = wp;
  }
  assert.equal(badLeg, null, `route leg crosses land at ${badLeg}`);
  const end = ll2xy(25.0, 58.5);
  assert.ok(dist(wps[wps.length - 1], end) < 2000, 'last waypoint is the destination');

  orderSpeed(w, MAX_SPEED_KTS);
  setTimeScale(w, 120);
  let onLand = null;
  for (let f = 0; f < 60 * 60 * 20 && w.ship.waypoints.length; f++) {   // up to 20 real minutes of 60 fps frames (40 sim hours)
    stepWorld(w, 1 / 60);
    const p = shipLL(w.ship);
    if (isLand(p.lat, p.lon)) { onLand = `${p.lat.toFixed(4)},${p.lon.toFixed(4)} at t=${w.time.toFixed(0)} s`; break; }
  }
  assert.equal(onLand, null, `ship was on land: ${onLand}`);
  assert.equal(w.ship.aground, false, 'ship did not run aground');
  assert.equal(w.ship.waypoints.length, 0, `arrived (sim time ${(w.time / 3600).toFixed(1)} h)`);
  assert.ok(dist(w.ship, end) < 1500, `ended ${dist(w.ship, end).toFixed(0)} m from destination`);
});

test('src/sim does not read the wall clock or Math.random', () => {
  const banned = /Math\.random|Date\.now|performance\.now|new Date\b/;
  const offenders = [];
  for (const f of fs.readdirSync(SIM).filter((n) => n.endsWith('.js'))) {
    const lines = fs.readFileSync(path.join(SIM, f), 'utf8').split('\n');
    lines.forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '');      // ignore line comments
      if (banned.test(code)) offenders.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], 'non-deterministic calls in src/sim:\n' + offenders.join('\n'));
});

// ═══════════════════════════════════════════════════════════════
//  0.31 MISSILE DEFENCE — src/sim/combat.js, firecontrol.js and the
//  combat side of world.js (waves, interceptors, hull, time cap).
// ═══════════════════════════════════════════════════════════════
const combat = await load('combat.js');
const fcMod = await load('firecontrol.js');
const { advanceWorld, resetWorld, worldHash } = worldMod;
const { SM2, MAGAZINE, HULL, COMBAT_MAX_SCALE, HIT_RADIUS, WAVES, THREAT_TYPES,
  orderFire, engagedCount, threatById, realDist } = combat;
const { mapScaleAtY } = geo;

// Drive stepWorld like the game does (real-time frames of up to 0.1 s at
// whatever time scale is current) until exactly `target` ticks have run.
// Each call asks for no more ticks than are left, so a frame cut short by
// a time-scale drop never makes the run overshoot.
function stepWorldTo(w, target) {
  let calls = 0;
  while (w.ticks < target) {
    const k = Math.min(target - w.ticks, Math.max(1, Math.round((0.1 * w.timeScale) / STEP)));
    stepWorld(w, ((k - w.acc) * STEP) / w.timeScale);
    if (++calls > 1e7) throw new Error('stepWorldTo did not converge');
  }
  return calls;
}

const drain = (w) => { const e = w.events.slice(); w.events.length = 0; return e; };

// Fire one SM-2 at every detected threat that has nothing on it.
function autoFire(w) {
  const ids = w.combat.threats.filter((t) => t.detected && engagedCount(w.combat, t.id) === 0).map((t) => t.id);
  if (ids.length) orderFire(w, ids);
}

// Play a whole game with autoFire, checking every `slice` sim seconds.
function autoPlay(seed, { slice = 0.1, limit = 4000 } = {}) {
  const w = createWorld({ seed });
  const counts = {};
  while (!w.combat.over && w.time < limit) {
    autoFire(w);
    advanceWorld(w, slice);
    for (const e of drain(w)) counts[e.type] = (counts[e.type] || 0) + 1;
  }
  return { w, counts, used: MAGAZINE - w.combat.magazine };
}

// Put one inbound missile on a quiet-sea world, `range` real metres out on
// true bearing `brgDeg`. Same shape as combat.spawnWave makes.
function addThreat(w, { type = 'cruise', brgDeg = 0, range = 20000, detected = true } = {}) {
  const c = w.combat, ship = w.ship, s = mapScaleAtY(ship.y), b = brgDeg * Math.PI / 180;
  const x = ship.x + Math.sin(b) * range * s, y = ship.y + Math.cos(b) * range * s;
  const t = { id: c.nextId++, track: c.nextTrack++, type, label: THREAT_TYPES[type].label, x, y,
    heading: Math.atan2(ship.x - x, ship.y - y), speed: THREAT_TYPES[type].speed, detected, wave: 1 };
  c.threats.push(t);
  return t;
}

// Real-metre position of b relative to a.
const rel = (a, b) => { const s = mapScaleAtY(a.y); return { x: (b.x - a.x) / s, y: (b.y - a.y) / s }; };
function segMin(p0, p1) {
  const dx = p1.x - p0.x, dy = p1.y - p0.y, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, -(p0.x * dx + p0.y * dy) / L)) : 0;
  return Math.hypot(p0.x + dx * t, p0.y + dy * t);
}

// Step one tick at a time and check every interceptor: no NaN, no age past
// maxFlight, never swept through its target's kill radius without the step
// ending inside it, and every one that disappears has an intercept/miss/abort.
function stepChecked(w, seconds, onStep) {
  const n = Math.round(seconds / STEP);
  const report = { tunnels: 0, unresolved: 0, nan: 0, maxAge: 0, events: [] };
  for (let i = 0; i < n && !w.combat.over; i++) {
    if (onStep) onStep(w);
    const before = new Map(w.combat.interceptors.map((m) => {
      const t = threatById(w.combat, m.targetId);
      return [m.id, { track: m.track, r: t ? rel(m, t) : null }];
    }));
    advanceWorld(w, STEP);
    const ev = drain(w);
    report.events.push(...ev);
    const resolved = new Set(ev.filter((e) => ['intercept', 'miss', 'abort'].includes(e.type)).map((e) => e.track));
    const alive = new Set();
    for (const m of w.combat.interceptors) {
      alive.add(m.id);
      report.maxAge = Math.max(report.maxAge, m.age);
      if (!Number.isFinite(m.x) || !Number.isFinite(m.y) || !Number.isFinite(m.heading)) report.nan++;
      const t = threatById(w.combat, m.targetId), b = before.get(m.id);
      if (!t || !b || !b.r) continue;
      const a = rel(m, t);
      if (segMin(b.r, a) <= SM2.killRadius && Math.hypot(a.x, a.y) > SM2.killRadius) report.tunnels++;
    }
    for (const t of w.combat.threats) if (!Number.isFinite(t.x) || !Number.isFinite(t.y)) report.nan++;
    for (const [id, b] of before) if (!alive.has(id) && !resolved.has(b.track)) report.unresolved++;
  }
  return report;
}

// ── Waves ──────────────────────────────────────────────────────

test('combat: createWorld({attack:false}) stays quiet for hours', () => {
  const w = createWorld({ attack: false });
  for (let h = 0; h < 4; h++) {
    advanceWorld(w, 3600);
    assert.equal(w.combat.threats.length, 0, `no threats after ${h + 1} h`);
  }
  assert.equal(w.combat.wave, 0);
  assert.equal(w.combat.stats.threats, 0);
  assert.equal(w.events.filter((e) => e.type === 'detected').length, 0);
  assert.equal(w.combat.over, null);
});

test('combat: default world detects wave 1 at about 420-430 s', () => {
  const w = createWorld();
  assert.equal(w.combat.attack, true);
  assert.equal(w.ship.hull, HULL);
  assert.equal(w.combat.magazine, MAGAZINE);
  let at = null;
  for (let i = 0; i < 600 * 30 && at === null; i++) {
    advanceWorld(w, STEP);
    const d = drain(w).find((e) => e.type === 'detected');
    if (d) { at = d.time; assert.equal(d.wave, 1); assert.equal(d.count, WAVES[0].groups[0].count); }
  }
  assert.ok(at !== null, 'wave 1 detected within 600 s');
  assert.ok(at >= 420 && at <= 430, `wave 1 detected at ${at.toFixed(1)} s`);
  // Same across seeds (the jitter is only a few seconds).
  for (const seed of [1, 7, 99, 2024]) {
    const v = createWorld({ seed });
    let t = null;
    while (t === null && v.time < 600) { advanceWorld(v, 0.5); const d = drain(v).find((e) => e.type === 'detected'); if (d) t = d.time; }
    assert.ok(t >= 420 && t <= 431, `seed ${seed}: wave 1 at ${t}`);
  }
});

test('combat: a ship that does nothing is hit three times and lost', () => {
  const w = createWorld();
  const hits = [];
  let lostEv = null;
  while (!w.combat.over && w.time < 3000) {
    advanceWorld(w, 1);
    for (const e of drain(w)) {
      if (e.type === 'shipHit') hits.push(e.hull);
      if (e.type === 'shipLost') lostEv = e;
    }
  }
  assert.deepEqual(hits, [2, 1, 0], 'hull counts down 3 -> 0');
  assert.equal(w.ship.hull, 0);
  assert.equal(w.combat.over, 'lost');
  assert.equal(w.ship.lost, true);
  assert.ok(lostEv, 'shipLost event');
  assert.equal(w.combat.threats.length, 0, 'no threats left after the loss');
  assert.equal(w.ship.speed, 0);
  // Orders are refused afterwards and nothing more happens.
  assert.equal(orderMove(w, 25.9, 56.0), false, 'move refused when lost');
  assert.equal(orderFire(w, [1, 2, 3]), 0, 'fire refused when lost');
  const p = { x: w.ship.x, y: w.ship.y };
  advanceWorld(w, 1800);
  assert.equal(w.combat.threats.length, 0, 'no new waves after the loss');
  assert.equal(drain(w).filter((e) => e.type === 'detected' || e.type === 'shipHit').length, 0);
  assert.deepEqual({ x: w.ship.x, y: w.ship.y }, p, 'wreck does not move');
});

test('combat: auto-player wins all waves with no hits on the default seed', () => {
  const { w, counts, used } = autoPlay(144);
  assert.equal(w.combat.over, 'won');
  assert.equal(w.combat.wave, WAVES.length);
  assert.equal(w.combat.stats.hits, 0);
  assert.equal(w.ship.hull, HULL);
  assert.equal(counts.allClear, 1);
  assert.equal(counts.waveClear, WAVES.length - 1);
  assert.ok(used <= MAGAZINE);
  console.log(`# default seed: won in ${w.time.toFixed(0)} s, ${used}/${MAGAZINE} SM-2 used, ${w.combat.stats.missed} misses`);
});

test('combat: auto-player survives across many seeds (balance report)', () => {
  const N = 100, used = [], lost = [], hitSeeds = [];
  for (let seed = 1; seed <= N; seed++) {
    const r = autoPlay(seed);
    used.push(r.used);
    if (r.w.combat.over !== 'won') lost.push(seed);
    if (r.w.combat.stats.hits) hitSeeds.push(seed);
  }
  used.sort((a, b) => a - b);
  const q = (p) => used[Math.floor(p * (N - 1))];
  console.log(`# ${N} seeds: SM-2 used min ${used[0]} / median ${q(0.5)} / p90 ${q(0.9)} / max ${used[N - 1]} of ${MAGAZINE}; ` +
    `lost: [${lost.join(', ')}]; seeds with hits: [${hitSeeds.join(', ')}]`);
  assert.ok(N - lost.length >= 20, 'survives at least 20 seeds');
  assert.ok(lost.length <= N * 0.02, `loses at most 2% of seeds (lost ${lost.length})`);
});

// ── Determinism ────────────────────────────────────────────────

test('combat: same seed + orders => same worldHash in one go, slices or stepWorld', () => {
  const T = 1100;   // covers several waves hitting a passive ship
  const order = (w) => { orderSpeed(w, 18); assert.ok(orderMove(w, 25.9, 56.0)); };
  const a = createWorld({ seed: 7 }); order(a); advanceWorld(a, T);
  const b = createWorld({ seed: 7 }); order(b); for (let i = 0; i < T; i++) advanceWorld(b, 1);
  const c = createWorld({ seed: 7 }); order(c); for (let i = 0; i < T * 30; i++) advanceWorld(c, STEP);
  const d = createWorld({ seed: 7 }); order(d); setTimeScale(d, 20);
  stepWorldTo(d, T * 30);                                   // 0.1 s frames at x20, then x5
  assert.equal(d.ticks, T * 30, 'stepWorld covered exactly the same ticks');
  assert.equal(d.timeScale, COMBAT_MAX_SCALE, 'combat cut the time scale on the way');
  assert.ok(a.combat.stats.threats > 0, 'scenario actually had threats');
  assert.equal(b.ticks, a.ticks); assert.equal(c.ticks, a.ticks);
  assert.equal(worldHash(b), worldHash(a), 'slices');
  assert.equal(worldHash(c), worldHash(a), 'single ticks');
  assert.equal(worldHash(d), worldHash(a), 'stepWorld at x20/x5');
});

test('combat: replay with firing is identical at different time scales; seeds differ', () => {
  // Fire decisions every simulated second, so all variants decide at the same ticks.
  const run = (seed, mode) => {
    const w = createWorld({ seed });
    if (mode === 'scaled') setTimeScale(w, 120);
    while (!w.combat.over && w.ticks < 1500 * 30) {
      autoFire(w);
      if (mode === 'one') advanceWorld(w, 1);
      else if (mode === 'ticks') for (let i = 0; i < 30; i++) advanceWorld(w, STEP);
      else stepWorldTo(w, w.ticks + 30);
      w.events.length = 0;
    }
    return w;
  };
  const h1 = worldHash(run(11, 'one'));
  assert.equal(worldHash(run(11, 'ticks')), h1, 'tick slices');
  assert.equal(worldHash(run(11, 'scaled')), h1, 'stepWorld from x120 (capped by combat)');
  const other = new Set([12, 13, 14].map((s) => worldHash(run(s, 'one'))));
  assert.ok(!other.has(h1), 'different seeds give different results');
  assert.equal(other.size, 3);
});

// ── Interceptors ───────────────────────────────────────────────

test('combat: SM-2 kill rate is near SM2.pk over many single engagements', () => {
  let kills = 0, misses = 0, aborts = 0, n = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const w = createWorld({ seed, attack: false });
    const t = addThreat(w, { brgDeg: (seed * 37) % 360, range: 25000 });
    assert.equal(orderFire(w, [t.id]), 1);
    const r = stepChecked(w, 60);
    const ev = r.events;
    const k = ev.filter((e) => e.type === 'intercept').length, m = ev.filter((e) => e.type === 'miss').length;
    kills += k; misses += m; aborts += ev.filter((e) => e.type === 'abort').length; n++;
    assert.equal(k + m, 1, `seed ${seed}: exactly one intercept or miss`);
    assert.equal(w.combat.interceptors.length, 0, 'interceptor gone');
    assert.equal(r.nan + r.tunnels + r.unresolved, 0);
  }
  const rate = kills / (kills + misses);
  console.log(`# Pk over ${n} engagements: ${rate.toFixed(3)} (SM2.pk ${SM2.pk}), aborts ${aborts}`);
  assert.equal(aborts, 0);
  assert.ok(Math.abs(rate - SM2.pk) < 0.06, `kill rate ${rate.toFixed(3)}`);
});

test('combat: rounds for a dead target abort / are not spent', () => {
  const w = createWorld({ seed: 3, attack: false });
  const t = addThreat(w, { range: 30000 });
  assert.equal(orderFire(w, Array(30).fill(t.id)), 30, '30 rounds queued at one target');
  assert.equal(engagedCount(w.combat, t.id), 30);
  const r = stepChecked(w, 60);
  const ev = r.events;
  const killedAt = ev.find((e) => e.type === 'intercept');
  assert.ok(killedAt, 'target killed');
  assert.equal(threatById(w.combat, t.id), null);
  const launches = ev.filter((e) => e.type === 'launch').length;
  const resolvedByHit = ev.filter((e) => e.type === 'intercept' || e.type === 'miss').length;
  const aborts = ev.filter((e) => e.type === 'abort').length;
  assert.ok(launches < 30, `only ${launches} launched, the rest stayed in the magazine`);
  assert.equal(w.combat.magazine, MAGAZINE - launches, 'magazine only charged for launches');
  assert.equal(w.combat.stats.fired, launches);
  assert.equal(w.combat.queue.length, 0, 'queue cleared');
  assert.equal(w.combat.interceptors.length, 0, 'no interceptor left flying');
  assert.equal(resolvedByHit + aborts, launches, 'every launched round ended in intercept, miss or abort');
  assert.ok(aborts >= 1, 'rounds in the air when the target died aborted');
  assert.equal(r.unresolved + r.nan + r.tunnels, 0);
});

test('combat: orderFire refuses unknown and undetected ids, stops at an empty magazine', () => {
  const w = createWorld({ attack: false });
  assert.equal(orderFire(w, [9999]), 0, 'unknown id');
  const hidden = addThreat(w, { range: 70000, detected: false });
  assert.equal(orderFire(w, [hidden.id]), 0, 'undetected id');
  assert.equal(drain(w).length, 0, 'refusals are silent');
  const ts = [0, 90, 180].map((b) => addThreat(w, { brgDeg: b, range: 30000 }));
  w.combat.magazine = 2;
  assert.equal(orderFire(w, ts.map((t) => t.id)), 2, 'only two rounds left');
  assert.equal(drain(w).filter((e) => e.type === 'empty').length, 1, "one 'empty' event");
  assert.equal(orderFire(w, [ts[2].id]), 0, 'nothing left to queue');
  assert.equal(drain(w).filter((e) => e.type === 'empty').length, 1);
  advanceWorld(w, 5);
  assert.equal(w.combat.magazine, 0);
  assert.ok(w.combat.magazine >= 0);
});

test('combat: nothing flies forever and positions stay finite (full games)', () => {
  for (const seed of [1, 2, 144]) {
    const w = createWorld({ seed });
    const r = stepChecked(w, 1500, autoFire);
    assert.equal(r.nan, 0, `seed ${seed}: NaN positions`);
    assert.equal(r.tunnels, 0, `seed ${seed}: interceptor swept through its target unnoticed`);
    assert.equal(r.unresolved, 0, `seed ${seed}: interceptor vanished without an event`);
    assert.ok(r.maxAge <= SM2.maxFlight + STEP, `seed ${seed}: max interceptor age ${r.maxAge}`);
    assert.equal(w.combat.over, 'won');
  }
});

test('combat: a fast missile is never tunnelled through (intercept or miss, early or late launch)', () => {
  let outcomes = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const w = createWorld({ seed, attack: false });
    orderSpeed(w, 30); assert.ok(orderMove(w, 25.95, 55.95));   // ship moving too
    advanceWorld(w, 60);
    const range = seed % 3 === 0 ? 9000 : seed % 3 === 1 ? 25000 : 50000;
    const t = addThreat(w, { type: 'fast', brgDeg: (seed * 53) % 360, range });
    assert.equal(t.speed, 680);
    orderFire(w, [t.id]);
    const r = stepChecked(w, 120);
    assert.equal(r.tunnels + r.unresolved + r.nan, 0, `seed ${seed} range ${range}`);
    const ends = r.events.filter((e) => e.type === 'intercept' || e.type === 'miss').length;
    const hit = r.events.some((e) => e.type === 'shipHit');
    assert.ok(ends === 1 || hit, `seed ${seed}: resolved (intercept/miss ${ends}, hit ${hit})`);
    if (ends === 1) outcomes++;
  }
  assert.ok(outcomes >= 50, `most fast engagements resolve before impact (${outcomes}/60)`);
});

test('combat: an inbound missile cannot pass the ship without a hit', () => {
  for (const type of ['cruise', 'fast']) {
    for (const brg of [0, 45, 90, 135, 180, 225, 270, 315]) {
      const w = createWorld({ attack: false });
      orderSpeed(w, 30); assert.ok(orderMove(w, 25.95, 55.95));
      advanceWorld(w, 60);                                     // ship at speed
      const t = addThreat(w, { type, brgDeg: brg, range: 12000 });
      let prev = Infinity, hit = null;
      for (let i = 0; i < 120 * 30 && !hit; i++) {
        advanceWorld(w, STEP);
        hit = drain(w).find((e) => e.type === 'shipHit');
        if (hit) break;
        const d = realDist(t.x, t.y, w.ship.x, w.ship.y);
        assert.ok(d > HIT_RADIUS, `${type} ${brg}: inside hit radius without a hit`);
        assert.ok(d < prev, `${type} ${brg}: range kept closing`);
        prev = d;
      }
      assert.ok(hit, `${type} from ${brg}: hit registered`);
      assert.equal(hit.hull, HULL - 1);
      assert.equal(threatById(w.combat, t.id), null);
    }
  }
});

// ── Time scale ─────────────────────────────────────────────────

test('combat: time compression is capped while missiles are inbound', () => {
  const w = createWorld({ attack: false });
  assert.equal(setTimeScale(w, 120), 120, 'quiet sea allows x120');
  addThreat(w, { range: 30000 });
  assert.equal(setTimeScale(w, 120), COMBAT_MAX_SCALE, 'x120 refused with a threat inbound');
  assert.equal(COMBAT_MAX_SCALE, 5);
  assert.equal(w.timeScale, 5);
  // Detection drops x20 to x5 by itself.
  const v = createWorld();
  setTimeScale(v, 20);
  assert.equal(v.timeScale, 20);
  let det = false;
  while (!det && v.time < 600) { stepWorld(v, 0.05); det = drain(v).some((e) => e.type === 'detected'); }
  assert.ok(det, 'wave detected');
  assert.equal(v.timeScale, COMBAT_MAX_SCALE, 'dropped to x5 on detection');
  // And back up once the wave is gone.
  v.combat.threats.length = 0;
  assert.equal(setTimeScale(v, 120), 120);
});

// ── Fire control ───────────────────────────────────────────────

test('firecontrol: dwell locks after LOCK_TIME; leaving early resets', () => {
  const { createFireControl, updateHover, hoverProgress, LOCK_TIME } = fcMod;
  assert.equal(LOCK_TIME, 0.5);
  const fc = createFireControl();
  assert.equal(updateHover(fc, 5, 0.1), 'start');
  assert.ok(Math.abs(hoverProgress(fc) - 0.2) < 1e-9);
  assert.equal(updateHover(fc, 5, 0.2), null);
  assert.equal(updateHover(fc, 0, 0.1), null, 'cursor left');
  assert.equal(hoverProgress(fc), 0, 'progress reset');
  assert.equal(updateHover(fc, 5, 0.3), 'start', 'dwell restarts from zero');
  assert.equal(updateHover(fc, 5, 0.1), null, '0.4 s: not yet');
  assert.equal(updateHover(fc, 5, 0.1), 'locked', '0.5 s: locked');
  assert.deepEqual(fc.locked, [5]);
  // Switching to another missile mid-dwell starts over on that one.
  updateHover(fc, 6, 0.4);
  assert.equal(updateHover(fc, 7, 0.1), 'start');
  assert.equal(updateHover(fc, 7, 0.3), null);
  assert.ok(!fc.locked.includes(6));
});

test('firecontrol: an already-locked id does not relock', () => {
  const { createFireControl, updateHover, hoverProgress } = fcMod;
  const fc = createFireControl();
  updateHover(fc, 5, 0.6);
  assert.deepEqual(fc.locked, [5]);
  for (let i = 0; i < 20; i++) assert.equal(updateHover(fc, 5, 0.1), null);
  assert.deepEqual(fc.locked, [5], 'still exactly one lock');
  assert.equal(hoverProgress(fc), 0);
});

test("firecontrol: cap of 4 gives 'full' then 'capped' exactly once per dwell", () => {
  const { createFireControl, updateHover, LOCK_CAP } = fcMod;
  assert.equal(LOCK_CAP, 4);
  const fc = createFireControl();
  const got = [1, 2, 3, 4].map((id) => updateHover(fc, id, 0.6));
  assert.deepEqual(got, ['locked', 'locked', 'locked', 'full']);
  const seq = [];
  for (let i = 0; i < 30; i++) seq.push(updateHover(fc, 9, 0.1));
  assert.equal(seq.filter((e) => e === 'capped').length, 1, `one 'capped' per dwell: ${seq.join(',')}`);
  assert.equal(seq[0], 'capped');
  assert.equal(fc.locked.length, 4, 'no fifth lock');
  updateHover(fc, 0, 0.1);                         // leave
  assert.equal(updateHover(fc, 9, 0.1), 'capped', 'new dwell reports capped again');
  assert.equal(updateHover(fc, 10, 0.1), 'capped', 'moving to another missile is a new dwell');
});

test('firecontrol: toggleLock / unlock / clearLocks / pruneLocks', () => {
  const { createFireControl, toggleLock, unlock, clearLocks, pruneLocks, updateHover } = fcMod;
  const fc = createFireControl();
  assert.equal(toggleLock(fc, 1), 'locked');
  assert.equal(toggleLock(fc, 1), 'unlocked');
  assert.deepEqual(fc.locked, []);
  ['locked', 'locked', 'locked', 'full'].forEach((r, i) => assert.equal(toggleLock(fc, i + 1), r));
  assert.equal(toggleLock(fc, 5), 'capped');
  assert.equal(toggleLock(fc, 2), 'unlocked', 'unlocking works when full');
  assert.equal(unlock(fc, 2), false, 'already unlocked');
  assert.equal(unlock(fc, 3), true);
  assert.deepEqual(fc.locked, [1, 4]);
  updateHover(fc, 7, 0.2);
  pruneLocks(fc, (id) => id !== 4 && id !== 7);
  assert.deepEqual(fc.locked, [1], 'dead lock dropped');
  assert.equal(fc.hoverId, 0, 'hover on a dead missile dropped');
  assert.equal(clearLocks(fc), 1);
  assert.deepEqual(fc.locked, []);
  assert.equal(fc.hoverTime, 0);
});

// ── Reset ──────────────────────────────────────────────────────

test('resetWorld gives a fresh state on the same object', () => {
  const w = createWorld({ seed: 5 });
  const ref = w;
  orderMove(w, 25.9, 56.0);
  advanceWorld(w, 1200);                 // waves have hit a passive ship by now
  assert.ok(w.ship.hull < HULL);
  const out = resetWorld(w, { seed: 5 });
  assert.equal(out, ref, 'same object returned');
  assert.equal(w.time, 0); assert.equal(w.ticks, 0);
  assert.equal(w.ship.hull, HULL); assert.equal(w.ship.lost, false);
  assert.equal(w.ship.waypoints.length, 0);
  assert.equal(w.combat.threats.length + w.combat.interceptors.length + w.combat.queue.length, 0);
  assert.equal(w.combat.magazine, MAGAZINE); assert.equal(w.combat.over, null); assert.equal(w.combat.wave, 0);
  assert.equal(w.events.length, 0);
  assert.equal(worldHash(w), worldHash(createWorld({ seed: 5 })), 'identical to a new world');
  resetWorld(w);
  assert.equal(w.seed, 6, 'default reset moves to the next seed');
});

test('resetWorld keeps the attack setting', () => {
  const w = createWorld({ attack: false });
  resetWorld(w);
  assert.equal(w.combat.attack, false, 'quiet sea stays quiet');
  advanceWorld(w, 1800);
  assert.equal(w.combat.threats.length, 0);
  resetWorld(w, { attack: true });
  assert.equal(w.combat.attack, true, 'explicit attack: true');
  resetWorld(w);
  assert.equal(w.combat.attack, true, 'and kept on the next reset');
});

test('combat: an undetected wave does not cap time compression', () => {
  const w = createWorld();
  advanceWorld(w, 421);                          // wave 1 spawned, not yet on radar
  assert.equal(w.combat.threats.length, 1);
  assert.equal(w.combat.threats[0].detected, false);
  assert.equal(setTimeScale(w, 120), 120, 'hidden wave: x120 allowed');
  setTimeScale(w, 1);
  while (!w.combat.threats[0].detected) advanceWorld(w, STEP);
  assert.equal(setTimeScale(w, 120), COMBAT_MAX_SCALE, 'once seen: capped');
});

test('combat: at x120 the frame stops on the tick that detects a missile', () => {
  for (const seed of [1, 2, 3, 144, 999]) {
    const w = createWorld({ seed });
    setTimeScale(w, 120);
    let det = null, ran = 0;
    while (!det && w.time < 600) {
      const before = w.ticks;
      ran = stepWorld(w, 0.1);                   // a full 0.1 s frame = 360 ticks at x120
      assert.equal(ran, w.ticks - before, 'returns the ticks run');
      det = drain(w).find((e) => e.type === 'detected');
      if (!det) assert.equal(ran, 360);
    }
    assert.ok(det, `seed ${seed}: detected`);
    assert.ok(ran < 360, `seed ${seed}: frame cut short (${ran} ticks)`);
    assert.ok(Math.abs(w.time - det.time) < STEP / 2, `seed ${seed}: no tick after the detecting tick (${(w.time - det.time).toFixed(3)} s)`);
    assert.equal(w.timeScale, COMBAT_MAX_SCALE);
    assert.equal(w.acc, 0, 'leftover frame time dropped');
    assert.equal(stepWorld(w, 0.1), 15, 'next frame runs at x5 (15 ticks)');
  }
});
