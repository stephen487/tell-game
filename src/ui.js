// TELL UI: every screen, pass-and-play on one laptop or a TV. No network calls of its own.
// Party and PvP run through game.js (via flow.js); solo runs through solo.js. Camera and calibration live in signals.js.
import { createSignals } from './signals.js';
import { PARTY_RANGE, PVP_RANGE, DEFAULT_LAPS } from './game.js';
import { createSolo, SOLO_QUESTIONS, SOLO_PACKS, rankFor } from './solo.js';
import { pickQuestion } from './questions.js';
import * as F from './flow.js';

const PARTY = 'party';
const PVP = 'pvp';
const SOLO = 'solo';

const TURN_SECONDS = 15;
const CALIB_SECONDS = 25;                 // ~25 one-second chunks per player (judge: 10 s gave a 2-sample baseline)
const CALIB_SENTENCE = 'The quarterly spreadsheet lives in the blue folder, next to the printer that never works.';
const PACK_LABELS = { family: 'Family', office: 'Office', sherry: 'After the sherry (clean and cheeky)' };
const SIGNAL_LABELS = [['blink', 'Blink rate'], ['head', 'Head movement'], ['latency', 'Response time'], ['pulse', 'Pulse']];
const KEY_BEST = 'tell.solo.best';
const KEY_FIRST = 'tell.solo.firstStress';

const app = document.getElementById('app');

const S = {
  screen: 'title',
  names: ['Ada', 'Ben', 'Cy'],
  mode: PARTY,
  laps: DEFAULT_LAPS,
  pack: 'family',
  useCamera: false,
  sig: null,
  sigFake: true,
  game: null,
  solo: null,
  history: [],          // one row per resolved turn (flow.recordTurn)
  used: new Set(),
  baselines: [],
  calibIdx: 0,
  turn: null,           // flow.beginTurn result for the current turn
  question: '',
  judged: null,         // machine verdict for the current answer
  res: null,            // engine result for the current turn (resolveTurn)
  callQueue: [],
  calls: [],
  alibiPrompts: [],     // holder indexes who must confirm an ALIBI on their own hand screen
  notice: '',
  liveUnsub: null,
  timers: [],
  audio: null,
  seed: (Date.now() % 100000) + 1,
  error: '',
};

// ------------------------------------------------------------------ helpers
function h(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function clearTimers() {
  for (const t of S.timers) clearInterval(t);
  S.timers = [];
  if (typeof S.liveUnsub === 'function') S.liveUnsub();
  S.liveUnsub = null;
}

function later(fn, ms) {
  const t = setTimeout(fn, ms);
  S.timers.push(t);
  return t;
}

// Camera lifecycle: one stream at a time. Called on the end screen, Play again, page hide, and before a new camera.
function stopCamera() {
  if (S.sig) {
    try { S.sig.stop(); } catch (_) { /* already stopped */ }
  }
  S.sig = null;
  S.sigFake = true;
}

window.addEventListener('pagehide', stopCamera);

// Shared screens show the live leaderboard. Private screens (pass, hand, secret, choice, solo ask) never do.
const SHARED_SCREENS = new Set(['hot', 'callPass', 'call', 'reveal', 'reveal-open', 'score', 'solo-hot', 'solo-reveal']);

function go(screen) {
  clearTimers();
  S.screen = screen;
  const view = VIEWS[screen]();
  const nodes = [];
  if (SHARED_SCREENS.has(screen)) {
    const strip = leaderboardStrip();
    if (strip) nodes.push(strip);
  }
  nodes.push(view);
  app.replaceChildren(...nodes);
  // Rank changes slide into place: rows were placed at their old offset; let them move to their new slot.
  requestAnimationFrame(() => {
    app.querySelectorAll('[data-flip]').forEach((el) => {
      el.style.transition = 'transform 0.5s ease';
      el.style.transform = '';
      el.removeAttribute('data-flip');
    });
  });
  const focusTarget = app.querySelector('[data-focus]') || app.querySelector('h1, h2');
  if (focusTarget) {
    focusTarget.setAttribute('tabindex', '-1');
    focusTarget.focus({ preventScroll: true });
  }
}

const btn = (text, onclick, extra = {}) =>
  h('button', { class: `btn ${extra.variant || ''} ${extra.big ? 'big' : ''}`.trim(), type: 'button', onclick, ...extra.attrs }, text);

function panel(...kids) {
  return h('section', { class: 'panel' }, ...kids);
}

function playerName(i) {
  return S.game ? F.playerName(S.game, i) : S.names[i];
}

function otherIndexes(hot) {
  return S.names.map((_, i) => i).filter((i) => i !== hot);
}

function readNum(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const v = Number(raw);
    return Number.isFinite(v) ? v : null;
  } catch (_) {
    return null;
  }
}

function writeNum(key, v) {
  try { localStorage.setItem(key, String(v)); } catch (_) { /* storage is optional */ }
}

// Demo mode and camera mode share one Signals interface. Never mix a camera and a demo source.
function ensureSignals() {
  if (S.sig && S.sigFake === !S.useCamera) return;
  stopCamera();
  if (S.useCamera) S.useCamera = false;
  S.sig = createSignals({ fake: true });
  S.sigFake = true;
}

// ------------------------------------------------------------------ drumroll (WebAudio, no files)
function drumroll(ms = 2200) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = S.audio || (S.audio = new Ctx());
    const start = ctx.currentTime + 0.05;
    const end = start + ms / 1000;
    let t = start;
    let gap = 0.12;
    while (t < end) {
      const len = Math.floor(ctx.sampleRate * 0.05);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = 0.2 + 0.4 * ((t - start) / (end - start));
      src.connect(g).connect(ctx.destination);
      src.start(t);
      t += gap;
      gap = Math.max(0.03, gap * 0.92);
    }
    const len = Math.floor(ctx.sampleRate * 0.9);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = 0.6;
    src.connect(g).connect(ctx.destination);
    src.start(end);
  } catch (_) {
    // audio is optional; the reveal still works in silence
  }
}

