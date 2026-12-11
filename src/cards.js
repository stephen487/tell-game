// Wild cards and the seeded RNG. Pure logic, no DOM, no network.
// SWAP is cut (judge 2026-12-09: it changed no odds). The deck is unbounded: every deal draws a
// card type from CARD_TYPES with the seeded RNG, so the comeback card always delivers.

export const CARD_TYPES = ['CHEAT', 'STEAL', 'SPICE', 'ALIBI', 'JINX'];

// targets: card is aimed at a named player.
// held: card is never played by hand; ALIBI auto-triggers when a targeting card hits its holder.
export const CARD_DEFS = {
  CHEAT: { targets: false, held: false, text: 'The Machine ignores your signals for your next answer and reads it as calm.' },
  STEAL: { targets: true, held: false, text: 'Party: if the Machine catches their next answer this lap, take 1 CON from them. Set-Up: if the Machine catches their next bluff, take 2 points from them.' },
  SPICE: { targets: true, held: false, text: 'Their next question comes from the HARD pack.' },
  ALIBI: { targets: false, held: true, text: 'Held. Cancels one card played against you, automatically.' },
  JINX: { targets: true, held: false, text: "The Machine's sensitivity is doubled for their next answer." },
};

// Mode-aware hand text (STEAL means different things in the two modes).
export function cardText(type, mode) {
  if (type === 'STEAL' && mode === 'party') {
    return 'If the Machine catches their next answer this lap, take 1 CON from them.';
  }
  if (type === 'STEAL') return 'If the Machine catches their next bluff, take 2 points from them (never below 0).';
  return CARD_DEFS[type].text;
}

// Mulberry32: small deterministic PRNG. Returns a function giving floats in [0, 1).
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// One card, drawn uniformly from CARD_TYPES with the seeded RNG. seq makes ids unique.
export function makeCard(rng, seq) {
  const type = CARD_TYPES[Math.min(CARD_TYPES.length - 1, Math.floor(rng() * CARD_TYPES.length))];
  return { id: `c${seq}-${type}`, type };
}

export function cardTargets(type) {
  return CARD_DEFS[type].targets;
}

export function isHeld(type) {
  return CARD_DEFS[type].held;
}
