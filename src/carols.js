// src/carols.js — Round 5: music data and a tiny sequencer. Pure: no Web Audio here, so it loads under node.
// Public-domain carols only, transcribed as short original phrases. Each entry names its source year or "traditional".
// Notes are [name, beats]; names use scientific pitch (E4 = middle E). sfx.js plays the events.

export const CAROLS = {
  // Jingle Bells: words and music by James Lord Pierpont, 1857 (public domain). Chorus phrase.
  jingle_bells: {
    tempo: 150,
    notes: [
      ['E4', 1], ['E4', 1], ['E4', 2], ['E4', 1], ['E4', 1], ['E4', 2],
      ['E4', 1], ['G4', 1], ['C5', 1.5], ['D5', 0.5], ['E5', 4],
      ['F5', 1], ['F5', 1], ['F5', 1], ['F5', 1], ['F5', 1], ['E5', 1], ['E5', 1], ['E5', 1],
      ['E5', 1], ['D5', 1], ['D5', 1], ['E5', 1], ['D5', 2], ['G5', 2],
    ],
  },
  // We Wish You a Merry Christmas: traditional English carol (public domain). Bright, fast phrase.
  merry_christmas: {
    tempo: 176,
    notes: [
      ['D4', 1], ['G4', 1], ['G4', 1], ['A4', 1], ['G4', 1], ['F#4', 1], ['E4', 2],
      ['E4', 1], ['A4', 1], ['A4', 1], ['B4', 1], ['A4', 1], ['G4', 1], ['F#4', 2],
      ['D4', 1], ['B4', 1], ['B4', 1], ['C5', 1], ['B4', 1], ['A4', 1], ['G4', 2],
    ],
  },
  // Deck the Halls: traditional Welsh tune, words traditional (public domain). A short fa-la-la phrase.
  deck_the_halls: {
    tempo: 120,
    notes: [
      ['G4', 1], ['A4', 1], ['B4', 1], ['G4', 1], ['G4', 1], ['A4', 1], ['B4', 1], ['G4', 1],
      ['B4', 1], ['C5', 1], ['D5', 1], ['E5', 1], ['D5', 1], ['C5', 1], ['B4', 1], ['A4', 1], ['G4', 2],
    ],
  },
  // God Rest Ye Merry, Gentlemen: traditional English carol, minor (public domain). Tense phrase, optional under the drumroll.
  god_rest_ye: {
    tempo: 92,
    notes: [
      ['D4', 2], ['A3', 1], ['B3', 1], ['C4', 1], ['D4', 1], ['E4', 1], ['F4', 1], ['E4', 1], ['D4', 2],
    ],
  },
};

// Pitch name to MIDI number (C4 = 60). Accepts sharps and flats: F#4, Bb3.
export function midiOf(name) {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  if (!m) throw new Error(`bad note name: ${name}`);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]];
  const acc = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  return (Number(m[3]) + 1) * 12 + base + acc;
}

export function freqOf(name) {
  return 440 * Math.pow(2, (midiOf(name) - 69) / 12);
}

// Events for one pass of a carol. id may end with "_sour": the sour version is detuned, slows as it goes, and the
// last note droops a tone. Returns { events: [{ t, dur, freq, detune, glideTo }], length } in seconds.
export function carolEvents(id, { sour = false } = {}) {
  const sourMode = sour || /_sour$/.test(id);
  const base = id.replace(/_sour$/, '');
  const carol = CAROLS[base];
  if (!carol) throw new Error(`unknown carol: ${id}`);
  const beat = 60 / carol.tempo;
  const events = [];
  let t = 0;
  carol.notes.forEach(([name, beats], i, arr) => {
    const slow = sourMode ? 1 + 0.12 * (i / arr.length) : 1;
    const dur = beats * beat * slow;
    const f = freqOf(name);
    const last = i === arr.length - 1;
    events.push({
      t,
      dur,
      freq: f,
      detune: sourMode ? -45 : 0,
      glideTo: sourMode && last ? f * Math.pow(2, -2 / 12) : null,
    });
    t += dur;
  });
  return { events, length: t };
}
