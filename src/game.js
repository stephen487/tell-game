// TELL game state machine. Pure logic: no DOM, no network, no camera.
// See SPEC.md "Modes", "Wild cards" and "The Machine".
//
// Phases:  setup -> (startRound) dealing -> (dealSecret) answering -> (resolveTurn) resolved -> (nextTurn) between -> ... -> over
// Cards are played only in the setup or between window, so they apply to the next turn.

import { CARD_DEFS, makeCard, mulberry32, cardTargets, isHeld } from './cards.js';
import { adaptiveVerdict, adaptiveCut, quantile, MIN_HISTORY } from './adaptive.js';

export const SIGNALS = ['blink', 'head', 'latency', 'pulse'];
export const WEIGHTS = { blink: 1, head: 1, latency: 1, pulse: 1 };
export const BASE_THRESHOLD = 1.0;
export const PULSE_MIN_QUALITY = 0.5;
export const ANTE = 1;              // party: paid once per lap, by everyone
export const STARTING_CARDS = 2;
export const DEFAULT_LAPS = 3;
export const PARTY_RANGE = [3, 10];
export const PVP_RANGE = [2, 6];
// Party scoring (SPEC "Party", round 3): a BLUFF that fools pays best; a caught BLUFF costs CON and chips.
export const TRUTH_CON = 1;     // TRUTH read as truth
export const FRAMED_CON = 2;    // TRUTH framed as a BLUFF
export const FOOLED_CON = 3;    // BLUFF fools the Machine
export const CAUGHT_CON = -1;   // BLUFF caught: lose 1 CON, never below 0
export const CAUGHT_CHIPS = 2;  // BLUFF caught: pay 2 chips into the POT
// Set-Up mode (engine key 'pvp', Round 4): points, one winner. The Machine fooled: the hot seat +3. The Machine right:
// the setter +2. STEAL on a caught bluff takes 2 points from the hot seat.
export const SETUP_FOOLED = 3;
export const SETUP_SETTER = 2;
export const SETUP_STEAL = 2;

// Start chips scale with the game length: 2 x laps + 6 (judge: 10 chips ran out by round 10).
export function startChipsFor(laps) {
  return 2 * laps + 6;
}

// Stress from z-scores: mean of the usable signals (pulse dropped when its quality is low). Pure.
// Returns the raw stress (before CHEAT) and the evidence bars the reveal shows.
export function readStress(zScores = {}, pulseQuality) {
  const evidence = {};
  let weighted = 0;
  let weightSum = 0;
  for (const key of SIGNALS) {
    const raw = (zScores || {})[key];
    const weight = WEIGHTS[key];
    let used = typeof raw === 'number' && Number.isFinite(raw);
    let reason = used ? 'ok' : 'missing';
    if (used && key === 'pulse' && !(typeof pulseQuality === 'number' && pulseQuality >= PULSE_MIN_QUALITY)) {
      used = false;
      reason = 'quality below ' + PULSE_MIN_QUALITY;
    }
    evidence[key] = { z: used ? raw : null, weight: used ? weight : 0, used, reason };
    if (used) {
      weighted += weight * raw;
      weightSum += weight;
    }
  }
  return { stress: weightSum > 0 ? weighted / weightSum : 0, evidence };
}