// ------------------------------------------------------------------ 1. title
function titleView() {
  return panel(
    h('div', { class: 'center' },
      h('p', { class: 'kicker', text: 'A pass-and-play bluffing party' }),
      h('h1', { text: 'TELL — Christmas Chaos' }),
      h('p', { class: 'honesty', text: 'The Machine measures stress, not lies.' }),
      btn('Start the party', () => go('setup'), { big: true, variant: 'gold', attrs: { 'data-focus': '' } }),
    ),
  );
}

// ------------------------------------------------------------------ 2. setup
function setupView() {
  const err = h('p', { class: 'error', role: 'alert', text: S.error });
  S.error = '';
  const [minPlayers, maxPlayers] = S.mode === PARTY ? PARTY_RANGE : S.mode === PVP ? PVP_RANGE : [1, 1];
  const solo = S.mode === SOLO;

  const nameInputs = S.names.map((name, i) =>
    h('label', { class: 'field' },
      h('span', { text: solo ? 'Your name' : `Player ${i + 1}` }),
      h('input', {
        type: 'text', value: name, maxlength: '20', autocomplete: 'off',
        oninput: (e) => { S.names[i] = e.target.value; },
        ...(i === 0 ? { 'data-focus': '' } : {}),
      }),
      !solo && S.names.length > minPlayers
        ? btn(`Remove ${name || 'player ' + (i + 1)}`, () => { S.names.splice(i, 1); go('setup'); }, { variant: 'quiet' })
        : null,
    ));

  const modeButtons = h('div', { class: 'choice-row' },
    h('button', {
      type: 'button', class: `btn big ${S.mode === PARTY ? 'gold' : 'quiet'}`,
      'aria-pressed': S.mode === PARTY,
      onclick: () => { S.mode = PARTY; trimNames(); go('setup'); },
    }, 'Party — Fool the Machine', h('span', { class: 'hint', text: '3 to 10 players. Pot and conmen.' })),
    h('button', {
      type: 'button', class: `btn big ${S.mode === PVP ? 'gold' : 'quiet'}`,
      'aria-pressed': S.mode === PVP,
      onclick: () => { S.mode = PVP; trimNames(); go('setup'); },
    }, 'Player v Player', h('span', { class: 'hint', text: '2 to 6 players. Everyone calls it.' })),
    h('button', {
      type: 'button', class: `btn big ${S.mode === SOLO ? 'gold' : 'quiet'}`,
      'aria-pressed': S.mode === SOLO,
      onclick: () => { S.mode = SOLO; trimNames(); go('setup'); },
    }, 'Solo — Interrogation', h('span', { class: 'hint', text: 'One player against the Machine. 10 questions.' })),
  );

  function trimNames() {
    const [lo, hi] = S.mode === PARTY ? PARTY_RANGE : S.mode === PVP ? PVP_RANGE : [1, 1];
    if (S.names.length > hi) S.names = S.names.slice(0, hi);
    while (S.names.length < lo) S.names.push(`Player ${S.names.length + 1}`);
  }

  const lapSelect = h('select', {
    id: 'laps', onchange: (e) => { S.laps = Number(e.target.value); },
  }, [1, 2, 3, 4, 5].map((n) => h('option', { value: n, selected: n === S.laps }, `${n} lap${n > 1 ? 's' : ''}`)));

  const packSelect = h('select', {
    id: 'pack', onchange: (e) => { S.pack = e.target.value; },
  }, Object.keys(PACK_LABELS).map((k) => h('option', { value: k, selected: k === S.pack }, PACK_LABELS[k])));

  const cameraChoice = h('div', { class: 'choice-row' },
    btn('Use the camera', () => { S.useCamera = true; go('setup'); },
      { variant: S.useCamera ? 'gold' : 'quiet', attrs: { 'aria-pressed': S.useCamera } }),
    btn('Demo mode (no camera)', () => { S.useCamera = false; go('setup'); },
      { variant: S.useCamera ? 'quiet' : 'gold', attrs: { 'aria-pressed': !S.useCamera } }),
  );

  const addBtn = !solo && S.names.length < maxPlayers
    ? btn('Add a player', () => { S.names.push(`Player ${S.names.length + 1}`); go('setup'); }, { variant: 'quiet' })
    : null;

  return panel(
    h('h2', { text: solo ? 'Set up the interrogation' : 'Set up the party' }),
    h('div', { class: 'grid-two' },
      h('div', {},
        h('h3', { text: solo ? 'You' : 'Players' }),
        nameInputs,
        addBtn,
      ),
      h('div', {},
        h('h3', { text: 'Mode' }),
        modeButtons,
        solo ? null : h('label', { class: 'field', for: 'laps' }, h('span', { text: 'Laps (each lap = everyone takes a turn)' }), lapSelect),
        solo ? null : h('label', { class: 'field', for: 'pack' }, h('span', { text: 'Question pack' }), packSelect),
        solo ? h('p', { class: 'note', text: 'Questions get harder as you go: family, then office and sherry, then HARD.' })
          : h('p', { class: 'note', text: 'SPICE cards always use the HARD pack.' }),
        h('h3', { text: 'Machine' }),
        cameraChoice,
        h('p', { class: 'note', text: S.useCamera ? 'Camera mode: the laptop camera measures stress against your calm baseline.' : 'Demo mode: scripted readings, for trying the game out.' }),
      ),
    ),
    err,
    btn('Continue', () => {
      const names = S.names.map((n) => n.trim());
      const lower = names.map((n) => n.toLowerCase());
      if (names.some((n) => !n)) { S.error = 'Every player needs a name.'; return go('setup'); }
      if (new Set(lower).size !== names.length) { S.error = 'Names must be different.'; return go('setup'); }
      if (names.length < minPlayers || names.length > maxPlayers) {
        S.error = S.mode === PARTY ? 'Fool the Machine needs 3 to 10 players.'
          : S.mode === PVP ? 'Player v Player needs 2 to 6 players.' : 'Solo needs one name.';
        return go('setup');
      }
      S.names = names;
      go(S.useCamera ? 'camera' : 'calibrate-start');
    }, { big: true, variant: 'gold' }),
  );
}

