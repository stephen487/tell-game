// src/forfeits.js — Round 5: Truth or Dare forfeits for the caught player (party and set-up only).
// Original short forfeits from the owner's list. Pure data and pure picks; no DOM, no node-only API.
// Rules: nothing dangerous, nothing that needs anyone else to be touched, no forced drinking, always a Chicken out option.
// The naughty sections are used only when the Naughty List (18+) pack is active and confirmed (see questions.js canStart).

export const FORFEITS = {
  'family-truth': [
    "What's the worst present you've ever given someone?",
    "Who in this room would you least like to be stuck in a lift with?",
    "What's the most embarrassing thing on your phone right now?",
    "What's a Christmas tradition you secretly hate?",
    "What's the most childish thing you still do?",
    "Who here do you think is the worst liar?",
    "What's the silliest thing you've ever cried at?",
    "What's the last lie you told?",
    "What's your most embarrassing nickname?",
    "What's the worst haircut you've ever had?",
  ],
  'family-dare': [
    "Sing the chorus of a Christmas song as dramatically as you can.",
    "Do your best reindeer impression for 15 seconds.",
    "Speak only in rhymes until your next turn.",
    "Let the group pick a new name for you until the next round.",
    "Wear something silly the group chooses until the next round.",
    "Do your best Santa \"Ho ho ho\" in three different accents.",
    "Dance like an elf for 20 seconds, no music.",
    "Tell a terrible Christmas cracker joke and keep a straight face.",
    "Do a 10-second weather forecast for the North Pole.",
    "Talk like a robot until your next turn.",
  ],
  'naughty-truth': [
    "Who in this room would you most like to kiss under the mistletoe?",
    "What's the most embarrassing thing you've done on a night out?",
    "What's the cheekiest message you've ever sent?",
    "Who was your worst kiss ever, no names, just details?",
    "What's the naughtiest thing you've done at a Christmas party?",
    "Who in this room would you swipe right on?",
    "What's your guiltiest pleasure that nobody knows about?",
    "What's the most awkward place you've been caught kissing?",
    "What's the worst chat-up line you've ever used, and did it work?",
    "What's something you've done that you hope your parents never find out?",
  ],
  'naughty-dare': [
    "Describe your perfect date using only Christmas song titles.",
    "Give the room your best cheesy chat-up line, Christmas themed.",
    "Do your sexiest walk across the room.",
    "Narrate the next 20 seconds of the party like a nature documentary.",
    "Serenade the person opposite with a Christmas song.",
    "Do your best seductive Mrs Claus or Mr Claus impression.",
    "Let the group go through your Spotify history for 30 seconds.",
    "Give a dramatic 20-second speech on why you're on the Naughty List.",
    "Do your best impression of someone in this room until they guess who it is.",
    "Answer to a cheeky Christmas pet name the group chooses for the rest of the game.",
  ],
};

// Which section a forfeit comes from. adults must be true ONLY when the naughty pack is active and confirmed.
export function forfeitSection(kind, { adults = false } = {}) {
  const k = kind === 'dare' ? 'dare' : 'truth';
  return `${adults ? 'naughty' : 'family'}-${k}`;
}

// A random forfeit of one kind with no repeats until its section is used up. used is a Set owned by the game.
// Pure given rng. Returns { section, text }.
export function pickForfeit(kind, { adults = false, used = new Set(), rng = Math.random } = {}) {
  const section = forfeitSection(kind, { adults });
  const all = FORFEITS[section];
  let pool = all.filter((t) => !used.has(section + '|' + t));
  if (pool.length === 0) {
    for (const t of all) used.delete(section + '|' + t);
    pool = all.slice();
  }
  const text = pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
  used.add(section + '|' + text);
  return { section, text };
}

