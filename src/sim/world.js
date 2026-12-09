// The simulation. No drawing, no browser: it can run in a test or in the game.
//
// Time moves in fixed steps of 1/30 s. Time compression runs more steps,
// it never makes a step bigger, so a fast-forwarded run gives exactly the
// same result as a slow one.
import { createRng } from './rng.js';
import { createShip, updateShip, KTS, MAX_SPEED_KTS } from './ship.js';
import { ll2xy, isLandXY, inPlayable } from './geo.js';
import { findRoute } from './nav.js';
import { createCombat, updateCombat, maxTimeScale, HULL } from './combat.js';

export const STEP = 1 / 30;
export const TIME_SCALES = [1, 5, 20, 120];
export const START = { lat: 26.05, lon: 55.75, headingDeg: 60 };

// attack: false gives a quiet sea (no missile waves), for sailing tests.
export function createWorld({ seed = 144, attack = true } = {}) {
  return {
    seed,
    rng: createRng(seed),
    time: 0,            // simulated seconds since the start
    ticks: 0,
    timeScale: 1,
    paused: false,
    acc: 0,             // fraction of a step carried to the next frame
    ship: Object.assign(createShip(START), { hull: HULL, maxHull: HULL, lost: false }),
    combat: createCombat({ attack }),
    events: []          // things the screen should react to: {type, time, ...}
  };
}

// Start again from the beginning, keeping the same world object so
// everything that holds a reference to it stays valid.
export function resetWorld(world, { seed = world.seed + 1, attack = world.combat.attack } = {}) {
  const fresh = createWorld({ seed, attack });
  for (const k of Object.keys(world)) delete world[k];
  return Object.assign(world, fresh);
}

function tick(world) {
  const ev = world.ship.lost ? null : updateShip(world.ship, STEP);
  world.ticks++;
  world.time = world.ticks * STEP;
  if (ev) world.events.push({ type: ev, time: world.time });
  updateCombat(world, STEP);
}

// Real-time update: dt is real seconds since the last frame.
export function stepWorld(world, dt) {
  if (world.paused || dt <= 0) return 0;
  world.acc += (dt * world.timeScale) / STEP;
  const n = Math.floor(world.acc + 1e-7);
  world.acc -= n;
  const scale = world.timeScale;
  for (let i = 0; i < n; i++) {
    tick(world);
    // A missile was just detected and the clock dropped: do not run the rest of this frame at the old speed.
    if (world.timeScale < scale) { world.acc = 0; return i + 1; }
  }
  return n;
}

// Advance by simulated seconds, ignoring pause and time compression.
export function advanceWorld(world, seconds) {
  const n = Math.round(seconds / STEP);
  for (let i = 0; i < n; i++) tick(world);
  return n;
}

// Order the ship to a position. Routes around land. Returns false if the
// destination is on land, off the map, or cannot be reached.
export function orderMove(world, lat, lon, { append = false } = {}) {
  const p = ll2xy(lat, lon);
  return orderMoveXY(world, p.x, p.y, { append });
}

export function orderMoveXY(world, x, y, { append = false } = {}) {
  const ship = world.ship;
  if (ship.lost) return false;
  if (!inPlayable(x, y) || isLandXY(x, y)) return false;
  const from = append && ship.waypoints.length ? ship.waypoints[ship.waypoints.length - 1] : ship;
  const route = findRoute(from.x, from.y, x, y);
  if (!route) return false;
  if (append && ship.waypoints.length) ship.waypoints.push(...route);
  else ship.waypoints = route;
  ship.aground = false;
  return true;
}

export function orderStop(world) {
  world.ship.waypoints.length = 0;
}

export function orderSpeed(world, kts) {
  const v = Math.max(0, Math.min(MAX_SPEED_KTS, kts));
  world.ship.orderedSpeed = v * KTS;
  return v;
}

export function setTimeScale(world, n) {
  // No fast-forwarding through an attack: missiles hold the clock at x5, boats alone at x20.
  const top = maxTimeScale(world, TIME_SCALES[TIME_SCALES.length - 1]);
  world.timeScale = Math.max(1, Math.min(top, n));
  return world.timeScale;
}

// Small stable fingerprint of the state, for replay tests.
export function worldHash(world) {
  const s = world.ship;
  const c = world.combat;
  let sum = 0;
  for (const t of c.threats) sum += t.x + t.y;
  for (const m of c.interceptors) sum += m.x - m.y;
  for (const sh of c.shells) sum += sh.x + sh.y;
  return [world.ticks, s.x.toFixed(3), s.y.toFixed(3), s.heading.toFixed(6), s.speed.toFixed(6), s.waypoints.length, world.rng.state,
    s.hull, c.wave, c.threats.length, c.interceptors.length, c.magazine, c.gunRounds, c.shells.length, c.phase, sum.toFixed(2), c.over || '-'].join('|');
}
