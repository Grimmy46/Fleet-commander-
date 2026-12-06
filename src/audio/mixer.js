/**
 * Web Audio mixer for Fleet Command.
 *
 * Bus graph (every source routes here; nothing connects directly to destination):
 *   source -> voiceGain -> [panner] -> busGain (user dB) -> busDuck (ducking)
 *          -> masterGain -> masterDuck -> muteGain -> limiter -> ctx.destination
 *
 * Separate ducking and mute nodes ensure duck() and setMuted() never overwrite
 * the player's bus volume settings.
 */

const SUB_BUSES = ['ui', 'sfx', 'alert', 'amb'];
const ALL_BUSES = ['master', ...SUB_BUSES];

const SILENT_BUS_DB = -60;     // Bus dB at or below this maps to exact 0 gain
const SILENT_SOUND_DB = -80;   // Per-voice dB floor before snapping to 0
const GLOBAL_MAX_VOICES = 24;  // Hard ceiling across all active voices
const MIN_FADE_SEC = 0.005;    // 5 ms minimum ramp to prevent clicks
const STEAL_FADE_MS = 18;      // Quick fade when stealing an oldest voice
const SLIDER_TIME_CONST = 0.015; // ~15 ms exponential ramp for bus/mute changes

function busDbToGain(db) {
  if (!Number.isFinite(db) || db <= SILENT_BUS_DB) return 0;
  return Math.pow(10, db / 20);
}

function soundDbToGain(db) {
  if (!Number.isFinite(db) || db <= SILENT_SOUND_DB) return 0;
  return Math.pow(10, db / 20);
}

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function getAudioContextCtor() {
  if (typeof globalThis === 'undefined') return null;
  return globalThis.AudioContext || globalThis.webkitAudioContext || null;
}

/**
 * Safari/WebKit compatibility wrapper for decodeAudioData.
 * Older Safari only accepts (buffer, onSuccess, onError) and returns undefined;
 * modern browsers return a Promise and may also invoke callbacks.
 */
function decodeAudioBuffer(ctx, arrayBuffer) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const onSuccess = (decoded) => {
      if (!settled) {
        settled = true;
        resolve(decoded);
      }
    };
    const onError = (err) => {
      if (!settled) {
        settled = true;
        reject(err || new Error('decodeAudioData failed'));
      }
    };
    try {
      const maybePromise = ctx.decodeAudioData(arrayBuffer, onSuccess, onError);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(onSuccess, onError);
      }
    } catch (err) {
      onError(err);
    }
  });
}

