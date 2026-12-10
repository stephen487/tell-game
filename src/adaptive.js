// src/adaptive.js — the Machine judges each answer against the player's OWN running distribution.
// Pure: no DOM, no camera. Used by game.js (party, pvp) and solo.js through machineVerdict.
//
// Why (Round 4 playtest): a calm player whose answers all read below their warm-up baseline got TRUTH on
// every answer (BLUFF calls 0.0%). A value rule (stress above the running median plus a margin) cannot fire
// for a player whose answers sit at the bottom of their own history, so it is one-sided by construction.
// This rule ranks each answer within the player's own readings (warm-up plus earlier non-CHEAT answers).
// Ties are broken by a seeded coin (randomized rank). An answer that ranks above CUT is called BLUFF.
// With CUT = 0.6, an answer that is indistinguishable from the player's own history is called BLUFF about 40%
// of the time, whatever its level. A real tell moves answers up the ranking and is caught more often.
import { std } from './signals.js';

export const MIN_HISTORY = 3;     // the warm-up gives 3 readings; with fewer, the fixed threshold rule applies
export const CUT = 0.6;           // BLUFF when the answer's rank in the player's own readings is above this
export const JINX_CUT_SHIFT = 0.2; // JINX: the cut drops by this much (sensitivity up)
export const TIE_EPS = 1e-9;

export function median(a) {
  if (!a.length) return 0;
  const s = Array.from(a).sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Value at quantile q of the history (display only: the verdict is the rank, not this value).
export function quantile(a, q) {
  if (!a.length) return 0;
  const s = Array.from(a).sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

// The rank of stress in the history, in [0,1]. Ties share their block at random (seeded rng).
export function randomizedRank(stress, history, rng = Math.random) {
  const n = history.length;
  if (!n) return 0.5;
  let below = 0;
  let equal = 0;
  for (const h of history) {
    if (h < stress - TIE_EPS) below++;
    else if (Math.abs(h - stress) <= TIE_EPS) equal++;
  }
  return (below + rng() * equal) / n;
}

// heat (solo) raises the BLUFF share (lowers the cut); jinx lowers the cut by JINX_CUT_SHIFT.
export function adaptiveCut({ heat = 0, jinx = false } = {}) {
  return CUT - heat - (jinx ? JINX_CUT_SHIFT : 0);
}

// The verdict for one answer's stress against the player's own history. Pure given rng.
export function adaptiveVerdict(stress, history, { heat = 0, jinx = false, rng = Math.random } = {}) {
  const cut = adaptiveCut({ heat, jinx });
  const rank = randomizedRank(stress, history, rng);
  const sd = std(history);
  return {
    verdict: rank > cut ? 'BLUFF' : 'TRUTH',
    rank,
    cut,
    // Display: the stress value at the cut, so the reveal can still say "against a threshold of".
    threshold: quantile(history, cut),
    median: median(history),
    sd,
    tie: sd < TIE_EPS,
  };
}