// Machine verdict from z-scores. Pure.
// zScores: { blink, head, latency, pulse } (missing or non-finite = unavailable).
// opts: { pulseQuality, jinx, cheat, threshold, history, heat, rng }.
//   history: the player's earlier stress readings (warm-up plus answers). With at least MIN_HISTORY of them the
//   adaptive rule (adaptive.js) decides; with fewer, the fixed threshold (BASE_THRESHOLD, or opts.threshold) decides.
//   cheat: a flat, calm reading, so the verdict is TRUTH.
export function machineVerdict(zScores = {}, opts = {}) {
  const { pulseQuality, jinx = false, cheat = false } = opts;
  const base = typeof opts.threshold === 'number' ? opts.threshold : BASE_THRESHOLD;
  const { stress: stressRaw, evidence } = readStress(zScores, pulseQuality);
  const adaptive = Array.isArray(opts.history) && opts.history.length >= MIN_HISTORY;
  if (cheat) {
    const shown = adaptive ? quantile(opts.history, adaptiveCut({ heat: opts.heat || 0, jinx })) : (jinx ? base / 2 : base);
    return {
      verdict: 'TRUTH', stress: 0, stressRaw, threshold: shown, jinx, cheat,
      pulseQuality: pulseQuality ?? null, evidence, adaptive: null,
    };
  }
  if (adaptive) {
    const a = adaptiveVerdict(stressRaw, opts.history, { heat: opts.heat || 0, jinx, rng: opts.rng });
    return {
      verdict: a.verdict, stress: stressRaw, stressRaw, threshold: a.threshold, jinx, cheat,
      pulseQuality: pulseQuality ?? null, evidence, adaptive: a,
    };
  }
  const threshold = jinx ? base / 2 : base;
  const verdict = stressRaw > threshold ? 'BLUFF' : 'TRUTH';
  return { verdict, stress: stressRaw, stressRaw, threshold, jinx, cheat, pulseQuality: pulseQuality ?? null, evidence, adaptive: null };
}

