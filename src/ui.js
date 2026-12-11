// TELL UI: every screen, pass-and-play on one laptop or a TV. No network calls of its own.
// Party and PvP run through game.js (via flow.js); solo runs through solo.js. Camera and calibration live in signals.js.
import { createSignals } from './signals.js';
import { PARTY_RANGE, PVP_RANGE, DEFAULT_LAPS } from './game.js';
import { createSolo, SOLO_QUESTIONS, SOLO_PACKS, rankFor } from './solo.js';
import { pickQuestion, WARMUP_QUESTIONS, NAUGHTY_PACK_ID, DEFAULT_PACK, canStart, newGroupDefaults } from './questions.js';
import { pickForfeit } from './forfeits.js';
import { createSfx, musicFor, resultCues, bindUnlock } from './sfx.js';
import { startSnow } from './snow.js';
import { bindCameraVisibility } from './camera_guard.js';
import * as F from './flow.js';
import {
  celebrationFor, playCelebration, welcomeFilm, playFilm, cancelCelebration, prefersReducedMotion, RESULT_SCREENS,
  roundArt, lastPlaceCoal, soloEndArt, artSrc, FRAME, CROWN, TRIO,
} from './celebrate.js';

const PARTY = 'party';
const PVP = 'pvp';
const SOLO = 'solo';

const TURN_SECONDS = 15;
const PACK_LABELS = { family: 'Family', office: 'Office', sherry: 'After the sherry (clean and cheeky)', [NAUGHTY_PACK_ID]: 'Naughty List (18+)' };
const SIGNAL_LABELS = [['blink', 'Blink rate'], ['head', 'Head movement'], ['latency', 'Response time'], ['pulse', 'Pulse']];
const KEY_BEST = 'tell.solo.best';
const KEY_FIRST = 'tell.solo.firstStress';

const app = document.getElementById('app');
// Sound (src/sfx.js, Round 5). Silent until the first tap unlocks audio (iPhone rule). Flags persist in localStorage.
function lsStorage() {
  try { return window.localStorage; } catch (_) { return undefined; }
}
const sfx = createSfx({ storage: lsStorage() });
function sfxPlay(cue, opts) { sfx.play(cue, opts); }

// Background music per screen. Answering and warm-up screens get none (musicFor).
function musicOn(screen) {
  if (screen === 'solo-end' && S.solo) {
    return musicFor(screen, { win: soloEndArt(rankFor(S.solo.result().score)).kind === 'win' });
  }
  return musicFor(screen);
}

// The sound bar: 🔊 sound (mutes everything) and 🎵 music, top right on every screen. Outside #app, so it never re-renders away.
let soundBarEl = null;
function mountSoundBar() {
  const sound = h('button', { type: 'button', class: 'sound-btn', id: 'sound-toggle', 'aria-pressed': sfx.state.sound ? 'true' : 'false', 'aria-label': 'Sound on or off' }, sfx.state.sound ? '🔊' : '🔇');
  const music = h('button', { type: 'button', class: 'sound-btn', id: 'music-toggle', 'aria-pressed': sfx.state.music ? 'true' : 'false', 'aria-label': 'Music on or off' }, sfx.state.music ? '🎵' : '🎵 off');
  sound.addEventListener('click', () => {
    sfx.setSound(!sfx.state.sound);
    sound.textContent = sfx.state.sound ? '🔊' : '🔇';
    sound.setAttribute('aria-pressed', String(sfx.state.sound));
    if (sfx.state.sound) sfx.setMusic(musicOn(S.screen));
  });
  music.addEventListener('click', () => {
    sfx.setMusicOn(!sfx.state.music);
    music.textContent = sfx.state.music ? '🎵' : '🎵 off';
    music.setAttribute('aria-pressed', String(sfx.state.music));
    if (sfx.state.music) sfx.setMusic(musicOn(S.screen));
  });
  soundBarEl = h('div', { id: 'sound-bar', class: 'sound-bar', role: 'group', 'aria-label': 'Sound' }, music, sound);
  document.body.appendChild(soundBarEl);
}

