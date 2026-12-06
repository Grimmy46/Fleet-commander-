// Fleet Command: region map and one ship.
// Glue only: owns the frame loop and wires simulation, camera, drawing,
// input and HUD together.
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-sans-condensed/latin-400.css';
import '@fontsource/ibm-plex-sans-condensed/latin-500.css';
import '@fontsource/ibm-plex-sans-condensed/latin-600.css';
import './style.css';

import { createWorld, stepWorld, advanceWorld, orderMove, orderMoveXY, orderStop, orderSpeed, setTimeScale, TIME_SCALES } from './sim/world.js';
import { KTS } from './sim/ship.js';
import { ll2xy, xy2ll, isLandXY } from './sim/geo.js';
import { createCamera, resizeCamera, updateCamera, setView, flyTo, regionView } from './render/camera.js';
import { drawMap, drawMapOverlay } from './render/map.js';
import { createShipView, trackShip, addPing, updatePings, drawWake, drawCourse, drawShip, drawPings } from './render/ship.js';
import { createHud, updateHud, barHeight, hideStart, toggleHelp, toast, clearToast, startHints, hintDone } from './ui/hud.js';
import { attachInput } from './input.js';
import { VERSION } from './version.js';

const canvas = document.getElementById('view');
const ctx = canvas.getContext('2d', { alpha: false });

const world = createWorld();
const cam = createCamera();
const shipView = createShipView();
let mode = 'start';          // 'start' -> 'play'
let dpr = 1;
let realTime = 0;            // seconds of real time, for animation only
let lastFrame = 0;

const SHIP_VIEW_MPP = 55;    // zoom the intro settles on
const PATROL_TIME_SCALE = 20;

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(320, window.innerWidth), h = Math.max(240, window.innerHeight);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  resizeCamera(cam, w, h);
}

function begin(skipIntro = false) {
  if (mode !== 'start') return;
  mode = 'play';
  hideStart(hud, skipIntro);
  // Patrol runs fast; a real ship crawls across a map this size at true speed.
  if (!skipIntro) setTimeScale(world, PATROL_TIME_SCALE);
  if (skipIntro) setView(cam, world.ship.x, world.ship.y, SHIP_VIEW_MPP);
  else flyTo(cam, world.ship.x, world.ship.y, SHIP_VIEW_MPP, 2.4);
  if (!skipIntro) setTimeout(() => startHints(hud), 2200);
}

const actions = {
  canPlay: () => mode === 'play',
  start: () => begin(),
  orderMove(x, y, append) {
    const ok = orderMoveXY(world, x, y, { append });
    if (!ok) {
      addPing(shipView, x, y, false);
      toast(hud, isLandXY(x, y) ? 'CANNOT SAIL THERE · LAND' : 'NO SAFE PASSAGE TO THAT POINT', true, 1.8);
      return false;
    }
    // Too close inshore: the course ends at the nearest safe water instead.
    const end = world.ship.waypoints[world.ship.waypoints.length - 1];
    const moved = Math.hypot(end.x - x, end.y - y) > 400;
    addPing(shipView, end.x, end.y, true);
    if (moved) toast(hud, 'TOO CLOSE TO SHORE · HOLDING OFF IN SAFE WATER', false, 2.6);
    else clearToast(hud);
    hintDone(hud, 'course');
    return true;
  },
  stop() { orderStop(world); toast(hud, 'ALL STOP'); },
  changeSpeed(d) {
    const v = orderSpeed(world, Math.round(world.ship.orderedSpeed / KTS) + d);
    toast(hud, v === 0 ? 'ORDERED ALL STOP' : `ORDERED SPEED ${v} KTS`, false, 1.4);
    hintDone(hud, 'speed');
  },
  setTimeScale(n) { world.paused = false; setTimeScale(world, n); hintDone(hud, 'time'); },
  togglePause() { world.paused = !world.paused; },
  toggleFollow() { cam.follow = !cam.follow; cam.fly = null; },
  toggleHelp() { toggleHelp(hud); hintDone(hud, 'speed'); },
  closeHelp() { toggleHelp(hud, false); },
  regionView() { const v = regionView(cam); cam.follow = false; flyTo(cam, v.x, v.y, v.mpp, 1.2); },
  onZoom() { hintDone(hud, 'zoom'); },
  onPan() { hintDone(hud, 'zoom'); },
  onCursor(p, type) { hud.cursor = p && type !== 'touch' ? p : null; }
};

