// Fire control: which inbound missiles the player has locked.
//
// Holding the cursor on a missile for LOCK_TIME locks it. Up to LOCK_CAP
// locks at once; firing sends one interceptor at each and frees the locks.
// This runs on real time (the player's hand), not simulated time, so time
// compression never makes locking faster or slower.
export const LOCK_TIME = 0.5;   // seconds of dwell to lock
export const LOCK_CAP = 4;      // locks held at once

export function createFireControl() {
  return { locked: [], hoverId: 0, hoverTime: 0, refused: false, restId: 0 };
}

// Call every frame with the id of the missile under the cursor (0 for none).
// Returns 'start' when a dwell begins, 'locked' when a lock completes,
// 'full' when that lock filled the last slot, 'capped' once when the dwell
// cannot lock because every slot is taken, otherwise null.
export function updateHover(fc, id, dt) {
  // After firing, the missile still under the cursor does not lock again
  // until the cursor has left it: no accidental second shot.
  if (id !== fc.restId) fc.restId = 0;
  if (!id || id === fc.restId || fc.locked.includes(id)) {
    fc.hoverId = 0; fc.hoverTime = 0; fc.refused = false;
    return null;
  }
  let event = null;
  if (fc.hoverId !== id) {
    fc.hoverId = id; fc.hoverTime = 0; fc.refused = false;
    event = 'start';
  }
  if (fc.locked.length >= LOCK_CAP) {
    fc.hoverTime = 0;
    if (!fc.refused) { fc.refused = true; return 'capped'; }
    return null;
  }
  fc.hoverTime += dt;
  if (fc.hoverTime >= LOCK_TIME) {
    fc.locked.push(id);
    fc.hoverId = 0; fc.hoverTime = 0;
    return fc.locked.length >= LOCK_CAP ? 'full' : 'locked';
  }
  return event;
}

// Call after firing with the id under the cursor (0 for none).
export function restHover(fc, id) {
  fc.restId = id || 0;
  fc.hoverId = 0; fc.hoverTime = 0; fc.refused = false;
}

// 0..1 progress of the dwell on the missile under the cursor.
export function hoverProgress(fc) {
  return fc.hoverId ? Math.min(1, fc.hoverTime / LOCK_TIME) : 0;
}

// Lock or unlock straight away (a tap on a touch screen). Returns
// 'locked', 'full', 'unlocked' or 'capped'.
export function toggleLock(fc, id) {
  const i = fc.locked.indexOf(id);
  if (i >= 0) { fc.locked.splice(i, 1); return 'unlocked'; }
  if (fc.locked.length >= LOCK_CAP) return 'capped';
  fc.locked.push(id);
  return fc.locked.length >= LOCK_CAP ? 'full' : 'locked';
}

export function unlock(fc, id) {
  const i = fc.locked.indexOf(id);
  if (i < 0) return false;
  fc.locked.splice(i, 1);
  return true;
}

export function clearLocks(fc) {
  const n = fc.locked.length;
  fc.locked.length = 0; fc.hoverId = 0; fc.hoverTime = 0; fc.refused = false;
  return n;
}

// Drop locks on missiles that no longer exist. `alive(id)` says whether one does.
export function pruneLocks(fc, alive) {
  for (let i = fc.locked.length - 1; i >= 0; i--) if (!alive(fc.locked[i])) fc.locked.splice(i, 1);
  if (fc.hoverId && !alive(fc.hoverId)) { fc.hoverId = 0; fc.hoverTime = 0; }
}