// ------------------------------------------------------------------ 3. camera permission
// createSignals({video, fake:false}).start() asks for the camera itself. No second getUserMedia here.
function cameraView() {
  return panel(
    h('h2', { text: 'Camera permission' }),
    h('p', { class: 'big-text', text: 'Video never leaves this laptop. Nothing is uploaded, nothing is recorded.' }),
    h('p', { text: 'The browser will ask for camera access. If you say no, the party carries on in demo mode.' }),
    h('p', { class: 'error', role: 'alert', text: S.notice }),
    btn('Allow camera', async () => {
      S.notice = '';
      stopCamera();
      const video = document.createElement('video');
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      const sig = createSignals({ video, fake: false });
      try {
        await sig.start();
        S.sig = sig;
        S.sigFake = false;
        go('calibrate-start');
      } catch (_) {
        sig.stop();
        S.useCamera = false;
        S.sig = null;
        S.notice = 'No camera access. Switching to demo mode.';
        go('camera');
      }
    }, { big: true, variant: 'gold', attrs: { 'data-focus': '' } }),
    btn('Use demo mode instead', () => {
      S.useCamera = false;
      stopCamera();
      go('calibrate-start');
    }, { variant: 'quiet' }),
  );
}

// ------------------------------------------------------------------ 4. calibration
function calibrateStartView() {
  ensureSignals();
  S.calibIdx = 0;
  S.baselines = [];
  S.history = [];
  S.used = new Set();
  if (S.mode === SOLO) {
    S.solo = createSolo();
    S.game = null;
  } else {
    S.game = F.newGame({ mode: S.mode, names: S.names, laps: S.laps, seed: S.seed });
  }
  return calibrateView();
}

function calibrateView() {
  const i = S.calibIdx;
  if (i >= S.names.length) {
    const solo = S.mode === SOLO;
    return panel(h('h2', { text: 'Calibrated' }), h('p', { class: 'big-text', text: 'Everyone has a calm baseline. Time to play.' }),
      btn(solo ? 'Start the first question' : 'Start the first turn', () => go(solo ? 'solo-ask' : 'pass'),
        { big: true, variant: 'gold', attrs: { 'data-focus': '' } }));
  }
  const name = S.names[i];
  const notice = h('p', { class: 'error', role: 'alert', text: S.notice });
  S.notice = '';
  const count = h('p', { class: 'countdown', 'aria-live': 'polite', text: `${CALIB_SECONDS}` });
  // Hidden until the read starts. Its appearance is the prompt the latency baseline is measured from.
  const sentence = h('blockquote', { class: 'sentence' }, CALIB_SENTENCE);
  sentence.hidden = true;
  const startBtn = btn('Show the sentence and start', () => {
    startBtn.disabled = true;
    sentence.hidden = false;
    let left = CALIB_SECONDS;
    const timer = setInterval(() => {
      left -= 1;
      count.textContent = String(Math.max(0, left));
    }, 1000);
    S.timers.push(timer);
    // calibrate() records its start time synchronously, so the sentence and the clock start together.
    F.calibratePlayer(S.sig, CALIB_SECONDS * 1000).then((base) => {
      clearInterval(timer);
      if (!base || !base.calibrated) {
        S.notice = 'Not enough face frames to calibrate. Check the light and face the camera, then try again.';
        return go('calibrate');
      }
      S.baselines[i] = base;
      S.calibIdx = i + 1;
      go('calibrate');
    });
  }, { big: true, variant: 'gold', attrs: { 'data-focus': '' } });
  return panel(
    h('h2', { text: `Calibration: ${name}` }),
    h('p', { class: 'big-text', text: 'Read this sentence aloud when it appears, then sit relaxed and look at the screen until the clock runs out (25 seconds).' }),
    sentence,
    count,
    notice,
    startBtn,
    S.useCamera ? btn('Use demo mode instead', () => { S.useCamera = false; S.calibIdx = 0; S.baselines = []; go('calibrate-start'); }, { variant: 'quiet' }) : null,
    h('p', { class: 'note', text: S.mode === SOLO ? 'Everyone else look away.' : `Player ${i + 1} of ${S.names.length}. Everyone else look away.` }),
  );
}

// ------------------------------------------------------------------ 5. pass screen, hand, secret
function passView() {
  const g = S.game;
  if (g.isOver()) return endView();
  const hot = F.hotIndexOf(g);
  const n = g.state.players.length;
  const lap = Math.floor(g.state.round / n) + 1;
  // The shared screen says nothing about cards. ALIBI notices appear only on the holder's hand screen.
  return panel(
    h('p', { class: 'kicker', text: `Turn ${g.state.round + 1} of ${g.state.totalRounds} · Lap ${lap} of ${S.laps}` }),
    h('h2', { 'data-focus': '', tabindex: '-1', text: `Hand the laptop to ${playerName(hot)} — everyone else look away` }),
    S.mode === PARTY ? h('p', { class: 'pot-line', text: `POT: ${g.state.pot} chip${g.state.pot === 1 ? '' : 's'}` }) : null,
    h('p', { class: 'note', role: 'status', text: S.notice }),
    btn(`I am ${playerName(hot)}. Everyone else look away.`, () => { S.notice = ''; go('hand'); }, { big: true, variant: 'gold' }),
    h('p', { class: 'note', text: 'Only the hot seat presses this. The Machine hears nothing until the answer starts.' }),
  );
}

