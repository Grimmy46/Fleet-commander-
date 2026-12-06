// The player's ship: an Arleigh Burke class destroyer.
//
// Handling is tuned to feel responsive on a strategic map rather than to
// match the real ship second for second. Heading is in radians, 0 = north,
// clockwise. Speeds are metres per second.
import { ll2xy, isLandXY, inPlayable, mapScaleAtY } from './geo.js';

export const KTS = 0.514444;           // metres per second in one knot
export const MAX_SPEED_KTS = 30;
export const DEFAULT_SPEED_KTS = 20;

const D2R = Math.PI / 180;
const ACCEL = 0.40;                    // m/s2 speeding up (0 to 30 kts in about 40 s)
const DECEL = 0.60;                    // m/s2 slowing down
const TURN_RATE_SLOW = 0.6 * D2R;      // rad/s when almost stopped
const TURN_RATE_FAST = 3.4 * D2R;      // rad/s at 10 kts and above
const TURN_ACCEL = 2.2 * D2R;          // rad/s2, how fast the turn builds
const PASS_RADIUS = 320;               // m, a waypoint on the way counts as passed
const ARRIVE_RADIUS = 70;              // m, the last waypoint counts as reached

export function wrapAngle(a) {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

export function createShip({ lat, lon, headingDeg = 0, name = 'DDG-144' } = {}) {
  const p = ll2xy(lat, lon);
  return {
    name,
    cls: 'Arleigh Burke class destroyer',
    x: p.x,
    y: p.y,
    heading: wrapAngle(headingDeg * D2R),
    turnRate: 0,
    speed: 0,
    orderedSpeed: DEFAULT_SPEED_KTS * KTS,   // speed used when under way
    waypoints: [],                            // [{x, y}] in map metres
    aground: false,                           // stopped by land ahead
    distanceRun: 0                            // real metres sailed
  };
}

// Advance the ship by dt seconds. Returns 'arrived', 'blocked' or null.
export function updateShip(ship, dt) {
  let event = null;
  const wp = ship.waypoints[0];
  let want = 0;
  let err = 0;

  if (wp) {
    const dx = wp.x - ship.x, dy = wp.y - ship.y;
    const dist = Math.hypot(dx, dy);
    const last = ship.waypoints.length === 1;
    err = wrapAngle(Math.atan2(dx, dy) - ship.heading);

    want = ship.orderedSpeed;
    if (last) want = Math.min(want, Math.sqrt(2 * DECEL * 0.8 * Math.max(0, dist - ARRIVE_RADIUS * 0.5)) + 0.4);
    // Ease off for a hard turn so the ship swings round instead of running wide.
    if (Math.abs(err) > 70 * D2R) want = Math.min(want, 10 * KTS);

    if (last ? dist < ARRIVE_RADIUS : dist < PASS_RADIUS) {
      ship.waypoints.shift();
      if (last) event = 'arrived';
    }
  }

  // Speed
  if (ship.speed < want) ship.speed = Math.min(want, ship.speed + ACCEL * dt);
  else if (ship.speed > want) ship.speed = Math.max(want, ship.speed - DECEL * dt);
  const vmax = MAX_SPEED_KTS * KTS;
  if (ship.speed > vmax) ship.speed = vmax;

  // Turn
  const authority = Math.min(1, ship.speed / (10 * KTS));
  const maxRate = TURN_RATE_SLOW + (TURN_RATE_FAST - TURN_RATE_SLOW) * authority;
  let targetRate = wp ? Math.max(-maxRate, Math.min(maxRate, err * 0.9)) : 0;
  const dRate = targetRate - ship.turnRate;
  const step = TURN_ACCEL * dt;
  ship.turnRate += Math.max(-step, Math.min(step, dRate));
  ship.heading = wrapAngle(ship.heading + ship.turnRate * dt);

  // Move (map metres = real metres x local map scale)
  if (ship.speed > 0) {
    const d = ship.speed * dt;
    const s = mapScaleAtY(ship.y);
    const nx = ship.x + Math.sin(ship.heading) * d * s;
    const ny = ship.y + Math.cos(ship.heading) * d * s;
    if (isLandXY(nx, ny) || !inPlayable(nx, ny)) {
      ship.speed = 0;
      ship.turnRate = 0;
      ship.waypoints.length = 0;
      ship.aground = true;
      event = 'blocked';
    } else {
      ship.x = nx;
      ship.y = ny;
      ship.distanceRun += d;
    }
  }
  return event;
}
