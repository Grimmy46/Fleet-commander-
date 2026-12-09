// Hit effects for the missile-defence phase: flashes, rings, sparks, smoke,
// screen shake, hit-stop and the screen-edge flash.
//
// Purely visual. Nothing here feeds back into the simulation, so visual
// randomness (Math.random) is fine. Everything runs on real seconds so
// effects finish while the game is paused.
//
// Effects are anchored in world metres and sized in screen pixels, scaled a
// little with zoom (zoomScale) so a blast 40 km away still reads at 120 m/px
// and does not fill the screen at 1 m/px.
//
// No allocation in the hot path: every effect lives in a fixed pool and is
// removed by swap-with-last. When a pool is full the oldest-ish slot is
// reused, so a burst of events can never grow memory or draw cost.
//
// Safe to import in Node: canvases for the glow sprites are made lazily on the
// first draw.

// ---------------------------------------------------------------- limits

const MAX_PARTICLES = 360;
const MAX_FLASHES = 40;
const MAX_RINGS = 48;
const MAX_BRACKETS = 16;
const MAX_EMITTERS = 6;
const MAX_DELAYED = 12;
const ALPHA_LEVELS = 4;
const SPARK_BUCKETS = 3 * ALPHA_LEVELS;

// Shake (pixels at trauma 1, shakeScale 1). Shake = trauma^2.
const SHAKE_MAX_X = 12;
const SHAKE_MAX_Y = 8;
const SHAKE_DECAY = 1.25;          // trauma per second; trauma 1 is gone in 0.8 s
const INTERCEPT_TRAUMA_CAP = 0.3;  // intercepts alone never push past this

// Photosensitivity: at most 3 full-screen flashes in any 1 s window.
const SCREEN_FLASH_WINDOW = 1.0;

// ---------------------------------------------------------------- colours

// Spark colours by age: white-hot, amber, red-orange.
const SPARK_COL = ['#fff6dc', '#ffc985', '#ff8a55'];
const DEBRIS_COL = ['#ffe2b8', '#ffa070', '#c0583e'];
const RING_COL = [
  '#ffe8cc',   // 0 warm white (intercept)
  '#7fd8ff',   // 1 own cyan (launch)
  '#9aa9b8',   // 2 dull grey (miss)
  '#ff9a78',   // 3 hot red-orange (ship hit)
  '#e9f4ff',   // 4 ink
  '#cfe6f7'    // 5 white water
];
const BRACKET_COL = '#7fd8ff';

// Sprite ids
const SP_HOT = 0;     // white core -> amber -> transparent
const SP_WARM = 1;    // orange fire glow
const SP_CYAN = 2;    // own-side deck flash
const SP_SMOKE = 3;   // soft grey-blue disc
const SP_DULL = 4;    // dim orange-grey (miss)
const SP_EMBER = 5;   // small hot dot
const SP_FOAM = 6;    // white water

// Particle kinds
const K_SPARK = 0;
const K_SMOKE = 1;
const K_EMBER = 2;
const K_DEBRIS = 3;
const K_FOAM = 4;     // white water, drawn like smoke
const K_DROP = 5;     // spray droplet, drawn like debris
const FOAM_COL = '#d6ecff';

// Flash shapes
const F_GLOW = 0;
const F_GLINT = 1;    // thin cross, radar-style

// ---------------------------------------------------------------- easing

const easeOutCubic = (k) => 1 - (1 - k) * (1 - k) * (1 - k);
function easeOutBack(k) {
  const c1 = 1.70158, c3 = c1 + 1, m = k - 1;
  return 1 + c3 * m * m * m + c1 * m * m;
}
const rnd = (a, b) => a + Math.random() * (b - a);

// Pixel scale with zoom: 1 at 120 m/px, up to 1.6 zoomed right in, down to
// 0.75 zoomed right out.
function zoomScale(mpp) {
  const z = 1 + 0.25 * Math.log2(120 / Math.max(0.01, mpp));
  return z < 0.75 ? 0.75 : z > 1.6 ? 1.6 : z;
}

// ---------------------------------------------------------------- pools

function makePool(cap, make) {
  const items = new Array(cap);
  for (let i = 0; i < cap; i++) items[i] = make();
  return { items, n: 0, cap, cursor: 0 };
}

// Returns a slot to fill. When full, recycles slots round-robin.
function take(pool) {
  if (pool.n < pool.cap) return pool.items[pool.n++];
  pool.cursor = (pool.cursor + 1) % pool.cap;
  return pool.items[pool.cursor];
}

function kill(pool, i) {
  const last = --pool.n;
  if (i !== last) {
    const t = pool.items[i];
    pool.items[i] = pool.items[last];
    pool.items[last] = t;
  }
}

const newParticle = () => ({
  ax: 0, ay: 0, ox: 0, oy: 0, vx: 0, vy: 0, drag: 0,
  age: 0, life: 1, size: 1, grow: 0, alpha: 1, kind: 0
});
const newFlash = () => ({
  ax: 0, ay: 0, ox: 0, oy: 0, age: 0, life: 1, delay: 0, r: 10, grow: 0.4, alpha: 1, sprite: 0, shape: 0
});
const newRing = () => ({
  ax: 0, ay: 0, age: 0, life: 1, delay: 0, r0: 0, r1: 40, width: 1.25, alpha: 1, col: 0
});
const newBracket = () => ({ ax: 0, ay: 0, age: 0, life: 0.9, size: 14 });
const newEmitter = () => ({
  ax: 0, ay: 0, age: 0, life: 5, smokeRate: 6, emberRate: 4, smokeAcc: 0, emberAcc: 0,
  glow: 1, seed: 0
});
const newDelayed = () => ({ t: 0, type: 0, x: 0, y: 0, s: 1 });

