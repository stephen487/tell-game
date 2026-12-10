// src/signals.js — L-SIG. Camera signals for the Machine (blink, head, latency, pulse).
// No video or frames leave the device. The only network calls are the pinned MediaPipe
// library (cdn.jsdelivr.net) and the FaceLandmarker model file (storage.googleapis.com, see SIG_LOG.md).
// Pure helpers are exported for node tests; the MediaPipe import happens only inside start().

export const MP_VERSION = '0.10.35';
export const MP_BUNDLE_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/vision_bundle.mjs`;
export const MP_WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`;
export const MP_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// MediaPipe face mesh landmark indices (478-point mesh).
export const LM = {
  EYE_L: [33, 160, 158, 133, 153, 144], // p1..p6 (p1 and p4 are the corners)
  EYE_R: [362, 385, 387, 263, 373, 380],
  LIP_TOP: 13,
  LIP_BOTTOM: 14,
  FACE_TOP: 10,
  FACE_CHIN: 152,
  NOSE: 1,
  IOD_L: 33,
  IOD_R: 263,
  FOREHEAD: [10, 109, 338], // ASSUMED placement for rPPG patch
  CHEEK_L: 50,              // ASSUMED placement for rPPG patch
  CHEEK_R: 280,
};

// All thresholds here are ASSUMED (untuned on real faces) unless noted.
export const CFG = {
  fps: 30,
  bandLo: 0.7,            // Hz, pulse band-pass (SPEC)
  bandHi: 3.0,
  pulseWindowMs: 10000,   // sliding POS window (SPEC ~10 s)
  pulseMinMs: 8000,       // minimum span before a pulse estimate is attempted
  pulseMinQuality: 0.5,   // ASSUMED: quality below this => pulse z is null (weight 0)
  pulseMinSamples: 3,     // ASSUMED: calibration pulse samples needed for a baseline
  lipOpenDelta: 0.04,     // ASSUMED: mouth-open onset = lip ratio above calibrated rest + this
  blinkEarRatio: 0.75,    // ASSUMED: closed when EAR < ratio * calibrated median open EAR
  blinkMinFrames: 2,      // ASSUMED: at least 2 frames under threshold counts as a blink
  chunkMs: 1000,          // calibration is split into 1 s chunks: a 25 s read gives ~25 blink/head samples
  latencyCapMs: 15000,    // SPEC: answer up to 15 s; no onset => latency capped here
  latencyPriorStd: 400,   // ASSUMED: latency baseline has one sample; use this as its std
  retentionMs: 90000,     // rolling buffer length (must cover calibration + pulse windows)
  // Guarded std floors (used as minStd in zscore).
  floors: { blink: 0.1, head: 0.002, latency: 150, pulse: 2 },
};

// ---------- small numeric helpers ----------

export function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function mean(a) {
  if (!a.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s / a.length;
}

export function std(a) {
  if (a.length < 2) return 0;
  const m = mean(a);
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
  return Math.sqrt(s / a.length);
}

export function percentile(a, q) {
  if (!a.length) return NaN;
  const s = Array.from(a).sort((x, y) => x - y);
  const idx = Math.min(s.length - 1, Math.max(0, Math.round((q / 100) * (s.length - 1))));
  return s[idx];
}

// z-score against a baseline. std is guarded: std below minStd is raised to minStd, so a
// near-constant calibration cannot blow a z-score up to infinity.
export function zscore(x, m, s, minStd = 1e-6) {
  const sd = Number.isFinite(s) ? Math.max(s, minStd) : minStd;
  return (x - m) / sd;
}

// Eye aspect ratio. p = six {x,y} points in order p1..p6 (p1, p4 = eye corners).
export function ear(p) {
  const horiz = 2 * dist(p[0], p[3]);
  if (horiz <= 0) return 0;
  return (dist(p[1], p[5]) + dist(p[2], p[4])) / horiz;
}

// Count closures: a blink is a run of at least minFrames samples below thr.
export function countBlinks(earSeries, thr, minFrames = CFG.blinkMinFrames) {
  let count = 0;
  let run = 0;
  for (let i = 0; i < earSeries.length; i++) {
    if (earSeries[i] < thr) {
      run++;
      if (run === minFrames) count++;
    } else {
      run = 0;
    }
  }
  return count;
}

// ---------- FFT (radix-2, in place) ----------

function nextPow2(n) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < half; j++) {
        const a = i + j;
        const b = a + half;
        const vr = re[b] * cr - im[b] * ci;
        const vi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - vr; im[b] = im[a] - vi;
        re[a] += vr; im[a] += vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
}

