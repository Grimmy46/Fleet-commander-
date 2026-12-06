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
  const w = createWorld();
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
