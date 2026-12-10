// src/snow.js — Round 5: gentle snowfall behind the title panel. One canvas, requestAnimationFrame, pointer-events none.
// Pure pieces (flakeCount, makeFlakes, stepFlakes) and an injected lifecycle (startSnow) so node can test the
// start and stop rules without a DOM. Stop is idempotent. Pauses while the page is hidden. Reduced motion: a few
// flakes, drawn once, no animation.

export const MIN_FLAKES = 40;
export const MAX_FLAKES = 60;
export const REDUCED_FLAKES = 6;

// Flake count for a viewport: about one flake per 22,000 CSS pixels, clamped to 40-60 (phones stay light).
export function flakeCount(width, height) {
  const n = Math.round((width * height) / 22000);
  return Math.min(MAX_FLAKES, Math.max(MIN_FLAKES, n));
}

// Flakes in unit coordinates (0 to 1). Varied size, speed and drift; some glow.
export function makeFlakes(count, rng = Math.random) {
  const flakes = [];
  for (let i = 0; i < count; i++) {
    flakes.push({
      x: rng(),
      y: rng(),
      r: 0.8 + rng() * 2.2,
      vy: 0.02 + rng() * 0.04,      // unit heights per second
      sway: 0.01 + rng() * 0.03,    // horizontal drift amplitude
      phase: rng() * Math.PI * 2,
      glow: rng() < 0.3,
    });
  }
  return flakes;
}

// One step of dt seconds. Flakes that fall off the bottom return to the top at a new x.
export function stepFlakes(flakes, dt, rng = Math.random) {
  for (const f of flakes) {
    f.phase += dt;
    f.y += f.vy * dt;
    f.x += Math.sin(f.phase) * f.sway * dt;
    if (f.x < 0) f.x += 1;
    if (f.x > 1) f.x -= 1;
    if (f.y > 1) {
      f.y -= 1;
      f.x = rng();
    }
  }
  return flakes;
}

// Starts the snow. deps are injected: makeCanvas() returns a canvas-like object (getContext, width, height, remove);
// raf(cb) returns an id; caf(id) cancels it; addVisibilityListener(fn) returns an unsubscribe; isHidden() is a boolean.
// Returns { canvas, stop() }. stop() is idempotent and cancels any pending frame and removes the canvas.
export function startSnow({
  makeCanvas,
  raf,
  caf,
  width = 360,
  height = 640,
  dpr = 1,
  reduced = false,
  rng = Math.random,
  addVisibilityListener = () => () => {},
  isHidden = () => false,
}) {
  const canvas = makeCanvas();
  const ctx = canvas.getContext('2d');
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const flakes = makeFlakes(reduced ? REDUCED_FLAKES : flakeCount(width, height), rng);
  let frame = null;
  let last = null;
  let stopped = false;

  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    for (const f of flakes) {
      ctx.beginPath();
      ctx.fillStyle = f.glow ? 'rgba(200, 250, 255, 0.9)' : 'rgba(253, 248, 234, 0.8)';
      ctx.shadowBlur = f.glow ? 8 : 0;
      ctx.shadowColor = 'rgba(160, 240, 255, 0.9)';
      ctx.arc(f.x * width, f.y * height, f.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function tick(now) {
    frame = null;
    if (stopped) return;
    const dt = last === null ? 0 : Math.min(0.1, (now - last) / 1000);
    last = now;
    stepFlakes(flakes, dt, rng);
    draw();
    if (!isHidden()) frame = raf(tick);
  }

  const unsubscribe = addVisibilityListener(() => {
    if (stopped || reduced) return;
    if (isHidden()) {
      if (frame !== null) { caf(frame); frame = null; }
    } else if (frame === null) {
      last = null;
      frame = raf(tick);
    }
  });

  draw();
  if (!reduced) frame = raf(tick);

  return {
    canvas,
    stop() {
      if (stopped) return;
      stopped = true;
      if (frame !== null) caf(frame);
      frame = null;
      unsubscribe();
      if (typeof canvas.remove === 'function') canvas.remove();
    },
  };
}