// Ideal FFT band-pass (zero-padded, mean removed). Keeps only lo..hi Hz.
export function bandpass(x, fs, lo = CFG.bandLo, hi = CFG.bandHi) {
  const n = x.length;
  const out = new Float64Array(n);
  if (n < 4) return out;
  const m = mean(x);
  const N = nextPow2(n) * 4;
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let i = 0; i < n; i++) re[i] = x[i] - m;
  fft(re, im, false);
  for (let k = 0; k < N; k++) {
    const f = (k <= N / 2 ? k : k - N) * fs / N;
    const af = Math.abs(f);
    if (af < lo || af > hi) { re[k] = 0; im[k] = 0; }
  }
  fft(re, im, true);
  for (let i = 0; i < n; i++) out[i] = re[i];
  return out;
}

// Dominant frequency of a (band-passed) signal. Peak is searched over all positive
// frequencies, so the band-pass must already have removed out-of-band energy.
// quality = peak prominence against the mean power inside the pulse band, mapped to 0..1.
// Pure noise gives low quality; a clean periodic signal gives high quality.
export function bpmFromSignal(x, fs) {
  const n = x.length;
  if (n < 8) return { bpm: 0, quality: 0, freq: 0, prominence: 0 };
  const m = mean(x);
  const N = nextPow2(n) * 4;
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let i = 0; i < n; i++) re[i] = x[i] - m;
  fft(re, im, false);
  const half = N / 2;
  let peakK = -1;
  let peakP = -1;
  let bandSum = 0;
  let bandCount = 0;
  for (let k = 1; k < half; k++) {
    const p = re[k] * re[k] + im[k] * im[k];
    const f = (k * fs) / N;
    if (p > peakP) { peakP = p; peakK = k; }
    if (f >= CFG.bandLo && f <= CFG.bandHi) { bandSum += p; bandCount++; }
  }
  if (peakK < 0 || bandCount === 0) return { bpm: 0, quality: 0, freq: 0, prominence: 0 };
  const freq = (peakK * fs) / N;
  const bandMean = bandSum / bandCount;
  const prominence = peakP / (bandMean + 1e-12);
  const inBand = freq >= CFG.bandLo && freq <= CFG.bandHi;
  const quality = inBand ? Math.min(1, Math.max(0, (prominence - 5) / 15)) : 0;
  return { bpm: freq * 60, quality, freq, prominence };
}

// POS (Wang et al. 2017) on mean RGB traces. Returns {bpm, quality, freq}.
export function posPulse(R, G, B, fs) {
  const n = R.length;
  if (n < 8 || G.length !== n || B.length !== n) return { bpm: 0, quality: 0, freq: 0, prominence: 0 };
  const mr = mean(R);
  const mg = mean(G);
  const mb = mean(B);
  const S1 = new Float64Array(n);
  const S2 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const rn = R[i] / mr;
    const gn = G[i] / mg;
    const bn = B[i] / mb;
    S1[i] = gn - bn;
    S2[i] = -2 * rn + gn + bn;
  }
  const s2 = std(S2);
  const alpha = s2 > 1e-12 ? std(S1) / s2 : 0;
  const H = new Float64Array(n);
  for (let i = 0; i < n; i++) H[i] = S1[i] + alpha * S2[i];
  const Hbp = bandpass(H, fs);
  return bpmFromSignal(Hbp, fs);
}

// Deterministic PRNG (mulberry32) for the fake source.
export function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- per-frame features from landmarks ----------

