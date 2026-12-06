// The DOM heads-up display: bottom bar, hints, toasts, start card.
// It reads the world and camera; it never changes the simulation itself.
// Orders go out through the `actions` it is given.
import { KTS } from '../sim/ship.js';
import { fmtBearing, fmtClock, NM } from '../render/units.js';
import { threatsActive, timeToImpact, realDist, COMBAT_MAX_SCALE } from '../sim/combat.js';
import { VERSION, BUILD_NAME } from '../version.js';

const $ = (id) => document.getElementById(id);

const TOUCH = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

// Missile-defence hints: shown the moment they matter, ahead of the others.
const COMBAT_HINTS = TOUCH ? {
  lock: '<b>Missile inbound.</b> <kbd>Tap</kbd> it to lock.',
  fire: 'Locked. Press <kbd>FIRE</kbd> to launch.',
  more: 'A miss means it is still coming. Lock it and fire again.'
} : {
  lock: '<b>Missile inbound.</b> Hold the cursor on it to lock.',
  fire: 'Locked. Press <kbd>Space</kbd> to fire.',
  more: 'A miss means it is still coming. Lock it and fire again.'
};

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
    spd: $('spd'), ord: $('ord'), hdg: $('hdg'), clock: $('clock'),
    hint: $('hint'), toast: $('toast'), follow: $('follow'), help: $('help'),
    start: $('start'), startBtn: $('startBtn'), pauseBtn: $('pauseBtn'), bar: $('bar'),
    threat: $('threat'), threatHead: $('threatHead'), threatInfo: $('threatInfo'),
    cellWeapon: $('cellWeapon'), cellHull: $('cellHull'), mag: $('mag'), fireBtn: $('fireBtn'), muteBtn: $('muteBtn'),
    locks: [...$('locks').children], hull: $('hull'), hullPips: [...$('hull').children],
    end: $('end'), endKicker: $('endKicker'), endTitle: $('endTitle'), endLead: $('endLead'), endStats: $('endStats'), againBtn: $('againBtn')
  };
  const timeBtns = [...document.querySelectorAll('#timeBtns button[data-ts]')];
  const hud = { el, hintIndex: -1, hintDone: new Set(), toastTimer: 0, hintTimer: 0, last: {}, combatHint: null };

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
  press($('helpBtn'), () => actions.toggleHelp());
  press(el.fireBtn, () => actions.fire());
  press(el.muteBtn, () => actions.toggleMute());
  el.againBtn.addEventListener('click', () => actions.restart());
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

// A missile-defence hint replaces whatever hint is showing, at once.
export function combatHint(hud, id, seconds = 0) {
  if (hud.hintDone.has('c:' + id)) return;
  clearTimeout(hud.hintTimer);
  hud.combatHint = id;
  hud.hintIndex = HINTS.length;           // the sailing hints had their turn
  const h = hud.el.hint;
  h.innerHTML = COMBAT_HINTS[id];
  h.classList.add('alert');
  h.hidden = true; void h.offsetWidth; h.hidden = false;
  if (seconds) hud.hintTimer = setTimeout(() => combatHintDone(hud, id), seconds * 1000);
}

export function combatHintDone(hud, id) {
  hud.hintDone.add('c:' + id);
  if (hud.combatHint !== id) return;
  hud.combatHint = null;
  clearTimeout(hud.hintTimer);
  hud.el.hint.hidden = true;
  hud.el.hint.classList.remove('alert');
}

export function resetHints(hud) {
  clearTimeout(hud.hintTimer);
  hud.combatHint = null;
  hud.el.hint.hidden = true;
  hud.el.hint.classList.remove('alert');
}