// ---------------------------------------------------------------- public API

export function createFx(opts = {}) {
  return {
    shakeScale: clamp01(opts.shakeScale ?? 1),
    flashScale: clamp01(opts.flashScale ?? 1),
    t: 0,
    parts: makePool(MAX_PARTICLES, newParticle),
    flashes: makePool(MAX_FLASHES, newFlash),
    rings: makePool(MAX_RINGS, newRing),
    brackets: makePool(MAX_BRACKETS, newBracket),
    emitters: makePool(MAX_EMITTERS, newEmitter),
    delayed: makePool(MAX_DELAYED, newDelayed),
    trauma: 0,
    shakeT: 0,
    hitStop: 0,
    load: 0,                 // recent intercept load, thins out bursts
    gunLoad: 0,              // same for gun rounds, splashes and boat kills
    splashLoad: 0,
    edge: 0, edgeLife: 1,    // red screen-edge flash
    dark: 0, darkLife: 1,    // dark vignette pulse (ship lost)
    screenFlashTimes: [-99, -99, -99],
    shake: { x: 0, y: 0 },   // reused return value of fxShake
    bucketN: new Int32Array(SPARK_BUCKETS),
    bucketIdx: new Int16Array(SPARK_BUCKETS * MAX_PARTICLES),
    sprites: null,           // lazily built glow sprites
    vignette: null
  };
}

function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : +v || 0; }

// Optional: change the accessibility settings later.
export function setFxOptions(fx, opts) {
  if (opts.shakeScale != null) fx.shakeScale = clamp01(opts.shakeScale);
  if (opts.flashScale != null) fx.flashScale = clamp01(opts.flashScale);
}

export function clearFx(fx) {
  fx.parts.n = fx.flashes.n = fx.rings.n = fx.brackets.n = fx.emitters.n = fx.delayed.n = 0;
  fx.trauma = 0; fx.hitStop = 0; fx.edge = 0; fx.dark = 0; fx.load = 0;
  fx.gunLoad = 0; fx.splashLoad = 0;
  fx.shake.x = 0; fx.shake.y = 0;
}

export function fxActive(fx) {
  return fx.parts.n + fx.flashes.n + fx.rings.n + fx.brackets.n + fx.emitters.n +
    fx.delayed.n > 0 || fx.trauma > 0 || fx.edge > 0 || fx.dark > 0 || fx.hitStop > 0;
}

export function emitFx(fx, type, data) {
  const x = data?.x ?? 0, y = data?.y ?? 0;
  switch (type) {
    case 'launch': return launch(fx, x, y, data?.heading ?? 0);
    case 'intercept': return intercept(fx, x, y);
    case 'miss': return miss(fx, x, y);
    case 'shipHit': return shipHit(fx, x, y);
    case 'shipLost': return shipLost(fx, x, y);
    case 'lockOn': return lockOn(fx, x, y);
    case 'gunFire': return gunFire(fx, x, y, data?.heading ?? 0);
    case 'splash': return splash(fx, x, y);
    case 'boatKill': return boatKill(fx, x, y, data?.heading ?? 0);
    default: return undefined;
  }
}

export function fxShake(fx) {
  const out = fx.shake;
  const s = fx.trauma * fx.trauma * fx.shakeScale;
  if (s <= 0) { out.x = 0; out.y = 0; return out; }
  const t = fx.shakeT;
  // Summed sines at unrelated rates: smooth, never per-frame static.
  out.x = SHAKE_MAX_X * s * (0.6 * Math.sin(t * 1.7) + 0.4 * Math.sin(t * 3.1 + 1.3));
  out.y = SHAKE_MAX_Y * s * (0.6 * Math.sin(t * 2.3 + 0.7) + 0.4 * Math.sin(t * 2.9 + 2.1));
  return out;
}

export function fxHitStop(fx) { return fx.hitStop > 0 ? fx.hitStop : 0; }

// ---------------------------------------------------------------- spawners

function addTrauma(fx, a, cap = 1) {
  if (fx.trauma >= cap) return;
  fx.trauma = Math.min(cap, fx.trauma + a);
}

function addHitStop(fx, s) { if (s > fx.hitStop) fx.hitStop = s; }

function screenFlash(fx, amount, life) {
  // Never more than 3 in any second; a skipped one just extends the current.
  const ts = fx.screenFlashTimes;
  let oldest = 0;
  for (let i = 1; i < 3; i++) if (ts[i] < ts[oldest]) oldest = i;
  if (fx.t - ts[oldest] < SCREEN_FLASH_WINDOW) {
    fx.edgeLife = Math.max(fx.edgeLife, life);
    return;
  }
  ts[oldest] = fx.t;
  fx.edge = Math.max(fx.edge, amount);
  fx.edgeLife = life;
}

function flash(fx, x, y, r, life, sprite, alpha = 1, delay = 0, shape = F_GLOW, grow = 0.4) {
  const f = take(fx.flashes);
  f.ax = x; f.ay = y; f.r = r; f.life = life; f.age = 0; f.delay = delay;
  f.sprite = sprite; f.alpha = alpha; f.shape = shape; f.grow = grow;
  f.ox = 0; f.oy = 0;
  return f;
}

function ring(fx, x, y, r0, r1, life, col, width = 1.25, alpha = 1, delay = 0) {
  const g = take(fx.rings);
  g.ax = x; g.ay = y; g.r0 = r0; g.r1 = r1; g.life = life; g.age = 0; g.delay = delay;
  g.col = col; g.width = width; g.alpha = alpha;
}

