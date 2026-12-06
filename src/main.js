// Fleet Command: region map, one ship, missile defence.
// Glue only: owns the frame loop and wires simulation, camera, drawing,
// input and HUD together.
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-sans-condensed/latin-400.css';
import '@fontsource/ibm-plex-sans-condensed/latin-500.css';
import '@fontsource/ibm-plex-sans-condensed/latin-600.css';
import './style.css';

import { createWorld, resetWorld, stepWorld, advanceWorld, orderMove, orderMoveXY, orderStop, orderSpeed, setTimeScale, TIME_SCALES } from './sim/world.js';
import { orderFire, spawnWave, threatsActive, threatById, engagedCount, timeToImpact, realDist, RADAR_RANGE, COMBAT_MAX_SCALE, WAVES } from './sim/combat.js';
import { createFireControl, updateHover, hoverProgress, toggleLock, unlock, clearLocks, pruneLocks, restHover } from './sim/firecontrol.js';
import { KTS } from './sim/ship.js';
import { ll2xy, xy2ll, isLandXY, mapScaleAtY } from './sim/geo.js';
import { createCamera, resizeCamera, updateCamera, setView, flyTo, regionView, worldToScreen } from './render/camera.js';
import { drawMap, drawMapOverlay } from './render/map.js';
import { createShipView, trackShip, addPing, updatePings, drawWake, drawCourse, drawShip, drawPings } from './render/ship.js';
import { createCombatView, updateCombatView, drawRadar, drawCombat, pickThreat, addPop, noteLock } from './render/combat.js';
import { createFx, emitFx, updateFx, drawFx, drawFxScreen, fxShake, fxHitStop, clearFx } from './render/fx.js';
import { createAudio } from './audio/mixer.js';
import { SOUNDS } from './audio/sounds.js';
import { createHud, updateHud, barHeight, hideStart, toggleHelp, toast, clearToast, startHints, hintDone, combatHint, combatHintDone, resetHints, showEnd, hideEnd, setMuteButton } from './ui/hud.js';
import { attachInput } from './input.js';
import { VERSION } from './version.js';

const canvas = document.getElementById('view');
const ctx = canvas.getContext('2d', { alpha: false });

const world = createWorld();
const cam = createCamera();
const shipView = createShipView();
const fc = createFireControl();
const combatView = createCombatView();
const fx = createFx();
const audio = createAudio(SOUNDS);
let mode = 'start';          // 'start' -> 'play' -> 'over' -> 'play' ...
let cursor = null;           // mouse position on the screen, or null
let underCursor = 0;         // id of the missile the mouse is on
let overAt = 0;              // real time the fight ended
let fitWave = 0;             // wave the camera last zoomed out for
const TOP_INSET = 100;       // px under the top edge taken by the alert banner and hint
let lastAlert = -99, lastPip = -99, lastTick = -99;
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
  audio.unlock();
  audio.startLoop('ambBridge');
  hideStart(hud, skipIntro);
  // Patrol runs fast; a real ship crawls across a map this size at true speed.
  if (!skipIntro) setTimeScale(world, PATROL_TIME_SCALE);
  if (skipIntro) setView(cam, world.ship.x, world.ship.y, SHIP_VIEW_MPP);
  else flyTo(cam, world.ship.x, world.ship.y, SHIP_VIEW_MPP, 2.4);
  if (!skipIntro) setTimeout(() => startHints(hud), 2200);
}

// Fresh attack on the same sea.
function restart() {
  if (mode !== 'over' || hud.el.end.hidden) return;      // only once the card is up
  document.body.classList.remove('ended');
  clearToast(hud);
  fitWave = 0;
  resetWorld(world);
  clearLocks(fc);
  clearFx(fx);
  combatView.pops.length = 0;
  shipView.trail.length = 0;
  hideEnd(hud);
  resetHints(hud);
  mode = 'play';
  setTimeScale(world, PATROL_TIME_SCALE);
  cam.follow = false;
  flyTo(cam, world.ship.x, world.ship.y, SHIP_VIEW_MPP, 1.2);
  audio.play('uiClick');
}

// Zoom out so the whole radar picture is on the screen.
function combatView_fit() {
  if (fitWave === world.combat.wave) return;      // later groups of the same wave leave the player's view alone
  fitWave = world.combat.wave;
  const radius = Math.min(cam.w / 2 - 24, cam.h / 2 - Math.max(TOP_INSET + 8, barHeight(hud) + 12));
  const mpp = (RADAR_RANGE * 1.05 * mapScaleAtY(world.ship.y)) / Math.max(120, radius);
  cam.follow = true;
  flyTo(cam, world.ship.x, world.ship.y, mpp, 1.1);
}