// Snowfall behind the title panel only (src/snow.js). Stops when the title screen is left.
let snowHandle = null;
function startTitleSnow() {
  if (snowHandle) return;
  snowHandle = startSnow({
    makeCanvas: () => {
      const c = document.createElement('canvas');
      c.className = 'snow';
      c.setAttribute('aria-hidden', 'true');
      document.body.prepend(c);
      return c;
    },
    raf: (cb) => requestAnimationFrame(cb),
    caf: (id) => cancelAnimationFrame(id),
    width: window.innerWidth || 360,
    height: window.innerHeight || 640,
    dpr: Math.min(2, window.devicePixelRatio || 1),
    reduced: prefersReducedMotion(),
    addVisibilityListener: (fn) => { document.addEventListener('visibilitychange', fn); return () => document.removeEventListener('visibilitychange', fn); },
    isHidden: () => document.hidden,
  });
}
function stopTitleSnow() {
  if (snowHandle) { snowHandle.stop(); snowHandle = null; }
}

const S = {
  screen: 'title',
  names: ['Ada', 'Ben', 'Cy'],
  mode: PARTY,
  laps: DEFAULT_LAPS,
  pack: DEFAULT_PACK,
  adultsConfirmed: false, // the 18+ confirm for the naughty pack (questions.js canStart)
  packAsked: null,        // the pack to return to if the 18+ confirm is refused
  drinkingRule: false,    // optional, default OFF (naughty pack only)
  forfeitsOn: true,       // Truth or Dare for the caught player, default ON (party and set-up)
  forfeitUsed: new Set(), // no repeats within a game until a section is used up
  forfeit: null,          // the caught player's forfeit card
  bonus: null,            // the last-placed player's end-of-game forfeit card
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
  banner: '',           // big shared banner (orders, cards, ALIBI)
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
  S.cameraPaused = false;
  const resume = document.getElementById('resume-camera');
  if (resume) resume.remove();
}

window.addEventListener('pagehide', stopCamera);

// Round 6 item 7: a hidden page stops the stream (iPhone keeps a backgrounded stream alive). On return the UI offers
// a tap to restart it, because getUserMedia needs a gesture.
bindCameraVisibility(document, {
  getSig: () => (S.sigFake ? null : S.sig),
  onPause: () => { S.cameraPaused = true; },
  onReturn: () => { if (S.cameraPaused) showResumeCamera(); },
});

function showResumeCamera() {
  if (document.getElementById('resume-camera')) return;
  const b = btn('Tap to resume camera', async () => {
    try {
      await S.sig.start();
      S.cameraPaused = false;
      b.remove();
    } catch (_) { /* still blocked: the button stays for another tap */ }
  }, { big: true, variant: 'gold', attrs: { id: 'resume-camera' } });
  document.body.appendChild(b);
}

// Shared screens show the live leaderboard. Private screens (pass, hand, secret, choice, solo ask) never do.
const SOLO_STRIP_SCREENS = new Set(['solo-hot', 'solo-reveal']);
const PRE_GAME_SCREENS = new Set(['title', 'setup', 'camera', 'calibrate-start', 'calibrate']);

