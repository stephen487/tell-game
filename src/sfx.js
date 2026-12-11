// src/sfx.js — Round 5: sound effects and music, synthesized in code with the Web Audio API. No audio files, no network.
// Import creates nothing. The AudioContext is made only by unlock(), which the UI calls from a user tap (iPhone rule),
// and a suspended context is resumed there too. Nothing plays before a tap.
// Quiet: master gain 0.5 at most. No cue is over 2 s except the drumroll, the end fanfare and the three-way raspberry.
import { trioSamples, TRIO_SECONDS } from './fart.js';
import { carolEvents } from './carols.js';

export const SOUND_KEY = 'tell.sound';
export const MUSIC_KEY = 'tell.music';
export const MASTER_GAIN = 0.5;
export const MUSIC_GAIN = 0.12;
export const CUE_SECONDS = {
  drumroll: 1.5, fanfare: 0.8, bells: 0.7, popper: 0.9, raspberry: 0.7, raspberry_trio: TRIO_SECONDS, trombone: 1.6,
  thud: 0.5, click: 0.05, tick: 0.02, fanfare_end: 3.2,
};
export const LONG_CUES = ['drumroll', 'fanfare_end', 'raspberry_trio'];

// ---------- pure logic (tested in node) ----------

// Storage flags: default ON when storage is missing or throws. storage is any object with getItem/setItem.
export function readFlag(storage, key, fallback = true) {
  try {
    const v = storage.getItem(key);
    if (v === null || v === undefined) return fallback;
    return v === '1';
  } catch (_) {
    return fallback;
  }
}

export function writeFlag(storage, key, on) {
  try {
    storage.setItem(key, on ? '1' : '0');
    return true;
  } catch (_) {
    return false;
  }
}

// Which cues a result plays, with delays in seconds. Called only when the result is shown (never before a reveal).
//   final (end screen): a fanfare for everyone; coal (last place) adds a thud and a trombone after it.
//   solo end: a win gets the fanfare; a lose gets the thud and trombone.
//   fooled or framed: fanfare, sleigh bells and a popper. caught: raspberry, then the trombone. truth: nothing.
export function resultCues({ outcome = null, final = false, solo = false, coal = false, win = false } = {}) {
  if (final && !solo) {
    const cues = [{ cue: 'fanfare_end', delay: 0 }];
    if (coal) cues.push({ cue: 'thud', delay: CUE_SECONDS.fanfare_end }, { cue: 'trombone', delay: CUE_SECONDS.fanfare_end + 0.5 });
    return cues;
  }
  if (final && solo) {
    return win ? [{ cue: 'fanfare_end', delay: 0 }] : [{ cue: 'thud', delay: 0 }, { cue: 'trombone', delay: 0.5 }];
  }
  if (outcome === 'fooled' || outcome === 'framed') {
    return [{ cue: 'fanfare', delay: 0 }, { cue: 'bells', delay: 0 }, { cue: 'popper', delay: 0.2 }];
  }
  if (outcome === 'caught') return [{ cue: 'raspberry', delay: 0 }, { cue: 'trombone', delay: 0.7 }];
  return [];
}

// Background music per screen. Answering and warm-up screens never get music: only the quiet tick (ui.js).
// Returns a carol id or null. The reveal is not a music screen: the drumroll is its only sound.
export const NO_MUSIC_SCREENS = ['turn', 'hot', 'solo-ask', 'solo-hot', 'calibrate', 'calibrate-start', 'camera', 'reveal', 'reveal-open', 'forfeit'];
export function musicFor(screen, { solo = false, win = false } = {}) {
  if (NO_MUSIC_SCREENS.includes(screen)) return null;
  if (screen === 'title' || screen === 'setup' || screen === 'adults') return 'jingle_bells';
  if (screen === 'score') return 'deck_the_halls';
  if (screen === 'end') return 'merry_christmas';
  if (screen === 'solo-end') return win ? 'merry_christmas' : 'jingle_bells_sour';
  return null;
}

// ---------- synthesis (needs a Web Audio context; only ever called after unlock) ----------

function env(param, t0, peak, dur, attack = 0.005) {
  param.setValueAtTime(0.0001, t0);
  param.linearRampToValueAtTime(peak, t0 + attack);
  param.exponentialRampToValueAtTime(0.0001, t0 + dur);
}

function noiseBuffer(ctx, seconds) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

function noiseHit(ctx, out, { t0, dur, peak = 0.3, type = 'bandpass', freq = 3000, q = 1 }) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx, dur + 0.02);
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = ctx.createGain();
  env(g.gain, t0, peak, dur);
  src.connect(f);
  f.connect(g);
  g.connect(out);
  src.start(t0);
  src.stop(t0 + dur + 0.05);
}

function tone(ctx, out, { freq, t0, dur, type = 'triangle', peak = 0.2, detune = 0, glideTo = null, attack = 0.005 }) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (glideTo) o.frequency.linearRampToValueAtTime(glideTo, t0 + dur);
  o.detune.value = detune;
  env(g.gain, t0, peak, dur, attack);
  o.connect(g);
  g.connect(out);
  o.start(t0);
  o.stop(t0 + dur + 0.05);
  return o;
}