function handView() {
  const g = S.game;
  const hot = F.hotIndexOf(g);
  const name = playerName(hot);
  const cards = F.handCards(g, hot);
  const others = otherIndexes(hot);
  const rows = cards.map((c) => {
    const actions = c.held
      ? h('p', { class: 'note', text: 'Held automatically. It cancels a card played against you.' })
      : c.targets
        ? h('div', { class: 'choice-row' }, others.map((o) =>
          btn(`Play on ${playerName(o)}`, () => playFromHand(hot, c, o), { variant: 'quiet' })))
        : btn('Play this card', () => playFromHand(hot, c, null), { variant: 'gold' });
    return h('li', { class: 'card' },
      h('h3', { text: c.type }),
      h('p', { text: c.text }),
      actions,
    );
  });
  // Private ALIBI notice: only on this holder's own hand screen.
  const alibiHere = S.alibiPrompts.includes(hot)
    ? panel(
      h('h3', { text: 'Your ALIBI was used' }),
      h('p', { class: 'big-text', text: 'A card played against you was cancelled. Your ALIBI is now used up.' }),
      btn('Confirm the ALIBI', () => {
        S.alibiPrompts = S.alibiPrompts.filter((i) => i !== hot);
        go('hand');
      }, { variant: 'gold' }),
    )
    : null;
  return panel(
    h('h2', { 'data-focus': '', tabindex: '-1', text: `${name}, your hand` }),
    alibiHere,
    cards.length === 0
      ? h('p', { class: 'big-text', text: 'Your hand is empty. Skip, and carry on.' })
      : h('ul', { class: 'cards' }, rows),
    h('p', { class: 'note', role: 'status', text: S.notice }),
    btn('Skip cards and go on', () => { S.notice = ''; go('secret'); }, { big: true, variant: 'gold' }),
    h('p', { class: 'note', text: 'Cards you play stay secret until the reveal.' }),
  );
}

function playFromHand(hot, card, target) {
  const res = F.playHandCard(S.game, hot, card.id, target);
  if (!res.ok) {
    S.notice = res.error;
  } else {
    S.notice = 'A card was played.';
    if (res.confirm && res.holder !== null) S.alibiPrompts.push(res.holder);
  }
  go('hand');
}

// Party: the hot seat chooses privately. PvP: the secret is dealt. Either way the hold-to-reveal shows it.
function secretView() {
  const g = S.game;
  const hot = F.hotIndexOf(g);
  if (S.mode === PARTY && !S.turn) return choiceView(hot);
  // PvP: the dealt secret. Ante, comeback and the secret happen here, after the hand screen.
  if (!S.turn) S.turn = F.beginTurn(g);
  const turn = S.turn;
  return panel(
    h('p', { class: 'kicker', text: `${playerName(hot)}, only you` }),
    h('h2', { 'data-focus': '', tabindex: '-1', text: 'Your secret: TRUTH or BLUFF' }),
    h('p', { class: 'big-text', text: 'Telling the TRUTH means answer honestly. BLUFF means make the Machine believe the opposite.' }),
    turn.comeback === playerName(hot) ? h('p', { class: 'note', text: 'You were last place: a comeback card was dealt. Check your hand before your next turn.' }) : null,
    secretReveal(turn.secret, () => go('hot')),
  );
}

// Party choice, private. Choosing starts the turn (ante once per lap, comeback, and the secret is fixed).
function choiceView(hot) {
  const pick = (choice) => {
    S.turn = F.beginTurn(S.game, choice);
    go('secret');
  };
  return panel(
    h('p', { class: 'kicker', text: `${playerName(hot)}, only you` }),
    h('h2', { 'data-focus': '', tabindex: '-1', text: 'Tell the truth or bluff?' }),
    h('p', { class: 'big-text', text: 'Choose in private. The Machine reads your stress either way: the truth can look stressed, and a calm bluff gets through.' }),
    h('div', { class: 'choice-row' },
      btn('Tell the truth', () => pick('TRUTH'), { big: true, variant: 'gold' }),
      btn('Bluff it', () => pick('BLUFF'), { big: true, variant: 'gold' })),
    h('p', { class: 'note', text: 'Everyone else look away.' }),
  );
}

// Hold to reveal. Pointer hold shows while pressed. Keyboard Enter or Space toggles. A click (assistive tech, no pointer) toggles.
// The "Go to the hot seat" button unlocks after the first reveal.
function secretReveal(secret, onNext) {
  let shown = false;
  let seen = false;
  let holding = false;
  let lastPointerAt = 0;
  let lastKeyAt = 0;
  const status = h('p', { class: 'sr-status', role: 'status', 'aria-live': 'polite', text: '' });
  const box = h('p', { class: 'secret', text: 'Hidden. Hold the button, or press it to show.' });
  const nextBtn = btn('Go to the hot seat', onNext, { big: true, variant: 'gold' });
  nextBtn.disabled = true;
  const setShown = (on) => {
    shown = on;
    if (on) {
      seen = true;
      box.textContent = secret;
      box.classList.add('shown');
      status.textContent = 'Secret shown';
      nextBtn.disabled = false;
    } else {
      box.textContent = 'Hidden.';
      box.classList.remove('shown');
      status.textContent = '';
    }
  };
  const holdBtn = h('button', { class: 'btn big gold hold', type: 'button' }, 'Hold to reveal, or press to show and hide');
  holdBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    lastPointerAt = Date.now();
    holding = true;
    setShown(true);
  });
  const release = () => {
    lastPointerAt = Date.now();
    if (holding) { holding = false; setShown(false); }
  };
  holdBtn.addEventListener('pointerup', release);
  holdBtn.addEventListener('pointerleave', release);
  holdBtn.addEventListener('pointercancel', release);
  holdBtn.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
      e.preventDefault();
      lastKeyAt = Date.now();
      setShown(!shown);
    }
  });
  holdBtn.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.key === 'Enter') lastKeyAt = Date.now();
  });
  holdBtn.addEventListener('click', () => {
    // Pointer and key events already handled this click: ignore the synthetic one.
    if (Date.now() - lastPointerAt < 500 || Date.now() - lastKeyAt < 500) return;
    setShown(!shown);
  });
  return [
    holdBtn,
    box,
    status,
    h('p', { class: 'note', text: 'Let go, or press again, to hide it. You must reveal it at least once before continuing.' }),
    nextBtn,
  ];
}