export function createGame(options = {}) {
  const {
    mode,
    players: names,
    laps = DEFAULT_LAPS,
    startChips = startChipsFor(laps),
    seed = Math.floor(Math.random() * 2 ** 32),
  } = options;

  if (mode !== 'party' && mode !== 'pvp') throw new Error("mode must be 'party' or 'pvp'");
  if (!Array.isArray(names)) throw new Error('players must be an array of names');
  const [min, max] = mode === 'party' ? PARTY_RANGE : PVP_RANGE;
  if (names.length < min || names.length > max) {
    throw new Error(`${mode} needs ${min}-${max} players, got ${names.length}`);
  }
  if (new Set(names).size !== names.length) throw new Error('player names must be unique');
  if (!Number.isInteger(laps) || laps < 1) throw new Error('laps must be an integer >= 1');
  if (!Number.isInteger(startChips) || startChips < 0) throw new Error('startChips must be an integer >= 0');

  const rng = mulberry32(seed);
  const judgeRng = mulberry32((seed + 1013904223) >>> 0);  // seeded coin for exact ties (adaptive.js)
  const N = names.length;

  const state = {
    mode,
    seed,
    laps,
    startChips,
    totalRounds: laps * N,
    round: 0,
    phase: 'setup',
    pot: 0,
    players: names.map((name, index) => ({
      name, index, chips: startChips, con: 0, points: 0, fools: 0, hand: [], stressSum: 0, stressN: 0, stressHistory: [], answerHistory: [],
    })),
    cardSeq: 0,
    pending: [],      // cards waiting for their target's next turn
    cancelled: [],    // cards ALIBI cancelled, shown on the holder's next turn record
    turn: null,
    rounds: [],
    payout: null,
    publicLog: [],
    fullLog: [],
  };

  function log(text, data = {}) {
    state.fullLog.push({ round: state.round, text, ...data });
  }

  function draw(player) {
    state.cardSeq += 1;
    const card = makeCard(rng, state.cardSeq);
    player.hand.push(card);
    return card;
  }

  for (let i = 0; i < STARTING_CARDS; i++) {
    for (const p of state.players) draw(p);
  }

  function resolvePlayer(ref) {
    if (typeof ref === 'number') {
      const p = state.players[ref];
      if (!p) throw new Error(`no player at index ${ref}`);
      return p;
    }
    const p = state.players.find((x) => x.name === ref);
    if (!p) throw new Error(`no player named ${ref}`);
    return p;
  }

  // Transfer chips, limited to what the payer has. Returns the amount actually moved.
  function transfer(from, to, amount) {
    const moved = Math.max(0, Math.min(amount, from.chips));
    from.chips -= moved;
    to.chips += moved;
    return moved;
  }

  function payToPot(from, amount) {
    const moved = Math.max(0, Math.min(amount, from.chips));
    from.chips -= moved;
    state.pot += moved;
    return moved;
  }

  // Lowest standing on the mode's real score: party = fewest CON then fewest chips; pvp (Set-Up) = fewest points.
  // Ties go to the lowest index. (Round 6: pvp used chips, which never move in Set-Up, so the leader got the card.)
  function lastPlace() {
    const key = (p) => (state.mode === 'party' ? [p.con, p.chips, p.index] : [p.points, p.index]);
    let worst = state.players[0];
    for (const p of state.players) {
      const a = key(p);
      const b = key(worst);
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
          if (a[i] < b[i]) worst = p;
          break;
        }
      }
    }
    return worst;
  }

  function lapOf(round) {
    return Math.floor(round / N);
  }

  function startRound() {
    if (state.phase !== 'setup' && state.phase !== 'between') {
      throw new Error(`startRound not allowed in phase ${state.phase}`);
    }
    // Party ante: once per lap, at the lap's first turn.
    if (state.mode === 'party' && state.round % N === 0) {
      for (const p of state.players) payToPot(p, ANTE);
      log(`Lap ${lapOf(state.round) + 1} ante: each player pays ${ANTE} chip into the pot`, { pot: state.pot });
    }
    // Comeback: the last-placed player gets one extra card at the start of each lap after the first.
    if (state.round > 0 && state.round % N === 0) {
      const last = lastPlace();
      draw(last);
      log(`${last.name} is last place and gets a comeback card`, { comeback: last.name, got: true });
    }
    // Party STEAL only lasts for the lap it was played in.
    state.pending = state.pending.filter((e) => e.expiresRound === undefined || state.round <= e.expiresRound);

    const hot = state.players[state.round % N];
    const turn = {
      round: state.round,
      hot: hot.index,
      secret: null,
      choice: null,
      pack: 'normal',
      jinx: false,
      cheat: false,
      stealers: [],
      cards: [],        // every card affecting this turn, played by anyone (the reveal reads this)
      verdict: null,
      setter: state.mode === 'pvp' ? (state.round + 1) % N : null,
      result: null,
    };

    // Apply pending cards aimed at the hot seat (CHEAT targets its holder).
    const remaining = [];
    for (const entry of state.pending) {
      if (entry.target !== hot.index) {
        remaining.push(entry);
        continue;
      }
      if (entry.type === 'SPICE') turn.pack = 'hard';
      else if (entry.type === 'JINX') turn.jinx = true;
      else if (entry.type === 'CHEAT') turn.cheat = true;
      else if (entry.type === 'STEAL') turn.stealers.push(entry.by);
      turn.cards.push({ type: entry.type, by: state.players[entry.by].name, target: hot.name, cancelled: false });
    }
    state.pending = remaining;

    // Cards ALIBI cancelled against the hot seat are shown on this turn's record too.
    const cancelledNow = state.cancelled.filter((c) => c.target === hot.index);
    state.cancelled = state.cancelled.filter((c) => c.target !== hot.index);
    for (const c of cancelledNow) {
      turn.cards.push({ type: c.type, by: state.players[c.by].name, target: hot.name, cancelled: true });
    }

    state.turn = turn;
    state.phase = 'dealing';
    log(`Round ${state.round + 1} of ${state.totalRounds}: ${hot.name} is in the hot seat`, {
      hot: hot.name,
      pack: turn.pack,
    });
    return {
      round: state.round,
      hot: hot.name,
      pack: turn.pack,
      jinx: turn.jinx,
      cheat: turn.cheat,
      stealers: turn.stealers.map((i) => state.players[i].name),
      cards: turn.cards,
    };
  }

  // Party: the hot seat CHOOSES 'TRUTH' or 'BLUFF' privately. PvP: the secret is dealt (50/50).
  function dealSecret(choice) {
    if (state.phase !== 'dealing') throw new Error(`dealSecret not allowed in phase ${state.phase}`);
    const turn = state.turn;
    // Party: the hot seat chooses. Set-Up: the setter chooses. Both openly, on the shared screen.
    if (choice !== 'TRUTH' && choice !== 'BLUFF') {
      throw new Error(state.mode === 'party' ? "party: the hot seat must choose 'TRUTH' or 'BLUFF'" : "set-up: the setter must choose 'TRUTH' or 'BLUFF'");
    }
    const secret = choice;
    turn.choice = choice;
    turn.secret = secret;
    state.phase = 'answering';
    return { secret };
  }

  // Warm-up readings for one player (Round 4): [{ z, pulseQuality }, ...] from the calm warm-up questions.
  // They seed that player's running distribution before the first real answer. Setup phase only.
  function seedWarmup(player, readings) {
    if (state.phase !== 'setup') throw new Error(`seedWarmup not allowed in phase ${state.phase}`);
    const p = resolvePlayer(player);
    for (const r of readings) p.stressHistory.push(readStress(r.z, r.pulseQuality).stress);
    return p.stressHistory.length;
  }

  function submitReading(zScores, pulseQuality) {
    if (state.phase !== 'answering') throw new Error(`submitReading not allowed in phase ${state.phase}`);
    if (state.turn.verdict) throw new Error('reading already submitted for this turn');
    const hot = state.players[state.turn.hot];
    // Party (Round 5): the rank pool is every player's non-CHEAT answers, so one player's warm-up offset cannot
    // make them one-sided. Until the table has MIN_HISTORY answers, the hot seat's own history (warm-up) is used.
    // Set-Up keeps its own history.
    let pool = hot.stressHistory;
    if (state.mode === 'party') {
      const pooled = state.players.flatMap((p) => p.answerHistory);
      if (pooled.length >= MIN_HISTORY) pool = pooled;
    }
    const verdict = machineVerdict(zScores, {
      pulseQuality, jinx: state.turn.jinx, cheat: state.turn.cheat,
      history: pool, rng: judgeRng,
    });
    state.turn.verdict = verdict;
    // Real stress only: CHEAT readings are not counted (no gaming the tie-break). The running distribution
    // takes the same rule: a CHEAT answer is not added to it.
    if (!state.turn.cheat) {
      hot.stressSum += verdict.stress;
      hot.stressN += 1;
      hot.stressHistory.push(verdict.stressRaw);
      hot.answerHistory.push(verdict.stressRaw);
    }
    return verdict;
  }


  function playCard(player, card, target) {
    if (state.phase !== 'setup' && state.phase !== 'between') {
      throw new Error(`cards are played before a turn starts, not in phase ${state.phase}`);
    }
    const by = resolvePlayer(player);
    const cardId = typeof card === 'string' ? card : card && card.id;
    const owned = by.hand.find((c) => c.id === cardId || (typeof card === 'string' && c.type === card));
    if (!owned) throw new Error(`${by.name} does not hold that card`);
    const type = owned.type;
    if (isHeld(type)) {
      throw new Error(`${type} is held: it triggers automatically when a card is played against you`);
    }

    let targetPlayer = null;
    if (cardTargets(type)) {
      if (target === undefined || target === null) throw new Error(`${type} needs a target`);
      targetPlayer = resolvePlayer(target);
      if (targetPlayer.index === by.index) throw new Error(`${type} cannot target yourself`);
    }

    by.hand.splice(by.hand.indexOf(owned), 1);
    state.publicLog.push({ round: state.round, text: 'A card was played' });

    // CHEAT is about the player's own next answer: target is the holder.
    if (!cardTargets(type)) {
      state.pending.push({ type, by: by.index, target: by.index, id: owned.id });
      log(`${by.name} played ${type}`, { by: by.name, card: type, target: null, text: CARD_DEFS[type].text });
      return { ok: true, cancelled: false, confirm: false };
    }

    // ALIBI auto-triggers when a targeting card is played against its holder.
    const alibi = targetPlayer.hand.find((c) => c.type === 'ALIBI');
    if (alibi) {
      targetPlayer.hand.splice(targetPlayer.hand.indexOf(alibi), 1);
      state.cancelled.push({ type, by: by.index, target: targetPlayer.index });
      log(`${by.name}'s ${type} on ${targetPlayer.name} was cancelled by ALIBI`, {
        by: by.name,
        card: type,
        target: targetPlayer.name,
        cancelledBy: 'ALIBI',
        confirm: true,
      });
      return { ok: true, cancelled: true, confirm: true, holder: targetPlayer.name };
    }

    const entry = { type, by: by.index, target: targetPlayer.index, id: owned.id };
    // Party STEAL must land on the target's answer within the lap it was played in.
    if (type === 'STEAL') entry.expiresRound = (lapOf(state.round) + 1) * N - 1;
    state.pending.push(entry);
    log(`${by.name} played ${type} on ${targetPlayer.name}`, {
      by: by.name,
      card: type,
      target: targetPlayer.name,
      text: CARD_DEFS[type].text,
    });
    return { ok: true, cancelled: false, confirm: false };
  }

  function resolveTurn() {
    if (state.phase !== 'answering') throw new Error(`resolveTurn not allowed in phase ${state.phase}`);
    const turn = state.turn;
    const hot = state.players[turn.hot];
    const secret = turn.secret;
    const res = {
      round: turn.round, hot: hot.name, secret, verdict: null, machineRight: null,
      outcome: null, conChange: 0, transfers: [], steals: [],
    };

    if (state.mode === 'party') {
      if (!turn.verdict) throw new Error('party needs submitReading before resolveTurn');
      const verdict = turn.verdict.verdict;
      res.verdict = verdict;
      res.machineRight = verdict === secret;
      if (secret === 'BLUFF' && verdict === 'TRUTH') {
        hot.con += FOOLED_CON;
        res.conChange = FOOLED_CON;
        res.outcome = 'fooled';
      } else if (secret === 'TRUTH' && verdict === 'BLUFF') {
        hot.con += FRAMED_CON;
        res.conChange = FRAMED_CON;
        res.outcome = 'framed';
      } else if (secret === 'BLUFF') {
        const lost = Math.min(-CAUGHT_CON, hot.con);
        hot.con -= lost;
        res.conChange = -lost;
        const paid = payToPot(hot, CAUGHT_CHIPS);
        res.transfers.push({ from: hot.name, to: 'pot', amount: paid });
        res.outcome = 'caught';
      } else {
        hot.con += TRUTH_CON;
        res.conChange = TRUTH_CON;
        res.outcome = 'truth';
      }
      // STEAL (party): caught means the Machine said BLUFF on a real bluff; the stealer takes 1 CON.
      for (const s of turn.stealers) {
        if (res.outcome !== 'caught') break;
        const stealer = state.players[s];
        const moved = Math.max(0, Math.min(1, hot.con));
        hot.con -= moved;
        stealer.con += moved;
        res.steals.push({ by: stealer.name, from: hot.name, amount: moved, kind: 'CON' });
      }
    } else {
      // Set-Up: the Machine fooled, the hot seat +3; the Machine right, the setter +2. One winner at the end.
      if (!turn.verdict) throw new Error('set-up needs submitReading before resolveTurn');
      const verdict = turn.verdict.verdict;
      const setter = state.players[turn.setter];
      res.verdict = verdict;
      res.setter = setter.name;
      res.machineRight = verdict === secret;
      if (res.machineRight) {
        setter.points += SETUP_SETTER;
        res.pointsChange = { player: setter.name, amount: SETUP_SETTER, why: 'setter' };
        res.outcome = secret === 'BLUFF' ? 'caught' : 'truth';
      } else {
        hot.points += SETUP_FOOLED;
        hot.fools += 1;
        res.pointsChange = { player: hot.name, amount: SETUP_FOOLED, why: 'fooled' };
        res.outcome = secret === 'BLUFF' ? 'fooled' : 'framed';
      }
      // STEAL (Set-Up): a caught bluff lets the stealer take 2 points from the hot seat (never below 0).
      for (const s2 of turn.stealers) {
        if (res.outcome !== 'caught') break;
        const stealer = state.players[s2];
        const moved = Math.max(0, Math.min(SETUP_STEAL, hot.points));
        hot.points -= moved;
        stealer.points += moved;
        res.steals.push({ by: stealer.name, from: hot.name, amount: moved, kind: 'points' });
      }
    }

    turn.result = res;
    state.rounds.push(res);
    log(`Round ${turn.round + 1} resolved: secret was ${secret}`, { result: res });
    state.phase = 'resolved';
    return res;
  }

  // Party end: top CON wins. Still tied: lower average stress wins (players with no reading lose ties).
  // Still tied after that: the pot is split.
  // Set-Up end: most points wins, ONE winner. Ties: lower average stress (no reading loses), then most fools,
  // then a seeded coin (judgeRng), so the winner is always one player.
  function finalizeSetup() {
    const top = Math.max(...state.players.map((p) => p.points));
    let winners = state.players.filter((p) => p.points === top);
    const avg = (p) => (p.stressN ? p.stressSum / p.stressN : Infinity);
    const stressBest = Math.min(...winners.map(avg));
    let byStress = false;
    if (winners.length > 1) {
      const calmest = winners.filter((p) => avg(p) === stressBest);
      if (calmest.length < winners.length) byStress = true;
      winners = calmest;
    }
    let byFools = false;
    if (winners.length > 1) {
      const most = Math.max(...winners.map((p) => p.fools));
      const more = winners.filter((p) => p.fools === most);
      if (more.length < winners.length) byFools = true;
      winners = more;
    }
    let byCoin = false;
    if (winners.length > 1) {
      byCoin = true;
      winners = [winners[Math.floor(judgeRng() * winners.length)]];
    }
    state.payout = {
      winners: winners.map((w) => w.name), share: 0, remainder: 0, tie: false, byStress, byFools, byCoin, con: top,
    };
    log(`${winners[0].name} wins with ${top} points`, { payout: state.payout });
  }

  function finalize() {
    if (state.mode === 'pvp') return finalizeSetup();
    if (state.mode !== 'party') return;
    const top = Math.max(...state.players.map((p) => p.con));
    let winners = state.players.filter((p) => p.con === top);
    let byStress = false;
    if (winners.length > 1) {
      const avg = (p) => (p.stressN ? p.stressSum / p.stressN : Infinity);
      const best = Math.min(...winners.map(avg));
      const calmest = winners.filter((p) => avg(p) === best);
      if (calmest.length < winners.length) byStress = true;
      winners = calmest;
    }
    const k = winners.length;
    const share = Math.floor(state.pot / k);
    for (const w of winners) {
      w.chips += share;
      state.pot -= share;
    }
    state.payout = {
      winners: winners.map((w) => w.name), share, remainder: state.pot, tie: k > 1, byStress, con: top,
    };
    log(`Pot split: ${winners.map((w) => w.name).join(' and ')} get ${share} each, remainder ${state.pot}`, {
      payout: state.payout,
    });
  }

  function nextTurn() {
    if (state.phase !== 'resolved') throw new Error(`nextTurn not allowed in phase ${state.phase}`);
    state.round += 1;
    if (state.round >= state.totalRounds) {
      finalize();
      state.phase = 'over';
    } else {
      state.phase = 'between';
    }
    return { over: state.phase === 'over' };
  }

  function isOver() {
    return state.phase === 'over';
  }

  function results() {
    const ordered = state.players.slice().sort((a, b) => {
      if (state.mode === 'party') return b.con - a.con || b.chips - a.chips || a.index - b.index;
      return b.points - a.points || a.index - b.index;
    });
    const standings = ordered.map((p) => ({ name: p.name, con: p.con, chips: p.chips, points: p.points, fools: p.fools }));
    let winners;
    if (state.mode === 'party') {
      winners = state.payout ? state.payout.winners : standings.filter((s) => s.con === standings[0].con).map((s) => s.name);
    } else {
      winners = state.payout ? state.payout.winners : standings.filter((s) => s.points === standings[0].points).map((s) => s.name);
    }
    return {
      mode: state.mode,
      over: isOver(),
      standings,
      winners,
      tie: winners.length > 1,
      pot: state.pot,
      payout: state.payout,
    };
  }

  return {
    state,
    startRound,
    dealSecret,
    playCard,
    seedWarmup,
    submitReading,
    resolveTurn,
    nextTurn,
    isOver,
    results,
    get publicLog() {
      return state.publicLog.slice();
    },
    get fullLog() {
      return state.fullLog.slice();
    },
    // Total chips in play plus the pot. Constant for the whole game.
    totalValue() {
      return state.players.reduce((sum, p) => sum + p.chips, 0) + state.pot;
    },
    handOf(name) {
      return resolvePlayer(name).hand.slice();
    },
  };
}
