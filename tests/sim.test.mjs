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
//  0.32 adds attack boats, the 5-inch gun, the fall-back order and the
//  win by reaching the fleet. BALANCE=1 runs the long balance report
//  (BALANCE_SEEDS=n, default 30) instead of the short one.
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
  orderFire, engagedCount, threatById, realDist,
  GUN, SURFACE_RANGE, RADAR_RANGE, BOAT_HIT_RADIUS, SURFACE_MAX_SCALE, FLEET, OPENING,
  gunHitChance, gunBears, shellsOn, beginFallback, fleetDistance, maxTimeScale } = combat;
const { mapScaleAtY, isLandXY } = geo;
const { orderMoveXY } = worldMod;
const navMod = await load('nav.js');
const NM = 1852;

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

// The auto-player's hands. Fires one SM-2 at every detected missile with
// nothing on it, a gun burst at every boat inside `gunFrom` that the gun
// bears on and has nothing on it, and once the fall-back order is given
// sails for the fleet at `speed` knots.
//   sensible: gunFrom 10 km, checks every 1 s
//   sloppy:   gunFrom 24 km (maximum range, poor odds), checks every 3 s
const POLICY = {
  sensible: { gunFrom: 10000, react: 1, speed: 30 },
  sloppy: { gunFrom: 24000, react: 3, speed: 30 }
};
function autoFire(w, { gunFrom = 10000, speed = 30, flee = true } = {}) {
  const c = w.combat, ship = w.ship;
  if (c.over) return;
  if (flee && c.phase === 'fallback' && !ship.waypoints.length) { orderSpeed(w, speed); orderMoveXY(w, c.fleet.x, c.fleet.y); }
  const air = c.threats.filter((t) => t.detected && t.kind === 'air' && engagedCount(c, t.id) === 0).map((t) => t.id);
  if (air.length) orderFire(w, air, 'sm2');
  const range = (t) => realDist(t.x, t.y, ship.x, ship.y);
  const boats = c.threats.filter((t) => t.detected && t.kind === 'surface' && range(t) <= gunFrom &&
    gunBears(w, t) === 'ok' && shellsOn(c, t.id) === 0).sort((a, b) => range(a) - range(b)).map((t) => t.id);
  if (boats.length) orderFire(w, boats, 'gun');
}

// Play the whole mission, deciding every `react` sim seconds.
function autoPlay(seed, policy = POLICY.sensible, { limit = 7000, untilPhase = null } = {}) {
  const w = createWorld({ seed });
  const counts = {};
  while (!w.combat.over && w.time < limit) {
    if (untilPhase && w.combat.phase === untilPhase) break;
    autoFire(w, policy);
    advanceWorld(w, policy.react);
    for (const e of drain(w)) counts[e.type] = (counts[e.type] || 0) + 1;
  }
  return { w, counts, used: MAGAZINE - w.combat.magazine, gun: GUN.rounds - w.combat.gunRounds };
}

// Put one inbound missile on a quiet-sea world, `range` real metres out on
// true bearing `brgDeg`. Same shape as combat.spawnWave makes.
function addThreat(w, { type = 'cruise', brgDeg = 0, range = 20000, detected = true, at = null } = {}) {
  const c = w.combat, ship = w.ship, s = mapScaleAtY(ship.y), b = brgDeg * Math.PI / 180;
  const x = at ? at.x : ship.x + Math.sin(b) * range * s, y = at ? at.y : ship.y + Math.cos(b) * range * s;
  const kind = THREAT_TYPES[type].kind;
  const t = { id: c.nextId++, track: c.nextTrack++, type, kind, label: THREAT_TYPES[type].label, x, y,
    heading: Math.atan2(ship.x - x, ship.y - y), speed: THREAT_TYPES[type].speed, detected, wave: 1 };
  if (kind === 'surface') Object.assign(t, { path: null, replan: 0, weave: 0 });
  c.threats.push(t);
  return t;
}
const addBoat = (w, o = {}) => addThreat(w, { type: 'boat', ...o });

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
  assert.equal(w.combat.phase, 'defend');
  assert.equal(w.combat.fleet, null);
  // Even after a manual fall-back order, a quiet sea sends nothing.
  assert.equal(beginFallback(w), true);
  advanceWorld(w, 6 * 3600);
  assert.equal(w.combat.threats.length, 0, 'nothing after 6 h in fallback');
  assert.equal(w.combat.wave, OPENING, 'no wave beyond the skipped opening');
  assert.equal(w.combat.stats.threats + w.combat.stats.boats, 0);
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

test('combat: the opening is three missile-only waves, then the fall-back order', () => {
  assert.equal(OPENING, 3);
  assert.equal(WAVES.length, 6);
  for (let i = 0; i < OPENING; i++) assert.ok(WAVES[i].groups.every((g) => !g.type || THREAT_TYPES[g.type].kind === 'air'), `wave ${i + 1} is missiles only`);
  for (let i = OPENING; i < WAVES.length; i++) assert.ok(WAVES[i].groups.some((g) => g.type === 'boat'), `wave ${i + 1} has boats`);
  const { w, counts } = autoPlay(144, POLICY.sensible, { untilPhase: 'fallback' });
  assert.equal(w.combat.phase, 'fallback');
  assert.equal(w.combat.wave, OPENING, 'fall-back order comes after the opening, before wave 4');
  assert.equal(counts.waveClear, OPENING);
  assert.equal(counts.orders, 1);
  assert.equal(w.combat.stats.boats, 0, 'no boats in the opening');
  assert.equal(w.combat.over, null, 'beating the opening does not end the game');
});