// ------------------------------------------------------------------ 6. hot seat (party, pvp, and solo)
// One answer, one meter. Solo uses the same screen with its own finish.
function hotSeatView(solo = false) {
  const turn = solo ? null : S.turn;
  const hot = solo ? 0 : turn.hot;
  const pack = solo ? SOLO_PACKS[S.solo.state.index] : (turn.pack === 'hard' ? 'hard' : S.pack);

  // Solo picked its question on the ask screen; the hot seat shows that same question.
  if (!solo) S.question = pickQuestion(pack, Math.random, S.used);
  F.selectBaseline(S.sig, S.baselines, hot);
  S.sig.beginAnswer();   // the moment the question is shown: latency starts here
  let left = TURN_SECONDS;
  const timerEl = h('p', { class: 'timer', 'aria-live': 'off', text: String(left) });
  const readout = h('p', { class: 'meter-read', role: 'status', text: S.useCamera ? 'Looking for your face…' : 'Demo mode: scripted readings.' });
  const fill = h('div', { class: 'meter-fill', style: 'width: 50%' });
  const meterBar = h('div', { class: 'meter-bar', role: 'img', 'aria-label': 'Live stress meter, centre is calm' }, fill);
  const comment = h('p', { class: 'comment', role: 'status', 'aria-live': 'polite', text: '' });
  let done = false;
  // Commentary fires on real changes in the signals, not on a timer.
  const wasHigh = { blink: false, head: false, latency: false, pulse: false };
  const lines = {
    blink: 'Blink rate is climbing.',
    head: 'Head is moving.',
    latency: 'That pause was long.',
    pulse: 'Pulse is up.',
  };
  const thresholds = { blink: 1, head: 1, latency: 1, pulse: 1.5 };

  const poll = () => {
    const live = S.sig.liveStress();
    if (!live) return;
    readout.textContent = S.useCamera ? 'Face tracked. The Machine is listening.' : 'Demo mode: scripted readings.';
    const pct = clamp(50 + (live.stress / 3) * 50, 0, 100);
    fill.style.width = `${pct}%`;
    for (const k of Object.keys(wasHigh)) {
      const zv = live.z[k];
      const high = typeof zv === 'number' && zv > thresholds[k];
      if (high && !wasHigh[k]) comment.textContent = lines[k];
      wasHigh[k] = high;
    }
  };
  S.timers.push(setInterval(poll, 250));

  // Runs once, from the button or the timer.
  const finish = () => {
    if (done) return;
    done = true;
    clearTimers();
    if (solo) {
      const reading = S.sig.endAnswer();
      S.judged = S.solo.judge(reading.z, reading.pulseQuality);
      go('solo-reveal');
      return;
    }
    const { verdict } = F.judgeAnswer(S.game, S.sig);
    S.judged = verdict;
    if (S.game.state.mode === PARTY) {
      const out = F.resolveForReveal(S.game);
      S.lbSnapshot = out.snapshot;
      S.res = out.res;
      S.history = F.recordTurn(S.history, { turn, verdict, res: S.res });
      go('reveal');
    } else {
      S.callQueue = otherIndexes(turn.hot);
      S.calls = [];
      go('callPass');
    }
  };

  S.timers.push(setInterval(() => {
    left -= 1;
    timerEl.textContent = String(Math.max(0, left));
    if (left <= 0) finish();
  }, 1000));

  return panel(
    h('p', { class: 'kicker', text: solo ? `Question ${S.solo.state.index + 1} of ${SOLO_QUESTIONS}` : `${playerName(turn.hot)} is in the hot seat` }),
    h('h2', { 'data-focus': '', tabindex: '-1', class: 'question', text: S.question }),
    h('div', { class: 'hot-row' },
      h('div', { class: 'timer-box' }, h('span', { class: 'timer-label', text: 'seconds' }), timerEl),
      h('div', { class: 'meter-box' }, readout, meterBar, comment),
    ),
    h('p', { class: 'note', text: 'Answer out loud. The Machine reads your stress against your calm baseline.' }),
    btn('I am done', finish, { big: true, variant: 'gold' }),
  );
}

// ------------------------------------------------------------------ 7. PvP calls
function callPassView() {
  const caller = S.callQueue[0];
  const hot = S.turn.hot;
  return panel(
    h('p', { class: 'kicker', text: `Calling round for ${playerName(hot)}` }),
    h('h2', { 'data-focus': '', tabindex: '-1', text: `Hand the laptop to ${playerName(caller)} — call it privately` }),
    btn(`I am ${playerName(caller)}. Everyone else look away.`, () => go('call'), { big: true, variant: 'gold' }),
    h('p', { class: 'note', text: `${S.calls.length} of ${S.names.length - 1} calls in.` }),
  );
}

