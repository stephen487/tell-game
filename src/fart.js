// src/fart.js - a proper raspberry, made from scratch. Pure: returns samples, so tests can check it and no recording is used.
//
// A raspberry is not a steady buzz. The lips slap shut and burst open many times a second, never quite evenly, and each
// burst rings the cheeks like a small drum with a puff of wet air behind it. So: one burst per flap, uneven timing and
// loudness, three cheek resonances, breath that comes only while the lips are open, and a sputter to finish.

import { mulberry32 } from './cards.js';

// at: start in seconds. dur: length. pitch: flaps a second at the start, middle and end. size: 1 is a grown man's cheeks,
// more is a smaller mouth. wet: how much air. sputter: the share of the sound, at the end, that breaks up into slow flaps.
export const TRIO_FARTS = {
  elf: { at: 0.15, dur: 0.42, pitch: [150, 215, 165], size: 1.9, wet: 0.35, sputter: 0.15, loud: 0.75, seed: 11 },
  reindeer: { at: 0.72, dur: 0.55, pitch: [105, 130, 80], size: 1.3, wet: 0.45, sputter: 0.25, loud: 0.85, seed: 23 },
  santa: { at: 1.45, dur: 1.35, pitch: [62, 88, 48], size: 0.85, wet: 0.6, sputter: 0.38, loud: 1, seed: 37 },
};
export const TRIO_SECONDS = 2.9;
export const SINGLE = { at: 0, dur: 0.85, pitch: [80, 108, 58], size: 1, wet: 0.5, sputter: 0.3, loud: 1, seed: 5 };

const CHEEKS = [[170, 0.011, 1], [430, 0.006, 0.62], [980, 0.0028, 0.34]];   // frequency, ring time, strength

export function fartSamples(rate, { dur, pitch, size, wet, sputter, loud, seed }) {
  const rng = mulberry32(seed);
  const n = Math.floor(rate * dur);
  const out = new Float32Array(n);
  let air = 0;
  for (let t = 0; t < dur;) {
    const p = t / dur;
    const base = p < 0.5 ? pitch[0] + (pitch[1] - pitch[0]) * p * 2 : pitch[1] + (pitch[2] - pitch[1]) * (p - 0.5) * 2;
    const late = Math.max(0, (p - (1 - sputter)) / sputter);       // 0 until the sputter, then up to 1
    const period = (1 / base) * (1 + late * 1.6) * (1 + (rng() - 0.5) * (0.16 + late * 0.7));
    const swell = Math.min(1, t / 0.03) * (1 - 0.35 * p) * (1 - 0.55 * late);
    const hit = swell * (0.65 + 0.35 * rng()) * (late && rng() < 0.18 ? 0.2 : 1);
    const start = Math.floor(t * rate);
    const open = Math.min(period * 0.6, 0.009);                    // how long the lips stay open
    const len = Math.min(n - start, Math.floor(Math.max(period * 1.6, 0.03) * rate));
    for (let i = 0; i < len; i++) {
      const s = i / rate;
      let v = 0;
      for (const [f, ring, g] of CHEEKS) v += g * Math.sin(2 * Math.PI * f * size * s) * Math.exp(-s * size / ring);
      air += 0.45 * ((rng() * 2 - 1) - air);
      const puff = s < open ? Math.sin(Math.PI * s / open) : 0;
      out[start + i] += hit * (v + wet * 1.3 * air * puff);
    }
    t += period;
  }
  let peak = 0;
  for (let i = 0; i < n; i++) {
    out[i] = Math.tanh(1.7 * out[i]) * Math.min(1, (n - i) / (rate * 0.012));
    peak = Math.max(peak, Math.abs(out[i]));
  }
  for (let i = 0; i < n; i++) out[i] *= (0.9 * loud) / (peak || 1);
  return out;
}

// Elf, then Rudolph, then the big one from Santa. One track, so it cannot drift from the animation.
export function trioSamples(rate) {
  const out = new Float32Array(Math.floor(rate * TRIO_SECONDS));
  for (const f of Object.values(TRIO_FARTS)) out.set(fartSamples(rate, f), Math.floor(f.at * rate));
  return out;
}