function go(screen) {
  clearTimers();
  cancelCelebration();
  S.screen = screen;
  const view = VIEWS[screen]();
  const nodes = [];
  const showStrip = S.mode === SOLO ? SOLO_STRIP_SCREENS.has(screen) : (S.game && !PRE_GAME_SCREENS.has(screen));
  if (showStrip) {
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
  celebrateForScreen(screen);
  if (screen === 'title') startTitleSnow(); else stopTitleSnow();
  sfx.setMusic(musicOn(screen));
}

// Round 4 fix 3: celebrations on result screens only, once per result (identity guard), never on private screens.
// Round 5: a round result also gets one image (win for fooled or framed, lose with a caption for caught).
// The end screens get their art in the view itself (endArtBlock, soloEndView), not here.
function celebrateForScreen(screen) {
  if (!RESULT_SCREENS.has(screen)) return;
  const solo = S.mode === SOLO;
  const final = screen === 'end' || screen === 'solo-end';
  const outcome = solo ? (S.judged && S.judged.outcome) : (S.res && S.res.outcome);
  const tier = celebrationFor({ screen, outcome, final, solo });
  const art = final ? null : roundArt(outcome);
  if (!tier && !art) return;
  if (final) {
    if (S.celebratedEnd) return;
    S.celebratedEnd = true;
  } else {
    const token = solo ? S.judged : S.res;
    if (!token || token === S.celebratedToken) return;
    S.celebratedToken = token;
  }
  playCelebration({ ...(tier || {}), art }, { reducedMotion: prefersReducedMotion() });
  // Sounds fire with the celebration, on the same result screen only (never before the reveal).
  let coal = false;
  let win = false;
  if (final && solo) win = soloEndArt(rankFor(S.solo.result().score)).kind === 'win';
  if (final && !solo && S.game) {
    const r = S.game.results();
    coal = !!lastPlaceCoal(r.standings, r.winners);
  }
  for (const c of resultCues({ outcome, final, solo, coal, win })) sfxPlay(c.cue, { delay: c.delay });
}

// End-screen art (Round 5): the winner's name in tinsel_frame, win_crown and win_trio; the last-placed player's coal.
function endArtBlock(winners, coal) {
  const lazy = { alt: '', loading: 'lazy', decoding: 'async' };
  return h('div', { class: 'end-art' },
    h('div', { class: 'framed-name' },
      h('img', { class: 'art-frame', src: artSrc(FRAME), ...lazy }),
      h('span', { class: 'framed-text', text: winners.join(' and ') })),
    h('div', { class: 'art-row' },
      h('img', { class: 'art-win', src: artSrc(CROWN), ...lazy }),
      h('img', { class: 'art-win', src: artSrc(TRIO), ...lazy })),
    coal ? h('div', { class: 'art-coal' },
      h('img', { class: 'art-lose', src: coal.src, ...lazy }),
      h('p', { class: 'coal-line', text: coal.text })) : null);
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

// ------------------------------------------------------------------ drumroll (src/sfx.js, synthesized, no files)
function drumroll() {
  sfxPlay('drumroll');
}

// The naughty pack needs the 18+ confirm first. Choosing it opens the confirm screen; refusing returns to the old pack.
function choosePack(value) {
  if (value === NAUGHTY_PACK_ID && !S.adultsConfirmed) { S.packAsked = S.pack; return go('adults'); }
  S.pack = value;
  if (value !== NAUGHTY_PACK_ID) S.drinkingRule = false;
  return go('setup');
}

function adultsView() {
  return panel(
    h('h2', { 'data-focus': '', tabindex: '-1', text: 'Naughty List (18+)' }),
    h('p', { class: 'big-text', text: 'Adults only. Cheeky questions, nothing explicit. Everyone playing is 18+?' }),
    h('div', { class: 'choice-row' },
      btn("We're all 18+", () => { S.adultsConfirmed = true; S.pack = NAUGHTY_PACK_ID; go('setup'); }, { big: true, variant: 'gold' }),
      btn('Back', () => { S.pack = S.packAsked || DEFAULT_PACK; go('setup'); }, { big: true, variant: 'quiet' })),
  );
}

// ------------------------------------------------------------------ 1. title
function titleView() {
  const reduced = prefersReducedMotion();
  const film = welcomeFilm(reduced);
  const blow = () => { sfx.unlock(); sfxPlay('raspberry_trio'); if (!reduced) playFilm(film); };
  return panel(
    h('div', { class: 'center welcome' },
      h('button', { type: 'button', class: 'welcome-trio', 'aria-label': 'Blow a raspberry', onclick: blow }, film),
      h('p', { class: 'kicker', text: 'A pass-and-play bluffing party' }),
      h('h1', { text: 'Santa’s Subterfuge' }),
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
    }, 'Set-Up — friends choose your fate', h('span', { class: 'hint', text: '2 to 6 players. One setter per turn, one winner.' })),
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
    id: 'pack', onchange: (e) => choosePack(e.target.value),
  }, Object.keys(PACK_LABELS).map((k) => h('option', { value: k, selected: k === S.pack }, PACK_LABELS[k])));

  // Solo has one fixed escalation; the naughty pack replaces it for every question when chosen.
  const naughtyOn = S.pack === NAUGHTY_PACK_ID;
  const naughtyBox = solo ? h('label', { class: 'check' },
    h('input', { type: 'checkbox', id: 'naughty', ...(naughtyOn ? { checked: true } : {}),
      onchange: (e) => choosePack(e.target.checked ? NAUGHTY_PACK_ID : DEFAULT_PACK) }),
    ' Use the Naughty List (18+) for every question') : null;
  const drinkBox = !solo && naughtyOn ? h('div', { class: 'field' },
    h('label', { class: 'check' },
      h('input', { type: 'checkbox', id: 'drinking', ...(S.drinkingRule ? { checked: true } : {}),
        onchange: (e) => { S.drinkingRule = e.target.checked; } }),
      ' Drinking rule (optional)'),
    h('p', { class: 'note', text: 'Optional. Water counts. Drink responsibly.' })) : null;
  const forfeitBox = !solo ? h('label', { class: 'check' },
    h('input', { type: 'checkbox', id: 'forfeits', ...(S.forfeitsOn ? { checked: true } : {}),
      onchange: (e) => { S.forfeitsOn = e.target.checked; } }),
    ' Forfeits: Truth or Dare for the caught player') : null;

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
        naughtyBox, drinkBox, forfeitBox,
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
          : S.mode === PVP ? 'Set-Up needs 2 to 6 players.' : 'Solo needs one name.';
        return go('setup');
      }
      S.names = names;
      if (!canStart({ pack: S.pack, adultsConfirmed: S.adultsConfirmed })) { S.packAsked = S.pack; return go('adults'); }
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