function callView() {
  const caller = S.callQueue[0];
  const hot = S.turn.hot;
  const pick = (call) => {
    S.calls.push({ caller, call });
    S.callQueue.shift();
    if (S.callQueue.length === 0) {
      const callMap = Object.fromEntries(S.calls.map((c) => [c.caller, c.call]));
      const out = F.resolveForReveal(S.game, callMap);
      S.lbSnapshot = out.snapshot;
      S.res = out.res;
      S.history = F.recordTurn(S.history, { turn: S.turn, verdict: S.judged, res: S.res });
      go('reveal');
    } else {
      go('callPass');
    }
  };
  return panel(
    h('h2', { 'data-focus': '', tabindex: '-1', text: `${playerName(caller)}: TRUTH or BLUFF?` }),
    h('p', { class: 'big-text', text: `Listen to ${playerName(hot)}. Make your call.` }),
    h('p', { class: 'meter-read', text: `Machine hint (use it or ignore it): stress ${S.judged.stress.toFixed(1)}.` }),
    h('div', { class: 'choice-row' },
      btn('TRUTH', () => pick('TRUTH'), { big: true, variant: 'gold' }),
      btn('BLUFF', () => pick('BLUFF'), { big: true, variant: 'gold' })),
  );
}

// ------------------------------------------------------------------ 8. reveal
function revealView() {
  const btnDrum = btn('Reveal the truth', () => {
    drumroll(2200);
    later(() => go('reveal-open'), 2300);
    btnDrum.disabled = true;
    btnDrum.textContent = 'Drumroll…';
  }, { big: true, variant: 'gold', attrs: { 'data-focus': '' } });
  return panel(
    h('p', { class: 'kicker', text: `${playerName(S.turn.hot)} answered` }),
    h('h2', { text: 'The reveal' }),
    h('p', { class: 'big-text', text: 'Drumroll, please.' }),
    btnDrum,
  );
}

function evidenceList(j) {
  return h('dl', { class: 'evidence' },
    ...SIGNAL_LABELS.flatMap(([k, label]) => {
      const ev = j.evidence[k];
      const used = !!ev.used;
      const z = used ? ev.z : 0;
      const pct = clamp(((z + 3) / 6) * 100, 0, 100);
      return [
        h('dt', { text: label + (used ? '' : ' (not used)') }),
        h('dd', {},
          h('div', { class: 'bar-track', role: 'img', 'aria-label': `${label}: ${used ? z.toFixed(1) : 'not used'} against baseline` },
            h('div', { class: 'bar-fill', style: `width: ${used ? pct : 0}%` })),
          h('span', { class: 'bar-num', text: used ? `${z >= 0 ? '+' : ''}${z.toFixed(1)}` : '—' })),
      ];
    }));
}

// Lines for every card that affected this turn, from the engine's turn record (anyone's cards).
function cardLines(cards) {
  if (!cards.length) return [h('p', { class: 'cards-revealed', text: 'No cards affected this turn.' })];
  return [h('h3', { text: 'Cards that affected this turn' }),
    h('ul', { class: 'outcome' }, cards.map((c) => h('li', {
      text: c.by === c.target
        ? `${c.by} played ${c.type} on their own answer${c.cancelled ? ' (cancelled)' : ''}.`
        : `${c.by} played ${c.type} on ${c.target}${c.cancelled ? ': cancelled by ALIBI' : ''}.`,
    })))];
}

function revealOpenView() {
  S.lbSnapshot = null; // the drumroll is over: the strip now shows the new state
  const turn = S.turn;
  const g = S.game;
  const j = S.judged;
  const res = S.res;
  const outcomeLines = F.describeOutcome(g, res);
  return panel(
    h('p', { class: 'kicker', text: `${playerName(turn.hot)}'s secret` }),
    h('p', { class: 'secret shown', text: res.secret }),
    h('h3', { text: `The Machine says: ${j.verdict}` }),
    h('p', { class: 'note', text: `Stress ${j.stress.toFixed(2)} against a threshold of ${j.threshold.toFixed(2)}.` }),
    h('h3', { text: 'Evidence (against your calm baseline)' }),
    evidenceList(j),
    ...cardLines(F.turnCards(turn)),
    h('ul', { class: 'outcome' }, outcomeLines.map((t) => h('li', { text: t }))),
    btn('See the scoreboard', () => go('score'), { big: true, variant: 'gold' }),
  );
}

// ------------------------------------------------------------------ 9. scoreboard
function scoreView() {
  const g = S.game;
  const isParty = g.state.mode === PARTY;
  const rows = F.scoreboard(g, S.history).map((p) => h('tr', {},
    h('th', { scope: 'row', text: p.name }),
    isParty ? h('td', { text: String(p.con) }) : null,
    h('td', { text: String(p.chips) }),
    h('td', { text: p.avgStress === null ? '—' : p.avgStress.toFixed(2) }),
  ));
  const over = g.state.round + 1 >= g.state.totalRounds;
  return panel(
    h('p', { class: 'kicker', text: `Turn ${g.state.round + 1} of ${g.state.totalRounds} complete` }),
    h('h2', { 'data-focus': '', tabindex: '-1', text: 'Scoreboard' }),
    isParty
      ? h('p', { class: 'pot-big', 'aria-live': 'polite', text: `POT: ${g.state.pot} chip${g.state.pot === 1 ? '' : 's'}` })
      : h('p', { class: 'note', text: 'Player v Player: chips move between players. No pot.' }),
    h('table', { class: 'scores' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col', text: 'Player' }),
        isParty ? h('th', { scope: 'col', text: 'CON' }) : null,
        h('th', { scope: 'col', text: 'Chips' }),
        h('th', { scope: 'col', text: 'Avg stress' }))),
      h('tbody', {}, rows)),
    btn(over ? 'Final results' : 'Next turn', () => {
      F.advanceRound(g);
      S.turn = null;
      S.judged = null;
      S.res = null;
      S.calls = [];
      S.callQueue = [];
      S.notice = '';
      if (g.isOver()) stopCamera();
      go(g.isOver() ? 'end' : 'pass');
    }, { big: true, variant: 'gold' }),
  );
}