function lowpassBus(ctx, out, hz) {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = hz;
  lp.connect(out);
  return lp;
}

const CUES = {
  // A quiet rising roll of noise bursts that accelerates, then a short bang. About 1.5 s.
  drumroll(ctx, out, t0) {
    let t = t0;
    let gap = 0.13;
    const end = t0 + CUE_SECONDS.drumroll;
    while (t < end - 0.05) {
      noiseHit(ctx, out, { t0: t, dur: 0.04, peak: 0.12 + 0.2 * ((t - t0) / CUE_SECONDS.drumroll), type: 'highpass', freq: 800 });
      t += gap;
      gap = Math.max(0.025, gap * 0.9);
    }
    noiseHit(ctx, out, { t0: end, dur: 0.3, peak: 0.35, type: 'lowpass', freq: 900 });
  },
  // Rising major arpeggio with a sparkle.
  fanfare(ctx, out, t0) {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(ctx, out, { freq: f, t0: t0 + i * 0.12, dur: 0.35, type: 'triangle', peak: 0.2 }));
    noiseHit(ctx, out, { t0: t0 + 0.5, dur: 0.2, peak: 0.05, type: 'highpass', freq: 6000 });
  },
  // Sleigh bells: eight high metallic pulses, a jingle.
  bells(ctx, out, t0) {
    for (let i = 0; i < 8; i++) {
      const t = t0 + i * 0.085;
      noiseHit(ctx, out, { t0: t, dur: 0.035, peak: 0.25, type: 'bandpass', freq: i % 2 ? 6400 : 5200, q: 6 });
      tone(ctx, out, { freq: 2400, t0: t, dur: 0.03, type: 'sine', peak: 0.04 });
    }
  },
  // A party popper: a short pop, then a confetti fizz.
  popper(ctx, out, t0) {
    noiseHit(ctx, out, { t0, dur: 0.05, peak: 0.5, type: 'bandpass', freq: 1500 });
    tone(ctx, out, { freq: 900, t0, dur: 0.12, type: 'sawtooth', peak: 0.08, glideTo: 200 });
    noiseHit(ctx, out, { t0: t0 + 0.05, dur: 0.7, peak: 0.08, type: 'highpass', freq: 5000 });
  },
  // The welcome screen: the elf, Rudolph and Santa taking turns, made in fart.js.
  raspberry_trio(ctx, out, t0) {
    const samples = trioSamples(ctx.sampleRate);
    const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buf.getChannelData(0).set(samples);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(out);
    src.start(t0);
  },
  // A comic raspberry: a low sawtooth 70-110 Hz with a fast wobble and a noise layer. About 0.7 s.
  raspberry(ctx, out, t0) {
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(90, t0);
    o.frequency.linearRampToValueAtTime(110, t0 + 0.35);
    o.frequency.linearRampToValueAtTime(80, t0 + 0.7);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 22;
    const lg = ctx.createGain();
    lg.gain.value = 18;
    lfo.connect(lg);
    lg.connect(o.frequency);
    const g = ctx.createGain();
    env(g.gain, t0, 0.35, 0.7, 0.01);
    o.connect(g);
    g.connect(out);
    o.start(t0);
    lfo.start(t0);
    o.stop(t0 + 0.75);
    lfo.stop(t0 + 0.75);
    noiseHit(ctx, out, { t0, dur: 0.7, peak: 0.12, type: 'bandpass', freq: 400, q: 0.7 });
  },
  // Sad trombone: four descending notes with a pitch bend, wah-wah-wah-waaah. About 1.6 s.
  trombone(ctx, out, t0) {
    const bus = lowpassBus(ctx, out, 900);
    let t = t0;
    [[220, 0.3], [208, 0.3], [196, 0.3], [174, 0.7]].forEach(([f, d]) => {
      tone(ctx, bus, { freq: f * 1.06, glideTo: f, t0: t, dur: d, type: 'sawtooth', peak: 0.09, attack: 0.02 });
      t += d;
    });
  },
  // The coal thud: a falling sine and a short low noise.
  thud(ctx, out, t0) {
    tone(ctx, out, { freq: 90, glideTo: 40, t0, dur: 0.4, type: 'sine', peak: 0.35 });
    noiseHit(ctx, out, { t0, dur: 0.12, peak: 0.2, type: 'lowpass', freq: 300 });
  },
  click(ctx, out, t0) {
    tone(ctx, out, { freq: 1400, t0, dur: 0.03, type: 'sine', peak: 0.08 });
  },
  tick(ctx, out, t0) {
    tone(ctx, out, { freq: 2600, t0, dur: 0.015, type: 'sine', peak: 0.03 });
  },
  // The big end-of-game fanfare: the arpeggio, then a held chord with bells and a sparkle. About 3.2 s.
  fanfare_end(ctx, out, t0) {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(ctx, out, { freq: f, t0: t0 + i * 0.14, dur: 0.4, type: 'triangle', peak: 0.2 }));
    [523.25, 659.25, 783.99].forEach((f) => tone(ctx, out, { freq: f, t0: t0 + 0.7, dur: 2.2, type: 'triangle', peak: 0.12 }));
    CUES.bells(ctx, out, t0 + 0.7);
    noiseHit(ctx, out, { t0: t0 + 1.2, dur: 0.6, peak: 0.06, type: 'highpass', freq: 6000 });
  },
};

