// src/celebrate.js — Round 4 fix 3: celebrations on the result screens only. Original art: inline SVG, CSS and divs.
// No images, no network, no copyrighted characters. Every effect is at most 3 s, is removed at 3 s, and is removed
// by a tap. Animations use CSS transforms and opacity only. Reduced motion gets a static banner.
//
// The trigger rules are pure (celebrationFor, pickEffects) and tested in test/celebrate.test.js.
// The DOM part (playCelebration, cancelCelebration) is used by ui.js and never runs in node.

export const EFFECTS = ['tree', 'reindeer', 'sleigh', 'elves', 'streamers', 'tinsel', 'snow'];
export const DURATION_MS = 3000;

// Result screens only. Private screens (pass, hand, secret, choice, solo ask, call pass, hot seat) never celebrate,
// and the reveal is not a result screen until its drumroll has opened (reveal-open), so nothing leaks early.
export const RESULT_SCREENS = new Set(['reveal-open', 'score', 'solo-reveal', 'end', 'solo-end']);

// Which tier for a result. outcome is the engine's outcome ('fooled' | 'framed' | 'truth' | 'caught').
//   fooling the Machine (fooled or framed)  -> big
//   the Machine caught nothing (truth read) -> small
//   a caught bluff                          -> none (the Machine won that one)
//   end of game, winner                     -> biggest (solo end: big)
export function celebrationFor({ screen, outcome = null, final = false, solo = false } = {}) {
  if (!RESULT_SCREENS.has(screen)) return null;
  if (final) return { tier: solo ? 'big' : 'biggest' };
  if (screen === 'end' || screen === 'solo-end') return null;
  if (outcome === 'fooled' || outcome === 'framed') return { tier: 'big' };
  if (outcome === 'truth') return { tier: 'small' };
  return null;
}

// How many effects per tier. biggest always includes the tinsel border.
const COUNT = { small: 1, big: 2, biggest: 4 };

// Random distinct effects from the pool (seeded or Math.random via rng). Pure given rng.
export function pickEffects(tier, rng = Math.random) {
  const count = COUNT[tier] || 0;
  if (!count) return [];
  const pool = EFFECTS.filter((e) => e !== 'tinsel');
  const picked = [];
  if (tier === 'biggest') picked.push('tinsel');
  while (picked.length < count) {
    const i = Math.floor(rng() * pool.length);
    const e = pool[i];
    pool.splice(i, 1);
    picked.push(e);
  }
  return picked;
}

// ---------- Round 5: art (assets/art, 512 px webp on black, shown with mix-blend-mode: screen) ----------
// Paths are relative ("assets/art/x.webp") because the site is served from a subfolder.
export const ART_DIR = 'assets/art/';
export const WIN_ART = ['santa_sleigh', 'reindeer', 'elf', 'tree_burst', 'streamers'];
export const LOSE_ART = ['lose_coal', 'lose_raspberry', 'lose_raspberry_santa', 'lose_santa', 'lose_elves', 'lose_reindeer'];
export const CAPTIONS = ['Coal for you!', 'Pfffbbt!', 'Busted!', 'The elves saw that'];
export const TRIO = 'win_trio';
export const CROWN = 'win_crown';
export const FRAME = 'tinsel_frame';
export const COAL = 'lose_coal';
export const SOLO_SMOOTH_OR_BETTER = ['Smooth Operator', 'Master Conman'];

export function artSrc(name) {
  return ART_DIR + name + '.webp';
}

function pick(list, rng) {
  return list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
}

// Round result art. fooled or framed (the Machine was wrong) -> one win image. caught -> one lose image with a
// caption. truth (nothing caught) -> none. Pure given rng.
export function roundArt(outcome, rng = Math.random) {
  if (outcome === 'fooled' || outcome === 'framed') return { kind: 'win', src: artSrc(pick(WIN_ART, rng)), caption: null };
  if (outcome === 'caught') return { kind: 'lose', src: artSrc(pick(LOSE_ART, rng)), caption: pick(CAPTIONS, rng) };
  return null;
}

// Party and set-up end: every player tied on the last row's score gets a lump of coal (round 6: a tie shares it).
// Score = con, chips and points (party uses con+chips, set-up uses points; the other fields are equal then).
// Nobody gets it when everyone is tied, and winners never do. Pure. Returns { names, src, text } or null.
export function lastPlaceCoal(standings, winners = []) {
  if (!standings || standings.length < 2) return null;
  const last = standings[standings.length - 1];
  const sameScore = (s) => s.con === last.con && s.chips === last.chips && s.points === last.points;
  if (standings.every(sameScore)) return null;
  const names = standings.filter((s) => sameScore(s) && !winners.includes(s.name)).map((s) => s.name);
  if (names.length === 0) return null;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const text = names.length === 1 ? `A lump of coal for ${list}` : `Lumps of coal for ${list}`;
  return { names, src: artSrc(COAL), text };
}