// ------------------------------------------------------------------ 10. end screen (party and pvp)
function endView() {
  stopCamera();
  const g = S.game;
  const a = F.awards(g, S.history);
  const isParty = g.state.mode === PARTY;
  const names = (list) => list.map((i) => playerName(i)).join(' and ');
  const conmanLine = a.conmen.length > 1
    ? `${names(a.conmen)} (tie${isParty ? `: pot split, ${a.share} chip${a.share === 1 ? '' : 's'} each` : ''})`
    : isParty
      ? `${names(a.conmen)} wins the pot of ${a.potWon} chip${a.potWon === 1 ? '' : 's'}`
      : `${names(a.conmen)} has the most chips`;
  const liarLine = a.lieDetectors.length ? names(a.lieDetectors) : (isParty ? 'The Machine did the detecting' : 'Nobody');
  const coldLine = a.coldest === null ? 'No readings yet' : playerName(a.coldest);
  const shareText = [
    'TELL — Christmas Chaos',
    `Biggest Conman: ${conmanLine}`,
    `Human Lie Detector: ${liarLine}`,
    `Coldest Blood: ${coldLine}`,
    'The Machine measures stress, not lies.',
  ].join('\n');
  const copy = h('p', { class: 'note', role: 'status', text: '' });
  return panel(
    h('h2', { 'data-focus': '', tabindex: '-1', text: 'Final results' }),
    h('div', { class: 'share-card', 'aria-label': 'Results card' },
      h('p', { class: 'share-title', text: 'TELL — Christmas Chaos' }),
      h('p', { class: 'award' }, h('span', { class: 'award-label', text: 'Biggest Conman' }), h('span', { text: conmanLine })),
      h('p', { class: 'award' }, h('span', { class: 'award-label', text: 'Human Lie Detector' }), h('span', { text: liarLine })),
      h('p', { class: 'award' }, h('span', { class: 'award-label', text: 'Coldest Blood' }), h('span', { text: coldLine })),
      h('p', { class: 'honesty', text: 'The Machine measures stress, not lies.' }),
    ),
    btn('Copy the results', async () => {
      try {
        await navigator.clipboard.writeText(shareText);
        copy.textContent = 'Copied. Paste it anywhere.';
      } catch (_) {
        copy.textContent = 'Copy failed. Select the card and copy by hand.';
      }
    }, { variant: 'quiet' }),
    copy,
    btn('Play again', () => {
      stopCamera();
      S.game = null;
      S.history = [];
      S.used.clear();
      S.baselines = [];
      S.alibiPrompts = [];
      go('setup');
    }, { big: true, variant: 'gold' }),
  );
}

// ------------------------------------------------------------------ solo (Mode 3)
function soloAskView() {
  const solo = S.solo;
  if (solo.state.phase === 'between') {
    const asked = solo.begin();
    S.question = pickQuestion(asked.pack, Math.random, S.used);
  }
  const cardButtons = solo.hand.filter((c) => c.type === 'CHEAT').map((c) =>
    btn(`Play CHEAT: ${solo.state.cheatNext ? 'already set' : 'the next answer reads calm'}`, () => {
      solo.playCard(c.id);
      go('solo-ask');
    }, { variant: 'quiet', attrs: { disabled: solo.state.cheatNext || null } }));
  const pick = (choice) => {
    solo.choose(choice);
    go('solo-hot');
  };
  return panel(
    h('p', { class: 'kicker', text: `Question ${solo.state.index + 1} of ${SOLO_QUESTIONS} · ${S.names[0]}, only you` }),
    h('h2', { 'data-focus': '', tabindex: '-1', class: 'question', text: S.question }),
    h('p', { class: 'big-text', text: 'Tell the truth or bluff? Choose in private.' }),
    h('div', { class: 'choice-row' },
      btn('Tell the truth', () => pick('TRUTH'), { big: true, variant: 'gold' }),
      btn('Bluff it', () => pick('BLUFF'), { big: true, variant: 'gold' })),
    cardButtons.length ? h('div', { class: 'choice-row' }, cardButtons) : null,
    h('p', { class: 'note', text: `Machine threshold now ${solo.threshold().toFixed(2)}. Each fooling lowers it.` }),
  );
}

function soloRevealView() {
  const j = S.judged;
  const solo = S.solo;
  const outcomeText = {
    fooled: 'The Machine was fooled: you hid a bluff.',
    framed: 'The Machine was fooled: it called a truth a bluff.',
    caught: 'The Machine caught your bluff.',
    truth: 'The Machine read your truth.',
  }[j.outcome];
  const pts = Math.abs(j.points);
  const points = j.points < 0 ? `-${pts} point` : j.points > 0 ? `+${pts} point${pts === 1 ? '' : 's'}` : 'No points';
  const canSecond = solo.hand.some((c) => c.type === 'SECOND CHANCE');
  const shown = solo.state.phase === 'judged';
  return panel(
    h('p', { class: 'kicker', text: `Question ${solo.state.index + 1} of ${SOLO_QUESTIONS}` }),
    h('p', { class: 'secret shown', text: `You chose: ${j.secret}` }),
    h('h3', { text: `The Machine says: ${j.verdict}` }),
    h('p', { class: 'note', text: `Stress ${j.stress.toFixed(2)} against a threshold of ${j.threshold.toFixed(2)}${j.cheat ? ' (CHEAT: read as calm)' : ''}.` }),
    h('p', { class: 'big-text', text: `${outcomeText} ${points}.` }),
    h('p', { class: 'note', text: `Score ${solo.result().score} · Streak ${solo.state.streak} · Machine heat ${solo.state.heat.toFixed(2)}` }),
    h('h3', { text: 'Evidence (against your calm baseline)' }),
    evidenceList(j),
    canSecond && shown ? btn('Play SECOND CHANCE: answer this question again', () => {
      solo.playCard('solo-SECOND');
      go('solo-ask');
    }, { variant: 'quiet' }) : null,
    btn(solo.state.index + 1 >= SOLO_QUESTIONS ? 'Final results' : 'Next question', () => {
      const r = solo.next();
      go(r.over ? 'solo-end' : 'solo-ask');
    }, { big: true, variant: 'gold' }),
  );
}