// lm: array of {x,y} in PIXELS (already scaled by video width/height).
export function frameFeatures(lm) {
  const eyeL = ear(LM.EYE_L.map((i) => lm[i]));
  const eyeR = ear(LM.EYE_R.map((i) => lm[i]));
  const faceH = dist(lm[LM.FACE_TOP], lm[LM.FACE_CHIN]);
  const lip = faceH > 0 ? dist(lm[LM.LIP_TOP], lm[LM.LIP_BOTTOM]) / faceH : 0;
  return {
    ear: (eyeL + eyeR) / 2,
    lip,
    nose: { x: lm[LM.NOSE].x, y: lm[LM.NOSE].y },
    iod: dist(lm[LM.IOD_L], lm[LM.IOD_R]),
  };
}

// ---------- feature extraction over a window of samples ----------
// sample: {t, ear, lip, nose:{x,y}, iod, head, r, g, b}; head = nose move / iod, per frame.

function between(samples, t0, t1) {
  return samples.filter((s) => s.t >= t0 && s.t <= t1);
}

function pulseFrom(samples) {
  if (samples.length < 8) return { bpm: 0, quality: 0, freq: 0, prominence: 0, spanMs: 0 };
  const spanMs = samples[samples.length - 1].t - samples[0].t;
  const fs = spanMs > 0 ? ((samples.length - 1) * 1000) / spanMs : CFG.fps;
  const r = posPulse(samples.map((s) => s.r), samples.map((s) => s.g), samples.map((s) => s.b), fs);
  return { ...r, spanMs };
}

// Baseline from a calibration window [t0, t1] of samples.
export function computeBaseline(samples, t0, t1) {
  const win = between(samples, t0, t1).filter((s) => s.ear !== undefined);
  if (win.length < 10) return { calibrated: false, reason: 'not enough face frames' };

  const earOpen = percentile(win.map((s) => s.ear), 50);
  const earThr = CFG.blinkEarRatio * earOpen;
  const lipRest = percentile(win.map((s) => s.lip), 10);
  const lipThr = lipRest + CFG.lipOpenDelta;

  const blinkRates = [];
  const headMeans = [];
  for (let c = t0; c < t1; c += CFG.chunkMs) {
    const chunk = win.filter((s) => s.t >= c && s.t < c + CFG.chunkMs);
    if (chunk.length < 10) continue;
    const span = (chunk[chunk.length - 1].t - chunk[0].t) / 1000 || CFG.chunkMs / 1000;
    blinkRates.push(countBlinks(chunk.map((s) => s.ear), earThr) / span);
    headMeans.push(mean(chunk.slice(1).map((s) => s.head)));
  }

  const onset = win.find((s) => s.lip > lipThr);
  const pulseBpms = [];
  for (let tt = t0 + CFG.pulseMinMs; tt <= t1; tt += 1000) {
    const p = pulseFrom(between(samples, tt - CFG.pulseWindowMs, tt));
    if (p.spanMs >= CFG.pulseMinMs && p.quality >= CFG.pulseMinQuality) pulseBpms.push(p.bpm);
  }

  return {
    calibrated: true,
    earOpen,
    earThr,
    lipRest,
    lipThr,
    blink: { mean: mean(blinkRates), std: std(blinkRates), n: blinkRates.length },
    head: { mean: mean(headMeans), std: std(headMeans), n: headMeans.length },
    // One sample only: onset from calibration start. Weak baseline, see SIG_LOG.
    latency: onset ? { mean: onset.t - t0, std: CFG.latencyPriorStd, n: 1 } : null,
    pulse: pulseBpms.length >= CFG.pulseMinSamples
      ? { mean: mean(pulseBpms), std: std(pulseBpms), n: pulseBpms.length }
      : null,
  };
}

// z-scores for one answer's raw features against a calibrated baseline. null when uncalibrated.
export function zFromRaw(raw, baseline) {
  if (!baseline || !baseline.calibrated) return null;
  return {
    blink: zscore(raw.blinkRate, baseline.blink.mean, baseline.blink.std, CFG.floors.blink),
    head: zscore(raw.headMove, baseline.head.mean, baseline.head.std, CFG.floors.head),
    latency: baseline.latency
      ? zscore(raw.latencyMs, baseline.latency.mean, baseline.latency.std, CFG.floors.latency)
      : null,
    pulse: baseline.pulse && raw.pulseQuality >= CFG.pulseMinQuality
      ? zscore(raw.bpm, baseline.pulse.mean, baseline.pulse.std, CFG.floors.pulse)
      : null,
  };
}