// Solo end: a rank of Smooth Operator or better gets win_trio; below that, lose_coal. rankFor is passed in so this
// module stays free of solo.js.
export function soloEndArt(rankTitle) {
  return SOLO_SMOOTH_OR_BETTER.includes(rankTitle)
    ? { kind: 'win', src: artSrc(TRIO) }
    : { kind: 'lose', src: artSrc(COAL) };
}

// ---------- DOM ----------

const SVG = 'http://www.w3.org/2000/svg';
let active = null;

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

function svg(tag, attrs = {}, parent = null) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (parent) parent.appendChild(n);
  return n;
}

function treeEffect() {
  const wrap = el('div', 'cel cel-tree');
  const s = svg('svg', { viewBox: '0 0 120 160', width: 120, height: 160 }, wrap);
  svg('rect', { x: 52, y: 130, width: 16, height: 24, fill: '#7a4a1e' }, s);
  for (const [y, w] of [[10, 80], [50, 100], [90, 120]]) {
    svg('polygon', { points: `60,${y} ${60 - w / 2},${y + 50} ${60 + w / 2},${y + 50}`, fill: '#1f7a3a' }, s);
  }
  const colours = ['#c8102e', '#d4a017', '#f4f1ea', '#2f6fd0'];
  [[40, 62], [80, 68], [60, 92], [46, 110], [76, 112]].forEach(([x, y], i) => {
    svg('circle', { cx: x, cy: y, r: 5, fill: colours[i % colours.length] }, s);
  });
  for (let i = 0; i < 14; i++) {
    const b = el('span', 'cel-bauble');
    b.style.background = colours[i % colours.length];
    b.style.setProperty('--dx', `${(i % 2 ? 1 : -1) * (30 + ((i * 37) % 90))}px`);
    b.style.setProperty('--dy', `${-40 - ((i * 53) % 110)}px`);
    b.style.animationDelay = `${0.9 + (i % 5) * 0.02}s`;
    wrap.appendChild(b);
  }
  return wrap;
}

function reindeerEffect() {
  const wrap = el('div', 'cel cel-reindeer');
  const s = svg('svg', { viewBox: '0 0 120 90', width: 150, height: 112 }, wrap);
  svg('ellipse', { cx: 52, cy: 56, rx: 30, ry: 16, fill: '#8b5a2b' }, s);
  svg('circle', { cx: 86, cy: 40, r: 12, fill: '#8b5a2b' }, s);
  svg('path', { d: 'M82 30 L74 6 M82 30 L92 8 M76 18 L68 14', stroke: '#5a3a1a', 'stroke-width': 3, fill: 'none' }, s);
  svg('circle', { cx: 97, cy: 42, r: 4, fill: '#e21b1b', class: 'cel-nose' }, s);
  svg('path', { d: 'M30 64 L24 84 M44 66 L40 86 M60 66 L64 86 M72 62 L78 80', stroke: '#5a3a1a', 'stroke-width': 3 }, s);
  return wrap;
}

function sleighEffect() {
  const wrap = el('div', 'cel cel-sleigh');
  const s = svg('svg', { viewBox: '0 0 200 110', width: 200, height: 110 }, wrap);
  svg('path', { d: 'M20 60 Q60 90 120 70 L150 60 L140 92 L30 92 Z', fill: '#b3202a' }, s);
  svg('circle', { cx: 100, cy: 36, r: 14, fill: '#fbd7b5' }, s);
  svg('path', { d: 'M86 30 Q100 6 114 30 Z', fill: '#c8102e' }, s);
  svg('rect', { x: 88, y: 46, width: 24, height: 12, fill: '#f4f1ea' }, s);
  svg('path', { d: 'M18 40 L42 56', stroke: '#7a4a1e', 'stroke-width': 3 }, s);
  svg('circle', { cx: 56, cy: 96, r: 10, fill: 'none', stroke: '#d4a017', 'stroke-width': 4 }, s);
  return wrap;
}

function elvesEffect() {
  const wrap = el('div', 'cel cel-elves');
  const colours = ['#1f7a3a', '#c8102e', '#2f6fd0', '#d4a017'];
  for (let i = 0; i < 4; i++) {
    const s = svg('svg', { viewBox: '0 0 40 60', width: 40, height: 60, class: 'cel-elf' });
    s.style.animationDelay = `${i * 0.15}s`;
    svg('polygon', { points: '20,0 6,28 34,28', fill: colours[i] }, s);
    svg('circle', { cx: 20, cy: 36, r: 9, fill: '#fbd7b5' }, s);
    svg('rect', { x: 12, y: 44, width: 16, height: 14, fill: colours[(i + 1) % 4] }, s);
    wrap.appendChild(s);
  }
  return wrap;
}