function soloEndView() {
  stopCamera();
  const r = S.solo.result();
  const best = readNum(KEY_BEST);
  if (best === null || r.score > best) writeNum(KEY_BEST, r.score);
  const newBest = best === null || r.score > best;
  const first = readNum(KEY_FIRST);
  if (first === null && r.avgStress !== null) writeNum(KEY_FIRST, r.avgStress);
  const firstStress = readNum(KEY_FIRST);
  let calm;
  if (r.avgStress === null) {
    calm = 'No readings this run (CHEAT readings are not counted).';
  } else if (first === null || firstStress === null) {
    calm = `Calm under pressure: your average stress this run is ${r.avgStress.toFixed(2)}. This is your first run.`;
  } else {
    calm = `Calm under pressure: your average stress this run is ${r.avgStress.toFixed(2)}, against ${firstStress.toFixed(2)} on your first run.`;
  }
  return panel(
    h('h2', { 'data-focus': '', tabindex: '-1', text: 'Interrogation over' }),
    h('div', { class: 'share-card', 'aria-label': 'Solo results' },
      h('p', { class: 'share-title', text: 'TELL — Interrogation' }),
      h('p', { class: 'award' }, h('span', { class: 'award-label', text: 'Score' }), h('span', { text: String(r.score) })),
      h('p', { class: 'award' }, h('span', { class: 'award-label', text: 'Best streak' }), h('span', { text: String(r.bestStreak) })),
      h('p', { class: 'award' }, h('span', { class: 'award-label', text: 'Rank' }), h('span', { text: rankFor(r.score) })),
      h('p', { class: 'honesty', text: 'The Machine measures stress, not lies.' }),
    ),
    h('p', { class: 'big-text', text: `Personal best on this device: ${Math.max(r.score, best ?? 0)}${newBest ? ' (new best!)' : ''}` }),
    h('p', { class: 'big-text', text: calm }),
    btn('Play again', () => {
      stopCamera();
      S.solo = null;
      S.baselines = [];
      S.used.clear();
      go('setup');
    }, { big: true, variant: 'gold' }),
  );
}

// ------------------------------------------------------------------ live leaderboard
// Slim strip for shared screens. Local only. Rows slide to their new rank; a row pulses gold when its player scores.
const ROW_PX = 52;
function leaderboardStrip() {
  if (S.mode === SOLO && S.solo) {
    const r = S.solo.result();
    const best = Math.max(r.score, readNum(KEY_BEST) ?? 0);
    return h('section', { class: 'leaderboard', 'aria-label': 'Your standing' },
      h('span', { class: 'lb-item', text: `Score ${r.score}` }),
      h('span', { class: 'lb-item', text: `Streak ${S.solo.state.streak}` }),
      h('span', { class: 'lb-item', text: `Personal best ${best}` }));
  }
  if (!S.game) return null;
  const isParty = S.game.state.mode === PARTY;
  // On the drumroll screen the strip shows the standings from before the resolve, not the new ones.
  const frozen = S.screen === 'reveal' && S.lbSnapshot;
  const rows = frozen ? S.lbSnapshot.rows : F.standingsRows(S.game);
  const prev = S.lbPrev || { order: [], scores: {} };
  const items = rows.map((row, i) => {
    const before = prev.scores[row.name];
    const scored = !!before && (isParty ? row.con > before.con : row.chips > before.chips);
    const prevIdx = prev.order.indexOf(row.name);
    const moved = prevIdx >= 0 && prevIdx !== i;
    const li = h('li', { class: `lb-row${scored ? ' pulse' : ''}`, ...(moved ? { 'data-flip': '' } : {}) },
      h('span', { class: 'lb-name', text: row.name }),
      isParty ? h('span', { class: 'lb-con', text: `CON ${row.con}` }) : null,
      h('span', { class: 'lb-chips', text: `${row.chips} chip${row.chips === 1 ? '' : 's'}` }));
    if (moved) li.style.transform = `translateY(${(prevIdx - i) * ROW_PX}px)`;
    return li;
  });
  S.lbPrev = {
    order: rows.map((r) => r.name),
    scores: Object.fromEntries(rows.map((r) => [r.name, { con: r.con, chips: r.chips }])),
  };
  return h('section', { class: 'leaderboard', 'aria-label': 'Live standings' },
    isParty ? h('span', { class: 'lb-item lb-pot', text: `POT ${frozen ? S.lbSnapshot.pot : S.game.state.pot}` }) : null,
    h('ol', { class: 'lb-list' }, items));
}

// ------------------------------------------------------------------ routing
const VIEWS = {
  title: titleView,
  setup: setupView,
  camera: cameraView,
  'calibrate-start': calibrateStartView,
  calibrate: calibrateView,
  pass: passView,
  hand: handView,
  secret: secretView,
  hot: () => hotSeatView(false),
  callPass: callPassView,
  call: callView,
  reveal: revealView,
  'reveal-open': revealOpenView,
  score: scoreView,
  end: endView,
  'solo-ask': soloAskView,
  'solo-hot': () => hotSeatView(true),
  'solo-reveal': soloRevealView,
  'solo-end': soloEndView,
};

go('title');
