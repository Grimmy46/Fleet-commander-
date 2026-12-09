// The DOM heads-up display: bottom bar, hints, toasts, start card.
// It reads the world and camera; it never changes the simulation itself.
// Orders go out through the `actions` it is given.
import { KTS } from '../sim/ship.js';
import { fmtBearing, fmtClock, NM } from '../render/units.js';
import { threatsActive, timeToImpact, realDist, maxTimeScale, fleetDistance, GUN } from '../sim/combat.js';
import { VERSION, BUILD_NAME } from '../version.js';

const $ = (id) => document.getElementById(id);

const TOUCH = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

// Combat hints: shown the moment they matter, ahead of the others.
const COMBAT_HINTS = TOUCH ? {
  lock: '<b>Missile inbound.</b> <kbd>Tap</kbd> it to lock.',
  fire: 'Locked. Press <kbd>FIRE</kbd> to launch.',
  more: 'A miss means it is still coming. Lock it and fire again.',
  orders: '<b>New orders: rejoin the fleet.</b> <kbd>Tap</kbd> near the FLEET marker to set course.',
  boats: '<b>Attack boats.</b> Missiles cannot hit them. Tap <kbd>GUN</kbd>, then tap the boats.',
  gunfire: 'Locked. The closer the boat, the higher the <b>hit chance</b>. Press <kbd>FIRE</kbd> for a three-round burst.',
  again: 'The dots under a boat are rounds on the way. If it survives the splash, press <kbd>FIRE</kbd> again: the lock stays on.',
  masked: '<b>The gun cannot fire dead astern.</b> Turn the ship a little to bring it to bear.',
  both: '<b>Missiles and boats.</b> <kbd>SM-2</kbd> for missiles, <kbd>GUN</kbd> for boats.'
} : {
  lock: '<b>Missile inbound.</b> Hold the cursor on it to lock.',
  fire: 'Locked. Press <kbd>Space</kbd> to fire.',
  more: 'A miss means it is still coming. Lock it and fire again.',
  orders: '<b>New orders: rejoin the fleet.</b> <kbd>Right-click</kbd> near the FLEET marker to set course.',
  boats: '<b>Attack boats.</b> Missiles cannot hit them. Press <kbd>Tab</kbd> for the gun, then lock the boats.',
  gunfire: 'Locked. The closer the boat, the higher the <b>hit chance</b>. Press <kbd>Space</kbd> for a three-round burst.',
  again: 'The dots under a boat are rounds on the way. If it survives the splash, press <kbd>Space</kbd> again: the lock stays on.',
  masked: '<b>The gun cannot fire dead astern.</b> Turn the ship a little to bring it to bear.',
  both: '<b>Missiles and boats.</b> <kbd>Tab</kbd> switches: SM-2 for missiles, gun for boats.'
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
    wpnSm2: $('wpnSm2'), wpnGun: $('wpnGun'), gunRounds: $('gunRounds'), wpnKey: $('wpnKey'),
    orders: $('orders'), ordersText: $('ordersText'), ordersInfo: $('ordersInfo'),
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
  press(el.wpnSm2, () => actions.selectWeapon('sm2'));
  press(el.wpnGun, () => actions.selectWeapon('gun'));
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

// A new game: every combat hint may be shown again.
export function forgetHints(hud) {
  for (const k of [...hud.hintDone]) if (k.startsWith('c:')) hud.hintDone.delete(k);
  resetHints(hud);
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
  const boats = st.boats > 0;
  const lastBoat = world.combat.lostTo === 'boat';
  el.endTitle.textContent = won ? 'BACK WITH THE FLEET' : `${world.ship.name} LOST`;
  el.endLead.textContent = won
    ? (st.hits ? 'The ship took damage, but she is under the fleet\'s guns now.' : 'Not a scratch. The ship is under the fleet\'s guns.')
    : lastBoat ? 'The boats got alongside.' : 'Too many missiles got through.';
  const rows = [
    ['Missiles destroyed', `${st.killed} / ${st.threats}`],
    ['Interceptors fired', String(st.fired)]
  ];
  if (boats) rows.push(['Boats destroyed', `${st.boatsKilled} / ${st.boats}`], ['Gun rounds fired', String(st.gunFired)]);
  rows.push(['Hits taken', String(st.hits)]);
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

export function updateHud(hud, world, cam, fc, weapon = 'sm2') {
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
  const cap = maxTimeScale(world);
  if (hud.last.active !== active || hud.last.cap !== cap) {
    hud.last.active = active; hud.last.cap = cap;
    document.body.classList.toggle('combat', active);
    for (const b of hud.timeBtns) b.classList.toggle('held', Number(b.dataset.ts) > cap);
  }
  // The gun comes on line with the order to fall back: one weapon at first, then two.
  const gunOn = c.phase === 'fallback';
  if (hud.last.gunOn !== gunOn) {
    hud.last.gunOn = gunOn;
    el.wpnGun.hidden = !gunOn;
    el.wpnKey.hidden = !gunOn || TOUCH;
    el.wpnGun.classList.toggle('fresh', gunOn);
    el.orders.hidden = !gunOn;
    document.body.classList.toggle('fallback', gunOn);
  }
  if (hud.last.weapon !== weapon) {
    hud.last.weapon = weapon;
    el.wpnSm2.classList.toggle('on', weapon === 'sm2');
    el.wpnGun.classList.toggle('on', weapon === 'gun');
    if (weapon === 'gun') el.wpnGun.classList.remove('fresh');
    el.fireBtn.title = weapon === 'gun' ? 'Fire a burst at every locked boat (Space)' : 'Fire at everything locked (Space)';
  }
  if (gunOn) {
    set(hud, 'gunRounds', el.gunRounds, String(c.gunRounds));
    const gunState = c.gunRounds === 0 ? 'out' : c.gunRounds <= 30 ? 'low' : '';
    if (hud.last.gunState !== gunState) { hud.last.gunState = gunState; el.gunRounds.className = gunState; }
    const d = fleetDistance(world);
    const brg = Math.atan2(c.fleet.x - ship.x, c.fleet.y - ship.y);
    set(hud, 'ordInfo', el.ordersInfo, c.over ? '' : `${(d / NM).toFixed(d < 10 * NM ? 1 : 0)} NM · ${fmtBearing(brg)}`);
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
  // Banner: what is coming and how long until the first arrives.
  let air = 0, boats = 0, nearest = Infinity, soonest = Infinity, nearBoat = Infinity;
  for (const t of c.threats) {
    if (!t.detected) continue;
    const d = realDist(t.x, t.y, ship.x, ship.y);
    if (t.kind === 'surface') { boats++; nearBoat = Math.min(nearBoat, d); }
    else { air++; nearest = Math.min(nearest, d); soonest = Math.min(soonest, timeToImpact(world, t)); }
  }
  const seen = air + boats;
  if (hud.last.seen !== (seen > 0)) { hud.last.seen = seen > 0; el.threat.hidden = !seen; }
  if (seen) {
    const m = Math.floor(soonest / 60), r = Math.floor(soonest % 60);
    const missiles = air === 1 ? 'MISSILE' : `${air} MISSILES`, craft = boats === 1 ? 'BOAT' : `${boats} BOATS`;
    const surfaceOnly = !air;
    if (hud.last.surfaceOnly !== surfaceOnly) { hud.last.surfaceOnly = surfaceOnly; el.threat.classList.toggle('surface', surfaceOnly); }
    set(hud, 'thHead', el.threatHead, air && boats ? `${missiles} · ${craft}` : air ? `${missiles} INBOUND` : `${craft} CLOSING`);
    set(hud, 'thInfo', el.threatInfo, air
      ? `${(nearest / NM).toFixed(0)} NM · IMPACT ${m}:${r < 10 ? '0' : ''}${r}`
      : `NEAREST ${(nearBoat / NM).toFixed(1)} NM · GUN ${Math.round(GUN.range / NM)} NM`);
  }
}