export function createAudio(manifest = {}) {
  // Normalize manifest entries upfront so runtime playback stays branch-light.
  const entries = new Map();
  let totalFiles = 0;

  for (const [name, raw] of Object.entries(manifest || {})) {
    const cfg = raw || {};
    const files = Array.isArray(cfg.files) ? cfg.files.filter(Boolean) : [];
    totalFiles += files.length;
    entries.set(name, {
      name,
      files,
      bus: SUB_BUSES.includes(cfg.bus) ? cfg.bus : 'sfx',
      gainDb: Number.isFinite(cfg.gainDb) ? cfg.gainDb : 0,
      pitchVarSemis: Number.isFinite(cfg.pitchVarSemis) ? Math.max(0, cfg.pitchVarSemis) : 0,
      gainVarDb: Number.isFinite(cfg.gainVarDb) ? Math.max(0, cfg.gainVarDb) : 0,
      maxVoices: Number.isFinite(cfg.maxVoices) && cfg.maxVoices > 0
        ? Math.floor(cfg.maxVoices)
        : 4,
      cooldownMs: Number.isFinite(cfg.cooldownMs) && cfg.cooldownMs > 0 ? cfg.cooldownMs : 0,
      loop: Boolean(cfg.loop),
      buffers: [],
      lastPick: -1,
      lastPlayMs: -Infinity,
      voices: [],
    });
  }

  // Mixer state (safe to configure before unlock() creates an AudioContext).
  let ctx = null;
  let loadStarted = false;
  let loadedFiles = 0;
  let muted = false;
  let nextVoiceId = 1;

  const busDb = Object.create(null);
  for (const b of ALL_BUSES) busDb[b] = 0;

  const busGain = Object.create(null);
  const busDuck = Object.create(null);
  let masterGain = null;
  let masterDuck = null;
  let muteGain = null;
  let limiter = null;

  const allVoices = [];                // Active voices, oldest first
  const voicesByHandle = new WeakMap(); // Opaque handle -> internal voice record
  const activeLoops = new Map();       // name -> voice record
  const pendingLoops = new Map();      // name -> { gainDb, fadeMs }
  const failedNames = new Set();       // Sound names with at least one failed file
  const warnedUnknown = new Set();     // Warn once per unknown sound or bus name

  function warnOnce(key, message) {
    if (warnedUnknown.has(key)) return;
    warnedUnknown.add(key);
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn(message);
    }
  }

  function buildGraph(audioCtx) {
    // Safety limiter at the end of the master chain prevents clipping when explosions stack.
    // Threshold at -6 dBFS with hard knee keeps normal mix untouched while holding stacked peaks below -1 dBFS.
    limiter = audioCtx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.25;
    limiter.connect(audioCtx.destination);

    muteGain = audioCtx.createGain();
    muteGain.gain.value = muted ? 0 : 1;
    muteGain.connect(limiter);

    masterDuck = audioCtx.createGain();
    masterDuck.gain.value = 1;
    masterDuck.connect(muteGain);

    masterGain = audioCtx.createGain();
    masterGain.gain.value = busDbToGain(busDb.master);
    masterGain.connect(masterDuck);

    for (const b of SUB_BUSES) {
      const duckNode = audioCtx.createGain();
      duckNode.gain.value = 1;
      duckNode.connect(masterGain);
      busDuck[b] = duckNode;

      const gainNode = audioCtx.createGain();
      gainNode.gain.value = busDbToGain(busDb[b]);
      gainNode.connect(duckNode);
      busGain[b] = gainNode;
    }
  }

  function resumeIfNeeded() {
    if (!ctx) return;
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
      try {
        const p = ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch {
        // Ignore resume errors outside a user gesture
      }
    }
  }

  function attachVisibilityResume() {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      return;
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        resumeIfNeeded();
      }
    });
  }

  function pickBuffer(entry) {
    const count = entry.buffers.length;
    if (count === 0) return null;
    let idx;
    if (count === 1) {
      idx = 0;
    } else {
      idx = Math.floor(Math.random() * count);
      // Never repeat the same variant twice in a row when 2+ variants exist.
      if (idx === entry.lastPick) {
        idx = (idx + 1 + Math.floor(Math.random() * (count - 1))) % count;
      }
    }
    entry.lastPick = idx;
    return entry.buffers[idx];
  }

  function removeVoiceFromTracking(v) {
    const entryIdx = v.entry.voices.indexOf(v);
    if (entryIdx >= 0) v.entry.voices.splice(entryIdx, 1);

    const globalIdx = allVoices.indexOf(v);
    if (globalIdx >= 0) allVoices.splice(globalIdx, 1);

    if (v.isLoop && activeLoops.get(v.name) === v) {
      activeLoops.delete(v.name);
    }
  }

  function disconnectVoice(v) {
    try { v.src.disconnect(); } catch { /* already disconnected */ }
    try { v.gainNode.disconnect(); } catch { /* already disconnected */ }
    if (v.panner) {
      try { v.panner.disconnect(); } catch { /* already disconnected */ }
    }
  }

  function stopVoice(v, fadeMs = 60) {
    if (!v || v.stopped || !ctx) return;
    v.stopped = true;
    removeVoiceFromTracking(v);

    const now = ctx.currentTime;
    const requestedSec = Number.isFinite(fadeMs) ? fadeMs / 1000 : 0.06;
    const fadeSec = Math.max(MIN_FADE_SEC, requestedSec);

    const g = v.gainNode.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0, now + fadeSec);

    try {
      v.src.stop(now + fadeSec + 0.005);
    } catch {
      // Source may already have stopped
    }
  }

  function enforceGlobalCap() {
    while (allVoices.length >= GLOBAL_MAX_VOICES) {
      // Prefer stealing the oldest one-shot so ambience loops survive heavy SFX bursts.
      const victim = allVoices.find((v) => !v.isLoop) || allVoices[0];
      if (!victim) break;
      stopVoice(victim, STEAL_FADE_MS);
    }
  }

  function launchLoop(entry, { gainDb = 0, fadeMs = 800 }) {
    if (!ctx || entry.buffers.length === 0) return;
    const buffer = pickBuffer(entry);
    if (!buffer) return;

    enforceGlobalCap();

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const gainNode = ctx.createGain();
    const targetGain = soundDbToGain(entry.gainDb + gainDb);
    const now = ctx.currentTime;
    const fadeSec = Math.max(MIN_FADE_SEC, (Number.isFinite(fadeMs) ? fadeMs : 800) / 1000);

    // Always ramp up from 0 so loop start never clicks.
    gainNode.gain.setValueAtTime(0, now);
    gainNode.gain.linearRampToValueAtTime(targetGain, now + fadeSec);

    src.connect(gainNode);
    gainNode.connect(busGain[entry.bus]);

    const voice = {
      id: nextVoiceId++,
      name: entry.name,
      entry,
      src,
      gainNode,
      panner: null,
      isLoop: true,
      stopped: false,
    };

    entry.voices.push(voice);
    allVoices.push(voice);
    activeLoops.set(entry.name, voice);

    src.onended = () => {
      voice.stopped = true;
      removeVoiceFromTracking(voice);
      disconnectVoice(voice);
    };

    src.start(now);
  }

  function loadAllFiles() {
    if (loadStarted || !ctx) return;
    loadStarted = true;

    for (const entry of entries.values()) {
      for (const url of entry.files) {
        loadOneFile(entry, url);
      }
    }
  }

  async function loadOneFile(entry, url) {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const arrayBuffer = await response.arrayBuffer();
      const decoded = await decodeAudioBuffer(ctx, arrayBuffer);
      entry.buffers.push(decoded);
      loadedFiles += 1;

      // If a loop was requested before this file finished decoding, start it now.
      if (pendingLoops.has(entry.name) && !activeLoops.has(entry.name)) {
        const pendingOpts = pendingLoops.get(entry.name);
        pendingLoops.delete(entry.name);
        launchLoop(entry, pendingOpts);
      }
    } catch {
      failedNames.add(entry.name);
    }
  }

  // --- Public API ---

  function unlock() {
    if (!ctx) {
      const AudioCtx = getAudioContextCtor();
      if (!AudioCtx) return;
      try {
        ctx = new AudioCtx();
      } catch {
        return;
      }
      buildGraph(ctx);
      attachVisibilityResume();
      loadAllFiles();
    }
    resumeIfNeeded();
  }

  function play(name, { rate = 1, gainDb = 0, pan = 0, delay = 0 } = {}) {
    const entry = entries.get(name);
    if (!entry) {
      warnOnce(`sound:${name}`, `[audio] Unknown sound "${name}"`);
      return null;
    }
    if (!ctx || entry.buffers.length === 0) return null;

    const currentMs = nowMs();
    if (entry.cooldownMs > 0 && currentMs - entry.lastPlayMs < entry.cooldownMs) {
      return null;
    }

    const buffer = pickBuffer(entry);
    if (!buffer) return null;

    // Enforce per-sound voice limit first, then global voice limit.
    while (entry.voices.length >= entry.maxVoices) {
      stopVoice(entry.voices[0], STEAL_FADE_MS);
    }
    enforceGlobalCap();

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const pitchOffsetSemis = entry.pitchVarSemis
      ? (Math.random() * 2 - 1) * entry.pitchVarSemis
      : 0;
    const baseRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
    src.playbackRate.value = Math.min(16, Math.max(0.0625, baseRate * Math.pow(2, pitchOffsetSemis / 12)));

    const gainOffsetDb = entry.gainVarDb
      ? (Math.random() * 2 - 1) * entry.gainVarDb
      : 0;
    const totalDb = entry.gainDb + (Number.isFinite(gainDb) ? gainDb : 0) + gainOffsetDb;

    const gainNode = ctx.createGain();
    gainNode.gain.value = soundDbToGain(totalDb);

    let panner = null;
    const clampedPan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
    if (clampedPan !== 0 && typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.value = clampedPan;
      src.connect(gainNode);
      gainNode.connect(panner);
      panner.connect(busGain[entry.bus]);
    } else {
      src.connect(gainNode);
      gainNode.connect(busGain[entry.bus]);
    }

    const voice = {
      id: nextVoiceId++,
      name: entry.name,
      entry,
      src,
      gainNode,
      panner,
      isLoop: false,
      stopped: false,
    };

    entry.voices.push(voice);
    allVoices.push(voice);
    entry.lastPlayMs = currentMs;

    const handle = { id: voice.id, name: entry.name };
    voicesByHandle.set(handle, voice);

    src.onended = () => {
      voice.stopped = true;
      removeVoiceFromTracking(voice);
      disconnectVoice(voice);
    };

    const delaySec = Number.isFinite(delay) && delay > 0 ? delay : 0;
    src.start(ctx.currentTime + delaySec);

    return handle;
  }

  function stop(handle, fadeMs = 60) {
    if (!handle || typeof handle !== 'object') return;
    const voice = voicesByHandle.get(handle);
    if (!voice) return;
    voicesByHandle.delete(handle);
    stopVoice(voice, fadeMs);
  }

  function startLoop(name, { gainDb = 0, fadeMs = 800 } = {}) {
    const entry = entries.get(name);
    if (!entry) {
      warnOnce(`sound:${name}`, `[audio] Unknown sound "${name}"`);
      return;
    }

    const safeGainDb = Number.isFinite(gainDb) ? gainDb : 0;
    const safeFadeMs = Number.isFinite(fadeMs) ? fadeMs : 800;

    // Already playing: never double it; smoothly adjust gain if requested.
    if (activeLoops.has(name)) {
      const voice = activeLoops.get(name);
      if (ctx) {
        const now = ctx.currentTime;
        const fadeSec = Math.max(MIN_FADE_SEC, safeFadeMs / 1000);
        const targetGain = soundDbToGain(entry.gainDb + safeGainDb);
        voice.gainNode.gain.cancelScheduledValues(now);
        voice.gainNode.gain.setValueAtTime(voice.gainNode.gain.value, now);
        voice.gainNode.gain.linearRampToValueAtTime(targetGain, now + fadeSec);
      }
      return;
    }

    // Not unlocked or not decoded yet: remember so it starts as soon as a buffer is ready.
    if (!ctx || entry.buffers.length === 0) {
      pendingLoops.set(name, { gainDb: safeGainDb, fadeMs: safeFadeMs });
      return;
    }

    pendingLoops.delete(name);
    launchLoop(entry, { gainDb: safeGainDb, fadeMs: safeFadeMs });
  }

  function stopLoop(name, fadeMs = 800) {
    pendingLoops.delete(name);
    const voice = activeLoops.get(name);
    if (!voice) return;
    activeLoops.delete(name);
    stopVoice(voice, fadeMs);
  }

  function setBusDb(bus, db) {
    if (!ALL_BUSES.includes(bus)) {
      warnOnce(`bus:${bus}`, `[audio] Unknown bus "${bus}"`);
      return;
    }
    if (!Number.isFinite(db)) return;
    busDb[bus] = db;

    if (!ctx) return;
    const node = bus === 'master' ? masterGain : busGain[bus];
    if (!node) return;
    node.gain.setTargetAtTime(busDbToGain(db), ctx.currentTime, SLIDER_TIME_CONST);
  }

  function getBusDb(bus) {
    if (!ALL_BUSES.includes(bus)) {
      warnOnce(`bus:${bus}`, `[audio] Unknown bus "${bus}"`);
      return 0;
    }
    return busDb[bus];
  }

  function setMuted(flag) {
    muted = Boolean(flag);
    if (!ctx || !muteGain) return;
    muteGain.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, SLIDER_TIME_CONST);
  }

  function isMuted() {
    return muted;
  }

  function duck(bus, db, { attackMs = 30, holdMs = 400, releaseMs = 600 } = {}) {
    if (!ALL_BUSES.includes(bus)) {
      warnOnce(`bus:${bus}`, `[audio] Unknown bus "${bus}"`);
      return;
    }
    if (!ctx) return;

    const duckNode = bus === 'master' ? masterDuck : busDuck[bus];
    if (!duckNode) return;

    const target = busDbToGain(Number.isFinite(db) ? db : -12);
    const now = ctx.currentTime;
    const attackSec = Math.max(MIN_FADE_SEC, (Number.isFinite(attackMs) ? attackMs : 30) / 1000);
    const holdSec = Math.max(0, (Number.isFinite(holdMs) ? holdMs : 400) / 1000);
    const releaseSec = Math.max(MIN_FADE_SEC, (Number.isFinite(releaseMs) ? releaseMs : 600) / 1000);

    const p = duckNode.gain;
    p.cancelScheduledValues(now);
    p.setValueAtTime(p.value, now);
    p.linearRampToValueAtTime(target, now + attackSec);
    p.setValueAtTime(target, now + attackSec + holdSec);
    p.linearRampToValueAtTime(1, now + attackSec + holdSec + releaseSec);
  }

  function stats() {
    return {
      state: ctx ? ctx.state : 'uninitialized',
      loaded: loadedFiles,
      total: totalFiles,
      voices: allVoices.length,
      failed: Array.from(failedNames),
    };
  }

  return {
    unlock,
    play,
    stop,
    startLoop,
    stopLoop,
    setBusDb,
    getBusDb,
    setMuted,
    isMuted,
    duck,
    stats,
  };
}
