// The DOM heads-up display: bottom bar, hints, toasts, start card.
// It reads the world and camera; it never changes the simulation itself.
// Orders go out through the `actions` it is given.
import { KTS } from '../sim/ship.js';
import { xy2ll, mapScaleAtY } from '../sim/geo.js';
import { fmtLat, fmtLon, fmtBearing, fmtRangeNm, fmtClock } from '../render/units.js';
import { VERSION, BUILD_NAME } from '../version.js';

const $ = (id) => document.getElementById(id);

const TOUCH = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

// Shown one at a time, each replaced once the player has done it.
const HINTS = TOUCH ? [
  { id: 'course', html: '<kbd>Tap</kbd> open water to set a course' },
  { id: 'zoom', html: '<kbd>Pinch</kbd> to zoom. <kbd>Drag</kbd> to move the map.' },
  { id: 'time', html: 'Time runs at <kbd>×20</kbd> on patrol. The buttons below change it.' }
] : [
  { id: 'course', html: '<kbd>Right-click</kbd> open water to set a course' },
  { id: 'zoom', html: '<kbd>Scroll</kbd> to zoom. <kbd>Drag</kbd> to move the map.' },
  { id: 'time', html: 'Time runs at <kbd>×20</kbd> on patrol. Keys <kbd>1</kbd> to <kbd>4</kbd> change it.' },
  { id: 'speed', html: '<kbd>W</kbd> and <kbd>S</kbd> change speed. <kbd>H</kbd> lists every control.' }
];

export function createHud(actions) {
  const el = {
    spd: $('spd'), ord: $('ord'), hdg: $('hdg'), clock: $('clock'), cur: $('cur'),
    hint: $('hint'), toast: $('toast'), follow: $('follow'), help: $('help'),
    start: $('start'), startBtn: $('startBtn'), pauseBtn: $('pauseBtn'), bar: $('bar')
  };
  const timeBtns = [...document.querySelectorAll('#timeBtns button[data-ts]')];
  const hud = { el, hintIndex: -1, hintDone: new Set(), toastTimer: 0, hintTimer: 0, last: {}, cursor: null };

  if (TOUCH) {
    document.body.classList.add('touch');
    const keys = document.querySelectorAll('#start kbd');
    if (keys[0]) keys[0].textContent = 'Tap';
    if (keys[1]) keys[1].textContent = 'Pinch';
  }
  $('ver').textContent = `Build ${VERSION} · ${BUILD_NAME}`;

  // Buttons hand focus back to the map so keys keep working.
  const press = (node, fn) => node.addEventListener('click', () => { fn(); node.blur(); });
  press($('slower'), () => actions.changeSpeed(-5));
  press($('faster'), () => actions.changeSpeed(5));
  press(el.pauseBtn, () => actions.togglePause());
  for (const b of timeBtns) press(b, () => actions.setTimeScale(Number(b.dataset.ts)));
  press($('helpBtn'), () => toggleHelp(hud));
  el.startBtn.addEventListener('click', () => actions.start());
  el.startBtn.focus();

  hud.timeBtns = timeBtns;
  return hud;
}

export function barHeight(hud) { return hud.el.bar.offsetHeight || 76; }

export function hideStart(hud, instantly = false) {
  if (instantly) hud.el.start.hidden = true;
  hud.el.start.classList.add('leaving');
  hud.el.startBtn.blur();
  document.body.classList.add('playing');
  setTimeout(() => { hud.el.start.hidden = true; }, 520);
}

export function toggleHelp(hud, show) {
  hud.el.help.hidden = show === undefined ? !hud.el.help.hidden : !show;
}

export function toast(hud, text, warn = false, seconds = 2.6) {
  const t = hud.el.toast;
  t.textContent = text;
  t.classList.toggle('warn', warn);
  t.hidden = true; void t.offsetWidth; t.hidden = false;   // restart the entry animation
  clearTimeout(hud.toastTimer);
  hud.toastTimer = setTimeout(() => { t.hidden = true; }, seconds * 1000);
}

export function clearToast(hud) { clearTimeout(hud.toastTimer); hud.el.toast.hidden = true; }

export function startHints(hud) { showHint(hud, 0); }

function showHint(hud, i) {
  clearTimeout(hud.hintTimer);
  while (i < HINTS.length && hud.hintDone.has(HINTS[i].id)) i++;
  hud.hintIndex = i;
  const h = hud.el.hint;
  if (i >= HINTS.length) { h.hidden = true; return; }
  h.innerHTML = HINTS[i].html;
  h.hidden = true; void h.offsetWidth; h.hidden = false;
  // The last hints are reminders, not tasks: they clear on their own.
  if (i >= 2) hud.hintTimer = setTimeout(() => hintDone(hud, HINTS[i].id), 14000);
}

// Call when the player has done the thing a hint teaches.
export function hintDone(hud, id) {
  if (hud.hintDone.has(id)) return;
  hud.hintDone.add(id);
  if (hud.hintIndex >= 0 && hud.hintIndex < HINTS.length && HINTS[hud.hintIndex].id === id) {
    hud.el.hint.hidden = true;
    clearTimeout(hud.hintTimer);
    hud.hintTimer = setTimeout(() => showHint(hud, hud.hintIndex + 1), 900);
  }
}

function set(hud, key, node, value) {
  if (hud.last[key] !== value) { hud.last[key] = value; node.textContent = value; }
}

export function updateHud(hud, world, cam) {
  const ship = world.ship;
  const { el } = hud;
  set(hud, 'spd', el.spd, (ship.speed / KTS).toFixed(0));
  set(hud, 'ord', el.ord, (ship.orderedSpeed / KTS).toFixed(0));
  set(hud, 'hdg', el.hdg, fmtBearing(ship.heading));
  set(hud, 'clock', el.clock, fmtClock(world.time));

  const ts = world.paused ? 0 : world.timeScale;
  if (hud.last.ts !== ts) {
    hud.last.ts = ts;
    for (const b of hud.timeBtns) b.classList.toggle('on', !world.paused && Number(b.dataset.ts) === world.timeScale);
    el.pauseBtn.classList.toggle('on', world.paused);
  }
  if (hud.last.follow !== cam.follow) { hud.last.follow = cam.follow; el.follow.hidden = !cam.follow; }

  let cur = '—';
  if (hud.cursor) {
    const { x, y } = hud.cursor;
    const ll = xy2ll(x, y);
    const dx = x - ship.x, dy = y - ship.y;
    const range = Math.hypot(dx, dy) / mapScaleAtY((y + ship.y) / 2);
    cur = `${fmtLat(ll.lat)} ${fmtLon(ll.lon)}  ·  BRG ${fmtBearing(Math.atan2(dx, dy))}  ·  ${fmtRangeNm(range)}`;
  }
  set(hud, 'cur', el.cur, cur);
}