function particle(fx, kind, x, y, ox, oy, vx, vy, drag, life, size, grow, alpha) {
  const p = take(fx.parts);
  p.kind = kind; p.ax = x; p.ay = y; p.ox = ox; p.oy = oy; p.vx = vx; p.vy = vy;
  p.drag = drag; p.life = life; p.age = 0; p.size = size; p.grow = grow; p.alpha = alpha;
}

// Burst of particles flying outward. Angle 0 = right on screen.
function burst(fx, kind, x, y, count, vMin, vMax, drag, lifeMin, lifeMax, size, grow, alpha,
  dirAngle = 0, spread = Math.PI * 2, r0 = 0) {
  for (let i = 0; i < count; i++) {
    const a = dirAngle + (Math.random() - 0.5) * spread;
    const c = Math.cos(a), s = Math.sin(a);
    const v = rnd(vMin, vMax);
    const r = r0 * Math.random();
    particle(fx, kind, x, y, c * r, s * r, c * v, s * v, drag, rnd(lifeMin, lifeMax),
      size * rnd(0.75, 1.25), grow, alpha);
  }
}

function smoke(fx, x, y, count, spread, life, size, grow, alpha, vel = 10) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.random() * spread;
    const v = rnd(0.3, 1) * vel;
    particle(fx, K_SMOKE, x, y, Math.cos(a) * r, Math.sin(a) * r,
      Math.cos(a) * v + 3, Math.sin(a) * v - 2, 1.2, life * rnd(0.75, 1.2),
      size * rnd(0.7, 1.3), grow * rnd(0.8, 1.2), alpha * rnd(0.7, 1));
  }
}

function emitter(fx, x, y, life, smokeRate, emberRate, glow) {
  const e = take(fx.emitters);
  e.ax = x; e.ay = y; e.age = 0; e.life = life; e.smokeRate = smokeRate; e.emberRate = emberRate;
  e.smokeAcc = 0; e.emberAcc = 0; e.glow = glow; e.seed = Math.random() * 100;
}

function later(fx, t, type, x, y, s) {
  const d = take(fx.delayed);
  d.t = t; d.type = type; d.x = x; d.y = y; d.s = s;
}

// lockOn: tiny bracket pop, no shake.
function lockOn(fx, x, y) {
  // Re-locking the same spot replaces the bracket rather than stacking it.
  const b = fx.brackets;
  for (let i = 0; i < b.n; i++) {
    const it = b.items[i];
    if (it.ax === x && it.ay === y) { it.age = 0; return; }
  }
  const k = take(b);
  k.ax = x; k.ay = y; k.age = 0; k.life = 0.9; k.size = 13;
}

// launch: deck flash, short smoke puff, small.
function launch(fx, x, y, heading) {
  flash(fx, x, y, 14, 0.14, SP_CYAN, 0.9);
  flash(fx, x, y, 6, 0.08, SP_HOT, 0.8);
  ring(fx, x, y, 3, 18, 0.35, 1, 1, 0.6);
  // Exhaust blows back from the launch heading (screen angle of heading+pi).
  const back = heading + Math.PI;
  const sa = back - Math.PI / 2;    // heading 0 = north = screen up (-y)
  for (let i = 0; i < 5; i++) {
    const a = sa + (Math.random() - 0.5) * 1.6;
    const v = rnd(8, 22);
    particle(fx, K_SMOKE, x, y, 0, 0, Math.cos(a) * v, Math.sin(a) * v, 1.5,
      rnd(1.0, 1.6), rnd(3.5, 5.5), 9, rnd(0.4, 0.55));
  }
  burst(fx, K_SPARK, x, y, 2, 30, 60, 5, 0.12, 0.2, 1, 0, 0.8, sa, 0.9);
  // The interceptor leaving along its heading: one quick bright streak.
  burst(fx, K_SPARK, x, y, 1, 220, 260, 3, 0.22, 0.26, 1.2, 0, 1, heading - Math.PI / 2, 0.05);
  addTrauma(fx, 0.08, 0.2);
}

// intercept: the satisfying one. Medium tier.
function intercept(fx, x, y) {
  // Thin out bursts: the 8th intercept in a second spawns about half as much.
  const thin = 1 / (1 + 0.15 * fx.load);
  fx.load += 1;
  const fa = Math.max(0.45, thin);
  flash(fx, x, y, 22, 0.13, SP_HOT, fa);
  flash(fx, x, y, 26, 0.4, SP_WARM, 0.5 * fa, 0, F_GLOW, 0.25);
  flash(fx, x, y, 18, 0.1, SP_HOT, 0.9 * fa, 0, F_GLINT);
  ring(fx, x, y, 4, 44, 0.65, 0, 1, 0.9);
  ring(fx, x, y, 2, 26, 0.45, 4, 0.75, 0.35, 0.06);
  burst(fx, K_SPARK, x, y, Math.round(10 * thin), 70, 190, 4.5, 0.3, 0.65, 1, 0, 1);
  burst(fx, K_EMBER, x, y, Math.round(4 * thin), 15, 45, 2.2, 0.6, 1.1, 2.2, 0, 0.8);
  smoke(fx, x, y, Math.max(2, Math.round(5 * thin)), 5, 2.2, 4, 9, 0.32, 10);
  addTrauma(fx, 0.14, INTERCEPT_TRAUMA_CAP);
}

// miss: interceptor self-destructs, small dull puff.
function miss(fx, x, y) {
  flash(fx, x, y, 9, 0.1, SP_DULL, 0.7);
  ring(fx, x, y, 2, 14, 0.4, 2, 1, 0.45);
  smoke(fx, x, y, 4, 3, 1.4, 3, 6, 0.28, 6);
  burst(fx, K_SPARK, x, y, 2, 25, 50, 5, 0.15, 0.25, 1, 0, 0.5);
}

