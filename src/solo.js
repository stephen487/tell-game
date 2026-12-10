// src/solo.js — Mode 3, Solo "Interrogation": one player against the Machine. Pure: no DOM, no camera.
// SPEC "Mode 3" (round 3). Same points as party: truth read +1, framed +2, fooled +3, caught -1 (score never below 0).
// Machine heat: each Machine error lowers its threshold by 0.1 (capped at 0.5 total); each catch recovers 0.05.
// Two cards per run: CHEAT and SECOND CHANCE.
import { machineVerdict, readStress, BASE_THRESHOLD, TRUTH_CON, FRAMED_CON, FOOLED_CON, CAUGHT_CON } from './game.js';
import { adaptiveCut, quantile, MIN_HISTORY } from './adaptive.js';
import { mulberry32 } from './cards.js';

export const SOLO_QUESTIONS = 10;
// Q1-3 family, Q4-7 office and sherry, Q8-10 HARD.
export const SOLO_PACKS = ['family', 'family', 'family', 'office', 'sherry', 'office', 'sherry', 'hard', 'hard', 'hard'];
export const HEAT_UP = 0.1;        // threshold drops after each Machine error (fooled or framed)
export const HEAT_DOWN = 0.05;     // threshold recovers after each catch
export const HEAT_CAP = 0.5;       // total drop allowed: the threshold never goes below BASE - HEAT_CAP = 0.5

// Rank thresholds, set from the scripts/strategy-sim.mjs solo table (R2_LOG). The 25% Master target cannot be met on score alone: see R2_LOG.
export const RANKS = [
  [30, 'Master Conman'],   // 30 is the maximum (10 fooled answers). Calm always-bluff reaches it in 31.4% of runs (scripts/strategy-sim.mjs solo)
  [24, 'Smooth Operator'], // calm always-bluff: 70.8% reach 24
  [12, 'Poker Face'],      // calm coin-flip median is 20; calm always-truth is 10
  [0, 'Open Book'],
];
export function rankFor(score) {
  for (const [min, title] of RANKS) if (score >= min) return title;
  return 'Open Book';
}