function lockSound(result, t) {
  if (result === 'locked' || result === 'full') {
    noteLock(combatView, t.id, realTime);
    emitFx(fx, 'lockOn', { x: t.x, y: t.y });
    audio.play(result === 'full' ? 'lockFull' : 'lockOn');
    combatHintDone(hud, 'lock');
    combatHint(hud, 'fire');
  } else if (result === 'capped') {
    audio.play('refused');
    toast(hud, 'ALL 4 LOCKS IN USE · FIRE OR PRESS C TO CLEAR', true, 2);
  } else if (result === 'unlocked') {
    audio.play('unlock');
  }
}

const actions = {
  canPlay: () => mode === 'play',
  isOver: () => mode === 'over',
  start: () => (mode === 'over' ? restart() : begin()),
  restart,
  fire() {
    if (mode !== 'play') return;
    if (!fc.locked.length) {
      audio.play('dryFire');
      if (threatsActive(world)) toast(hud, 'NOTHING LOCKED', true, 1.4);
      return;
    }
    const n = orderFire(world, fc.locked);
    clearLocks(fc);
    restHover(fc, underCursor);
    if (!n) { audio.play('dryFire'); return; }
    combatHintDone(hud, 'fire');
    toast(hud, n === 1 ? 'BIRD AWAY' : `${n} BIRDS AWAY`, false, 1.4);
  },
  clearLocks() { if (clearLocks(fc)) { audio.play('unlock'); toast(hud, 'LOCKS CLEARED', false, 1.2); } },
  // A tap or right-click on a missile. True if it was used.
  onTarget(sx, sy, touch) {
    if (mode !== 'play') return false;
    const t = pickThreat(cam, world.combat, sx, sy, touch ? 40 : undefined);
    if (!t) return false;
    if (touch) { lockSound(toggleLock(fc, t.id), t); return true; }
    if (unlock(fc, t.id)) { audio.play('unlock'); return true; }
    return false;
  },
  toggleMute() {
    audio.unlock();
    audio.setMuted(!audio.isMuted());
    setMuteButton(hud, audio.isMuted());
    toast(hud, audio.isMuted() ? 'SOUND OFF' : 'SOUND ON', false, 1.2);
  },
  orderMove(x, y, append) {
    const ok = orderMoveXY(world, x, y, { append });
    if (!ok) {
      addPing(shipView, x, y, false);
      audio.play('refused');
      toast(hud, isLandXY(x, y) ? 'CANNOT SAIL THERE · LAND' : 'NO SAFE PASSAGE TO THAT POINT', true, 1.8);
      return false;
    }
    // Too close inshore: the course ends at the nearest safe water instead.
    const end = world.ship.waypoints[world.ship.waypoints.length - 1];
    const moved = Math.hypot(end.x - x, end.y - y) > 400;
    addPing(shipView, end.x, end.y, true);
    audio.play('order');
    if (moved) toast(hud, 'TOO CLOSE TO SHORE · HOLDING OFF IN SAFE WATER', false, 2.6);
    else clearToast(hud);
    hintDone(hud, 'course');
    return true;
  },
  stop() { orderStop(world); audio.play('order'); toast(hud, 'ALL STOP'); },
  changeSpeed(d) {
    const v = orderSpeed(world, Math.round(world.ship.orderedSpeed / KTS) + d);
    audio.play('uiClick');
    toast(hud, v === 0 ? 'ORDERED ALL STOP' : `ORDERED SPEED ${v} KTS`, false, 1.4);
    hintDone(hud, 'speed');
  },
  setTimeScale(n) {
    world.paused = false;
    const got = setTimeScale(world, n);
    audio.play(got === n ? 'timeChange' : 'refused');
    if (got !== n) toast(hud, `MISSILES INBOUND · TIME HELD AT ×${COMBAT_MAX_SCALE}`, true, 2);
    hintDone(hud, 'time');
  },
  togglePause() { world.paused = !world.paused; audio.play('timeChange'); },
  toggleFollow() { cam.follow = !cam.follow; cam.fly = null; },
  toggleHelp() { toggleHelp(hud); hintDone(hud, 'speed'); },
  closeHelp() { toggleHelp(hud, false); },
  regionView() { const v = regionView(cam); cam.follow = false; flyTo(cam, v.x, v.y, v.mpp, 1.2); },
  onZoom() { hintDone(hud, 'zoom'); },
  onPan() { hintDone(hud, 'zoom'); },
  onCursor(p, type) { cursor = p && type !== 'touch' ? p : null; }
};