// shipHit: big. Flash, fire and smoke, debris, strong shake, hit-stop, red edge.
function shipHit(fx, x, y) {
  flash(fx, x, y, 44, 0.18, SP_HOT, 1);
  flash(fx, x, y, 64, 0.9, SP_WARM, 0.6, 0, F_GLOW, 0.3);
  flash(fx, x, y, 30, 0.14, SP_HOT, 1, 0, F_GLINT);
  ring(fx, x, y, 6, 95, 0.55, 3, 1.75, 1);
  ring(fx, x, y, 4, 60, 1.0, 0, 1, 0.5, 0.08);
  burst(fx, K_SPARK, x, y, 24, 90, 260, 4, 0.35, 0.8, 1.2, 0, 1);
  burst(fx, K_DEBRIS, x, y, 12, 40, 120, 2.2, 0.9, 1.6, 2, 0, 1);
  burst(fx, K_EMBER, x, y, 8, 20, 70, 2, 0.8, 1.5, 2.6, 0, 0.9);
  smoke(fx, x, y, 8, 10, 3.2, 7, 12, 0.4, 16);
  emitter(fx, x, y, 6, 3.5, 4, 0.8);
  addTrauma(fx, 0.75);
  addHitStop(fx, 0.09);
  screenFlash(fx, 0.5, 0.6);
}

// shipLost: biggest, long. Main blast, secondary explosions, long fire.
function shipLost(fx, x, y) {
  flash(fx, x, y, 80, 0.26, SP_HOT, 1);
  flash(fx, x, y, 110, 1.6, SP_WARM, 0.65, 0, F_GLOW, 0.35);
  flash(fx, x, y, 48, 0.2, SP_HOT, 1, 0, F_GLINT);
  ring(fx, x, y, 8, 160, 0.8, 3, 2, 1);
  ring(fx, x, y, 6, 110, 1.3, 0, 1.25, 0.6, 0.12);
  ring(fx, x, y, 4, 70, 1.6, 4, 0.75, 0.35, 0.3);
  burst(fx, K_SPARK, x, y, 40, 110, 340, 3.5, 0.4, 1.0, 1.3, 0, 1);
  burst(fx, K_DEBRIS, x, y, 26, 40, 160, 1.8, 1.2, 2.4, 2.2, 0, 1);
  burst(fx, K_EMBER, x, y, 14, 20, 90, 1.8, 1, 2, 3, 0, 0.9);
  smoke(fx, x, y, 12, 16, 5, 7, 11, 0.45, 20);
  emitter(fx, x, y, 14, 4.5, 5, 1.2);
  later(fx, 0.35, 0, x, y, 0.7);
  later(fx, 0.8, 0, x, y, 0.55);
  later(fx, 1.45, 0, x, y, 0.45);
  addTrauma(fx, 1);
  addHitStop(fx, 0.14);
  screenFlash(fx, 0.7, 1.2);
  fx.dark = 1; fx.darkLife = 2.2;
}

// Secondary explosion near the wreck (scheduled by shipLost).
function secondary(fx, x, y, s) {
  // Offsets are in world metres scaled so they read at any zoom: about 25 px
  // at 120 m/px. They are baked into the particle offsets instead.
  const a = Math.random() * Math.PI * 2;
  const r = rnd(10, 26);
  const ox = Math.cos(a) * r, oy = Math.sin(a) * r;
  flashOff(fx, x, y, ox, oy, 30 * s, 0.16, SP_HOT, 1);
  flashOff(fx, x, y, ox, oy, 46 * s, 0.6, SP_WARM, 0.45);
  for (let i = 0; i < Math.round(12 * s); i++) {
    const b = Math.random() * Math.PI * 2, v = rnd(60, 200);
    particle(fx, K_SPARK, x, y, ox, oy, Math.cos(b) * v, Math.sin(b) * v, 4, rnd(0.3, 0.6), 1, 0, 1);
  }
  for (let i = 0; i < 4; i++) {
    particle(fx, K_SMOKE, x, y, ox + rnd(-4, 4), oy + rnd(-4, 4), rnd(-8, 8) + 3, rnd(-8, 8) - 2,
      1.2, rnd(2.5, 3.5), rnd(5, 8), 11, 0.38);
  }
  addTrauma(fx, 0.25 * s);
}

// Flash with a pixel offset: use a particle-like flash by nudging the anchor
// through the ring/flash pools is not possible, so offset flashes are stored
// as glow particles instead.
function flashOff(fx, x, y, ox, oy, r, life, sprite, alpha) {
  // K_EMBER with a large size and no velocity draws as a glow sprite.
  particle(fx, K_EMBER, x, y, ox, oy, 0, 0, 0, life, r, 0, alpha * (sprite === SP_HOT ? 1 : 0.6));
}