// Round 4 warm-up: a baseline from three answered warm-up questions instead of a read sentence.
// windows: [{t0, t1}] from endAnswer(). Each warm-up answer is re-featured with the calibrated thresholds,
// so its readings match a live answer. Needs three readings with a face. Returns {baseline, readings}
// where readings are [{ z, pulseQuality }] (z against this baseline) for seeding the Machine's history.
export function warmupBaseline(samples, windows) {
  const win = samples.filter((x) => x.ear !== undefined && windows.some((w) => x.t >= w.t0 && x.t <= w.t1));
  if (windows.length < 3 || win.length < 10) return { baseline: { calibrated: false, reason: 'not enough face frames' }, readings: [] };
  const earOpen = percentile(win.map((x) => x.ear), 50);
  const earThr = CFG.blinkEarRatio * earOpen;
  const lipRest = percentile(win.map((x) => x.lip), 10);
  const lipThr = lipRest + CFG.lipOpenDelta;
  const raws = windows.map((w) => windowFeatures(samples, w.t0, w.t1, earThr, lipThr));
  const blink = raws.map((r) => r.blinkRate);
  const head = raws.map((r) => r.headMove);
  const lat = raws.map((r) => r.latencyMs);
  const pulseOk = raws.filter((r) => r.pulseQuality >= CFG.pulseMinQuality).map((r) => r.bpm);
  const baseline = {
    calibrated: true,
    warmup: true,
    earOpen,
    earThr,
    lipRest,
    lipThr,
    blink: { mean: mean(blink), std: std(blink), n: blink.length },
    head: { mean: mean(head), std: std(head), n: head.length },
    latency: { mean: mean(lat), std: std(lat), n: lat.length },
    pulse: pulseOk.length >= 2 ? { mean: mean(pulseOk), std: std(pulseOk), n: pulseOk.length } : null,
  };
  const readings = raws.map((r) => ({ z: zFromRaw(r, baseline), pulseQuality: r.pulseQuality }));
  return { baseline, readings };
}

// Features for one answer window [t0, end]. Pulse uses the last ~10 s up to end.
export function answerFeatures(samples, t0, baseline) {
  const earThr = baseline && baseline.calibrated ? baseline.earThr : 0.2;
  const lipThr = baseline && baseline.calibrated ? baseline.lipThr : 0.05;
  return windowFeatures(samples, t0, Infinity, earThr, lipThr);
}

// The same per-answer features over [t0, t1] with explicit thresholds. Warm-up readings use this so they
// are computed exactly as a live answer is, once the calibrated thresholds are known.
export function windowFeatures(samples, t0, t1, earThr, lipThr) {
  const ans = between(samples, t0, t1);
  const end = ans.length ? ans[ans.length - 1].t : t0;
  const durSec = Math.max(0.001, (end - t0) / 1000);

  const blinkRate = countBlinks(ans.map((s) => s.ear), earThr) / durSec;
  const heads = ans.slice(1).map((s) => s.head);
  const headMove = heads.length ? mean(heads) : 0;
  const onset = ans.find((s) => s.lip > lipThr);
  const latencyMs = onset ? onset.t - t0 : CFG.latencyCapMs;
  const p = pulseFrom(between(samples, end - CFG.pulseWindowMs, end));
  return {
    durSec,
    blinkRate,
    headMove,
    latencyMs,
    bpm: p.bpm,
    pulseQuality: p.spanMs >= CFG.pulseMinMs ? p.quality : 0,
  };
}