const hud = createHud(actions);
attachInput(canvas, cam, actions);
window.addEventListener('resize', resize);
resize();
{ const v = regionView(cam); setView(cam, v.x, v.y, v.mpp); }

function handleEvents() {
  for (const ev of world.events) {
    switch (ev.type) {
      case 'arrived': toast(hud, 'ARRIVED · HOLDING POSITION'); break;
      case 'blocked': toast(hud, 'STOPPED · LAND AHEAD', true, 3.5); break;
      case 'detected':
        // One alarm for a group, not one for each missile in it.
        if (realTime - lastAlert > 4) {
          lastAlert = realTime;
          audio.duck('amb', -10, { holdMs: 1200 });
          audio.play('alertVampire');
          combatView_fit();
          combatHint(hud, 'lock');
        }
        break;
      case 'launch':
        emitFx(fx, 'launch', ev);
        audio.play('launch');
        break;
      case 'intercept':
        emitFx(fx, 'intercept', ev);
        audio.play('intercept', { pan: panOf(ev.x, ev.y) });
        addPop(combatView, ev.x, ev.y, 'KILL', '#ffffff');
        break;
      case 'miss':
        emitFx(fx, 'miss', ev);
        audio.play('miss', { pan: panOf(ev.x, ev.y) });
        addPop(combatView, ev.x, ev.y, 'MISS', '#ffb3a6');
        combatHint(hud, 'more', 6);
        break;
      case 'abort':
        emitFx(fx, 'miss', ev);
        audio.play('miss', { pan: panOf(ev.x, ev.y), gainDb: -6 });
        break;
      case 'empty':
        audio.play('dryFire');
        toast(hud, 'MAGAZINE EMPTY', true, 2.5);
        break;
      case 'shipHit':
        emitFx(fx, 'shipHit', ev);
        audio.duck('amb', -14, { holdMs: 1500 });
        audio.play('shipHit');
        toast(hud, ev.hull > 0 ? `HIT · HULL ${ev.hull} OF ${world.ship.maxHull}` : 'HIT', true, 3);
        break;
      case 'shipLost':
        emitFx(fx, 'shipLost', ev);
        audio.play('shipLost');
        endGame(false);
        break;
      case 'waveClear':
        audio.play('waveClear');
        toast(hud, `WAVE ${ev.wave} OF ${ev.of} DEFEATED`, false, 3);
        combatHintDone(hud, 'lock'); combatHintDone(hud, 'fire'); combatHintDone(hud, 'more');
        break;
      case 'allClear':
        audio.play('victory');
        endGame(true);
        break;
      default:
    }
  }
  world.events.length = 0;
}

// Left/right position of something on the map, for stereo.
function panOf(x, y) {
  const p = worldToScreen(cam, x, y);
  return Math.max(-0.7, Math.min(0.7, (p.x / cam.w - 0.5) * 1.4));
}

function endGame(won) {
  mode = 'over';
  overAt = realTime;
  clearLocks(fc);
  resetHints(hud);
  // Let the last explosion play out before the card comes up.
  setTimeout(() => {
    if (mode !== 'over') return;
    clearToast(hud);
    document.body.classList.add('ended');
    showEnd(hud, won, world);
  }, won ? 1400 : 2600);
}

// Hover-to-lock runs on real time, so time compression does not change it.
function updateLocks(dt) {
  pruneLocks(fc, (id) => !!threatById(world.combat, id));
  // Paused: look, but no locking. The missile already being dwelt on keeps the cursor when two cross.
  const t = cursor && !world.paused ? pickThreat(cam, world.combat, cursor.x, cursor.y, undefined, fc.hoverId) : null;
  underCursor = t ? t.id : 0;
  const result = updateHover(fc, underCursor, dt);
  if (result === 'locked' || result === 'full' || result === 'capped') lockSound(result, t);
  // Ticks that climb in pitch while the lock builds.
  if (fc.hoverId && realTime - lastTick > 0.085) {
    lastTick = realTime;
    audio.play('lockTick', { rate: 1 + 0.6 * hoverProgress(fc) });
  }
  // A pip each second for a missile that is nearly on top of the ship.
  let soonest = Infinity;
  for (const q of world.combat.threats) if (q.detected) soonest = Math.min(soonest, timeToImpact(world, q));
  if (soonest < 10 && !world.paused && realTime - lastPip > Math.max(0.35, soonest / 10)) {
    lastPip = realTime;
    audio.play('threatClose');
  }
}