// ------------------------------------------------------------------ 4. warm-up (calibration)
// Round 4: each player answers three easy questions truthfully, out loud, on the hot seat's timer. Their three
// answers are the calm baseline and seed the Machine's memory of them. Nothing is judged in the warm-up.
function calibrateStartView() {
  ensureSignals();
  S.calibIdx = 0;
  S.baselines = [];
  S.warm = { windows: [] };
  S.celebratedEnd = false;
  S.celebratedToken = null;
  S.history = [];
  S.used = new Set();
  S.forfeitUsed = new Set();
  S.forfeit = null;
  S.bonus = null;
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
      btn(solo ? 'Start the first question' : 'Start the first turn', () => go(solo ? 'solo-ask' : 'turn'),
        { big: true, variant: 'gold', attrs: { 'data-focus': '' } }));
  }
  const name = S.names[i];
  const k = S.warm.windows.length;
  const notice = h('p', { class: 'error', role: 'alert', text: S.notice });
  S.notice = '';
  S.sig.beginAnswer({ warmup: true });   // the question appears now: latency starts here
  let left = TURN_SECONDS;
  const timerEl = h('p', { class: 'timer', 'aria-live': 'off', text: String(left) });
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimers();
    S.warm.windows.push(S.sig.endAnswer().window);
    if (S.warm.windows.length < WARMUP_QUESTIONS.length) return go('calibrate');
    const { baseline, readings } = S.sig.warmupBaseline(S.warm.windows);
    S.warm.windows = [];
    if (!baseline.calibrated) {
      S.notice = 'Not enough face frames for the warm-up. Check the light, face the camera, and answer the three questions again.';
      return go('calibrate');
    }
    S.baselines[i] = baseline;
    if (S.mode === SOLO) S.solo.seedWarmup(readings);
    else F.seedWarmup(S.game, i, readings);
    S.calibIdx = i + 1;
    go('calibrate');
  };
  S.timers.push(setInterval(() => {
    left -= 1;
    sfxPlay('tick');
    timerEl.textContent = String(Math.max(0, left));
    if (left <= 0) finish();
  }, 1000));
  return panel(
    h('p', { class: 'kicker', text: `Warm-up ${k + 1} of ${WARMUP_QUESTIONS.length} · ${name}` }),
    h('h2', { 'data-focus': '', tabindex: '-1', class: 'question', text: WARMUP_QUESTIONS[k] }),
    h('p', { class: 'big-text', text: 'Answer truthfully, out loud. Nothing is judged here: this is your calm baseline.' }),
    h('div', { class: 'hot-row' }, h('div', { class: 'timer-box' }, h('span', { class: 'timer-label', text: 'seconds' }), timerEl)),
    notice,
    btn('I am done', finish, { big: true, variant: 'gold' }),
    S.useCamera ? btn('Use demo mode instead', () => { S.useCamera = false; S.calibIdx = 0; S.baselines = []; S.warm = { windows: [] }; go('calibrate-start'); }, { variant: 'quiet' }) : null,
    S.mode === SOLO ? h('p', { class: 'note', text: 'Everyone else look away.' }) : null,
  );
}