// gunFire: Mk 45 muzzle flash along the firing bearing plus a small puff.
// Cheap: about 6 particles, thinned when rounds come several per second.
const GUN_TRAUMA_CAP = 0.04;
function gunFire(fx, x, y, heading) {
  const thin = 1 / (1 + 0.35 * fx.gunLoad);
  fx.gunLoad += 1;
  const sa = heading - Math.PI / 2;           // screen angle: 0 north = screen up
  const c = Math.cos(sa), s = Math.sin(sa);
  // Flash sits a few pixels out along the barrel.
  const f1 = flash(fx, x, y, 7, 0.07, SP_HOT, Math.max(0.5, thin));
  f1.ox = c * 4; f1.oy = s * 4;
  const f2 = flash(fx, x, y, 11, 0.12, SP_WARM, 0.5 * Math.max(0.5, thin), 0, F_GLOW, 0.3);
  f2.ox = c * 7; f2.oy = s * 7;
  // One bright streak out along the bearing (the blast cone).
  particle(fx, K_SPARK, x, y, c * 3, s * 3, c * rnd(140, 180), s * rnd(140, 180), 9,
    0.09, 1, 0, 1);
  if (thin > 0.5) burst(fx, K_SPARK, x, y, 1, 50, 90, 7, 0.08, 0.14, 1, 0, 0.7, sa, 0.7, 3);
  // Smoke puffs blown out along the bearing, drifting.
  const n = Math.max(1, Math.round(3 * thin));
  for (let i = 0; i < n; i++) {
    const v = rnd(18, 34), a = sa + (Math.random() - 0.5) * 0.6;
    particle(fx, K_SMOKE, x, y, c * 5, s * 5, Math.cos(a) * v, Math.sin(a) * v, 2.2,
      rnd(0.8, 1.2), rnd(2.2, 3.2), 6, rnd(0.3, 0.42));
  }
  addTrauma(fx, 0.03, GUN_TRAUMA_CAP);
}

// splash: a shell lands in the sea. White plume pops, a foam ring spreads.
function splash(fx, x, y) {
  const thin = 1 / (1 + 0.3 * fx.splashLoad);
  fx.splashLoad += 1;
  flash(fx, x, y, 7, 0.32, SP_FOAM, 0.85, 0, F_GLOW, 0.5);
  ring(fx, x, y, 2, 16, 0.9, 5, 1, 0.75);
  if (thin > 0.6) ring(fx, x, y, 1, 9, 0.6, 5, 1, 0.35, 0.12);
  const nd = Math.max(2, Math.round(5 * thin));
  for (let i = 0; i < nd; i++) {
    const a = Math.random() * Math.PI * 2, v = rnd(20, 48);
    particle(fx, K_DROP, x, y, 0, 0, Math.cos(a) * v, Math.sin(a) * v, 4.5,
      rnd(0.3, 0.5), 1.6, 0, 0.9);
  }
  const nf = Math.max(1, Math.round(3 * thin));
  for (let i = 0; i < nf; i++) {
    const a = Math.random() * Math.PI * 2, v = rnd(3, 8);
    particle(fx, K_FOAM, x, y, Math.cos(a) * 2, Math.sin(a) * 2, Math.cos(a) * v, Math.sin(a) * v,
      1.5, rnd(0.7, 0.95), rnd(2.5, 3.5), 7, rnd(0.3, 0.42));
  }
}

// boatKill: small boat destroyed. Compact fireball, debris, smoke, water ring.
// Clearly smaller than an intercept.
function boatKill(fx, x, y, heading) {
  const thin = 1 / (1 + 0.25 * fx.gunLoad);
  flash(fx, x, y, 13, 0.1, SP_HOT, 1);
  flash(fx, x, y, 19, 0.45, SP_WARM, 0.55, 0, F_GLOW, 0.3);
  ring(fx, x, y, 2, 15, 0.3, 3, 1, 0.6);
  ring(fx, x, y, 3, 26, 1.0, 5, 1, 0.55, 0.05);
  // Debris carries on a little along the boat's heading.
  const sa = heading - Math.PI / 2;
  burst(fx, K_SPARK, x, y, Math.round(6 * thin), 50, 130, 4.5, 0.25, 0.5, 1, 0, 1);
  burst(fx, K_DEBRIS, x, y, Math.round(5 * thin), 25, 75, 2.5, 0.6, 1.1, 1.6, 0, 1, sa, 2.4);
  burst(fx, K_EMBER, x, y, 2, 10, 30, 2.2, 0.5, 0.9, 2, 0, 0.8);
  smoke(fx, x, y, Math.max(2, Math.round(4 * thin)), 4, 2.4, 3.5, 8, 0.36, 8);
  for (let i = 0; i < 2; i++) {
    const a = Math.random() * Math.PI * 2;
    particle(fx, K_FOAM, x, y, Math.cos(a) * 3, Math.sin(a) * 3, Math.cos(a) * 6, Math.sin(a) * 6,
      1.5, rnd(1, 1.4), 3, 7, 0.3);
  }
  addTrauma(fx, 0.12, INTERCEPT_TRAUMA_CAP);
}

// ---------------------------------------------------------------- update