function draw() {
  // A hit shakes the map, not the HUD.
  const shake = fxShake(fx);
  const ox = cam.x, oy = cam.y;
  cam.x += shake.x * cam.mpp; cam.y -= shake.y * cam.mpp;
  drawMap(ctx, cam, dpr);
  drawRadar(ctx, cam, world, combatView, realTime);
  drawWake(ctx, cam, shipView, world.ship);
  drawCourse(ctx, cam, world.ship, realTime);
  drawShip(ctx, cam, world.ship, realTime);
  drawCombat(ctx, cam, world, fc, combatView, realTime, threatsActive(world) ? TOP_INSET : 0, barHeight(hud));
  drawFx(ctx, cam, fx);
  drawPings(ctx, cam, shipView);
  cam.x = ox; cam.y = oy;
  drawMapOverlay(ctx, cam, barHeight(hud));
  drawFxScreen(ctx, cam.w, cam.h, fx);
}

function frame(now) {
  const dt = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000));   // a hidden tab must not cause a jump
  lastFrame = now;
  realTime += dt;
  if (mode === 'play') {
    if (fxHitStop(fx) <= 0) stepWorld(world, dt);     // a hit freezes the world for a moment
    trackShip(shipView, world.ship);
    updateLocks(dt);
    handleEvents();
  }
  updateFx(fx, dt);
  updateCombatView(combatView, world, dt);
  updatePings(shipView, dt);
  updateCamera(cam, dt, world.ship);
  draw();
  updateHud(hud, world, cam, fc);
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
  pruneLocks(fc, (id) => !!threatById(world.combat, id));
  updateCamera(cam, 0, world.ship);
  draw();
  updateHud(hud, world, cam, fc);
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
  timeScales: TIME_SCALES,
  // Missile defence
  fireControl: fc, audio, fx,
  startWave(n) {                       // put wave n (1-based; default: the next one) in the air now
    begin(true);
    const i = n ? n - 1 : world.combat.wave;
    if (world.combat.inbound || i >= WAVES.length) return 0;
    const count = spawnWave(world, i);
    advance(8);                        // far enough for radar to see it
    return count;
  },
  lock(id) { return fc.locked.includes(id) ? 'locked' : toggleLock(fc, id); },
  fire() { actions.fire(); return world.combat.queue.length; },
  restart() { if (mode === 'over') { showEnd(hud, world.combat.over === 'won', world); restart(); } return mode; }
};
window.advanceTime = (ms) => advance(ms / 1000);
window.render_game_to_text = () => {
  const s = world.ship;
  const ll = xy2ll(s.x, s.y);
  const c = xy2ll(cam.x, cam.y);
  let hdg = (s.heading * 180) / Math.PI; if (hdg < 0) hdg += 360;
  const r = (v, n) => Number(v.toFixed(n));
  return JSON.stringify({
    note: 'Map: north up. lat/lon in degrees, headingDeg clockwise from north, camera.mpp = metres per pixel. screen x/y in CSS px from top-left.',
    mode, version: VERSION,
    time: r(world.time, 2), timeScale: world.timeScale, paused: world.paused,
    ship: {
      name: s.name, lat: r(ll.lat, 5), lon: r(ll.lon, 5), headingDeg: r(hdg, 1),
      speedKts: r(s.speed / KTS, 2), orderedSpeedKts: r(s.orderedSpeed / KTS, 1),
      status: s.aground ? 'stopped by land' : s.waypoints.length ? 'under way' : 'holding',
      aground: s.aground,
      waypoints: s.waypoints.map((w) => { const q = xy2ll(w.x, w.y); return { lat: r(q.lat, 5), lon: r(q.lon, 5) }; })
    },
    combat: {
      wave: world.combat.wave, waves: WAVES.length, inbound: world.combat.inbound, over: world.combat.over,
      sm2Left: world.combat.magazine, hull: s.hull, locks: fc.locked.slice(), lockDwell: r(hoverProgress(fc), 2),
      missiles: world.combat.threats.filter((t) => t.detected).map((t) => {
        const q = xy2ll(t.x, t.y), p = worldToScreen(cam, t.x, t.y);
        return {
          id: t.id, track: 'V' + String(t.track).padStart(2, '0'), type: t.type, lat: r(q.lat, 4), lon: r(q.lon, 4),
          rangeNm: r(realDist(t.x, t.y, s.x, s.y) / 1852, 1), impactSec: r(timeToImpact(world, t), 1),
          screen: { x: Math.round(p.x), y: Math.round(p.y) }, locked: fc.locked.includes(t.id), interceptorsOnIt: engagedCount(world.combat, t.id)
        };
      }),
      interceptors: world.combat.interceptors.length, stats: world.combat.stats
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