// Runs one cue on a context. Throws on error (tests use this; play() swallows errors so a cue never breaks a screen).
export const CUE_NAMES = Object.keys(CUES);
export function synthesize(cue, ctx, out, t0) {
  const f = CUES[cue];
  if (!f) throw new Error(`unknown cue: ${cue}`);
  f(ctx, out, t0);
}

// ---------- the sound module ----------

// Round 6: the gestures that may unlock audio on iPhone. pointerdown alone is not enough there.
export const UNLOCK_EVENTS = ['pointerdown', 'touchend', 'click'];
// Wires every unlock gesture to sfx.unlock(). unlock() creates the context, so it runs inside the gesture.
export function bindUnlock(target, sfx) {
  for (const type of UNLOCK_EVENTS) target.addEventListener(type, () => sfx.unlock(), { passive: true });
}

export function defaultMakeContext() {
  const C = typeof globalThis !== 'undefined' && (globalThis.AudioContext || globalThis.webkitAudioContext);
  return C ? new C() : null;
}

// Returns the sound controller. storage: { getItem, setItem } or undefined. makeContext is called only from unlock().
export function createSfx({ storage, makeContext = defaultMakeContext } = {}) {
  const state = {
    sound: readFlag(storage, SOUND_KEY, true),
    music: readFlag(storage, MUSIC_KEY, true),
  };
  let ctx = null;
  let masterGain = null;
  let musicGain = null;
  let musicId = null;
  let musicTimer = null;
  let musicNodes = [];

  // Resume whenever the context is not running: iOS reports 'interrupted' as well as 'suspended'.
  function resumeIfHeld() {
    if (!ctx || ctx.state === 'running' || typeof ctx.resume !== 'function') return;
    try {
      const p = ctx.resume();
      if (p && typeof p.catch === 'function') p.catch(() => { /* best effort */ });
    } catch (_) { /* resume is best effort */ }
  }

  function unlock() {
    if (!ctx) {
      ctx = makeContext();
      if (!ctx) return null;
      masterGain = ctx.createGain();
      masterGain.gain.value = state.sound ? MASTER_GAIN : 0;
      masterGain.connect(ctx.destination);
      musicGain = ctx.createGain();
      musicGain.gain.value = MUSIC_GAIN;
      musicGain.connect(masterGain);
    }
    resumeIfHeld();
    return ctx;
  }

  function stopMusic() {
    if (musicTimer !== null) clearTimeout(musicTimer);
    musicTimer = null;
    for (const n of musicNodes) {
      try { n.stop(); } catch (_) { /* already stopped */ }
    }
    musicNodes = [];
    musicId = null;
  }

  function play(cue, { delay = 0 } = {}) {
    if (!ctx || !state.sound || !CUES[cue]) return;
    resumeIfHeld();
    try {
      synthesize(cue, ctx, masterGain, ctx.currentTime + 0.02 + delay);
    } catch (_) {
      // a failed cue is silence, never an error on screen
    }
  }

  function scheduleLoop(id, t0) {
    const { events, length } = carolEvents(id);
    for (const ev of events) {
      musicNodes.push(tone(ctx, musicGain, { freq: ev.freq, t0: t0 + ev.t, dur: ev.dur, type: 'triangle', peak: 0.5, detune: ev.detune, glideTo: ev.glideTo }));
    }
    const next = t0 + length;
    const wait = Math.max(0, (next - ctx.currentTime - 0.4) * 1000);
    musicTimer = setTimeout(() => {
      if (musicId !== id) return;
      musicNodes = musicNodes.filter((n) => n && n.context);
      scheduleLoop(id, next);
    }, wait);
  }

  // Starts (or keeps) a carol loop; null stops the music. Off when the sound or the music toggle is off.
  function setMusic(id) {
    if (!id || !state.sound || !state.music || !ctx) {
      stopMusic();
      return;
    }
    if (id === musicId) return;
    stopMusic();
    musicId = id;
    scheduleLoop(id, ctx.currentTime + 0.05);
  }

  function setSound(on) {
    state.sound = !!on;
    writeFlag(storage, SOUND_KEY, state.sound);
    if (masterGain) masterGain.gain.value = state.sound ? MASTER_GAIN : 0;
    if (!state.sound) stopMusic();
  }

  function setMusicOn(on) {
    state.music = !!on;
    writeFlag(storage, MUSIC_KEY, state.music);
    if (!state.music) stopMusic();
  }

  return {
    state,
    unlock,
    play,
    setMusic,
    setSound,
    setMusicOn,
    stopMusic,
    get musicPlaying() { return musicId; },
  };
}