test('combat: sensible auto-player wins the mission on the default seed by reaching the fleet', () => {
  const { w, counts, used, gun } = autoPlay(144, POLICY.sensible);
  assert.equal(w.combat.over, 'won');
  assert.equal(counts.fleetReached, 1, 'won by fleetReached');
  assert.ok(fleetDistance(w) <= FLEET.radius + 1, 'ship is inside the fleet zone');
  assert.equal(w.ship.hull, HULL, 'no hits');
  assert.ok(w.combat.stats.boats > 0 && w.combat.stats.boatsKilled > 0, 'boats came and some were sunk');
  console.log(`# default seed (sensible): won at ${w.time.toFixed(0)} s, hull ${w.ship.hull}/${HULL}, SM-2 ${used}/${MAGAZINE}, ` +
    `gun ${gun}/${GUN.rounds}, boats sunk ${w.combat.stats.boatsKilled}/${w.combat.stats.boats}, waves ${w.combat.wave}/${WAVES.length}`);
});

test('combat: the opening survives across many seeds (cheap balance check)', () => {
  const N = 60, used = [], lost = [];
  for (let seed = 1; seed <= N; seed++) {
    const r = autoPlay(seed, POLICY.sensible, { untilPhase: 'fallback' });
    used.push(r.used);
    if (r.w.combat.over === 'lost' || r.w.combat.phase !== 'fallback') lost.push(seed);
  }
  used.sort((a, b) => a - b);
  console.log(`# opening, ${N} seeds: SM-2 used min ${used[0]} / median ${used[N >> 1]} / max ${used[N - 1]} of ${MAGAZINE}; failed: [${lost.join(', ')}]`);
  assert.deepEqual(lost, [], 'every seed reaches the fall-back order');
});

// Full mission balance. Short by default (a few seeds); BALANCE=1 for the report.
function balance(policy, seeds) {
  const rows = seeds.map((seed) => { const r = autoPlay(seed, policy); return { seed, over: r.w.combat.over, lostTo: r.w.combat.lostTo, hull: r.w.ship.hull, sm2: r.used, gun: r.gun, sunk: r.w.combat.stats.boatsKilled, boats: r.w.combat.stats.boats, time: r.w.time }; });
  const pick = (k) => { const a = rows.map((r) => r[k]).sort((x, y) => x - y); return `${a[0]}/${a[a.length >> 1]}/${a[a.length - 1]}`; };
  const hull = {}; for (const r of rows) hull[r.hull] = (hull[r.hull] || 0) + 1;
  const lost = rows.filter((r) => r.over !== 'won');
  return { rows, lost, line: `won ${rows.length - lost.length}/${rows.length}; hull left ${JSON.stringify(hull)}; SM-2 min/med/max ${pick('sm2')}; ` +
    `gun ${pick('gun')}; boats sunk ${pick('sunk')} of ${pick('boats')}; time ${pick('time')} s; lost: [${lost.map((r) => `${r.seed}:${r.lostTo}`).join(', ')}]` };
}
const BAL_N = process.env.BALANCE ? Number(process.env.BALANCE_SEEDS || 30) : 4;
const BAL_SEEDS = Array.from({ length: BAL_N }, (_, i) => i + 1);

test(`combat: full-mission balance, sensible policy (${BAL_N} seeds)`, () => {
  const b = balance(POLICY.sensible, BAL_SEEDS);
  console.log('# sensible: ' + b.line);
  assert.ok(b.lost.length <= Math.floor(BAL_N * 0.1), 'sensible play wins at least 90%');
  for (const r of b.rows) if (r.over === 'won') assert.ok(r.sm2 <= MAGAZINE && r.gun <= GUN.rounds);
});