export function updateFx(fx, dtReal) {
  let dt = +dtReal || 0;
  if (dt <= 0) return;
  if (dt > 0.1) dt = 0.1;
  fx.t += dt;

  // Shake and hit-stop on real time; both end exactly at zero.
  fx.trauma = fx.trauma > SHAKE_DECAY * dt ? fx.trauma - SHAKE_DECAY * dt : 0;
  fx.shakeT += dt * 30;
  fx.hitStop = fx.hitStop > dt ? fx.hitStop - dt : 0;
  fx.load = fx.load > dt * 2 ? fx.load - dt * 2 : 0;
  fx.gunLoad = fx.gunLoad > dt * 2 ? fx.gunLoad - dt * 2 : 0;
  fx.splashLoad = fx.splashLoad > dt * 2 ? fx.splashLoad - dt * 2 : 0;
  if (fx.edge > 0) { fx.edge -= dt / fx.edgeLife * 0.7; if (fx.edge < 0) fx.edge = 0; }
  if (fx.dark > 0) { fx.dark -= dt / fx.darkLife; if (fx.dark < 0) fx.dark = 0; }

  // Delayed events.
  const dl = fx.delayed;
  for (let i = dl.n - 1; i >= 0; i--) {
    const d = dl.items[i];
    d.t -= dt;
    if (d.t <= 0) {
      const x = d.x, y = d.y, s = d.s;
      kill(dl, i);
      secondary(fx, x, y, s);
    }
  }

  // Particles.
  const P = fx.parts;
  for (let i = P.n - 1; i >= 0; i--) {
    const p = P.items[i];
    p.age += dt;
    if (p.age >= p.life) { kill(P, i); continue; }
    if (p.drag > 0) {
      const f = Math.exp(-p.drag * dt);
      p.vx *= f; p.vy *= f;
    }
    p.ox += p.vx * dt; p.oy += p.vy * dt;
    // Smoke growth slows with age so big plumes stay cheap to draw.
    p.size += p.grow * dt * (1 - p.age / p.life);
  }

  ageList(fx.flashes, dt);
  ageList(fx.rings, dt);
  const B = fx.brackets;
  for (let i = B.n - 1; i >= 0; i--) {
    const b = B.items[i];
    b.age += dt;
    if (b.age >= b.life) kill(B, i);
  }

  // Fire emitters.
  const E = fx.emitters;
  for (let i = E.n - 1; i >= 0; i--) {
    const e = E.items[i];
    e.age += dt;
    if (e.age >= e.life) { kill(E, i); continue; }
    const ek = e.age / e.life, fade = ek < 0.6 ? 1 : 1 - (ek - 0.6) / 0.4;
    e.smokeAcc += e.smokeRate * fade * dt;
    e.emberAcc += e.emberRate * fade * dt;
    while (e.smokeAcc >= 1) {
      e.smokeAcc -= 1;
      // Smoke drifts down-wind (east-south-east on screen) and spreads.
      particle(fx, K_SMOKE, e.ax, e.ay, rnd(-3, 3), rnd(-3, 3), rnd(6, 14), rnd(-2, 6), 0.4,
        rnd(3, 4.5), rnd(4, 6), rnd(8, 12), rnd(0.32, 0.46));
    }
    while (e.emberAcc >= 1) {
      e.emberAcc -= 1;
      const a = Math.random() * Math.PI * 2, v = rnd(8, 30);
      particle(fx, K_EMBER, e.ax, e.ay, 0, 0, Math.cos(a) * v, Math.sin(a) * v, 2,
        rnd(0.4, 0.8), rnd(1.4, 2.2), 0, 0.8);
    }
  }
}

function ageList(pool, dt) {
  for (let i = pool.n - 1; i >= 0; i--) {
    const it = pool.items[i];
    if (it.delay > 0) { it.delay -= dt; if (it.delay > 0) continue; it.age = -it.delay; it.delay = 0; continue; }
    it.age += dt;
    if (it.age >= it.life) kill(pool, i);
  }
}

// ---------------------------------------------------------------- sprites

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }
  return null;
}

function radialSprite(stops) {
  const S = 64;
  const c = makeCanvas(S, S);
  if (!c) return null;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  for (let i = 0; i < stops.length; i += 2) grad.addColorStop(stops[i], stops[i + 1]);
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  return c;
}

function buildSprites() {
  return [
    radialSprite([0, 'rgba(255,255,250,1)', 0.18, 'rgba(255,244,214,0.95)', 0.42, 'rgba(255,190,120,0.45)', 0.7, 'rgba(255,130,80,0.12)', 1, 'rgba(255,110,70,0)']),
    radialSprite([0, 'rgba(255,190,110,0.85)', 0.35, 'rgba(255,130,70,0.45)', 0.7, 'rgba(220,80,50,0.12)', 1, 'rgba(200,60,40,0)']),
    radialSprite([0, 'rgba(235,250,255,1)', 0.25, 'rgba(160,225,255,0.7)', 0.6, 'rgba(110,200,255,0.18)', 1, 'rgba(90,190,255,0)']),
    radialSprite([0, 'rgba(120,138,156,0.9)', 0.45, 'rgba(98,114,132,0.55)', 0.8, 'rgba(80,96,114,0.15)', 1, 'rgba(70,86,104,0)']),
    radialSprite([0, 'rgba(230,200,170,0.85)', 0.3, 'rgba(190,140,110,0.45)', 0.7, 'rgba(140,110,100,0.1)', 1, 'rgba(120,100,95,0)']),
    radialSprite([0, 'rgba(255,240,200,1)', 0.3, 'rgba(255,170,100,0.7)', 0.65, 'rgba(255,110,60,0.2)', 1, 'rgba(255,90,50,0)']),
    radialSprite([0, 'rgba(240,250,255,0.95)', 0.3, 'rgba(210,235,250,0.7)', 0.65, 'rgba(170,210,235,0.22)', 1, 'rgba(150,200,230,0)'])
  ];
}

function buildVignette() {
  const S = 256;
  const c = makeCanvas(S, S);
  if (!c) return null;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(S / 2, S / 2, S * 0.28, S / 2, S / 2, S * 0.72);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.12)');
  grad.addColorStop(1, 'rgba(255,255,255,1)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  return c;
}

// Tinted copies of the vignette mask (red edge, dark edge).
function tintedVignette(mask, color) {
  const c = makeCanvas(mask.width, mask.height);
  const g = c.getContext('2d');
  g.drawImage(mask, 0, 0);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = color;
  g.fillRect(0, 0, c.width, c.height);
  return c;
}

// ---------------------------------------------------------------- draw