// Live stress from the last ~2 s of real frames, against the calibrated baseline. Pure.
// Same weighting as the verdict (game.js machineVerdict): mean of the available z-scores.
// Returns null until there are enough frames or no baseline.
export const LIVE_WINDOW_MS = 2000;
export function liveStressFrom(samples, baseline, t0, tNow) {
  if (!baseline || !baseline.calibrated) return null;
  const win = samples.filter((s) => s.t >= tNow - LIVE_WINDOW_MS && s.t <= tNow && s.ear !== undefined);
  if (win.length < 10) return null;
  const spanSec = Math.max(0.5, (win[win.length - 1].t - win[0].t) / 1000);
  const blinkRate = countBlinks(win.map((s) => s.ear), baseline.earThr) / spanSec;
  const headMove = mean(win.slice(1).map((s) => s.head));
  const z = {
    blink: zscore(blinkRate, baseline.blink.mean, baseline.blink.std, CFG.floors.blink),
    head: zscore(headMove, baseline.head.mean, baseline.head.std, CFG.floors.head),
    latency: null,
    pulse: null,
  };
  const onset = samples.find((s) => s.t >= t0 && s.lip > baseline.lipThr);
  if (onset && baseline.latency) z.latency = zscore(onset.t - t0, baseline.latency.mean, baseline.latency.std, CFG.floors.latency);
  const p = pulseFrom(between(samples, tNow - CFG.pulseWindowMs, tNow));
  if (baseline.pulse && p.spanMs >= CFG.pulseMinMs && p.quality >= CFG.pulseMinQuality) {
    z.pulse = zscore(p.bpm, baseline.pulse.mean, baseline.pulse.std, CFG.floors.pulse);
  }
  const used = SIGNALS_LIVE.map((k) => z[k]).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const stress = used.length ? mean(used) : 0;
  return { stress, z, blinkRate, headMove };
}
const SIGNALS_LIVE = ['blink', 'head', 'latency', 'pulse'];

// ---------- the module ----------