// ------------------------------------------------------------------ 5. shared turn screen (Round 4: no hidden information)
// Party and Set-Up: the whole room sees the order (party: the hot seat chooses; Set-Up: the setter orders),
// and wild cards are played openly with a banner. There are no pass, hand or hold screens any more.
function turnView() {
  const g = S.game;
  if (g.isOver()) return endView();
  const hot = F.hotIndexOf(g);
  const n = g.state.players.length;
  const setup = g.state.mode === PVP;
  const setter = (hot + 1) % n;   // the engine's rule: setter = (round + 1) % N
  const lap = Math.floor(g.state.round / n) + 1;
  const cardRows = g.state.players.map((p) => {
    const playable = F.handCards(g, p.index).filter((c) => !c.held);
    if (!playable.length) return null;
    const others = g.state.players.filter((o) => o.index !== p.index).map((o) => o.index);
    return h('li', { class: 'card' },
      h('h3', { text: `${p.name}'s cards` }),
      ...playable.map((c) => h('div', {},
        h('p', { text: `${c.type}: ${c.text}` }),
        c.targets
          ? h('div', { class: 'choice-row' }, others.map((o) =>
            btn(`Play ${c.type} on ${playerName(o)}`, () => playOpenCard(p.index, c, o), { variant: 'quiet' })))
          : btn(`Play ${c.type}`, () => playOpenCard(p.index, c, null), { variant: 'quiet' }))));
  }).filter(Boolean);
  const prompt = setup
    ? `${playerName(setter)} orders ${playerName(hot)}: TRUTH or BLUFF? Chosen openly, in front of everyone.`
    : `${playerName(hot)}: TRUTH or BLUFF? Chosen openly, in front of everyone.`;
  const choose = (choice) => {
    S.notice = '';
    S.banner = '';
    S.turn = F.beginTurn(g, choice);
    go('hot');
  };
  return panel(
    h('p', { class: 'kicker', text: `Turn ${g.state.round + 1} of ${g.state.totalRounds} · Lap ${lap} of ${S.laps}` }),
    S.banner ? h('p', { class: 'order-banner', role: 'status', text: S.banner }) : null,
    h('h2', { 'data-focus': '', tabindex: '-1', text: `${playerName(hot)} is in the hot seat` }),
    S.mode === PARTY ? h('p', { class: 'pot-line', text: `POT: ${g.state.pot} chip${g.state.pot === 1 ? '' : 's'}` }) : null,
    h('p', { class: 'big-text', text: prompt }),
    h('div', { class: 'choice-row' },
      btn('TRUTH', () => choose('TRUTH'), { big: true, variant: 'gold' }),
      btn('BLUFF', () => choose('BLUFF'), { big: true, variant: 'gold' })),
    cardRows.length ? h('h3', { text: 'Wild cards (played openly)' }) : null,
    cardRows.length ? h('ul', { class: 'cards' }, cardRows) : null,
    h('p', { class: 'note', role: 'status', text: S.notice }),
  );
}

// A card played in the open: the banner names it. ALIBI announces itself when it cancels a card.
function playOpenCard(holderIdx, card, targetIdx) {
  const r = F.playHandCard(S.game, holderIdx, card.id, targetIdx);
  if (!r.ok) { S.notice = r.error; return go('turn'); }
  const who = playerName(holderIdx).toUpperCase();
  if (r.cancelled) {
    S.banner = `ALIBI! ${playerName(r.holder).toUpperCase()} cancels ${who}'S ${card.type}!`;
  } else {
    S.banner = `${who} PLAYS ${card.type}${targetIdx === null ? '' : ` ON ${playerName(targetIdx).toUpperCase()}`}!`;
  }
  go('turn');
}

// ------------------------------------------------------------------ 6. hot seat (party, pvp, and solo)
// One answer, one meter. Solo uses the same screen with its own finish.
function hotSeatView(solo = false) {
  const turn = solo ? null : S.turn;
  const hot = solo ? 0 : turn.hot;
  const pack = solo ? (S.pack === NAUGHTY_PACK_ID ? NAUGHTY_PACK_ID : SOLO_PACKS[S.solo.state.index]) : (turn.pack === 'hard' ? 'hard' : S.pack);
  const orderLine = solo ? null : F.orderBanner(S.game);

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
    const out = F.resolveForReveal(S.game);
    S.lbSnapshot = out.snapshot;
    S.res = out.res;
    S.history = F.recordTurn(S.history, { turn, verdict, res: S.res });
    go('reveal');
  };

  S.timers.push(setInterval(() => {
    left -= 1;
    sfxPlay('tick');
    timerEl.textContent = String(Math.max(0, left));
    if (left <= 0) finish();
  }, 1000));

  return panel(
    h('p', { class: 'kicker', text: solo ? `Question ${S.solo.state.index + 1} of ${SOLO_QUESTIONS}` : `${playerName(turn.hot)} is in the hot seat` }),
    orderLine ? h('p', { class: 'order-banner', role: 'status', text: orderLine }) : null,
    h('h2', { 'data-focus': '', tabindex: '-1', class: 'question', text: S.question }),
    h('div', { class: 'hot-row' },
      h('div', { class: 'timer-box' }, h('span', { class: 'timer-label', text: 'seconds' }), timerEl),
      h('div', { class: 'meter-box' }, readout, meterBar, comment),
    ),
    h('p', { class: 'note', text: 'Answer out loud. The Machine reads your stress against your calm baseline.' }),
    btn('I am done', finish, { big: true, variant: 'gold' }),
  );
}

