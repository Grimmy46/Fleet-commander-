// ═══════════════════════════════════════════════════════════════
//  GAME SMOKE TEST (0.32) — builds nothing; expects
//  `npm run build:renderer` to have produced out/renderer/.
//  Serves it over a local HTTP server, opens it in headless
//  Chromium at 1920x1080 and fails if:
//    - any script error, console error or missing file appears
//    - the debug hooks (window.__fc, render_game_to_text,
//      advanceTime) are missing or the game never becomes ready
//    - the canvas is blank or a single flat colour
//    - a move order does not move the ship toward its target,
//      or the ship ends up aground
//    - mouse-wheel zoom or right-click-to-move do nothing
//    - a sound file fails to load after "Take command"
//    - missile defence: weapon/hull cells not hidden before the first
//      wave or not shown after it, hover-to-lock with the real mouse,
//      Space to fire, x20 refused with missiles on radar, and a
//      passive ship ending on the #end card with "Try again" working
//    - attack boats (0.32): GUN tile hidden in the missile opening and
//      shown after N (skip to the boats), Tab switches weapon, a lock
//      with the wrong weapon is refused, gun lock + Space spends rounds,
//      x20 allowed with only boats on radar, and the win card after
//      sailing into the fleet zone
//  Screenshots: tests/screenshots/game-01-region.png,
//  game-02-strait.png, game-03-ship.png (+ input and combat checks).
//
//  Env: CHROMIUM_PATH  use this Chromium binary instead of
//                      Playwright's own download.
// ═══════════════════════════════════════════════════════════════
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('playwright-core')); }
const http = require('http');
const path = require('path');
const fs = require('fs');

const DIST = path.resolve(__dirname, '..', 'out', 'renderer');
const OUT = path.join(__dirname, 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const W = 1920, H = 1080;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.wav': 'audio/wav' };
const EXPECT_VERSION = '0.32.1';
// Distinct .wav files named in the sound table.
const EXPECT_SOUND_FILES = new Set(fs.readFileSync(path.resolve(__dirname, '..', 'src', 'audio', 'sounds.js'), 'utf8')
  .match(/[a-z0-9-]+\.wav/g)).size;

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const rel = decodeURIComponent(req.url.split('?')[0]);
      const file = path.join(DIST, rel === '/' ? 'index.html' : rel);
      if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); return res.end();
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// Distance in metres between two lat/lon points (equirectangular, fine at this scale).
function metres(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * R;
}

// Tolerant readers for render_game_to_text() output.
const camOf = (s) => {
  const c = s.camera || {};
  const centre = c.centre || c.center || c;
  return { lat: centre.lat, lon: centre.lon, mpp: c.mpp ?? c.metresPerPixel ?? c.metersPerPixel ?? c.scale };
};