function streamersEffect() {
  const wrap = el('div', 'cel cel-streamers');
  const colours = ['#c8102e', '#d4a017', '#2f6fd0', '#1f7a3a', '#f4f1ea'];
  for (let i = 0; i < 24; i++) {
    const s = el('span', 'cel-streamer');
    s.style.left = `${(i * 4.1) % 100}%`;
    s.style.background = colours[i % colours.length];
    s.style.animationDelay = `${(i % 6) * 0.08}s`;
    wrap.appendChild(s);
  }
  for (let i = 0; i < 6; i++) {
    const p = el('span', 'cel-popper');
    p.style.left = `${10 + i * 16}%`;
    p.style.background = colours[i % colours.length];
    p.style.animationDelay = `${i * 0.05}s`;
    wrap.appendChild(p);
  }
  return wrap;
}

function tinselEffect() {
  return el('div', 'cel cel-tinsel');
}

function snowEffect() {
  const wrap = el('div', 'cel cel-snow');
  for (let i = 0; i < 40; i++) {
    const f = el('span', 'cel-flake');
    f.style.left = `${(i * 17) % 100}%`;
    f.style.animationDelay = `${(i % 10) * 0.12}s`;
    f.style.width = f.style.height = `${4 + (i % 4) * 2}px`;
    wrap.appendChild(f);
  }
  return wrap;
}

const BUILDERS = {
  tree: treeEffect, reindeer: reindeerEffect, sleigh: sleighEffect, elves: elvesEffect,
  streamers: streamersEffect, tinsel: tinselEffect, snow: snowEffect,
};

const HEADLINE = {
  biggest: 'Winner! Christmas chaos!',
  big: 'The Machine was fooled!',
  small: 'Nothing caught. Nice poker face.',
};

export function cancelCelebration() {
  if (!active) return;
  clearTimeout(active.timer);
  active.root.remove();
  active = null;
}

// A round-result image: lazy, decorative (alt empty), animated with transform and opacity only.
function artImage(art, reducedMotion) {
  const img = el('img', `cel-art cel-art-${art.kind}${reducedMotion ? ' cel-art-static' : ''}`);
  img.src = art.src;
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  return img;
}

// The welcome screen's film: the elf, Rudolph and Santa blow raspberries, once, then rest on the last picture. Silent by
// itself, because browsers block sound before a tap; the sound is trioSamples in fart.js. MP4 first, for older iPhones.
export const RASPBERRY_FILM = `${ART_DIR}raspberry_trio`;
export function welcomeFilm(reducedMotion = false) {
  const v = el('video', 'welcome-film');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.autoplay = !reducedMotion;
  v.poster = `${RASPBERRY_FILM}.webp`;
  for (const [ext, type] of [['mp4', 'video/mp4'], ['webm', 'video/webm']]) {
    const s = el('source');
    s.src = `${RASPBERRY_FILM}.${ext}`;
    s.type = type;
    v.appendChild(s);
  }
  return v;
}
export function playFilm(v) {
  v.currentTime = 0;
  const p = v.play();
  if (p) p.catch(() => { /* stays on its picture */ });
  return v;
}

// Plays one plan: { tier, art }. tier picks the effects and headline; art is a { kind, src, caption } image.
// A caught bluff has no tier but has a lose image, so either may be present. reducedMotion shows static only.
export function playCelebration(plan, { rng = Math.random, reducedMotion = false } = {}) {
  cancelCelebration();
  if (!plan || (!plan.tier && !plan.art)) return null;
  const root = el('div', 'cel-layer');
  root.setAttribute('role', 'status');
  root.setAttribute('aria-live', 'polite');
  const headline = plan.art && plan.art.kind === 'lose' ? plan.art.caption : HEADLINE[plan.tier];
  root.appendChild(el('p', 'cel-banner', headline));
  if (plan.art) root.appendChild(artImage(plan.art, reducedMotion));
  if (!reducedMotion && plan.tier) {
    for (const name of pickEffects(plan.tier, rng)) root.appendChild(BUILDERS[name]());
  }
  root.addEventListener('click', () => cancelCelebration());
  document.body.appendChild(root);
  active = { root, timer: setTimeout(cancelCelebration, reducedMotion ? 2000 : DURATION_MS) };
  return root;
}

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