// ------------------------------------------------------------------ 8. reveal
function revealView() {
  const btnDrum = btn('Reveal the truth', () => {
    drumroll();
    later(() => go('reveal-open'), 1600);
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
  const cue = F.drinkingCue(res.outcome, S.drinkingRule === true);
  const drinkLine = cue ? h('p', { class: 'big-text drink-cue', text: cue }) : null;
  return panel(
    h('p', { class: 'kicker', text: `The order for ${playerName(turn.hot)}` }),
    h('p', { class: 'secret shown', text: res.secret }),
    h('h3', { text: `The Machine says: ${j.verdict}` }),
    h('p', { class: 'note', text: `Stress ${j.stress.toFixed(2)} against a threshold of ${j.threshold.toFixed(2)}.` }),
    h('h3', { text: 'Evidence (against your calm baseline)' }),
    evidenceList(j),
    ...cardLines(F.turnCards(turn)),
    h('ul', { class: 'outcome' }, outcomeLines.map((t) => h('li', { text: t }))),
    drinkLine,
    btn('See the scoreboard', () => {
      // A caught player gets a forfeit card after the lose screen (party and set-up, if forfeits are on).
      if (res.outcome === 'caught' && S.forfeitsOn) {
        S.forfeit = { name: playerName(turn.hot), idx: turn.hot, stage: 'choose', bonus: false };
        return go('forfeit');
      }
      go('score');
    }, { big: true, variant: 'gold' }),
  );
}

// ------------------------------------------------------------------ forfeits (Round 5)
// One card for the caught player (after the lose screen) and for the last-placed player (end of game, bonus).
// Stages: choose (TRUTH or DARE), shown (Done or Chicken out), chicken (a jeer, then on), finished (bonus only).
function forfeitCard(f, onDone) {
  const who = f.name.toUpperCase();
  if (f.stage === 'choose') {
    const pickKind = (kind) => {
      const r = pickForfeit(kind, { adults: S.pack === NAUGHTY_PACK_ID && S.adultsConfirmed, used: S.forfeitUsed, rng: Math.random });
      f.kind = kind;
      f.text = r.text;
      f.stage = 'shown';
      go(S.screen);
    };
    return panel(
      h('p', { class: 'kicker', text: f.bonus ? 'Bonus forfeit (last place)' : 'Forfeit' }),
      h('h2', { class: 'forfeit-title', 'data-focus': '', tabindex: '-1', text: `FORFEIT! ${who}: TRUTH or DARE?` }),
      h('div', { class: 'choice-row' },
        btn('TRUTH', () => pickKind('truth'), { big: true, variant: 'gold' }),
        btn('DARE', () => pickKind('dare'), { big: true, variant: 'gold' })),
    );
  }
  if (f.stage === 'shown') {
    const chicken = () => {
      // Chicken out: a sip with the drinking rule on, otherwise one point (floor 0). The bonus is after the final
      // result, so it never changes the standings: a sip or nothing.
      let lost;
      if (f.bonus) {
        lost = S.drinkingRule ? 'Take a sip. The result stands.' : 'The result stands.';
      } else {
        const r = F.chickenOutFor(S.game, f.idx, { drinking: S.drinkingRule === true });
        lost = r.sip ? 'Take a sip.' : r.lost ? 'You lose 1 point.' : 'Nothing to lose: the score was already 0.';
      }
      f.jeer = F.CHICKEN_JEERS[Math.floor(Math.random() * F.CHICKEN_JEERS.length)];
      f.lost = lost;
      f.stage = 'chicken';
      sfxPlay('raspberry');
      go(S.screen);
    };
    return panel(
      h('p', { class: 'kicker', text: `${f.kind === 'dare' ? 'DARE' : 'TRUTH'} for ${who}` }),
      h('p', { class: 'big-text forfeit-text', text: f.text }),
      h('div', { class: 'choice-row' },
        btn('Done ✓', () => onDone(), { big: true, variant: 'gold' }),
        btn('Chicken out 🐔', chicken, { variant: 'quiet' })),
    );
  }
  if (f.stage === 'chicken') {
    return panel(
      h('p', { class: 'big-text chicken-jeer', text: f.jeer }),
      h('p', { class: 'note', text: f.lost }),
      btn('Continue', () => onDone(), { big: true, variant: 'gold' }),
    );
  }
  return panel(h('p', { class: 'note', text: 'Forfeit finished.' }));
}

function forfeitView() {
  return forfeitCard(S.forfeit, () => { S.forfeit = null; go('score'); });
}

// ------------------------------------------------------------------ 9. scoreboard
function scoreView() {
  const g = S.game;
  const isParty = g.state.mode === PARTY;
  const rows = F.scoreboard(g, S.history).map((p) => h('tr', {},
    h('th', { scope: 'row', text: p.name }),
    isParty ? h('td', { text: String(p.con) }) : null,
    isParty ? h('td', { text: String(p.chips) }) : h('td', { text: String(p.points) }),
    h('td', { text: p.avgStress === null ? '—' : p.avgStress.toFixed(2) }),
  ));
  const over = g.state.round + 1 >= g.state.totalRounds;
  return panel(
    h('p', { class: 'kicker', text: `Turn ${g.state.round + 1} of ${g.state.totalRounds} complete` }),
    h('h2', { 'data-focus': '', tabindex: '-1', text: 'Scoreboard' }),
    isParty
      ? h('p', { class: 'pot-big', 'aria-live': 'polite', text: `POT: ${g.state.pot} chip${g.state.pot === 1 ? '' : 's'}` })
      : h('p', { class: 'note', text: 'Set-Up: the setter orders the hot seat. Points, one winner.' }),
    h('table', { class: 'scores' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col', text: 'Player' }),
        isParty ? h('th', { scope: 'col', text: 'CON' }) : null,
        h('th', { scope: 'col', text: isParty ? 'Chips' : 'Points' }),
        h('th', { scope: 'col', text: 'Avg stress' }))),
      h('tbody', {}, rows)),
    btn(over ? 'Final results' : 'Next turn', () => {
      F.advanceRound(g);
      S.turn = null;
      S.judged = null;
      S.res = null;
      S.notice = '';
      S.banner = '';
      if (g.isOver()) stopCamera();
      go(g.isOver() ? 'end' : 'turn');
    }, { big: true, variant: 'gold' }),
  );
}

// The last-placed player's bonus forfeit, shown after the coal (party and set-up, if forfeits are on).
function bonusBlock(results) {
  if (!S.forfeitsOn || S.mode === SOLO) return null;
  const coal = lastPlaceCoal(results.standings, results.winners);
  // A shared coal (a tie for last) has no single bonus forfeit: only one last-placed player gets the button.
  if (!coal || coal.names.length !== 1) return null;
  const name = coal.names[0];
  if (S.bonus) return forfeitCard(S.bonus, () => { S.bonus.stage = 'finished'; go('end'); });
  const idx = S.game.state.players.find((p) => p.name === name).index;
  return btn(`Bonus forfeit for ${name}`, () => { S.bonus = { name, idx, stage: 'choose', bonus: true }; go('end'); }, { variant: 'gold' });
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
      : `${names(a.conmen)} wins with ${g.state.players[a.conmen[0]].points} points`;
  const liarLine = a.lieDetectors.length ? names(a.lieDetectors) : (isParty ? 'The Machine did the detecting' : 'Nobody');
  const coldLine = a.coldest === null ? 'No readings yet' : playerName(a.coldest);
  const shareText = [
    'Santa’s Subterfuge',
    `Biggest Conman: ${conmanLine}`,
    `Human Lie Detector: ${liarLine}`,
    `Coldest Blood: ${coldLine}`,
    'The Machine measures stress, not lies.',
  ].join('\n');
  const copy = h('p', { class: 'note', role: 'status', text: '' });
  const results = g.results();
  return panel(
    h('h2', { 'data-focus': '', tabindex: '-1', text: 'Final results' }),
    endArtBlock(results.winners, lastPlaceCoal(results.standings, results.winners)),
    bonusBlock(results),
    h('div', { class: 'share-card', 'aria-label': 'Results card' },
      h('p', { class: 'share-title', text: 'Santa’s Subterfuge' }),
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
      Object.assign(S, newGroupDefaults()); // Round 6: a new group re-confirms 18+ and starts with drinking off
      S.game = null;
      S.history = [];
      S.used.clear();
      S.baselines = [];
      S.alibiPrompts = [];
      S.forfeit = null;
      S.bonus = null;
      go('setup');
    }, { big: true, variant: 'gold' }),
  );
}