(async () => {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error('out/renderer/index.html not found. Run `npm run build:renderer` first.');
    process.exit(1);
  }
  const server = await serve();
  const url = `http://127.0.0.1:${server.address().port}/`;

  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--disable-gpu']
  });
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const problems = [];
  page.on('pageerror', (e) => problems.push('Script error: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push('Console error: ' + m.text()); });
  page.on('requestfailed', (r) => problems.push('Missing file: ' + r.url()));
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`); });

  const check = (cond, msg) => { if (!cond) problems.push(msg); return !!cond; };
  const state = async () => JSON.parse(await page.evaluate(() => window.render_game_to_text()));
  const frames = (n = 2) => page.evaluate((k) => new Promise((done) => {
    const step = () => (k-- <= 0 ? done() : requestAnimationFrame(step)); step();
  }), n);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (sel) => page.evaluate((q) => { const e = document.querySelector(q); return !!e && !e.hidden && e.offsetParent !== null; }, sel);
  const shot = async (name) => { await frames(3); await page.screenshot({ path: path.join(OUT, name + '.png') }); };

  // Samples the main canvas: how many distinct colours, and how much is not background.
  const canvasStats = () => page.evaluate(() => {
    const cs = [...document.querySelectorAll('canvas')];
    if (!cs.length) return null;
    const c = cs.sort((a, b) => b.width * b.height - a.width * a.height)[0];
    const tmp = document.createElement('canvas');
    tmp.width = 96; tmp.height = 54;
    const g = tmp.getContext('2d');
    g.drawImage(c, 0, 0, tmp.width, tmp.height);
    const d = g.getImageData(0, 0, tmp.width, tmp.height).data;
    const counts = new Map();
    for (let i = 0; i < d.length; i += 4) {
      const key = (d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const top = Math.max(...counts.values());
    return { w: c.width, h: c.height, colours: counts.size, nonBackground: 1 - top / (d.length / 4) };
  });

  console.log('Loading game from ' + url);
  await page.goto(url);
  const ready = await page.waitForFunction(() => window.__fc && window.__fc.ready, null, { timeout: 30000 })
    .then(() => true, () => false);
  if (!check(ready, 'Game did not set window.__fc.ready within 30 s')) return finish();

  const hooks = await page.evaluate(() => ({
    fc: ['zoomTo', 'orderMove', 'orderSpeed', 'setTimeScale', 'advance', 'startWave', 'startFallback', 'weapon', 'lock', 'fire', 'restart']
      .filter((k) => typeof window.__fc[k] !== 'function')
      .concat(window.__fc.fireControl ? [] : ['fireControl'])
      .concat(window.__fc.audio && typeof window.__fc.audio.stats === 'function' ? [] : ['audio.stats']),
    text: typeof window.render_game_to_text, adv: typeof window.advanceTime, version: window.__fc.version
  }));
  check(hooks.fc.length === 0, 'window.__fc is missing: ' + hooks.fc.join(', '));
  check(hooks.text === 'function', 'window.render_game_to_text() is missing');
  check(hooks.adv === 'function', 'window.advanceTime(ms) is missing');
  if (problems.length) return finish();
  console.log('Game version ' + hooks.version);
  check(hooks.version === EXPECT_VERSION, `Version is ${hooks.version}, expected ${EXPECT_VERSION}`);

  // ── Start card: real click on "Take command", then every sound loads ──
  check(await visible('#start'), 'Start card is not showing');
  await page.click('#startBtn');
  // Quiet sea while the sailing checks run (the sim's own attack switch);
  // the combat section below turns the attack back on.
  await page.evaluate(() => { window.__fc.world.combat.attack = false; window.__fc.setTimeScale(1); });
  const audioDone = await page.waitForFunction(() => {
    const a = window.__fc.audio.stats();
    return a.total > 0 && a.loaded + a.failed.length >= a.total;
  }, null, { timeout: 20000 }).then(() => true, () => false);
  const au = await page.evaluate(() => window.__fc.audio.stats());
  console.log(`Audio: ${au.loaded}/${au.total} files loaded, context ${au.state}, failed [${au.failed.join(', ')}]`);
  check(audioDone, `Sounds still loading after 20 s (${au.loaded}/${au.total})`);
  check(au.failed.length === 0, 'Sound files failed to load: ' + au.failed.join(', '));
  check(au.total === EXPECT_SOUND_FILES, `Expected ${EXPECT_SOUND_FILES} sound files, game lists ${au.total}`);
  await sleep(700);
  check(!(await visible('#start')), 'Start card still showing after Take command');
  check(!(await visible('#cellWeapon')) && !(await visible('#cellHull')), 'Weapon/hull cells show before the first wave');

  let s = await state();
  for (const k of ['mode', 'time', 'timeScale', 'ship', 'camera']) check(k in s, `render_game_to_text() lacks "${k}"`);
  for (const k of ['lat', 'lon', 'headingDeg', 'speedKts', 'orderedSpeedKts', 'waypoints', 'aground'])
    check(s.ship && k in s.ship, `render_game_to_text().ship lacks "${k}"`);
  check(Number.isFinite(camOf(s).mpp), 'render_game_to_text().camera has no metres-per-pixel value');
  const spawn = { lat: s.ship.lat, lon: s.ship.lon };
  check(s.ship.aground === false, 'Ship starts aground');

  // ── Views ─────────────────────────────────────────────────────
  const views = [
    ['game-01-region', 600, 26.0, 56.6],              // whole region
    ['game-02-strait', 120, 26.45, 56.4],             // Strait / Musandam
    ['game-03-ship', 4, spawn.lat, spawn.lon]         // close on the ship
  ];
  for (const [name, mpp, lat, lon] of views) {
    await page.evaluate(([m, a, o]) => window.__fc.zoomTo(m, a, o), [mpp, lat, lon]);
    await frames(3);
    const st = await canvasStats();
    if (check(st, 'No <canvas> on the page')) {
      console.log(`${name}: canvas ${st.w}x${st.h}, ${st.colours} colours, ${(st.nonBackground * 100).toFixed(1)}% non-background`);
      check(st.colours >= 4, `${name}: canvas looks blank (${st.colours} distinct colours)`);
      check(st.nonBackground > 0.002, `${name}: canvas is almost entirely one colour`);
    }
    const cam = camOf(await state());
    check(Math.abs(cam.mpp - mpp) / mpp < 0.05, `${name}: zoomTo(${mpp}) gave ${cam.mpp} m/px`);
    await shot(name);
  }

  // ── Move order + deterministic advance ───────────────────────
  const target = await page.evaluate(({ lat, lon }) => {
    // first water point (orderMove accepts) about 10-20 km from the ship
    for (const d of [0.1, 0.15, 0.2, 0.08, 0.05])
      for (const [dy, dx] of [[0, d], [0, -d], [d, 0], [-d, 0], [d, d], [-d, -d], [d, -d], [-d, d]])
        if (window.__fc.orderMove(lat + dy, lon + dx)) return { lat: lat + dy, lon: lon + dx };
    return null;
  }, spawn);
  if (check(target, 'orderMove refused every water candidate near the ship')) {
    await page.evaluate(() => { window.__fc.orderSpeed(25); window.__fc.setTimeScale(1); });
    const d0 = metres(spawn, target);
    const t0 = (await state()).time;
    await page.evaluate(() => window.advanceTime(5 * 60 * 1000));   // 5 sim minutes
    s = await state();
    const d1 = metres(s.ship, target);
    console.log(`Move order: ${(d0 / 1000).toFixed(1)} km -> ${(d1 / 1000).toFixed(1)} km after advanceTime(5 min), ` +
      `${s.ship.speedKts.toFixed(1)} kts, heading ${s.ship.headingDeg.toFixed(0)}`);
    check(Math.abs(s.time - t0 - 300) < 1, `advanceTime(300000) advanced sim ${s.time - t0} s, expected 300`);
    check(d1 < d0 - 2000, 'Ship did not close on its move target');
    check(s.ship.aground === false, 'Ship ran aground on a straight move into open water');
    check(s.ship.speedKts > 5, 'Ship is not under way after a 25 kt order');

    await page.evaluate(() => window.__fc.advance(30 * 60));         // __fc.advance: 30 sim minutes
    s = await state();
    const d2 = metres(s.ship, target);
    console.log(`After __fc.advance(1800): ${(d2 / 1000).toFixed(2)} km from target, ${s.ship.waypoints.length} waypoint(s) left`);
    check(d2 < 1500, `Ship did not reach its target (still ${(d2 / 1000).toFixed(1)} km away)`);
    check(s.ship.aground === false, 'Ship ended aground');
  }

  // ── Real input: mouse wheel zoom ─────────────────────────────
  s = await state();
  await page.evaluate(({ lat, lon }) => window.__fc.zoomTo(100, lat, lon), s.ship);
  await frames(2);
  await page.mouse.move(W / 2, H / 2);
  const mppA = camOf(await state()).mpp;
  await page.mouse.wheel(0, -400);   // wheel up = zoom in
  await frames(4);
  const mppB = camOf(await state()).mpp;
  await page.mouse.wheel(0, 800);    // wheel down = zoom out
  await frames(4);
  const mppC = camOf(await state()).mpp;
  console.log(`Wheel zoom: ${mppA.toFixed(1)} -> in ${mppB.toFixed(1)} -> out ${mppC.toFixed(1)} m/px`);
  check(mppB < mppA, 'Mouse wheel up did not zoom in');
  check(mppC > mppB, 'Mouse wheel down did not zoom out');
  await shot('game-04-after-wheel');

  // ── Real input: right-click to move ──────────────────────────
  s = await state();
  await page.evaluate(({ lat, lon }) => window.__fc.zoomTo(50, lat, lon), s.ship);
  await frames(2);
  let moved = false;
  for (const [dx, dy] of [[300, 0], [-300, 0], [0, 300], [0, -300], [250, 250], [-250, -250]]) {
    const before = JSON.stringify((await state()).ship.waypoints);
    const cam = camOf(await state());
    await page.mouse.click(W / 2 + dx, H / 2 + dy, { button: 'right' });
    await frames(2);
    const after = await state();
    if (JSON.stringify(after.ship.waypoints) === before) continue;   // probably clicked land; try another spot
    moved = true;
    const wp = after.ship.waypoints[after.ship.waypoints.length - 1];
    if (wp && Number.isFinite(wp.lat)) {
      const expectE = dx * cam.mpp, expectN = -dy * cam.mpp;
      const gotE = metres({ lat: cam.lat, lon: cam.lon }, { lat: cam.lat, lon: wp.lon }) * Math.sign(wp.lon - cam.lon);
      const gotN = metres({ lat: cam.lat, lon: cam.lon }, { lat: wp.lat, lon: cam.lon }) * Math.sign(wp.lat - cam.lat);
      const err = Math.hypot(gotE - expectE, gotN - expectN);
      console.log(`Right-click at (${dx}, ${dy}) px -> waypoint ${wp.lat.toFixed(4)}, ${wp.lon.toFixed(4)} ` +
        `(${err.toFixed(0)} m from expected)`);
      check(err < 0.1 * Math.hypot(expectE, expectN), `Right-click waypoint lands ${err.toFixed(0)} m from the clicked spot`);
    }
    break;
  }
  check(moved, 'Right-click did not set a waypoint at any of 6 spots around the ship');
  await shot('game-05-after-right-click');

  // ── Missile defence ──────────────────────────────────────────
  await page.evaluate(() => { window.__fc.world.combat.attack = true; window.__fc.setTimeScale(1); });
  s = await state();
  check(s.combat && s.combat.wave === 0, 'A wave started during the sailing checks');
  for (const k of ['wave', 'waves', 'inbound', 'over', 'phase', 'weapon', 'timeCap', 'sm2Left', 'gunRoundsLeft', 'hull', 'locks', 'lockDwell', 'fleet', 'missiles', 'boats', 'shells', 'interceptors', 'stats'])
    check(s.combat && k in s.combat, `render_game_to_text().combat lacks "${k}"`);
  check(!(await visible('#cellWeapon')) && !(await visible('#cellHull')), 'Weapon/hull cells show before the first wave');
  const count = await page.evaluate(() => window.__fc.startWave(1));
  check(count >= 1, `__fc.startWave(1) put ${count} missiles in the air`);
  await sleep(1600);                                   // the camera zooms out to fit the radar picture
  s = await state();
  check(s.combat.inbound && s.combat.missiles.length >= 1, 'No detected missile after startWave(1)');
  check(await visible('#cellWeapon'), 'Weapon cell hidden after the first wave');
  check(await visible('#cellHull'), 'Hull cell hidden after the first wave');
  check(await visible('#threat'), 'MISSILES INBOUND banner not showing');
  check(s.combat.phase === 'defend' && s.combat.fleet === null, `Opening is not the defend phase (${s.combat.phase})`);
  check(!(await visible('#wpnGun')), 'GUN tile shows during the missile opening');
  await page.keyboard.press('Tab');
  await frames(2);
  s = await state();
  check(s.combat.weapon === 'sm2', `Tab switched to "${s.combat.weapon}" before the gun is on line`);

  // Time x20 is refused while missiles are on radar (real click on the button).
  await page.click('#timeBtns button[data-ts="20"]');
  await frames(2);
  s = await state();
  check(s.timeScale <= 5, `x20 accepted with missiles inbound (timeScale ${s.timeScale})`);
  const viaHook = await page.evaluate(() => window.__fc.setTimeScale(20));
  check(viaHook === 5, `__fc.setTimeScale(20) gave ${viaHook} with missiles inbound`);
  await page.evaluate(() => window.__fc.setTimeScale(1));

  // Real mouse hover on the missile for ~0.6 s locks it.
  const m0 = s.combat.missiles[0];
  let lockedIt = false, dwell = 0;
  const t0h = Date.now();
  while (Date.now() - t0h < 1500 && !lockedIt) {
    const now = await state();
    const m = now.combat.missiles.find((q) => q.id === m0.id);
    if (!m) break;
    dwell = Math.max(dwell, now.combat.lockDwell);
    if (now.combat.locks.includes(m0.id)) { lockedIt = true; break; }
    await page.mouse.move(m.screen.x, m.screen.y);
    await sleep(100);
  }
  const lockMs = Date.now() - t0h;
  console.log(`Hover lock on ${m0.track} (${m0.type}, ${m0.rangeNm} NM): ${lockedIt ? 'locked after ' + lockMs + ' ms' : 'NOT locked (max dwell ' + dwell + ')'}`);
  check(lockedIt, `Hovering the mouse on missile ${m0.track} for 1.5 s did not lock it`);
  check(!lockedIt || lockMs >= 450, `Lock came too fast (${lockMs} ms, dwell is 0.5 s)`);
  await page.mouse.move(40, 120);                     // off the missile
  await shot('game-06-locked');

  // Space fires at the locks: SM-2 count drops.
  const before = (await state()).combat.sm2Left;
  await page.keyboard.press('Space');
  await sleep(300);
  s = await state();
  console.log(`Fire: SM-2 ${before} -> ${s.combat.sm2Left}, interceptors in the air ${s.combat.interceptors}, locks ${s.combat.locks.length}`);
  check(s.combat.sm2Left === before - 1, `Space did not launch one SM-2 (${before} -> ${s.combat.sm2Left})`);
  check(s.combat.locks.length === 0, 'Locks not cleared after firing');
  await shot('game-07-fired');

  // A passive ship from here on: sit through the waves until it is lost.
  for (let i = 0; i < 60; i++) {
    s = await state();
    if (s.combat.over) break;
    await page.evaluate(() => window.__fc.advance(60));
  }
  s = await state();
  console.log(`Passive ship: over=${s.combat.over}, hull ${s.combat.hull}, wave ${s.combat.wave}/${s.combat.waves}, time ${s.time.toFixed(0)} s`);
  check(s.combat.over === 'lost', `Passive ship was not lost (over=${s.combat.over}, hull ${s.combat.hull})`);
  const endShown = await page.waitForFunction(() => { const e = document.getElementById('end'); return e && !e.hidden; }, null, { timeout: 6000 })
    .then(() => true, () => false);
  check(endShown, '#end card did not appear after the ship was lost');
  if (endShown) {
    const card = await page.evaluate(() => ({ title: document.getElementById('endTitle').textContent, btn: document.getElementById('againBtn').textContent }));
    console.log(`End card: "${card.title}", button "${card.btn}"`);
    check(/LOST/i.test(card.title), `End card title "${card.title}" does not say the ship was lost`);
    check(card.btn.trim() === 'Try again', `End card button says "${card.btn}", expected "Try again"`);
    await shot('game-08-lost');
    await sleep(900);
    await page.click('#againBtn');
    await sleep(700);
    s = await state();
    console.log(`After Try again: mode ${s.mode}, hull ${s.combat.hull}, SM-2 ${s.combat.sm2Left}, wave ${s.combat.wave}, over ${s.combat.over}`);
    check(s.mode === 'play', `Try again left mode "${s.mode}"`);
    check(s.combat.over === null && s.combat.hull === 3 && s.combat.sm2Left === 32 && s.combat.wave === 0,
      'Try again did not give a fresh ship (hull 3, 32 SM-2, wave 0)');
    check(!(await visible('#end')), '#end card still showing after Try again');
    check(!(await visible('#cellWeapon')), 'Weapon cell still showing after restart (wave 0)');
  }

  // ── Attack boats (0.32) ──────────────────────────────────────
  await page.evaluate(() => window.__fc.setTimeScale(1));
  check(!(await visible('#wpnGun')), 'GUN tile shows before the fall-back order');
  await page.mouse.click(W / 2, H / 2 + 200);          // focus the map, not a button
  await page.keyboard.press('n');                      // testing shortcut: skip the missile opening
  await frames(3);
  s = await state();
  console.log(`After N: phase ${s.combat.phase}, wave ${s.combat.wave}, fleet ${s.combat.fleet ? s.combat.fleet.rangeNm + ' NM on ' + s.combat.fleet.bearingDeg : 'none'}`);
  check(s.combat.phase === 'fallback', `N did not skip to the boat attack (phase ${s.combat.phase})`);
  check(s.combat.fleet && s.combat.fleet.rangeNm > 15 && s.combat.fleet.rangeNm < 30, 'No fleet about 25 NM away after N');
  check(s.combat.missiles.length === 0, 'Missiles still on radar after N');
  check(await visible('#wpnGun'), 'GUN tile hidden after the fall-back order');
  check(s.combat.gunRoundsLeft === 240, `Gun starts with ${s.combat.gunRoundsLeft} rounds, expected 240`);
  await shot('game-09-fallback');

  // Set course for the fleet (the first boats wait until the ship is under way).
  await page.evaluate(([la, lo]) => { window.__fc.orderSpeed(30); window.__fc.orderMove(la, lo); }, [s.combat.fleet.lat, s.combat.fleet.lon]);
  // Wait for the first boats on radar.
  for (let i = 0; i < 150; i++) {
    s = await state();
    if (s.combat.boats.length || s.combat.over) break;
    await page.evaluate(() => window.__fc.advance(5));
  }
  s = await state();
  check(s.combat.boats.length >= 1, `No boat on radar ${s.time.toFixed(0)} s after N`);
  check(s.combat.missiles.length === 0, 'Missiles in the first boat wave');
  check(!s.combat.over, 'Game over before the first boats');
  if (s.combat.boats.length) {
    const b = s.combat.boats[0];
    console.log(`Boat ${b.track}: ${b.rangeNm} NM, gun ${b.gun}, hit ${b.hitChance}; time cap ${s.combat.timeCap}`);
    check(/^S\d+/.test(b.track), `Boat track name "${b.track}" does not start with S`);
    check(b.rangeNm <= 22000 / 1852 + 0.2, `Boat seen at ${b.rangeNm} NM, beyond surface radar`);

    // x20 allowed with boats only (real click), x120 still refused.
    await page.click('#timeBtns button[data-ts="20"]');
    await frames(2);
    s = await state();
    check(s.timeScale === 20, `x20 refused with only boats on radar (timeScale ${s.timeScale})`);
    check(s.combat.timeCap === 20, `timeCap ${s.combat.timeCap} with only boats, expected 20`);
    const t120 = await page.evaluate(() => window.__fc.setTimeScale(120));
    check(t120 === 20, `__fc.setTimeScale(120) gave ${t120} with boats on radar`);
    await page.evaluate(() => window.__fc.setTimeScale(1));

    // Tab switches weapon; SM-2 cannot lock a boat.
    s = await state();
    if (s.combat.weapon !== 'sm2') await page.keyboard.press('Tab');
    await frames(2);
    s = await state();
    check(s.combat.weapon === 'sm2', 'Could not get back to SM-2');
    const wrong = await page.evaluate((id) => window.__fc.lock(id), b.id);
    s = await state();
    check(wrong === 'wrong weapon' && !s.combat.locks.includes(b.id), `SM-2 lock on a boat was not refused (${wrong})`);
    await page.keyboard.press('Tab');
    await frames(2);
    s = await state();
    check(s.combat.weapon === 'gun', `Tab did not switch to the gun (${s.combat.weapon})`);
    check(await page.evaluate(() => document.getElementById('wpnGun').classList.contains('on')), 'GUN tile not highlighted after Tab');

    // Bring the gun to bear: steer at the boat if it sits in the blind arc.
    let tgt = s.combat.boats.find((q) => q.gun === 'ok');
    for (let i = 0; i < 20 && !tgt && s.combat.boats.length; i++) {
      const q = s.combat.boats[0];
      await page.evaluate(([la, lo]) => { window.__fc.orderSpeed(30); window.__fc.orderMove(la, lo); window.__fc.advance(3); }, [q.lat, q.lon]);
      s = await state();
      tgt = s.combat.boats.find((x) => x.gun === 'ok');
    }
    check(tgt, 'No boat the gun could bear on');
    if (tgt) {
      // Real mouse hover locks the boat with the gun in hand.
      let locked = false;
      const th = Date.now();
      while (Date.now() - th < 2000 && !locked) {
        const now = await state();
        const q = now.combat.boats.find((x) => x.id === tgt.id);
        if (!q) break;
        if (now.combat.locks.includes(tgt.id)) { locked = true; break; }
        await page.mouse.move(q.screen.x, q.screen.y);
        await sleep(100);
      }
      if (!locked) locked = (await page.evaluate((id) => window.__fc.lock(id), tgt.id)) !== 'wrong weapon';
      check(locked, `Could not lock boat ${tgt.track} with the gun`);
      await page.mouse.move(40, 120);
      const r0 = (await state()).combat.gunRoundsLeft;
      await page.keyboard.press('Space');
      await page.evaluate(() => window.__fc.advance(4));
      s = await state();
      console.log(`Gun: rounds ${r0} -> ${s.combat.gunRoundsLeft}, shells in the air ${s.combat.shells}, fired ${s.combat.stats.gunFired}`);
      check(s.combat.gunRoundsLeft < r0 && s.combat.gunRoundsLeft >= r0 - 3, `Space with the gun did not fire one burst (${r0} -> ${s.combat.gunRoundsLeft})`);
      await shot('game-10-gun');
    }
  }

  // Sail into the fleet zone: put the ship 1 NM outside it and steer in.
  s = await state();
  if (s.combat.fleet && !s.combat.over) {
    await page.evaluate(() => {
      const w = window.__fc.world, f = w.combat.fleet, sh = w.ship;
      const dx = sh.x - f.x, dy = sh.y - f.y, k = (f.radius + 1852) / Math.hypot(dx, dy);
      // map units are metres scaled by latitude; close enough for a 4 NM offset
      sh.x = f.x + dx * Math.min(1, k); sh.y = f.y + dy * Math.min(1, k);
      w.combat.threats.length = 0; w.combat.gunQueue.length = 0;   // a quiet last mile
    });
    s = await state();
    await page.evaluate(([la, lo]) => { window.__fc.orderSpeed(30); window.__fc.orderMove(la, lo); }, [s.combat.fleet.lat, s.combat.fleet.lon]);
    for (let i = 0; i < 40; i++) {
      s = await state();
      if (s.combat.over) break;
      await page.evaluate(() => window.__fc.advance(10));
    }
    s = await state();
    console.log(`Fleet run: over=${s.combat.over}, ${s.combat.fleet ? s.combat.fleet.rangeNm : '?'} NM from the fleet, hull ${s.combat.hull}`);
    check(s.combat.over === 'won', `Reaching the fleet did not win (over=${s.combat.over})`);
    const winShown = await page.waitForFunction(() => { const e = document.getElementById('end'); return e && !e.hidden; }, null, { timeout: 6000 })
      .then(() => true, () => false);
    check(winShown, '#end card did not appear after reaching the fleet');
    if (winShown) {
      const card = await page.evaluate(() => ({ title: document.getElementById('endTitle').textContent, btn: document.getElementById('againBtn').textContent }));
      console.log(`Win card: "${card.title}", button "${card.btn}"`);
      check(/FLEET/i.test(card.title), `Win card title "${card.title}" does not mention the fleet`);
      check(card.btn.trim() === 'Go again', `Win card button says "${card.btn}", expected "Go again"`);
      await shot('game-11-won');
    }
  }
  const au2 = await page.evaluate(() => window.__fc.audio.stats());
  check(au2.failed.length === 0, 'Sound files failed during play: ' + au2.failed.join(', '));

  return finish();

  async function finish() {
    await browser.close();
    server.close();
    if (problems.length) {
      console.error('\nGAME SMOKE TEST FAILED (' + problems.length + ' problem(s)):');
      for (const p of [...new Set(problems)]) console.error('  - ' + p);
      process.exit(1);
    }
    console.log('\nGAME SMOKE TEST PASSED: map renders, ship sails, zoom, right-click, sound, lock, fire, loss, restart, boats, gun and the fleet win work.');
  }
})().catch((e) => { console.error(e); process.exit(1); });