test(`combat: full-mission balance, sloppy policy (${BAL_N} seeds, report only)`, () => {
  const b = balance(POLICY.sloppy, BAL_SEEDS);
  console.log('# sloppy: ' + b.line);
  for (const r of b.rows) assert.ok(r.over === 'won' || r.over === 'lost', `seed ${r.seed} finished (${r.over})`);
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
    const r = stepChecked(w, 1500, (v) => { if (v.ticks % 30 === 0) autoFire(v); });
    assert.equal(r.nan, 0, `seed ${seed}: NaN positions`);
    assert.equal(r.tunnels, 0, `seed ${seed}: interceptor swept through its target unnoticed`);
    assert.equal(r.unresolved, 0, `seed ${seed}: interceptor vanished without an event`);
    assert.ok(r.maxAge <= SM2.maxFlight + STEP, `seed ${seed}: max interceptor age ${r.maxAge}`);
    assert.notEqual(w.combat.over, 'lost', `seed ${seed}: auto-player lost`);
    for (const sh of w.combat.shells) assert.ok(Number.isFinite(sh.x) && Number.isFinite(sh.y), 'shell positions finite');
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

// ═══════════════════════════════════════════════════════════════
//  0.32 ATTACK BOATS — surface contacts, the 5-inch gun, the
//  fall-back order and the win by reaching the fleet.
// ═══════════════════════════════════════════════════════════════

// Tick by tick until `pred(w, events)` is true or `seconds` run out.
function runUntil(w, seconds, pred) {
  const n = Math.round(seconds / STEP), all = [];
  for (let i = 0; i < n; i++) {
    advanceWorld(w, STEP);
    const ev = drain(w);
    all.push(...ev);
    if (pred && pred(w, ev)) return { done: true, events: all };
  }
  return { done: false, events: all };
}
const shipDist = (w, t) => realDist(t.x, t.y, w.ship.x, w.ship.y);
const types = (evs, type) => evs.filter((e) => e.type === type);

// ── Boats: detection, movement, ramming ─────────────────────────

test('boats: constants', () => {
  assert.equal(THREAT_TYPES.boat.kind, 'surface');
  assert.ok(Math.abs(THREAT_TYPES.boat.speed - 45 * KTS) < 1e-6, 'boat 45 kts');
  assert.equal(THREAT_TYPES.cruise.kind, 'air'); assert.equal(THREAT_TYPES.fast.kind, 'air');
  assert.equal(SURFACE_RANGE, 22000); assert.equal(BOAT_HIT_RADIUS, 220);
  assert.equal(GUN.burst, 3); assert.equal(GUN.interval, 1.5); assert.equal(GUN.rounds, 240);
  assert.equal(GUN.range, 24000);
});

test('boats: seen at SURFACE_RANGE and not before; missiles still at RADAR_RANGE', () => {
  const w = createWorld({ attack: false });
  const b = addBoat(w, { brgDeg: 200, range: 30000, detected: false });
  const m = addThreat(w, { brgDeg: 20, range: 70000, detected: false });
  w.ship.hull = 99;                                        // let the missile land; we only care about first sight
  const at = {};
  for (let i = 0; i < 30 * 600 && !(at.b && at.m); i++) {
    const db = shipDist(w, b), dm = shipDist(w, m);
    advanceWorld(w, STEP);
    const ev = drain(w);
    for (const e of types(ev, 'detected')) at[e.kind === 'surface' ? 'b' : 'm'] = e;
    if (!b.detected) assert.ok(shipDist(w, b) > SURFACE_RANGE - 1e-6, 'boat inside 22 km but not detected');
    if (b.detected && !at.bDist) at.bDist = shipDist(w, b), at.bPrev = db;
    if (m.detected && !at.mDist) at.mDist = shipDist(w, m), at.mPrev = dm;
  }
  assert.ok(at.b && at.b.kind === 'surface', "boat raised 'detected' with kind 'surface'");
  assert.ok(at.m && at.m.kind === 'air', "missile raised 'detected' with kind 'air'");
  assert.ok(at.bDist <= SURFACE_RANGE && at.bPrev > SURFACE_RANGE - 50, `boat seen at ${at.bDist.toFixed(0)} m`);
  assert.ok(at.mDist <= RADAR_RANGE && at.mPrev > RADAR_RANGE, `missile seen at ${at.mDist.toFixed(0)} m`);
  // Real waves: every boat is first seen just inside 22 km.
  const v = createWorld({ seed: 9 });
  beginFallback(v);
  orderSpeed(v, 30); orderMoveXY(v, v.combat.fleet.x, v.combat.fleet.y);
  let seen = 0;
  const prev = new Map();
  for (let i = 0; i < 30 * 1500 && !v.combat.over; i++) {
    for (const t of v.combat.threats) prev.set(t.id, { d: shipDist(v, t), detected: t.detected });
    advanceWorld(v, STEP);
    drain(v);
    for (const t of v.combat.threats) {
      const p = prev.get(t.id);
      if (!p || p.detected || !t.detected) continue;
      const lim = t.kind === 'surface' ? SURFACE_RANGE : RADAR_RANGE;
      assert.ok(shipDist(v, t) <= lim && p.d > lim - 100, `${t.type} ${t.id} seen at ${shipDist(v, t).toFixed(0)} m (was ${p.d.toFixed(0)})`);
      if (t.kind === 'surface') seen++;
    }
    if (v.combat.wave > OPENING + 1) break;
  }
  assert.ok(seen >= 3, `wave 4 boats were seen (${seen})`);
});

test('boats: never on land, from spawn to the end, over several seeded missions', () => {
  let boats = 0, samples = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const w = createWorld({ seed });
    beginFallback(w);                       // straight to the boat waves
    orderSpeed(w, seed % 2 ? 30 : 12);
    orderMoveXY(w, w.combat.fleet.x, w.combat.fleet.y);
    const seen = new Set();
    for (let i = 0; i < 30 * 3600 && !w.combat.over; i++) {
      advanceWorld(w, STEP);
      drain(w);
      if (i % 30 === 0) autoFire(w, { gunFrom: 6000, flee: false });   // keep the ship alive, let boats come close
      for (const t of w.combat.threats) {
        if (t.kind !== 'surface') continue;
        if (!seen.has(t.id)) { seen.add(t.id); boats++; }
        samples++;
        assert.ok(!isLandXY(t.x, t.y), `seed ${seed}: boat ${t.id} on land at tick ${w.ticks}`);
        assert.ok(Number.isFinite(t.x) && Number.isFinite(t.y));
      }
    }
  }
  console.log(`# boats on land check: ${boats} boats, ${samples} position samples`);
  assert.ok(boats >= 30, `enough boats sampled (${boats})`);
});

test('boats: route round a headland instead of over it', () => {
  // Ship in the inner gulf west of Musandam; boats start east of the peninsula.
  let rammed = 0;
  for (const [lat, lon] of [[26.2, 56.6], [26.4, 56.6], [26.6, 56.6]]) {
    const w = createWorld({ attack: false });
    const p = ll2xy(lat, lon);
    assert.equal(isLandXY(p.x, p.y), false);
    const b = addBoat(w, { at: p, detected: false });
    const r = runUntil(w, 5400, (v) => {
      assert.ok(!isLandXY(b.x, b.y), `boat from ${lat},${lon} on land at ${v.time.toFixed(0)} s`);
      return !threatById(v.combat, b.id);
    });
    if (r.done && types(r.events, 'shipHit').length) rammed++;
  }
  assert.ok(rammed >= 2, `boats found a way round (rammed ${rammed}/3)`);
});

test('boats: a boat reaching the ship costs exactly 1 hull and is removed', () => {
  const w = createWorld({ attack: false });
  const b = addBoat(w, { brgDeg: 300, range: 4000 });
  const b2 = addBoat(w, { brgDeg: 120, range: 15000 });
  let dAtHit = null;
  const r = runUntil(w, 600, (v, ev) => {
    const hit = types(ev, 'shipHit')[0];
    if (hit) return true;
    dAtHit = shipDist(v, b);
    assert.ok(dAtHit > BOAT_HIT_RADIUS, 'boat inside ram radius without a hit');
    return false;
  });
  assert.ok(r.done, 'boat reached the ship');
  const hit = types(r.events, 'shipHit');
  assert.equal(hit.length, 1);
  assert.equal(hit[0].by, 'boat');
  assert.equal(hit[0].hull, HULL - 1);
  assert.equal(w.ship.hull, HULL - 1, 'exactly one hull');
  assert.equal(threatById(w.combat, b.id), null, 'boat removed');
  assert.ok(threatById(w.combat, b2.id), 'the other boat is still coming');
  assert.ok(dAtHit - THREAT_TYPES.boat.speed * STEP * 2 <= BOAT_HIT_RADIUS, `hit registered at the ram radius (last ${dAtHit.toFixed(0)} m)`);
  assert.equal(w.combat.stats.hits, 1);
  // Missile hits say 'missile'.
  const m = addThreat(w, { brgDeg: 0, range: 3000 });
  const r2 = runUntil(w, 30, (v, ev) => types(ev, 'shipHit').length > 0);
  assert.equal(types(r2.events, 'shipHit')[0].by, 'missile');
  assert.equal(threatById(w.combat, m.id), null);
});

test('boats: three boats sink the ship and lostTo says boat', () => {
  const w = createWorld({ attack: false });
  for (const brg of [0, 120, 240]) addBoat(w, { brgDeg: brg, range: 3000 });
  runUntil(w, 600, (v) => v.combat.over);
  assert.equal(w.combat.over, 'lost');
  assert.equal(w.combat.lostTo, 'boat');
  assert.equal(w.ship.lost, true);
  assert.equal(w.combat.shells.length + w.combat.gunQueue.length + w.combat.threats.length, 0, 'everything cleared on loss');
  assert.equal(orderFire(w, [1], 'gun'), 0);
});

// ── Weapons ─────────────────────────────────────────────────────

test('weapons: gun engages only surface contacts, SM-2 only air', () => {
  const w = createWorld({ attack: false });
  const b = addBoat(w, { brgDeg: 60, range: 8000 });
  const m = addThreat(w, { brgDeg: 30, range: 40000 });
  assert.equal(orderFire(w, [b.id], 'sm2'), 0, 'SM-2 at a boat refused');
  assert.equal(orderFire(w, [b.id]), 0, 'default weapon is SM-2');
  assert.equal(w.combat.queue.length, 0);
  assert.equal(orderFire(w, [m.id], 'gun'), 0, 'gun at a missile refused');
  assert.equal(w.combat.gunQueue.length, 0);
  assert.equal(orderFire(w, [m.id, b.id], 'gun'), 1, 'mixed list: only the boat taken by the gun');
  assert.equal(orderFire(w, [m.id, b.id], 'sm2'), 1, 'mixed list: only the missile taken by SM-2');
  assert.deepEqual(w.combat.queue, [m.id]);
  assert.deepEqual(w.combat.gunQueue.map((q) => q.id), [b.id]);
  const r = runUntil(w, 6, null);
  assert.ok(types(r.events, 'launch').every((e) => e.targetId === m.id), 'SM-2 only launched at the missile');
  assert.ok(types(r.events, 'gunFire').every((e) => e.targetId === b.id), 'gun only fired at the boat');
});

test('gun: one order is a burst of 3 rounds, 1.5 s apart; re-ordering tops up, never stacks', () => {
  const w = createWorld({ seed: 4, attack: false });
  const b = addBoat(w, { brgDeg: 60, range: 20000 });      // far: low hit chance, long flight
  assert.equal(orderFire(w, [b.id], 'gun'), 1);
  assert.equal(shellsOn(w.combat, b.id), GUN.burst);
  assert.equal(orderFire(w, [b.id], 'gun'), 0, 'a full burst is already on the way');
  assert.equal(orderFire(w, [b.id, b.id], 'gun'), 0);
  assert.ok(w.events.some((e) => e.type === 'onTheWay' && e.targetId === b.id), 'the refusal says why');
  assert.equal(shellsOn(w.combat, b.id), GUN.burst, 'still one burst after re-ordering');
  assert.equal(w.combat.gunQueue.length, 1);
  const r = runUntil(w, 10, null);
  const fires = types(r.events, 'gunFire');
  assert.equal(fires.length, GUN.burst, 'exactly 3 rounds');
  for (let i = 1; i < fires.length; i++) assert.ok(Math.abs(fires[i].time - fires[i - 1].time - GUN.interval) < STEP * 1.01, 'rounds 1.5 s apart');
  assert.equal(w.combat.gunRounds, GUN.rounds - GUN.burst);
  assert.equal(w.combat.stats.gunFired, GUN.burst);
  // Mid-burst top-up: queued rounds go back up to a burst, never above it.
  const v = createWorld({ seed: 4, attack: false });
  const c = addBoat(v, { brgDeg: 60, range: 20000 });
  orderFire(v, [c.id], 'gun');
  runUntil(v, 0.1, null);                                   // first round away
  assert.equal(v.combat.gunQueue[0].rounds, GUN.burst - 1);
  // One round in the air and two waiting: firing again adds nothing, in the queue or in the air.
  assert.equal(orderFire(v, [c.id], 'gun'), 0);
  assert.equal(shellsOn(v.combat, c.id), GUN.burst, 'never more than one burst on the way to a boat');
  runUntil(v, 4, null);                                     // the whole burst is in the air, none has landed (20 km)
  assert.equal(v.combat.shells.length, GUN.burst);
  assert.equal(orderFire(v, [c.id], 'gun'), 0, 'no new rounds while the burst is still flying');
  assert.equal(v.combat.gunRounds, GUN.rounds - GUN.burst);
});

test('gun: rounds count down and gunEmpty at 0', () => {
  const w = createWorld({ seed: 2, attack: false });
  const b = addBoat(w, { brgDeg: 60, range: 22000 });
  w.combat.gunRounds = 2;
  assert.equal(orderFire(w, [b.id], 'gun'), 1);
  assert.equal(shellsOn(w.combat, b.id), 2, 'burst limited to the rounds left');
  const r = runUntil(w, 5, null);
  assert.equal(types(r.events, 'gunFire').length, 2);
  assert.equal(w.combat.gunRounds, 0);
  assert.ok(types(r.events, 'gunEmpty').length >= 1, "'gunEmpty' when the last round goes");
  assert.equal(w.combat.gunQueue.length, 0);
  assert.equal(orderFire(w, [b.id], 'gun'), 0, 'nothing left to fire');
  assert.equal(types(drain(w), 'gunEmpty').length, 1, "refused order raises 'gunEmpty'");
  runUntil(w, 5, null);
  assert.equal(w.combat.gunRounds, 0, 'never negative');
});

test('gun: masked astern and out of range refuse with the right event', () => {
  const w = createWorld({ attack: false });
  const hdg = (w.ship.heading * 180) / Math.PI;            // 60 at the start
  const astern = hdg + 180;
  const cases = [
    [astern, 5000, 'masked'], [astern + 20, 5000, 'masked'], [astern - 20, 5000, 'masked'],
    [astern + 30, 5000, 'ok'], [astern - 30, 5000, 'ok'], [hdg, 5000, 'ok'], [hdg + 90, 5000, 'ok'],
    [hdg, 23500, 'ok'], [hdg, 25000, 'range'], [astern, 25000, 'range']
  ];
  for (const [brg, range, want] of cases) {
    const b = addBoat(w, { brgDeg: brg, range });
    assert.equal(gunBears(w, b), want, `boat at ${brg - hdg} deg relative, ${range} m`);
    const n = orderFire(w, [b.id], 'gun');
    const ev = drain(w);
    if (want === 'ok') { assert.equal(n, 1); assert.equal(ev.length, 0); }
    else {
      assert.equal(n, 0, `${want}: refused`);
      assert.equal(ev.length, 1);
      assert.equal(ev[0].type, want === 'masked' ? 'masked' : 'outOfRange');
      assert.equal(ev[0].targetId, b.id);
    }
    w.combat.gunQueue.length = 0;
    w.combat.threats.length = 0;
  }
  // A boat that slips into the blind arc mid-burst: the rest of the burst is dropped.
  const b = addBoat(w, { brgDeg: hdg, range: 15000 });
  orderFire(w, [b.id], 'gun');
  runUntil(w, 0.1, null);
  w.ship.heading += Math.PI;                               // now dead astern
  const r = runUntil(w, 3, null);
  assert.equal(types(r.events, 'masked').length, 1);
  assert.equal(types(r.events, 'gunFire').length, 0, 'no round fired into the superstructure');
  assert.equal(w.combat.gunQueue.length, 0);
});

test('gun: hit chance falls with range and the measured rate matches gunHitChance', () => {
  assert.ok(Math.abs(gunHitChance(0) - GUN.pNear) < 1e-12);
  assert.ok(Math.abs(gunHitChance(GUN.range) - GUN.pFar) < 1e-12);
  let prev = Infinity;
  for (let r = 0; r <= GUN.range; r += 500) { const p = gunHitChance(r); assert.ok(p <= prev && p > 0 && p < 1); prev = p; }
  const lines = [];
  for (const range of [2000, 9000, 18000]) {
    let shots = 0, hits = 0, expect = 0;
    for (let seed = 1; seed <= 500; seed++) {
      const w = createWorld({ seed, attack: false });
      const b = addBoat(w, { brgDeg: 60, range });
      orderFire(w, [b.id], 'gun');
      w.combat.gunQueue[0].rounds = 1;                     // one round per trial
      const r = runUntil(w, 40, (v) => v.combat.shells.length === 0 && v.combat.gunQueue.length === 0 && v.combat.stats.gunFired === 1);
      const fire = types(r.events, 'gunFire')[0];
      assert.ok(fire, 'round fired');
      shots++; expect += gunHitChance(fire.range);
      hits += types(r.events, 'boatKill').length;
      assert.equal(types(r.events, 'boatKill').length + types(r.events, 'splash').length, 1, 'round ended in a kill or a splash');
    }
    const p = expect / shots, got = hits / shots, sd = Math.sqrt((p * (1 - p)) / shots);
    lines.push(`${range / 1000} km: ${got.toFixed(3)} vs ${p.toFixed(3)}`);
    assert.ok(Math.abs(got - p) < 4 * sd + 0.01, `${range} m: measured ${got.toFixed(3)}, expected ${p.toFixed(3)}`);
  }
  console.log('# gun hit rate (measured vs gunHitChance): ' + lines.join('; '));
});

test('gun: a boat kill removes the rounds still queued for it', () => {
  let checked = 0;
  for (let seed = 1; seed <= 60 && checked < 5; seed++) {
    const w = createWorld({ seed, attack: false });
    const b = addBoat(w, { brgDeg: 60, range: 1500 });      // close: about 45% a round
    const other = addBoat(w, { brgDeg: 0, range: 20000 });
    orderFire(w, [b.id, other.id], 'gun');
    // Re-order every tick so the target always has rounds waiting.
    const r = runUntil(w, 15, (v, ev) => {
      if (types(ev, 'boatKill').some((e) => e.targetId === b.id)) return true;
      if (threatById(v.combat, b.id)) orderFire(v, [b.id], 'gun');
      return false;
    });
    if (!r.done) continue;
    checked++;
    assert.equal(threatById(w.combat, b.id), null);
    assert.ok(!w.combat.gunQueue.some((q) => q.id === b.id), 'no queued rounds for a dead boat');
    assert.equal(w.combat.gunRounds, GUN.rounds - types(r.events, 'gunFire').length, 'only rounds actually fired were spent');
    runUntil(w, 5, null);
    assert.ok(!w.combat.shells.some((sh) => sh.targetId === b.id), 'shells at a dead boat come down');
    assert.ok(w.combat.gunQueue.length <= 1, "the other boat's burst is still there or done");
  }
  assert.ok(checked >= 3, `kills observed (${checked})`);
});

// ── Time caps ───────────────────────────────────────────────────

test('time: x5 with missiles in sight, x20 with boats only, x120 with nothing', () => {
  const w = createWorld({ attack: false });
  assert.equal(SURFACE_MAX_SCALE, 20);
  assert.equal(maxTimeScale(w), 120);
  assert.equal(setTimeScale(w, 120), 120);
  const hidden = addBoat(w, { range: 30000, detected: false });
  assert.equal(setTimeScale(w, 120), 120, 'an unseen boat does not cap');
  const b = addBoat(w, { range: 15000 });
  assert.equal(maxTimeScale(w), SURFACE_MAX_SCALE);
  assert.equal(setTimeScale(w, 120), 20, 'boats only: x20');
  assert.equal(setTimeScale(w, 20), 20);
  const m = addThreat(w, { range: 40000 });
  assert.equal(setTimeScale(w, 20), 5, 'a missile in sight: x5');
  w.combat.threats = w.combat.threats.filter((t) => t !== m);
  assert.equal(setTimeScale(w, 120), 20, 'missile gone, boat left: x20');
  w.combat.threats = w.combat.threats.filter((t) => t !== b && t !== hidden);
  assert.equal(setTimeScale(w, 120), 120, 'all gone: x120');
});

test('time: a new contact drops the clock to x5 (boats too); boats alone allow x20 again', () => {
  for (const [kind, add] of [['surface', (w) => addBoat(w, { brgDeg: 90, range: 22500, detected: false })],
    ['air', (w) => addThreat(w, { brgDeg: 90, range: 56000, detected: false })]]) {
    const w = createWorld({ attack: false });
    setTimeScale(w, 120);
    add(w);
    let det = null, ran = 0;
    while (!det && w.time < 200) { ran = stepWorld(w, 0.1); det = types(drain(w), 'detected')[0]; }
    assert.ok(det, `${kind} detected`);
    assert.equal(det.kind, kind);
    assert.equal(w.timeScale, COMBAT_MAX_SCALE, `${kind}: dropped to x5`);
    assert.ok(Math.abs(w.time - det.time) < STEP / 2, `${kind}: frame stopped on the detecting tick`);
    assert.equal(setTimeScale(w, 120), kind === 'surface' ? 20 : 5);
  }
});

// ── Fall-back and the fleet ─────────────────────────────────────

test('fleet: beginFallback puts the fleet in open water about 25 NM away with a route', () => {
  const spots = [null, [25.9, 56.0], [26.55, 56.45], [25.0, 57.5], [26.4, 55.3]];
  for (const spot of spots) {
    const w = createWorld({ seed: 3 });
    if (spot) { const p = ll2xy(spot[0], spot[1]); w.ship.x = p.x; w.ship.y = p.y; }
    assert.equal(beginFallback(w), true);
    const c = w.combat, f = c.fleet;
    const d = fleetDistance(w) / NM;
    const where = spot ? spot.join(',') : 'start';
    assert.equal(c.phase, 'fallback');
    assert.ok(f && Number.isFinite(f.x) && f.radius === FLEET.radius, `${where}: fleet set`);
    assert.ok(!isLandXY(f.x, f.y) && geo.inPlayable(f.x, f.y), `${where}: fleet in open water`);
    assert.ok(!navMod.isBlockedXY(f.x, f.y), `${where}: fleet clear of the coast buffer`);
    assert.ok(d >= 17 && d <= 29, `${where}: fleet ${d.toFixed(1)} NM away`);
    assert.ok(navMod.findRoute(w.ship.x, w.ship.y, f.x, f.y), `${where}: a route to the fleet exists`);
    assert.ok(orderMoveXY(w, f.x, f.y), `${where}: the ship can be ordered there`);
    const ev = types(drain(w), 'orders');
    assert.equal(ev.length, 1); assert.equal(ev[0].phase, 'fallback');
    assert.equal(beginFallback(w), false, 'second call does nothing');
  }
  // From the start position it is about 25 NM, roughly south-west.
  const w = createWorld();
  beginFallback(w);
  const d = fleetDistance(w) / NM;
  const brg = ((Math.atan2(w.combat.fleet.x - w.ship.x, w.combat.fleet.y - w.ship.y) * 180) / Math.PI + 360) % 360;
  console.log(`# fleet from the start: ${d.toFixed(1)} NM on ${brg.toFixed(0)} deg`);
  assert.ok(Math.abs(d - 25) < 4);
});

test('fleet: the game is won only by entering the fleet zone, from any fallback state', () => {
  // allClear does not end the game.
  const w = createWorld({ seed: 5 });
  beginFallback(w);
  w.combat.wave = WAVES.length; w.combat.inbound = true; w.combat.threats.length = 0;
  const r = runUntil(w, 5, null);
  assert.equal(types(r.events, 'allClear').length, 1);
  assert.equal(w.combat.over, null, 'allClear alone is not a win');
  // In the defend phase there is no fleet to reach.
  const d = createWorld({ seed: 5 });
  advanceWorld(d, 10);
  assert.equal(d.combat.fleet, null);
  assert.equal(fleetDistance(d), Infinity);
  // Put the ship at the edge of the zone in different situations.
  const situations = {
    quiet: () => {},
    missilesInbound: (v) => { addThreat(v, { brgDeg: 10, range: 40000 }); addThreat(v, { brgDeg: 50, range: 30000 }); },
    boatsAndGun: (v) => { const b = addBoat(v, { brgDeg: 0, range: 9000 }); orderFire(v, [b.id], 'gun'); runUntil(v, 0.1, null); },
    interceptorsUp: (v) => { const m = addThreat(v, { brgDeg: 0, range: 50000 }); orderFire(v, [m.id]); runUntil(v, 2, null); },
    damaged: (v) => { v.ship.hull = 1; },
    waveMidway: (v) => { v.combat.wave = 4; spawnWaveSafe(v, 4); }
  };
  function spawnWaveSafe(v, i) { combat.spawnWave(v, i); }
  for (const [name, setup] of Object.entries(situations)) {
    const v = createWorld({ seed: 11 });
    beginFallback(v);
    setup(v);
    drain(v);
    const f = v.combat.fleet, s = mapScaleAtY(f.y);
    // Just outside: not yet.
    v.ship.x = f.x + (f.radius + 300) * s; v.ship.y = f.y;
    v.ship.waypoints.length = 0; v.ship.speed = 0;
    const out = runUntil(v, 0.5, null);
    assert.equal(v.combat.over, null, `${name}: not won outside the zone`);
    assert.equal(types(out.events, 'fleetReached').length, 0);
    // Inside: won on the next tick.
    v.ship.x = f.x + (f.radius - 300) * s;
    const inn = runUntil(v, STEP, null);
    assert.equal(v.combat.over, 'won', `${name}: won inside the zone`);
    assert.equal(types(inn.events, 'fleetReached').length, 1);
    assert.equal(v.combat.threats.length, 0, `${name}: contacts cleared on the win`);
    assert.equal(v.combat.gunQueue.length + v.combat.queue.length, 0);
    assert.equal(orderFire(v, [1], 'gun'), 0, `${name}: no firing after the win`);
    const h = worldHash(v);
    advanceWorld(v, 60);
    assert.equal(v.combat.over, 'won', `${name}: stays won`);
    assert.equal(drain(v).filter((e) => e.type !== 'arrived').length, 0, `${name}: nothing happens after the win`);
    assert.ok(h);
  }
});

test('fleet: an auto-played mission ends with fleetReached; allClear (if any) came first and did not end it', () => {
  const { w, counts } = autoPlay(7, POLICY.sensible);
  assert.equal(w.combat.over, 'won');
  assert.equal(counts.fleetReached, 1);
  assert.ok((counts.allClear || 0) <= 1);
  assert.ok(fleetDistance(w) <= FLEET.radius + 1);
});

// ── Determinism through a whole mission ─────────────────────────

test('determinism: a full auto-played mission gives the same hash in 1 s slices, ticks and stepWorld frames', () => {
  const run = (seed, mode) => {
    const w = createWorld({ seed });
    if (mode === 'frames') setTimeScale(w, 120);
    let guard = 0;
    while (!w.combat.over && w.ticks < 6000 * 30) {
      autoFire(w, POLICY.sensible);
      if (mode === 'slices') advanceWorld(w, 1);
      else if (mode === 'ticks') for (let i = 0; i < 30; i++) advanceWorld(w, STEP);
      else { stepWorldTo(w, w.ticks + 30); if (w.timeScale < 120 && ++guard % 7 === 0) setTimeScale(w, 120); }
      w.events.length = 0;
    }
    return w;
  };
  const a = run(21, 'slices');
  assert.equal(a.combat.over, 'won', 'mission finished');
  assert.equal(worldHash(run(21, 'ticks')), worldHash(a), 'tick by tick');
  assert.equal(worldHash(run(21, 'frames')), worldHash(a), 'game-like frames at changing time scales');
  assert.equal(worldHash(run(21, 'slices')), worldHash(a), 'same again');
  assert.notEqual(worldHash(run(22, 'slices')), worldHash(a), 'another seed differs');
});

test('fleet: the win clears interceptors and shells like the loss does', () => {
  const w = createWorld({ seed: 11, attack: false });
  beginFallback(w);
  const m = addThreat(w, { brgDeg: 0, range: 50000 });
  const b = addBoat(w, { brgDeg: 0, range: 15000 });
  orderFire(w, [m.id]); orderFire(w, [b.id], 'gun');
  runUntil(w, 3, null);
  assert.ok(w.combat.interceptors.length > 0 && w.combat.shells.length > 0, 'something in the air');
  w.ship.x = w.combat.fleet.x; w.ship.y = w.combat.fleet.y;
  runUntil(w, STEP, null);
  assert.equal(w.combat.over, 'won');
  assert.equal(w.combat.interceptors.length, 0);
  assert.equal(w.combat.shells.length, 0);
});

test('fallback: the first boats wait for the ship to start for the fleet (or ORDERS_GRACE)', async () => {
  const { ORDERS_GRACE, WAVES: WV } = await import('../src/sim/combat.js');
  const firstBoat = (w, limit) => runUntil(w, limit, (v) => v.combat.threats.some((t) => t.kind === 'surface'));
  // Holding still: nothing until the grace runs out, then the wave delay.
  const a = createWorld({ seed: 8 });
  beginFallback(a); drain(a);
  const ra = firstBoat(a, ORDERS_GRACE + WV[OPENING].delay + 60);
  assert.ok(ra.done, 'boats come in the end');
  assert.ok(a.time >= ORDERS_GRACE + WV[OPENING].delay - 1, `boats at ${a.time.toFixed(0)} s, before grace + delay`);
  assert.equal(types(ra.events, 'underWay').length, 1, "'underWay' after the grace");
  // Under way at 30 kts: 'underWay' within a minute, boats about one delay later.
  const b = createWorld({ seed: 8 });
  beginFallback(b); drain(b);
  orderSpeed(b, 30); orderMoveXY(b, b.combat.fleet.x, b.combat.fleet.y);
  let tUnder = null;
  const rb = runUntil(b, 400, (v, ev) => { if (!tUnder && types(ev, 'underWay').length) tUnder = v.time; return v.combat.threats.some((t) => t.kind === 'surface'); });
  assert.ok(tUnder !== null && tUnder < 90, `underWay at ${tUnder}`);
  assert.ok(rb.done && b.time - tUnder >= WV[OPENING].delay - 1 && b.time - tUnder <= WV[OPENING].delay + 5, `boats ${(b.time - tUnder).toFixed(0)} s after underWay`);
  assert.equal(b.combat.underWay, true);
});
