// src/flow.js — adapters between ui.js and the engine (game.js + cards.js). Pure: no DOM, no camera.
// ui.js and test/integration.test.js both drive the game through these functions, so the test
// exercises the same path a player does.

import { createGame } from './game.js';
import { cardTargets, isHeld, cardText } from './cards.js';

export function newGame({ mode, names, laps, seed }) {
  return createGame({ mode, players: names, laps, seed });
}

// Hot seat for the round about to start. Same rule as game.js startRound: players[round % N].
export function hotIndexOf(game) {
  return game.state.round % game.state.players.length;
}

export function playerName(game, idx) {
  return game.state.players[idx].name;
}

// Hand as the UI shows it: real cards, mode-aware rule text.
export function handCards(game, idx) {
  return game.handOf(idx).map((c) => ({
    id: c.id,
    type: c.type,
    text: cardText(c.type, game.state.mode),
    targets: cardTargets(c.type),
    held: isHeld(c.type),
  }));
}

// Plays one card from a hand. Never throws: a refused play comes back as {ok:false, error}.
// confirm:true means an ALIBI cancelled the card; holder is the index of the player to prompt.
export function playHandCard(game, playerIdx, cardId, targetIdx = null) {
  try {
    const r = game.playCard(playerIdx, cardId, targetIdx === null ? undefined : targetIdx);
    const holder = r.holder ? game.state.players.find((p) => p.name === r.holder).index : null;
    return { ok: true, cancelled: !!r.cancelled, confirm: !!r.confirm, holder };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Starts the turn: ante (party, once per lap), comeback and the secret.
// Party: choice is the hot seat's private 'TRUTH' or 'BLUFF'. PvP: choice is ignored (the secret is dealt).
// Must run after the hand screen, because cards are only playable before startRound.
export function beginTurn(game, choice) {
  const info = game.startRound();
  const { secret } = game.dealSecret(choice);
  const comebackEntry = game.fullLog.find((e) => e.round === info.round && e.comeback !== undefined);
  return {
    round: info.round,
    hot: game.state.turn.hot,
    hotName: info.hot,
    pack: info.pack,
    jinx: info.jinx,
    cheat: info.cheat,
    stealers: info.stealers,
    cards: info.cards,
    secret,
    comeback: comebackEntry && comebackEntry.got ? comebackEntry.comeback : null,
  };
}

// Records a calm baseline over ms (resolves with the signals baseline object). The caller shows the
// prompt in the same tick, so the latency onset is measured from the same moment as a real answer.
export function calibratePlayer(sig, ms) {
  return sig.calibrate(ms);
}

// Round 4: seeds one player's running distribution with their warm-up readings (party and PvP).
export function seedWarmup(game, playerIdx, readings) {
  return game.seedWarmup(playerIdx, readings);
}

// One camera serves every player, so each hot seat is scored against their own calibration.
export function selectBaseline(sig, baselines, playerIdx) {
  sig.useBaseline(baselines[playerIdx] || null);
}

// Stop the answer, score it, and submit the reading. z may be null (not calibrated): an empty
// z reads as calm, so the verdict is TRUTH with no evidence.
export function judgeAnswer(game, sig) {
  const reading = sig.endAnswer();
  const verdict = game.submitReading(reading.z || {}, reading.pulseQuality);
  return { reading, verdict };
}

// Resolves the turn (party, or Set-Up with its points). Set-Up has no calls: the Machine and the setter decide.
export function resolveRound(game) {
  return game.resolveTurn();
}

// Moves to the next turn. Returns true when the game has ended (party: pot is split here).
export function advanceRound(game) {
  return game.nextTurn().over;
}

// Human-readable lines for the reveal, from the resolveTurn result.
export function describeOutcome(game, res) {
  const lines = [];
  if (game.state.mode === 'party') {
    const lost = res.conChange < 0 ? -res.conChange : 0;
    const byOutcome = {
      fooled: `The Machine was fooled. ${res.hot} gains +${res.conChange} CON.`,
      framed: `The Machine was framed into a BLUFF on a truth. ${res.hot} gains +${res.conChange} CON.`,
      caught: `The Machine caught a BLUFF. ${res.hot} puts 2 chips into the POT${lost ? ` and loses ${lost} CON` : ''}.`,
      truth: `The Machine read the TRUTH. ${res.hot} gains +${res.conChange} CON.`,
    };
    lines.push(byOutcome[res.outcome]);
  } else {
    // Set-Up: the hot seat +3 when the Machine is fooled, the setter +2 when the Machine is right.
    const pc = res.pointsChange;
    if (pc && pc.why === 'fooled') lines.push(`The Machine was fooled. ${pc.player} gains +${pc.amount} points.`);
    else if (pc) lines.push(`The Machine was right. ${pc.player} (setter) gains +${pc.amount} points.`);
  }
  for (const s of res.steals) {
    if (s.kind === 'CON') {
      lines.push(`${s.by} took ${s.amount} CON from ${s.from} with a STEAL.`);
    } else {
      lines.push(s.kind === 'points'
        ? `${s.by} took ${s.amount} point${s.amount === 1 ? '' : 's'} from ${s.from} with a STEAL.`
        : `${s.by} stole ${s.amount} chip${s.amount === 1 ? '' : 's'} with a STEAL.`);
    }
  }
  return lines;
}

// Cards that affected this turn, from the engine's turn record (played by anyone, including ALIBI cancels).
export function turnCards(turn) {
  return (turn && turn.cards) || [];
}

// One history row per resolved turn. Feeds the scoreboard averages and the end-screen awards.
// stress is null for a CHEAT turn: the Machine was told to read calm, so the reading is not a measure.
export function recordTurn(history, { turn, verdict, res }) {
  const calls = res.transfers.filter((t) => t.call).map((t) => {
    const caller = t.to === res.hot ? t.from : t.to;
    return { caller, call: t.call, right: t.call === res.secret };
  });
  history.push({
    round: turn.round,
    hot: turn.hot,
    secret: res.secret,
    verdict: verdict.verdict,
    stress: turn.cheat ? null : verdict.stress,
    machineRight: res.machineRight,
    calls,
  });
  return history;
}

function meanOf(values) {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

// Scoreboard rows: standings plus each player's average stress over their own hot-seat turns (CHEAT excluded).
export function scoreboard(game, history) {
  const { players } = game.state;
  return game.results().standings.map((row) => {
    const index = players.find((p) => p.name === row.name).index;
    const mine = history.filter((h) => h.hot === index && h.stress !== null);
    return { ...row, index, avgStress: mine.length ? meanOf(mine.map((h) => h.stress)) : null };
  });
}

// End-screen awards, computed from the engine's results and the turn history.
//   conmen: indexes with the top CON after the stress tie-break (a tie left after that splits the pot).
//   potWon: party only, what each conman took from the pot.
//   lieDetectors: always empty now (Set-Up has no calls; kept so the end screen reads the same shape).
//   coldest: index with the lowest average stress, or null if nobody has a reading.
export function awards(game, history) {
  const { players, mode } = game.state;
  const r = game.results();
  const conmen = r.winners.map((name) => players.find((p) => p.name === name).index);
  const share = r.payout ? r.payout.share : 0;
  const potWon = mode === 'party' ? share * conmen.length : 0;

  let lieDetectors = [];
  if (mode === 'pvp') {
    const correct = new Map(players.map((p) => [p.index, 0]));
    for (const h of history) {
      for (const c of h.calls) {
        if (!c.right) continue;
        const who = players.find((p) => p.name === c.caller).index;
        correct.set(who, correct.get(who) + 1);
      }
    }
    const best = Math.max(0, ...correct.values());
    if (best > 0) lieDetectors = [...correct].filter(([, n]) => n === best).map(([i]) => i);
  }

  const rows = scoreboard(game, history).filter((row) => row.avgStress !== null);
  let coldest = null;
  if (rows.length) {
    coldest = rows.reduce((a, b) => (b.avgStress < a.avgStress ? b : a)).index;
  }
  return { conmen, tie: conmen.length > 1, share, potWon, lieDetectors, coldest };
}

// Live leaderboard rows, sorted by standing (party: CON then chips; pvp: chips). Pure.
export function standingsRows(game) {
  return game.results().standings.map((row) => ({
    ...row,
    index: game.state.players.find((p) => p.name === row.name).index,
  }));
}

// Resolves a turn for the reveal and returns the standings and pot as they were just before the resolve.
// The reveal strip shows this snapshot until the drumroll is opened, so the new scores do not spoil it.
export function resolveForReveal(game) {
  const snapshot = { rows: standingsRows(game), pot: game.state.pot };
  const res = resolveRound(game);
  return { res, snapshot };
}

// The big banner on the shared screen, shown before the answer starts. null until the order is set.
// Set-Up: "ANN ORDERS BEN TO BLUFF!" (the setter orders the hot seat). Party: "BEN CHOOSES TO TRUTH!".
export function orderBanner(game) {
  const t = game.state.turn;
  if (!t || !t.secret) return null;
  const hot = game.state.players[t.hot].name.toUpperCase();
  if (game.state.mode === 'pvp') {
    const setter = game.state.players[t.setter].name.toUpperCase();
    return `${setter} ORDERS ${hot} TO ${t.secret}!`;
  }
  return `${hot} CHOOSES TO ${t.secret}!`;
}

// Round 5: the optional drinking rule (naughty pack only, toggle default OFF). Shown on the reveal when enabled.
// Caught -> the hot seat takes a sip; fooled -> the hot seat hands one out. No counting, no escalation.
export const DRINK_CAUGHT = 'Caught? Take a sip \u{1F37A}';
export const DRINK_FOOLED = 'Fooled it? Hand out a sip';
export function drinkingCue(outcome, enabled) {
  if (enabled !== true) return null;
  if (outcome === 'caught') return DRINK_CAUGHT;
  if (outcome === 'fooled') return DRINK_FOOLED;
  return null;
}

// Round 5: Chicken out on a forfeit. Points, floor 0: party CON, set-up points. With the drinking rule on, the
// penalty is a sip instead of a point. Returns the new score and what the caller should show.
export const CHICKEN_JEERS = ['Chicken! Bawk bawk!', 'Cluck off, then!', 'Feathers all over you!', 'The elves are ashamed of you'];
export function chickenOut(score, { drinking = false } = {}) {
  if (drinking === true) return { score, sip: true, lost: 0 };
  const next = Math.max(0, score - 1);
  return { score: next, sip: false, lost: score - next };
}

// Applies chickenOut to one player in the engine state (party: con, set-up: points). Returns the chickenOut result.
export function chickenOutFor(game, playerIdx, { drinking = false } = {}) {
  const p = game.state.players[playerIdx];
  const key = game.state.mode === 'party' ? 'con' : 'points';
  const r = chickenOut(p[key], { drinking });
  p[key] = r.score;
  return r;
}