const hud = createHud(actions);
attachInput(canvas, cam, actions);
window.addEventListener('resize', resize);
resize();
{ const v = regionView(cam); setView(cam, v.x, v.y, v.mpp); }

function handleEvents() {
  for (const ev of world.events) {
    if (ev.type === 'arrived') toast(hud, 'ARRIVED · HOLDING POSITION');
    else if (ev.type === 'blocked') toast(hud, 'STOPPED · LAND AHEAD', true, 3.5);
  }
  world.events.length = 0;
}

function draw() {
  drawMap(ctx, cam, dpr);
  drawWake(ctx, cam, shipView, world.ship);
  drawCourse(ctx, cam, world.ship, realTime);
  drawShip(ctx, cam, world.ship, realTime);
  drawPings(ctx, cam, shipView);
  drawMapOverlay(ctx, cam, barHeight(hud));
}

function frame(now) {
  const dt = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000));   // a hidden tab must not cause a jump
  lastFrame = now;
  realTime += dt;
  if (mode === 'play') {
    stepWorld(world, dt);
    trackShip(shipView, world.ship);
    handleEvents();
  }
  updatePings(shipView, dt);
  updateCamera(cam, dt, world.ship);
  draw();
  updateHud(hud, world, cam);
  requestAnimationFrame(frame);
}

// ── Hooks for automated tests and debugging ───────────────────
function advance(seconds) {
  // Run in slices so the wake picks up the path sailed.
  let left = Math.max(0, seconds);
  while (left > 1e-9) {
    const s = Math.min(5, left);
    advanceWorld(world, s);
    trackShip(shipView, world.ship);
    left -= s;
  }
  handleEvents();
  updateCamera(cam, 0, world.ship);
  draw();
  updateHud(hud, world, cam);
}

window.__fc = {
  ready: false,
  version: VERSION,
  world, camera: cam,
  zoomTo(mpp, lat, lon) {
    begin(true);
    const p = lat === undefined ? { x: cam.x, y: cam.y } : ll2xy(lat, lon);
    cam.follow = false;
    setView(cam, p.x, p.y, mpp);
    draw();
  },
  orderMove(lat, lon, append = false) { begin(true); return orderMove(world, lat, lon, { append }); },
  orderSpeed(kts) { return orderSpeed(world, kts); },
  setTimeScale(n) { world.paused = false; return setTimeScale(world, n); },
  advance,
  timeScales: TIME_SCALES
};
window.advanceTime = (ms) => advance(ms / 1000);
window.render_game_to_text = () => {
  const s = world.ship;
  const ll = xy2ll(s.x, s.y);
  const c = xy2ll(cam.x, cam.y);
  let hdg = (s.heading * 180) / Math.PI; if (hdg < 0) hdg += 360;
  const r = (v, n) => Number(v.toFixed(n));
  return JSON.stringify({
    note: 'Map: north up. lat/lon in degrees, headingDeg clockwise from north, camera.mpp = metres per pixel.',
    mode, version: VERSION,
    time: r(world.time, 2), timeScale: world.timeScale, paused: world.paused,
    ship: {
      name: s.name, lat: r(ll.lat, 5), lon: r(ll.lon, 5), headingDeg: r(hdg, 1),
      speedKts: r(s.speed / KTS, 2), orderedSpeedKts: r(s.orderedSpeed / KTS, 1),
      status: s.aground ? 'stopped by land' : s.waypoints.length ? 'under way' : 'holding',
      aground: s.aground,
      waypoints: s.waypoints.map((w) => { const q = xy2ll(w.x, w.y); return { lat: r(q.lat, 5), lon: r(q.lon, 5) }; })
    },
    camera: { lat: r(c.lat, 5), lon: r(c.lon, 5), mpp: r(cam.mpp, 3), follow: cam.follow },
    view: { w: cam.w, h: cam.h }
  });
};

// Draw text only once the fonts are in, so labels do not jump.
const fonts = document.fonts
  ? Promise.all(['500 12px "IBM Plex Mono"', '600 13px "IBM Plex Sans Condensed"', '500 15px "IBM Plex Sans Condensed"'].map((f) => document.fonts.load(f))).catch(() => {})
  : Promise.resolve();
Promise.race([fonts, new Promise((res) => setTimeout(res, 1500))]).then(() => {
  lastFrame = performance.now();
  requestAnimationFrame(frame);
  window.__fc.ready = true;
});