export function createSolo({ seed = Math.floor(Math.random() * 2 ** 32) } = {}) {
  const judgeRng = mulberry32((seed + 1013904223) >>> 0);
  const state = {
    memory: [],         // this player's running stress readings (warm-up, then non-CHEAT answers), see adaptive.js
    index: 0,            // 0-based question index
    phase: 'between',    // between -> asked -> answering -> judged -> between ... -> over
    score: 0,
    fools: 0,
    streak: 0,           // consecutive Machine errors (display only; no bonus)
    bestStreak: 0,
    heat: 0,
    stressSum: 0,
    stressN: 0,
    cheatNext: false,
    secret: null,
    snapshot: null,      // state before the last judged answer, for SECOND CHANCE
    last: null,
    hand: [
      { id: 'solo-CHEAT', type: 'CHEAT' },
      { id: 'solo-SECOND', type: 'SECOND CHANCE' },
    ],
  };

  // Fixed rule until the warm-up has seeded MIN_HISTORY readings; then the adaptive rule (stress units).
  const adaptive = () => state.memory.length >= MIN_HISTORY;
  const threshold = () => (adaptive() ? quantile(state.memory, adaptiveCut({ heat: state.heat })) : BASE_THRESHOLD - state.heat);

  function snap() {
    const { score, fools, streak, bestStreak, heat, stressSum, stressN } = state;
    return { score, fools, streak, bestStreak, heat, stressSum, stressN, memory: state.memory.slice() };
  }

  // Play a card. CHEAT applies to the next answer (between questions). SECOND CHANCE re-asks the last question (after its reveal).
  function playCard(id) {
    const card = state.hand.find((c) => c.id === id);
    if (!card) throw new Error('no such card');
    if (card.type === 'CHEAT') {
      if (state.phase !== 'between') throw new Error('CHEAT is played before a question');
      state.cheatNext = true;
    } else {
      if (state.phase !== 'judged') throw new Error('SECOND CHANCE is played after a reveal');
      secondChance();
    }
    state.hand = state.hand.filter((c) => c !== card);
    return { ok: true, type: card.type };
  }

  // Warm-up readings ([{ z, pulseQuality }], three calm questions answered truthfully). Seeds the running distribution.
  function seedWarmup(readings) {
    if (state.phase !== 'between' || state.index !== 0 || state.memory.length) throw new Error('warm-up is seeded once, before the first question');
    for (const r of readings) state.memory.push(readStress(r.z, r.pulseQuality).stress);
    return state.memory.length;
  }

  // Ask the next question. Returns its index, pack and whether CHEAT applies.
  function begin() {
    if (state.phase !== 'between') throw new Error(`begin not allowed in phase ${state.phase}`);
    state.phase = 'asked';
    return { index: state.index, pack: SOLO_PACKS[state.index], cheat: state.cheatNext };
  }

  // The player's private choice.
  function choose(choice) {
    if (state.phase !== 'asked') throw new Error(`choose not allowed in phase ${state.phase}`);
    if (choice !== 'TRUTH' && choice !== 'BLUFF') throw new Error("choose 'TRUTH' or 'BLUFF'");
    state.secret = choice;
    state.phase = 'answering';
    return { secret: choice };
  }

  // Score the answer from the reading (z-scores; null allowed = calm).
  function judge(z, pulseQuality) {
    if (state.phase !== 'answering') throw new Error(`judge not allowed in phase ${state.phase}`);
    const cheat = state.cheatNext;
    const v = machineVerdict(z || {}, {
      pulseQuality, cheat, threshold: BASE_THRESHOLD - state.heat,
      history: state.memory, heat: state.heat, rng: judgeRng,
    });
    state.snapshot = snap();
    let outcome;
    if (state.secret === 'BLUFF' && v.verdict === 'TRUTH') outcome = 'fooled';
    else if (state.secret === 'TRUTH' && v.verdict === 'BLUFF') outcome = 'framed';
    else if (state.secret === 'BLUFF') outcome = 'caught';
    else outcome = 'truth';

    let points;
    if (outcome === 'fooled') points = FOOLED_CON;
    else if (outcome === 'framed') points = FRAMED_CON;
    else if (outcome === 'caught') points = CAUGHT_CON;
    else points = TRUTH_CON;

    const machineWrong = outcome === 'fooled' || outcome === 'framed';
    if (machineWrong) {
      state.fools += 1;
      state.streak += 1;
      state.bestStreak = Math.max(state.bestStreak, state.streak);
      state.heat = Math.min(HEAT_CAP, state.heat + HEAT_UP);
    } else {
      state.streak = 0;
      state.heat = Math.max(0, state.heat - HEAT_DOWN);
    }
    state.score = Math.max(0, state.score + points);
    if (!cheat) {
      state.stressSum += v.stress;
      state.stressN += 1;
      if (adaptive()) state.memory.push(v.stressRaw);
    }
    state.cheatNext = false;
    state.phase = 'judged';
    state.last = {
      verdict: v.verdict, stress: v.stress, threshold: v.threshold, evidence: v.evidence,
      pulseQuality: v.pulseQuality, outcome, points, cheat, secret: state.secret,
    };
    return state.last;
  }

  // Re-ask the last question: its answer is voided (score, streak and heat restored). Same question, same index.
  function secondChance() {
    if (state.phase !== 'judged' || !state.snapshot) throw new Error('nothing to re-answer');
    Object.assign(state, state.snapshot);
    state.snapshot = null;
    state.last = null;
    state.secret = null;
    state.phase = 'between';
  }

  // Move on after the reveal.
  function next() {
    if (state.phase !== 'judged') throw new Error(`next not allowed in phase ${state.phase}`);
    state.snapshot = null;
    state.index += 1;
    state.phase = state.index >= SOLO_QUESTIONS ? 'over' : 'between';
    return { over: state.phase === 'over' };
  }

  function result() {
    return {
      score: state.score,
      fools: state.fools,
      bestStreak: state.bestStreak,
      rank: rankFor(state.score),
      avgStress: state.stressN ? state.stressSum / state.stressN : null,
      over: state.phase === 'over',
      answered: state.index + (state.phase === 'judged' ? 1 : 0),
    };
  }

  return {
    state,
    threshold,
    playCard,
    begin,
    choose,
    judge,
    seedWarmup,
    secondChance,
    next,
    result,
    get hand() {
      return state.hand.slice();
    },
  };
}