// The card at the end of the attack. `won` picks the wording.
export function showEnd(hud, won, world) {
  const { el } = hud, st = world.combat.stats;
  el.end.classList.toggle('lost', !won);
  el.endKicker.textContent = `ZAFIR STRAIT · ${fmtClock(world.time).slice(0, 5)}`;
  el.endTitle.textContent = won ? 'ATTACK DEFEATED' : `${world.ship.name} LOST`;
  el.endLead.textContent = won
    ? (st.hits ? 'The ship took damage but she is still afloat and the sky is clear.' : 'Every missile was stopped short of the ship.')
    : 'Too many missiles got through.';
  const rows = [
    ['Missiles destroyed', `${st.killed} / ${st.threats}`],
    ['Interceptors fired', String(st.fired)],
    ['Hits taken', String(st.hits)]
  ];
  el.endStats.innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  el.againBtn.textContent = won ? 'Go again' : 'Try again';
  el.end.hidden = false;
  el.againBtn.focus();
}

export function hideEnd(hud) { hud.el.end.hidden = true; hud.el.againBtn.blur(); }

export function setMuteButton(hud, muted) { hud.el.muteBtn.classList.toggle('off', muted); }

// Call when the player has done the thing a hint teaches.
export function hintDone(hud, id) {
  if (hud.hintDone.has(id)) return;
  hud.hintDone.add(id);
  if (hud.hintIndex >= 0 && hud.hintIndex < HINTS.length && HINTS[hud.hintIndex].id === id) {
    if (hud.combatHint) return;
    hud.el.hint.hidden = true;
    clearTimeout(hud.hintTimer);
    hud.hintTimer = setTimeout(() => { if (!hud.combatHint) showHint(hud, hud.hintIndex + 1); }, 900);
  }
}

function set(hud, key, node, value) {
  if (hud.last[key] !== value) { hud.last[key] = value; node.textContent = value; }
}

export function updateHud(hud, world, cam, fc) {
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

  // ── Missile defence ──
  const c = world.combat;
  const armed = c.wave > 0;
  if (hud.last.armed !== armed) {
    hud.last.armed = armed;
    el.cellWeapon.hidden = !armed;
    el.cellHull.hidden = !armed;
  }
  const active = threatsActive(world);
  if (hud.last.active !== active) {
    hud.last.active = active;
    document.body.classList.toggle('combat', active);
    for (const b of hud.timeBtns) b.classList.toggle('held', active && Number(b.dataset.ts) > COMBAT_MAX_SCALE);
  }
  if (armed) {
    set(hud, 'mag', el.mag, String(c.magazine));
    const magState = c.magazine === 0 ? 'out' : c.magazine <= 6 ? 'low' : '';
    if (hud.last.magState !== magState) { hud.last.magState = magState; el.mag.className = magState; }
    const nLocks = fc ? fc.locked.length : 0;
    if (hud.last.locks !== nLocks) {
      hud.last.locks = nLocks;
      el.locks.forEach((n, i) => n.classList.toggle('on', i < nLocks));
      el.fireBtn.classList.toggle('ready', nLocks > 0);
    }
    if (hud.last.hull !== ship.hull) {
      hud.last.hull = ship.hull;
      el.hullPips.forEach((n, i) => n.classList.toggle('on', i < ship.hull));
      el.hull.className = 'pips' + (ship.hull <= 1 ? ' critical' : ship.hull < ship.maxHull ? ' hurt' : '');
    }
  }
  // Banner: how many are coming and how long until the first arrives.
  let seen = 0, nearest = Infinity, soonest = Infinity;
  for (const t of c.threats) {
    if (!t.detected) continue;
    seen++;
    nearest = Math.min(nearest, realDist(t.x, t.y, ship.x, ship.y));
    soonest = Math.min(soonest, timeToImpact(world, t));
  }
  if (hud.last.seen !== (seen > 0)) { hud.last.seen = seen > 0; el.threat.hidden = !seen; }
  if (seen) {
    set(hud, 'thHead', el.threatHead, seen === 1 ? 'MISSILE INBOUND' : `${seen} MISSILES INBOUND`);
    const m = Math.floor(soonest / 60), r = Math.floor(soonest % 60);
    set(hud, 'thInfo', el.threatInfo, `${(nearest / NM).toFixed(0)} NM · IMPACT ${m}:${r < 10 ? '0' : ''}${r}`);
  }
}
