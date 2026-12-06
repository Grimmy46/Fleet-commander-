// The simulation. No drawing, no browser: it can run in a test or in the game.
//
// Time moves in fixed steps of 1/30 s. Time compression runs more steps,
// it never makes a step bigger, so a fast-forwarded run gives exactly the
// same result as a slow one.
import { createRng } from './rng.js';
import { createShip, updateShip, KTS, MAX_SPEED_KTS } from './ship.js';
import { ll2xy, isLandXY, inPlayable } from './geo.js';
import { findRoute } from './nav.js';

export const STEP = 1 / 30;
export const TIME_SCALES = [1, 5, 20, 120];
export const START = { lat: 26.05, lon: 55.75, headingDeg: 60 };

export function createWorld({ seed = 144 } = {}) {
  return {
    seed,
    rng: createRng(seed),
    time: 0,            // simulated seconds since the start
    ticks: 0,
    timeScale: 1,
    paused: false,
    acc: 0,             // fraction of a step carried to the next frame
    ship: createShip(START),
    events: []          // things the screen should react to: {type, time, ...}
  };
}

function tick(world) {
  const ev = updateShip(world.ship, STEP);
  world.ticks++;
  world.time = world.ticks * STEP;
  if (ev) world.events.push({ type: ev, time: world.time });
}

// Real-time update: dt is real seconds since the last frame.
export function stepWorld(world, dt) {
  if (world.paused || dt <= 0) return 0;
  world.acc += (dt * world.timeScale) / STEP;
  const n = Math.floor(world.acc + 1e-7);
  world.acc -= n;
  for (let i = 0; i < n; i++) tick(world);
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
  world.timeScale = Math.max(1, Math.min(TIME_SCALES[TIME_SCALES.length - 1], n));
  return world.timeScale;
}

// Small stable fingerprint of the state, for replay tests.
export function worldHash(world) {
  const s = world.ship;
  return [world.ticks, s.x.toFixed(3), s.y.toFixed(3), s.heading.toFixed(6), s.speed.toFixed(6), s.waypoints.length, world.rng.state].join('|');
}