// World-anchored effects. ctx is in CSS-pixel space. Draw inside the same
// shake translation as the map so effects stay glued to it.
export function drawFx(ctx, cam, fx) {
  const P = fx.parts, F = fx.flashes, R = fx.rings, B = fx.brackets, E = fx.emitters;
  if (P.n + F.n + R.n + B.n + E.n === 0) return;
  if (!fx.sprites) { fx.sprites = buildSprites(); if (!fx.sprites[0]) return; }
  const sp = fx.sprites;
  const z = zoomScale(cam.mpp);
  // Same formula as worldToScreen in camera.js, inlined to avoid allocating.
  const inv = 1 / cam.mpp, cx = cam.w / 2, cy = cam.h / 2, camX = cam.x, camY = cam.y;
  const W = cam.w, H = cam.h;
  const fs = fx.flashScale;

  ctx.save();

  // Smoke first, normal blending, so the bright parts sit on top.
  ctx.globalCompositeOperation = 'source-over';
  for (let i = 0; i < P.n; i++) {
    const p = P.items[i];
    if (p.kind !== K_SMOKE && p.kind !== K_FOAM) continue;
    const k = p.age / p.life;
    // Fade in over the first 10 %, then out.
    const a = p.alpha * (k < 0.1 ? k / 0.1 : (1 - k) * (1 - k) / 0.81);
    if (a <= 0.02) continue;
    const r = p.size * z;
    const sx = (p.ax - camX) * inv + cx + p.ox * z, sy = (camY - p.ay) * inv + cy + p.oy * z;
    if (sx < -r || sy < -r || sx > W + r || sy > H + r) continue;
    ctx.globalAlpha = a;
    ctx.drawImage(sp[p.kind === K_FOAM ? SP_FOAM : SP_SMOKE], sx - r, sy - r, r * 2, r * 2);
  }

  // Bright parts. Plain source-over: on a near-black map it looks almost the
  // same as additive 'lighter', and software raster draws it about twice as
  // fast. Lines stay at 1 px (the hairline fast path).

  // Fire glow under burning wreck, flickering.
  for (let i = 0; i < E.n; i++) {
    const e = E.items[i];
    const k = e.age / e.life;
    const t = fx.t + e.seed;
    const flick = 0.75 + 0.15 * Math.sin(t * 13) + 0.1 * Math.sin(t * 29 + 1.7);
    // Holds near full for most of its life, then dies away.
    const tail = k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4;
    const a = Math.min(1, e.age * 3) * tail * 0.8 * flick * Math.max(0.35, fs);
    if (a <= 0.004) continue;
    const r = (14 + 8 * e.glow) * z * (0.9 + 0.1 * flick);
    const sx = (e.ax - camX) * inv + cx, sy = (camY - e.ay) * inv + cy;
    if (sx < -r || sy < -r || sx > W + r || sy > H + r) continue;
    ctx.globalAlpha = a;
    ctx.drawImage(sp[SP_WARM], sx - r, sy - r, r * 2, r * 2);
    const rc = 3.2 * z * flick;
    ctx.globalAlpha = a * 0.9;
    ctx.drawImage(sp[SP_EMBER], sx - rc, sy - rc, rc * 2, rc * 2);
  }

  // Flashes.
  if (fs > 0) {
    for (let i = 0; i < F.n; i++) {
      const f = F.items[i];
      if (f.delay > 0) continue;
      const k = f.age / f.life;
      const inv1 = 1 - k;
      const a = f.alpha * inv1 * inv1 * fs;
      if (a <= 0.004) continue;
      const sx = (f.ax - camX) * inv + cx + f.ox * z, sy = (camY - f.ay) * inv + cy + f.oy * z;
      const r = f.r * z * (1 - f.grow + f.grow * easeOutCubic(k));
      if (sx < -r || sy < -r || sx > W + r || sy > H + r) continue;
      ctx.globalAlpha = a;
      if (f.shape === F_GLINT) {
        ctx.fillStyle = '#fff8ea';
        const L = r * (0.6 + 0.6 * k), th = 1;
        ctx.fillRect(sx - L, sy - th / 2, L * 2, th);
        ctx.fillRect(sx - th / 2, sy - L, th, L * 2);
      } else {
        ctx.drawImage(sp[f.sprite], sx - r, sy - r, r * 2, r * 2);
      }
    }
  }

  // Rings.
  ctx.lineWidth = 1;
  for (let i = 0; i < R.n; i++) {
    const g = R.items[i];
    if (g.delay > 0) continue;
    const k = g.age / g.life;
    const a = g.alpha * Math.pow(1 - k, 1.6);
    if (a <= 0.004) continue;
    const r = (g.r0 + (g.r1 - g.r0) * easeOutCubic(k)) * z;
    const sx = (g.ax - camX) * inv + cx, sy = (camY - g.ay) * inv + cy;
    if (sx < -r || sy < -r || sx > W + r || sy > H + r) continue;
    ctx.globalAlpha = a;
    ctx.strokeStyle = RING_COL[g.col];
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    // "Heavier" rings get a second hairline just inside instead of a wide line.
    if (g.width > 1 && r > 4 && k < 0.6) {
      ctx.moveTo(sx + r - 1.4, sy);
      ctx.arc(sx, sy, r - 1.4, 0, Math.PI * 2);
    }
    ctx.stroke();
  }

  // Embers (glow dots) and debris (hot fragments) one by one; sparks are
  // sorted into colour x alpha buckets and stroked as a few batched paths.
  const BK = fx.bucketN, BI = fx.bucketIdx;
  for (let b = 0; b < SPARK_BUCKETS; b++) BK[b] = 0;
  for (let i = 0; i < P.n; i++) {
    const p = P.items[i];
    if (p.kind === K_SMOKE || p.kind === K_FOAM) continue;
    const k = p.age / p.life;
    if (p.kind === K_SPARK) {
      const a = p.alpha * (1 - k * k);
      if (a <= 0.02) continue;
      const col = k < 0.3 ? 0 : k < 0.65 ? 1 : 2;
      let lvl = (a * ALPHA_LEVELS) | 0;
      if (lvl >= ALPHA_LEVELS) lvl = ALPHA_LEVELS - 1;
      const b = col * ALPHA_LEVELS + lvl;
      BI[b * MAX_PARTICLES + BK[b]++] = i;
      continue;
    }
    const sx = (p.ax - camX) * inv + cx + p.ox * z, sy = (camY - p.ay) * inv + cy + p.oy * z;
    if (sx < -60 || sy < -60 || sx > W + 60 || sy > H + 60) continue;
    if (p.kind === K_EMBER) {
      const big = p.size > 8;
      const a = p.alpha * (1 - k) * (big ? fs : 1);
      if (a <= 0.004) continue;
      const r = p.size * z * (big ? (0.7 + 0.3 * easeOutCubic(k)) : 1);
      ctx.globalAlpha = a;
      ctx.drawImage(sp[big ? SP_HOT : SP_EMBER], sx - r, sy - r, r * 2, r * 2);
    } else {
      const a = p.alpha * (1 - k);
      if (a <= 0.004) continue;
      ctx.globalAlpha = a;
      ctx.fillStyle = p.kind === K_DROP ? FOAM_COL : DEBRIS_COL[k < 0.25 ? 0 : k < 0.6 ? 1 : 2];
      const s = p.size * (1 - 0.4 * k);
      ctx.fillRect(sx - s / 2, sy - s / 2, s, s);
    }
  }
  ctx.lineCap = 'butt';
  ctx.lineWidth = 1;
  for (let b = 0; b < SPARK_BUCKETS; b++) {
    const n = BK[b];
    if (!n) continue;
    const col = (b / ALPHA_LEVELS) | 0, lvl = b - col * ALPHA_LEVELS;
    ctx.globalAlpha = (lvl + 0.5) / ALPHA_LEVELS;
    ctx.strokeStyle = SPARK_COL[col];
    ctx.beginPath();
    const base = b * MAX_PARTICLES;
    for (let j = 0; j < n; j++) {
      const p = P.items[BI[base + j]];
      const sx = (p.ax - camX) * inv + cx + p.ox * z, sy = (camY - p.ay) * inv + cy + p.oy * z;
      if (sx < -60 || sy < -60 || sx > W + 60 || sy > H + 60) continue;
      // Streak length follows speed.
      const ex = p.vx * 0.035 * z, ey = p.vy * 0.035 * z;
      ctx.moveTo(sx - ex, sy - ey);
      ctx.lineTo(sx, sy);
    }
    ctx.stroke();
  }

  // Lock brackets: four corners that pop in with a small overshoot.
  ctx.globalCompositeOperation = 'source-over';
  if (B.n) {
    ctx.strokeStyle = BRACKET_COL;
    ctx.lineWidth = 1;
    ctx.lineCap = 'butt';
    for (let i = 0; i < B.n; i++) {
      const b = B.items[i];
      const k = b.age / b.life;
      const pin = Math.min(1, b.age / 0.18);
      const scale = 1.7 - 0.7 * easeOutBack(pin);
      const a = k < 0.65 ? 1 : 1 - (k - 0.65) / 0.35;
      const sx = (b.ax - camX) * inv + cx, sy = (camY - b.ay) * inv + cy;
      const h = b.size * scale, c = 4.5;
      ctx.globalAlpha = a * (0.5 + 0.5 * pin);
      ctx.beginPath();
      ctx.moveTo(sx - h, sy - h + c); ctx.lineTo(sx - h, sy - h); ctx.lineTo(sx - h + c, sy - h);
      ctx.moveTo(sx + h - c, sy - h); ctx.lineTo(sx + h, sy - h); ctx.lineTo(sx + h, sy - h + c);
      ctx.moveTo(sx + h, sy + h - c); ctx.lineTo(sx + h, sy + h); ctx.lineTo(sx + h - c, sy + h);
      ctx.moveTo(sx - h + c, sy + h); ctx.lineTo(sx - h, sy + h); ctx.lineTo(sx - h, sy + h - c);
      ctx.stroke();
      // A short bright tick at the moment the lock lands.
      if (b.age < 0.12) {
        ctx.globalAlpha = (1 - b.age / 0.12) * 0.8;
        ctx.beginPath();
        ctx.arc(sx, sy, h * 0.35, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

// Full-screen effects: red screen-edge flash and the dark vignette pulse.
// Draw unshaken, after the world and before (or just under) the HUD.
export function drawFxScreen(ctx, w, h, fx) {
  if (fx.edge <= 0 && fx.dark <= 0) return;
  if (!fx.vignette) {
    const mask = buildVignette();
    if (!mask) return;
    fx.vignette = { red: tintedVignette(mask, '#ff4a3a'), dark: tintedVignette(mask, '#000000') };
  }
  ctx.save();
  if (fx.dark > 0) {
    // Dark pulse is not a flash, so it ignores flashScale.
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 0.55 * Math.sin(Math.min(1, fx.dark) * Math.PI * 0.5);
    ctx.drawImage(fx.vignette.dark, 0, 0, w, h);
  }
  if (fx.edge > 0 && fx.flashScale > 0) {
    ctx.globalCompositeOperation = 'lighter';
    const e = fx.edge;
    ctx.globalAlpha = Math.min(1, e * e * 1.6) * fx.flashScale;
    ctx.drawImage(fx.vignette.red, 0, 0, w, h);
  }
  ctx.restore();
}