export function createSignals({ video = null, fake = false, seed = 1, fps = CFG.fps } = {}) {
  const listeners = [];
  let samples = [];
  let running = false;
  let baseline = null;
  let answerT0 = null;
  let answerIndex = 0;
  let liveSmoothed = null;
  let fakeLiveTick = 0;
  let warmupAnswer = false;
  let script = null;

  // Fake source state.
  const rng = makeRng(seed);
  const gauss = () => {
    const u = Math.max(1e-12, rng());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
  };
  let fakeNow = 0;
  let fakeBlinkLeft = 0;
  let fakeNoseX = 0;
  let fakeNoseY = 0;

  // Real source state.
  let landmarker = null;
  let stream = null;
  let rafId = null;
  let lastVideoTime = -1;
  let canvas = null;
  let ctx = null;

  function now() {
    return fake ? fakeNow : performance.now();
  }

  function emit(sample) {
    if (sample.head === undefined) sample.head = 0;
    const prev = samples.length ? samples[samples.length - 1] : null;
    if (prev && prev.nose && sample.nose) {
      sample.head = dist(prev.nose, sample.nose) / (sample.iod || 1);
    }
    samples.push(sample);
    const cutoff = sample.t - CFG.retentionMs;
    while (samples.length && samples[0].t < cutoff) samples.shift();
    for (const cb of listeners) cb(sample);
  }

  // Scripted fake frame. Calm answers vs nervous answers differ in blink rate, head
  // motion, mouth-open latency and pulse, so the same feature code can be checked end to end.
  function fakeFrame(tRel) {
    const s = script;
    if (fakeBlinkLeft === 0 && rng() < s.blinkPerFrame) fakeBlinkLeft = 4;
    const closed = fakeBlinkLeft > 0;
    if (fakeBlinkLeft > 0) fakeBlinkLeft--;
    const earVal = (closed ? 0.12 : 0.3) + 0.01 * gauss();
    // Calibration reads speak-then-pause in 2 s blocks so the closed-mouth rest level is observed.
    const open = s.kind === 'calib'
      ? tRel >= s.lipOnsetMs && Math.floor(tRel / 2000) % 2 === 0
      : tRel >= s.lipOnsetMs;
    const lipVal = (open ? 0.12 : 0.01) + 0.003 * gauss();
    fakeNoseX = fakeNoseX * 0.98 + s.headSd * gauss();
    fakeNoseY = fakeNoseY * 0.98 + s.headSd * gauss();
    const iod = 60;
    const nose = { x: 320 + fakeNoseX, y: 240 + fakeNoseY };
    const wave = Math.sin((2 * Math.PI * (s.bpm / 60) * tRel) / 1000) * 1.5;
    const n1 = 0.5 * gauss();
    const n2 = 0.5 * gauss();
    const n3 = 0.5 * gauss();
    return {
      t: fakeNow,
      tRel,
      ear: earVal,
      lip: lipVal,
      nose,
      iod,
      r: 120 + 0.6 * wave + n1,
      g: 110 + 1.0 * wave + n2,
      b: 100 + 0.4 * wave + n3,
    };
  }

  function pumpFake(durationMs, s) {
    const count = Math.round((durationMs / 1000) * fps);
    script = s;
    for (let i = 0; i < count; i++) {
      const tRel = (i * 1000) / fps;
      emit(fakeFrame(tRel));
      fakeNow += 1000 / fps;
    }
  }

  function calibrationScript() {
    return { kind: 'calib', blinkPerFrame: 0.25 / fps, headSd: 0.6, lipOnsetMs: 500, bpm: 70 };
  }

  function calmScript() {
    return { blinkPerFrame: 0.25 / fps, headSd: 0.6, lipOnsetMs: 600, bpm: 70 };
  }

  function answerScript(index) {
    const nervous = index % 3 === 2;
    return nervous
      ? { blinkPerFrame: 0.6 / fps, headSd: 2.0, lipOnsetMs: 1400, bpm: 84 }
      : { blinkPerFrame: 0.25 / fps, headSd: 0.6, lipOnsetMs: 600, bpm: 70 };
  }

  // Real camera path ---------------------------------------------------------

  async function loadLandmarker() {
    const vision = await import(/* webpackIgnore: true */ MP_BUNDLE_URL);
    const fileset = await vision.FilesetResolver.forVisionTasks(MP_WASM_URL);
    landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MP_MODEL_URL, delegate: 'GPU' },
      runningMode: 'VIDEO',
      numFaces: 1,
    });
  }

  function samplePatch(cx, cy, half) {
    const x0 = Math.max(0, Math.round(cx - half));
    const y0 = Math.max(0, Math.round(cy - half));
    const w = Math.max(1, Math.round(2 * half));
    const img = ctx.getImageData(x0, y0, w, w).data;
    let r = 0; let g = 0; let b = 0; let n = 0;
    for (let i = 0; i < img.length; i += 4) { r += img[i]; g += img[i + 1]; b += img[i + 2]; n++; }
    return n ? { r: r / n, g: g / n, b: b / n } : { r: 0, g: 0, b: 0 };
  }

  function processVideoFrame() {
    if (!running || !video) return;
    const W = video.videoWidth;
    const H = video.videoHeight;
    if (!W || !H || video.currentTime === lastVideoTime) return;
    lastVideoTime = video.currentTime;
    if (!canvas) {
      canvas = document.createElement('canvas');
      ctx = canvas.getContext('2d', { willReadFrequently: true });
    }
    canvas.width = W;
    canvas.height = H;
    ctx.drawImage(video, 0, 0, W, H);
    const res = landmarker.detectForVideo(video, performance.now());
    const raw = res.faceLandmarks && res.faceLandmarks[0];
    if (!raw) return;
    const lm = raw.map((p) => ({ x: p.x * W, y: p.y * H }));
    const f = frameFeatures(lm);
    const half = Math.max(3, Math.round(0.05 * f.iod));
    const fh = { x: 0, y: 0 };
    for (const i of LM.FOREHEAD) { fh.x += lm[i].x / LM.FOREHEAD.length; fh.y += lm[i].y / LM.FOREHEAD.length; }
    const patches = [
      samplePatch(fh.x, fh.y, half),
      samplePatch(lm[LM.CHEEK_L].x, lm[LM.CHEEK_L].y, half),
      samplePatch(lm[LM.CHEEK_R].x, lm[LM.CHEEK_R].y, half),
    ];
    emit({
      t: performance.now(),
      ear: f.ear,
      lip: f.lip,
      nose: f.nose,
      iod: f.iod,
      r: mean(patches.map((p) => p.r)),
      g: mean(patches.map((p) => p.g)),
      b: mean(patches.map((p) => p.b)),
    });
  }

  function loop() {
    if (!running) return;
    processVideoFrame();
    rafId = requestAnimationFrame(loop);
  }

  // Public API -------------------------------------------------------------

  return {
    async start() {
      if (running) return;
      running = true;
      if (fake) return;
      if (!video) throw new Error('createSignals: video element required when fake is false');
      await loadLandmarker();
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480, facingMode: 'user' },
        audio: false,
      });
      video.srcObject = stream;
      await video.play();
      rafId = requestAnimationFrame(loop);
    },

    stop() {
      running = false;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
      if (stream) {
        for (const tr of stream.getTracks()) tr.stop();
        stream = null;
      }
      if (video) video.srcObject = null;
      if (landmarker) { landmarker.close(); landmarker = null; }
    },

    // One camera, many players: the next answer is scored against this baseline.
    // ui.js calls this with each hot seat's own calibration before their answer.
    useBaseline(b) {
      baseline = b || null;
    },

    // Round 4: builds the baseline and the Machine's seed readings from the warm-up answers' windows.
    warmupBaseline(windows) {
      const out = warmupBaseline(samples, windows);
      if (out.baseline.calibrated) baseline = out.baseline;
      return out;
    },

    // Records the calm baseline over ms. Resolves with the baseline object.
    async calibrate(ms) {
      const t0 = now();
      if (fake) {
        pumpFake(ms, calibrationScript());
      } else {
        await new Promise((resolve) => setTimeout(resolve, ms));
      }
      const t1 = now();
      baseline = computeBaseline(samples, t0, t1);
      return baseline;
    },

    beginAnswer({ warmup = false } = {}) {
      answerT0 = now();
      answerIndex++;
      liveSmoothed = null;
      warmupAnswer = warmup;
    },

    // Smoothed instantaneous stress for the hot-seat meter. null when there is no answer, no baseline, or too few frames.
    // Fake mode: a scripted wobble, so the meter moves without a camera.
    liveStress() {
      if (answerT0 === null) return null;
      if (fake) {
        fakeLiveTick += 1;
        const w = Math.sin(fakeLiveTick * 0.35);
        const raw = { stress: 1.4 * w, z: { blink: 1.6 * w, head: 0.4 * w, latency: null, pulse: null }, blinkRate: 0, headMove: 0 };
        liveSmoothed = liveSmoothed === null ? raw.stress : 0.3 * raw.stress + 0.7 * liveSmoothed;
        return { ...raw, stress: liveSmoothed };
      }
      const raw = liveStressFrom(samples, baseline, answerT0, performance.now());
      if (!raw) return null;
      liveSmoothed = liveSmoothed === null ? raw.stress : 0.3 * raw.stress + 0.7 * liveSmoothed;
      return { ...raw, stress: liveSmoothed };
    },

    // Returns z-scores vs baseline (null when a signal is unavailable) plus raw values.
    endAnswer() {
      if (answerT0 === null) throw new Error('endAnswer called before beginAnswer');
      if (fake) {
        // Fake answers last 10 s and the answer's script depends on how many answers came before.
        const index = answerIndex - 1;
        const s = warmupAnswer ? calmScript() : answerScript(index);
        script = s;
        fakeNow = answerT0;
        pumpFake(CFG.pulseWindowMs, s);
      }
      const t0 = answerT0;
      const raw = answerFeatures(samples, answerT0, baseline);
      answerT0 = null;
      const calibrated = !!(baseline && baseline.calibrated);
      const z = calibrated ? zFromRaw(raw, baseline) : null;
      const t1 = samples.length ? samples[samples.length - 1].t : t0;
      return {
        z,
        window: { t0, t1 },
        pulseQuality: raw.pulseQuality,
        calibrated,
        raw: {
          blinkRate: raw.blinkRate,
          headMove: raw.headMove,
          latencyMs: raw.latencyMs,
          bpm: raw.bpm,
          durSec: raw.durSec,
        },
      };
    },

    onFrame(cb) {
      listeners.push(cb);
      return () => {
        const i = listeners.indexOf(cb);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
  };
}