// ------------------------------------------------------------------ solo (Mode 3)
function soloAskView() {
  const solo = S.solo;
  if (solo.state.phase === 'between') {
    const asked = solo.begin();
    S.question = pickQuestion(S.pack === NAUGHTY_PACK_ID ? NAUGHTY_PACK_ID : asked.pack, Math.random, S.used);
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
  const art = soloEndArt(rankFor(r.score));
  return panel(
    h('h2', { 'data-focus': '', tabindex: '-1', text: 'Interrogation over' }),
    h('div', { class: 'art-row' }, h('img', { class: art.kind === 'win' ? 'art-win' : 'art-lose', src: art.src, alt: '', loading: 'lazy', decoding: 'async' })),
    h('div', { class: 'share-card', 'aria-label': 'Solo results' },
      h('p', { class: 'share-title', text: 'Santa’s Subterfuge: Interrogation' }),
      h('p', { class: 'award' }, h('span', { class: 'award-label', text: 'Score' }), h('span', { text: String(r.score) })),
      h('p', { class: 'award' }, h('span', { class: 'award-label', text: 'Best streak' }), h('span', { text: String(r.bestStreak) })),
      h('p', { class: 'award' }, h('span', { class: 'award-label', text: 'Rank' }), h('span', { text: rankFor(r.score) })),
      h('p', { class: 'honesty', text: 'The Machine measures stress, not lies.' }),
    ),
    h('p', { class: 'big-text', text: `Personal best on this device: ${Math.max(r.score, best ?? 0)}${newBest ? ' (new best!)' : ''}` }),
    h('p', { class: 'big-text', text: calm }),
    btn('Play again', () => {
      stopCamera();
      Object.assign(S, newGroupDefaults());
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
  const mode = S.game.state.mode;
  const isParty = mode === PARTY;
  // Until the drumroll opens, the strip shows the standings from before the resolve (pre-reveal snapshot rule).
  const frozen = S.screen === 'reveal' && S.lbSnapshot;
  const rows = frozen ? S.lbSnapshot.rows : F.standingsRows(S.game);
  const prev = S.lbPrev || { order: [], scores: {} };
  const scoreKey = isParty ? 'con' : 'points';
  const items = rows.map((row, i) => {
    const before = prev.scores[row.name];
    const scored = !!before && row[scoreKey] > before[scoreKey];
    const prevIdx = prev.order.indexOf(row.name);
    const moved = prevIdx >= 0 && prevIdx !== i;
    const li = h('li', { class: `lb-row${scored ? ' pulse' : ''}`, ...(moved ? { 'data-flip': '' } : {}) },
      h('span', { class: 'lb-name', text: row.name }),
      isParty ? h('span', { class: 'lb-con', text: `CON ${row.con}` }) : h('span', { class: 'lb-con', text: `${row.points} pts` }),
      isParty ? h('span', { class: 'lb-chips', text: `${row.chips} chip${row.chips === 1 ? '' : 's'}` }) : null);
    if (moved) li.style.transform = `translateY(${(prevIdx - i) * ROW_PX}px)`;
    return li;
  });
  S.lbPrev = {
    order: rows.map((r) => r.name),
    scores: Object.fromEntries(rows.map((r) => [r.name, { con: r.con, chips: r.chips, points: r.points }])),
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
  turn: turnView,
  hot: () => hotSeatView(false),
  reveal: revealView,
  'reveal-open': revealOpenView,
  forfeit: forfeitView,
  adults: adultsView,
  score: scoreView,
  end: endView,
  'solo-ask': soloAskView,
  'solo-hot': () => hotSeatView(true),
  'solo-reveal': soloRevealView,
  'solo-end': soloEndView,
};

// Unlock audio on the first tap (never before one), and a soft click on every button except the sound bar.
bindUnlock(document, sfx); // Round 6: pointerdown, touchend and click (iPhone needs a click or touchend too)
document.addEventListener('click', (e) => {
  const b = e.target && e.target.closest ? e.target.closest('button') : null;
  if (b && !(b.closest && b.closest('#sound-bar'))) sfxPlay('click');
}, true);
mountSoundBar();

go('title');
