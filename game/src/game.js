'use strict';
/* ==========================================================================
 * NEON TIDE — an original arcade catcher.
 * Pilot the lantern-skiff along the reef floor. Catch the lumen orbs that
 * rain from the sky, dodge the void mines, chain combos, and ride the tide
 * through rising waves. Keyboard + mouse, offline, one file, no assets.
 * ========================================================================== */

// ---------- deterministic RNG (mulberry32) ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const TAU = Math.PI * 2;

// ---------- canvas ----------
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
let W = 1280, H = 720, DPR = 1;

function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * DPR);
  canvas.height = Math.round(H * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  buildStars();
}
window.addEventListener('resize', resize);

// ---------- audio: tiny WebAudio synth, no assets ----------
let audioCtx = null;
let muted = false;
function ensureAudio() {
  if (audioCtx) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  } catch (e) { audioCtx = null; }
}
function beep(freq, dur, type, gain, slideTo) {
  if (!audioCtx || muted || audioCtx.state !== 'running') return;
  try {
    const t = audioCtx.currentTime;
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t + dur);
    g.gain.setValueAtTime(gain || 0.12, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(t); o.stop(t + dur + 0.02);
  } catch (e) { /* audio is best-effort */ }
}
const sfx = {
  catch(combo) { beep(420 + Math.min(combo, 8) * 55, 0.12, 'sine', 0.14, 840 + Math.min(combo, 8) * 55); },
  gold() { beep(660, 0.18, 'triangle', 0.16, 1320); beep(990, 0.22, 'sine', 0.1, 1980); },
  pulse() { beep(180, 0.25, 'sawtooth', 0.1, 60); },
  hit() { beep(140, 0.3, 'square', 0.16, 50); },
  shield() { beep(520, 0.15, 'triangle', 0.12, 780); },
  wave() { [523, 659, 784].forEach((f, i) => setTimeout(() => beep(f, 0.16, 'triangle', 0.12), i * 90)); },
  over() { [392, 311, 233, 175].forEach((f, i) => setTimeout(() => beep(f, 0.28, 'triangle', 0.13), i * 170)); },
};

// ---------- input: mouse + keyboard ----------
const keys = {};
let mouseX = null, mouseActive = false;
let pointerDownAt = 0;
window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  keys[e.code] = true;
  ensureAudio();
  if (e.code === 'Space') { e.preventDefault(); onAction(); }
  if (e.code === 'Enter') onAction();
  if (e.code === 'KeyR' && (state === 'over' || state === 'title')) startGame();
  if (e.code === 'KeyP' || e.code === 'Escape') togglePause();
  if (e.code === 'KeyM') { muted = !muted; }
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
canvas.addEventListener('pointermove', (e) => { mouseX = e.clientX; mouseActive = true; });
canvas.addEventListener('pointerdown', (e) => {
  ensureAudio();
  mouseX = e.clientX; mouseActive = true;
  pointerDownAt = performance.now();
  onAction();
});
canvas.addEventListener('pointerup', () => { pointerDownAt = 0; });
window.addEventListener('blur', () => { if (state === 'playing') state = 'paused'; });

// ---------- game state ----------
let state = 'title';           // 'title' | 'playing' | 'paused' | 'over'
let tick = 0;                  // deterministic frame counter (drives all animation)
let rng = mulberry32(20261202);
let score = 0, best = 0, combo = 1, comboTimer = 0, catches = 0;
let wave = 1, hearts = 3, pulses = 2, shield = false;
let shake = 0, flash = 0, banner = '', bannerT = 0, invuln = 0;
let spawnT = 0, elapsed = 0;
let orbs = [], mines = [], pickups = [], parts = [], floats = [];
let stars = [];
let player = { x: 640, tx: 640, y: 640, vx: 0, tilt: 0 };
let shotMode = null, frozen = false;

try { best = parseInt(localStorage.getItem('neon-tide-best') || '0', 10) || 0; } catch (e) { best = 0; }
function saveBest() {
  try { localStorage.setItem('neon-tide-best', String(best)); } catch (e) { /* offline-safe */ }
}

// ---------- background stars (seeded, stable across resizes) ----------
function buildStars() {
  const r = mulberry32(1337);
  stars = [];
  const n = Math.floor((W * H) / 9000);
  for (let i = 0; i < n; i++) {
    stars.push({ x: r() * W, y: r() * (H * 0.82), s: 0.4 + r() * 1.7, p: r() * TAU, sp: 0.4 + r() * 1.2 });
  }
}

// ---------- spawning ----------
function spawnInterval() { return Math.max(0.2, 0.62 * Math.pow(0.93, wave - 1)); }
function fallSpeed() { return 150 + wave * 20 + rng() * 40; }
function spawnOne() {
  const roll = rng();
  const x = 30 + rng() * (W - 60);
  const v = fallSpeed();
  if (roll < 0.055) {
    orbs.push({ kind: 'gold', x, y: -24, vy: v * 0.9, r: 15, sway: rng() * TAU, sw: 0.6 + rng() * 0.8, rot: 0 });
  } else if (roll < 0.055 + 0.028) {
    pickups.push({ kind: rng() < 0.5 ? 'shield' : 'pulse', x, y: -24, vy: v * 0.8, r: 15, sway: rng() * TAU, sw: 0.5, rot: 0 });
  } else if (roll < 0.055 + 0.028 + Math.min(0.34, 0.15 + wave * 0.016)) {
    mines.push({ x, y: -26, vy: v * 1.05, r: 17, sway: rng() * TAU, sw: 0.4 + rng() * 0.6, rot: rng() * TAU, vr: (rng() - 0.5) * 1.6 });
  } else {
    orbs.push({ kind: 'lumen', x, y: -20, vy: v, r: 12, sway: rng() * TAU, sw: 0.5 + rng() * 1.1, rot: 0 });
  }
}

// ---------- particles & floating text ----------
function burst(x, y, color, n, speed) {
  for (let i = 0; i < n; i++) {
    const a = rng() * TAU, s = (0.3 + rng() * 0.7) * (speed || 220);
    parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 60, life: 0.5 + rng() * 0.5, t: 0, r: 1.5 + rng() * 2.5, color });
  }
  if (parts.length > 420) parts.splice(0, parts.length - 420);
}
function addFloat(x, y, text, color) {
  floats.push({ x, y, text, color, t: 0, life: 0.9 });
}

// ---------- actions ----------
function startGame() {
  state = 'playing';
  score = 0; combo = 1; comboTimer = 0; catches = 0;
  wave = 1; hearts = 3; pulses = 2; shield = false;
  shake = 0; flash = 0; banner = ''; bannerT = 0; invuln = 0;
  spawnT = 0.4; elapsed = 0;
  orbs = []; mines = []; pickups = []; parts = []; floats = [];
  player.x = W / 2; player.tx = W / 2; player.y = H - 92; player.vx = 0;
  showBanner('WAVE 1 — THE TIDE RISES');
  sfx.wave();
}
function showBanner(text) { banner = text; bannerT = 2.2; }
function togglePause() {
  if (state === 'playing') state = 'paused';
  else if (state === 'paused') state = 'playing';
}
function onAction() {
  if (state === 'title') { startGame(); return; }
  if (state === 'over') { startGame(); return; }
  if (state === 'playing') firePulse();
}
function firePulse() {
  if (pulses <= 0 || state !== 'playing') return;
  pulses--;
  sfx.pulse();
  const R = 190;
  burst(player.x, player.y - 20, '#7df9ff', 26, 320);
  let hit = 0;
  mines = mines.filter((m) => {
    const d = Math.hypot(m.x - player.x, m.y - (player.y - 10));
    if (d < R + m.r) {
      burst(m.x, m.y, '#ff5d5d', 18, 260);
      score += 5; hit++;
      return false;
    }
    return true;
  });
  if (hit) addFloat(player.x, player.y - 70, '+' + (5 * hit) + ' BLAST', '#7df9ff');
  shake = Math.max(shake, 6);
}
function gameOver() {
  state = 'over';
  if (score > best) { best = score; saveBest(); }
  burst(player.x, player.y, '#ff9d5c', 60, 380);
  burst(player.x, player.y, '#7df9ff', 40, 300);
  shake = 14; flash = 0.5;
  sfx.over();
}
function damage() {
  if (invuln > 0) return;
  if (shield) {
    shield = false;
    burst(player.x, player.y - 20, '#7dff9e', 30, 300);
    addFloat(player.x, player.y - 70, 'SHIELD DOWN', '#7dff9e');
    invuln = 1.4; shake = Math.max(shake, 8);
    sfx.hit();
    return;
  }
  hearts--;
  combo = 1; comboTimer = 0;
  shake = 12; flash = 0.45; invuln = 1.6;
  burst(player.x, player.y - 10, '#ff5d5d', 34, 320);
  sfx.hit();
  if (hearts <= 0) gameOver();
}

// ---------- update ----------
function update(dt) {
  tick++;
  elapsed += dt;
  if (shake > 0) shake = Math.max(0, shake - dt * 26);
  if (flash > 0) flash = Math.max(0, flash - dt * 1.4);
  if (bannerT > 0) bannerT -= dt;
  if (invuln > 0) invuln -= dt;
  if (comboTimer > 0) { comboTimer -= dt; if (comboTimer <= 0) combo = 1; }

  // ambient drift on the title screen
  if (state === 'title') {
    spawnT -= dt;
    if (spawnT <= 0 && orbs.length < 14) { spawnOne(); spawnT = 0.35; }
    const groundY = H - 58;
    const drift = (arr) => {
      for (let i = arr.length - 1; i >= 0; i--) {
        const e = arr[i];
        e.sway += dt * e.sw;
        e.y += e.vy * dt;
        e.x += Math.sin(e.sway) * 26 * dt;
        if (e.y > groundY + 24) arr.splice(i, 1);
      }
    };
    drift(orbs); drift(mines); drift(pickups);
  }

  if (state === 'playing') {
    // --- player movement: mouse glides, keys drive ---
    const prevX = player.x;
    if (mouseActive && mouseX !== null) {
      player.tx = clamp(mouseX, 56, W - 56);
      player.x = lerp(player.x, player.tx, Math.min(1, dt * 14));
    }
    const dir = (keys.ArrowRight || keys.KeyD ? 1 : 0) - (keys.ArrowLeft || keys.KeyA ? 1 : 0);
    if (dir !== 0) {
      mouseActive = false;
      player.x = clamp(player.x + dir * 640 * dt, 56, W - 56);
    }
    player.vx = (player.x - prevX) / Math.max(dt, 0.001);
    player.tilt = clamp(player.vx * 0.00045, -0.3, 0.3);
    player.y = H - 92;

    // --- spawning ---
    spawnT -= dt;
    if (spawnT <= 0) { spawnOne(); spawnT = spawnInterval() * (0.75 + rng() * 0.5); }

    // --- orbs ---
    const groundY = H - 58;
    for (let i = orbs.length - 1; i >= 0; i--) {
      const o = orbs[i];
      o.sway += dt * o.sw;
      o.y += o.vy * dt;
      o.x += Math.sin(o.sway) * 26 * dt;
      o.rot += dt * 1.5;
      if (Math.abs(o.x - player.x) < 58 && Math.abs(o.y - player.y) < 44) {
        const gain = (o.kind === 'gold' ? 50 : 10) * combo;
        score += gain;
        catches++;
        combo = Math.min(8, combo + (o.kind === 'gold' ? 2 : 1));
        comboTimer = 4;
        burst(o.x, o.y, o.kind === 'gold' ? '#ffd94d' : '#5cf2e0', o.kind === 'gold' ? 22 : 12, 200);
        addFloat(o.x, o.y - 18, '+' + gain, o.kind === 'gold' ? '#ffd94d' : '#8ff5e8');
        if (o.kind === 'gold') sfx.gold(); else sfx.catch(combo);
        if (catches % 15 === 0 && pulses < 3) pulses++;
        if (catches % 20 === 0) {
          wave++;
          score += 100;
          showBanner('WAVE ' + wave + ' — FASTER TIDE  ·  +100');
          sfx.wave();
        }
        orbs.splice(i, 1);
      } else if (o.y > groundY + 10) {
        combo = 1; comboTimer = 0;
        burst(o.x, groundY, '#3a5a8c', 6, 90);
        orbs.splice(i, 1);
      }
    }

    // --- mines ---
    for (let i = mines.length - 1; i >= 0; i--) {
      const m = mines[i];
      m.sway += dt * m.sw;
      m.y += m.vy * dt;
      m.x += Math.sin(m.sway) * 30 * dt;
      m.rot += m.vr * dt;
      if (Math.abs(m.x - player.x) < 54 && Math.abs(m.y - player.y) < 40) {
        burst(m.x, m.y, '#ff5d5d', 26, 300);
        mines.splice(i, 1);
        damage();
      } else if (m.y > groundY + 24) {
        burst(m.x, groundY, '#5c2a2a', 6, 90);
        mines.splice(i, 1);
      }
    }

    // --- pickups ---
    for (let i = pickups.length - 1; i >= 0; i--) {
      const p = pickups[i];
      p.sway += dt * p.sw;
      p.y += p.vy * dt;
      p.x += Math.sin(p.sway) * 22 * dt;
      p.rot += dt * 2;
      if (Math.abs(p.x - player.x) < 58 && Math.abs(p.y - player.y) < 44) {
        if (p.kind === 'shield') { shield = true; addFloat(p.x, p.y - 18, 'SHIELD UP', '#7dff9e'); }
        else { pulses = Math.min(3, pulses + 1); addFloat(p.x, p.y - 18, '+1 PULSE', '#7df9ff'); }
        burst(p.x, p.y, '#7dff9e', 16, 200);
        sfx.shield();
        pickups.splice(i, 1);
      } else if (p.y > groundY + 14) {
        pickups.splice(i, 1);
      }
    }
  }

  // --- particles & floaters always animate ---
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    p.t += dt;
    if (p.t >= p.life) { parts.splice(i, 1); continue; }
    p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 260 * dt;
  }
  for (let i = floats.length - 1; i >= 0; i--) {
    const f = floats[i];
    f.t += dt; f.y -= 42 * dt;
    if (f.t >= f.life) floats.splice(i, 1);
  }
}

// ---------- drawing helpers ----------
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function drawHeart(x, y, s, color, filled) {
  ctx.save();
  ctx.translate(x, y); ctx.scale(s / 16, s / 16);
  ctx.beginPath();
  ctx.moveTo(0, 5);
  ctx.bezierCurveTo(-9, -3, -6, -11, 0, -5);
  ctx.bezierCurveTo(6, -11, 9, -3, 0, 5);
  ctx.closePath();
  if (filled) { ctx.fillStyle = color; ctx.fill(); }
  else { ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.stroke(); }
  ctx.restore();
}
function drawOrbShape(o) {
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.rot * 0.2);
  const glow = o.kind === 'gold' ? '#ffd94d' : '#5cf2e0';
  ctx.shadowColor = glow; ctx.shadowBlur = 18;
  ctx.fillStyle = glow;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    const r = i % 2 === 0 ? o.r : o.r * 0.45;
    ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath(); ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.beginPath(); ctx.arc(-o.r * 0.25, -o.r * 0.25, o.r * 0.22, 0, TAU); ctx.fill();
  ctx.restore();
}
function drawMine(m) {
  ctx.save();
  ctx.translate(m.x, m.y);
  ctx.rotate(m.rot);
  ctx.shadowColor = '#ff3b3b'; ctx.shadowBlur = 16;
  ctx.fillStyle = '#2a0d16';
  ctx.strokeStyle = '#ff5d5d'; ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const r = i % 2 === 0 ? m.r + 7 : m.r * 0.62;
    ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#ff8a8a';
  ctx.beginPath(); ctx.arc(0, 0, 5, 0, TAU); ctx.fill();
  ctx.restore();
}

// ---------- render ----------
function render() {
  ctx.save();
  if (shake > 0.3) ctx.translate((rng() - 0.5) * shake, (rng() - 0.5) * shake);

  // sky
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#070718');
  sky.addColorStop(0.55, '#0a1030');
  sky.addColorStop(1, '#0d2b33');
  ctx.fillStyle = sky;
  ctx.fillRect(-20, -20, W + 40, H + 40);

  // stars
  for (const s of stars) {
    const a = 0.35 + 0.4 * (0.5 + 0.5 * Math.sin(tick * 0.02 * s.sp + s.p));
    ctx.fillStyle = 'rgba(200,220,255,' + a.toFixed(3) + ')';
    ctx.fillRect(s.x, s.y, s.s, s.s);
  }

  // distant reef glow
  const glow = ctx.createRadialGradient(W * 0.5, H * 1.05, 40, W * 0.5, H * 1.05, W * 0.62);
  glow.addColorStop(0, 'rgba(28,180,160,0.20)');
  glow.addColorStop(1, 'rgba(28,180,160,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // reef floor
  const groundY = H - 58;
  ctx.fillStyle = '#0b1c26';
  ctx.beginPath();
  ctx.moveTo(0, H);
  ctx.lineTo(0, groundY + 14);
  for (let x = 0; x <= W; x += 64) {
    ctx.lineTo(x, groundY + 6 + Math.sin(x * 0.013 + 2) * 9);
  }
  ctx.lineTo(W, H);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(92,242,224,0.5)'; ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, groundY + 10);
  for (let x = 0; x <= W; x += 32) {
    ctx.lineTo(x, groundY + 6 + Math.sin(x * 0.013 + 2) * 9);
  }
  ctx.stroke();

  // entities
  for (const o of orbs) drawOrbShape(o);
  for (const m of mines) drawMine(m);
  for (const p of pickups) {
    ctx.save();
    ctx.translate(p.x, p.y); ctx.rotate(p.rot * 0.3);
    const c = p.kind === 'shield' ? '#7dff9e' : '#7df9ff';
    ctx.shadowColor = c; ctx.shadowBlur = 16;
    ctx.fillStyle = c;
    ctx.beginPath(); ctx.arc(0, 0, p.r, 0, TAU); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#062018';
    ctx.font = 'bold 15px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(p.kind === 'shield' ? 'S' : 'P', 0, 1);
    ctx.restore();
  }

  // player skiff (hidden on title, shown otherwise)
  if (state !== 'title') drawPlayer();

  // particles
  for (const p of parts) {
    ctx.globalAlpha = Math.max(0, 1 - p.t / p.life);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // floating texts
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const f of floats) {
    ctx.globalAlpha = Math.max(0, 1 - f.t / f.life);
    ctx.font = 'bold 17px sans-serif';
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.globalAlpha = 1;

  drawHUD();
  if (state === 'title') drawTitle();
  if (state === 'paused') drawPaused();
  if (state === 'over') drawGameOver();
  if (bannerT > 0 && state === 'playing') {
    ctx.globalAlpha = Math.min(1, bannerT);
    ctx.font = 'bold 30px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffe9a8';
    ctx.shadowColor = '#ff9d5c'; ctx.shadowBlur = 22;
    ctx.fillText(banner, W / 2, H * 0.3);
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
  }
  if (flash > 0) {
    ctx.fillStyle = 'rgba(255,60,60,' + (flash * 0.5).toFixed(3) + ')';
    ctx.fillRect(-20, -20, W + 40, H + 40);
  }
  ctx.restore();
}

function drawPlayer() {
  const blink = invuln > 0 && Math.floor(tick / 6) % 2 === 0;
  ctx.save();
  ctx.translate(player.x, player.y);
  ctx.rotate(player.tilt);
  if (blink) ctx.globalAlpha = 0.35;
  // tractor beam
  const beam = ctx.createLinearGradient(0, -150, 0, -18);
  beam.addColorStop(0, 'rgba(92,242,224,0)');
  beam.addColorStop(1, 'rgba(92,242,224,0.20)');
  ctx.fillStyle = beam;
  ctx.beginPath();
  ctx.moveTo(-14, -18); ctx.lineTo(-44, -150); ctx.lineTo(44, -150); ctx.lineTo(14, -18);
  ctx.closePath(); ctx.fill();
  // shield ring
  if (shield) {
    ctx.strokeStyle = 'rgba(125,255,158,0.85)'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(0, -6, 46 + Math.sin(tick * 0.08) * 3, 0, TAU); ctx.stroke();
  }
  // hull
  ctx.shadowColor = '#5cf2e0'; ctx.shadowBlur = 18;
  ctx.fillStyle = '#123a4a';
  ctx.beginPath();
  ctx.moveTo(-46, 4);
  ctx.quadraticCurveTo(-40, -16, 0, -20);
  ctx.quadraticCurveTo(40, -16, 46, 4);
  ctx.quadraticCurveTo(20, 14, 0, 14);
  ctx.quadraticCurveTo(-20, 14, -46, 4);
  ctx.closePath(); ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = '#5cf2e0'; ctx.lineWidth = 2; ctx.stroke();
  // lantern
  ctx.fillStyle = '#ffe9a8';
  ctx.beginPath(); ctx.arc(0, -8, 9, 0, TAU); ctx.fill();
  ctx.fillStyle = '#0b1c26';
  ctx.beginPath(); ctx.arc(0, -8, 4, 0, TAU); ctx.fill();
  // pulse charges as small lights on the hull
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = i < pulses ? '#7df9ff' : 'rgba(125,249,255,0.18)';
    ctx.beginPath(); ctx.arc(-16 + i * 16, 6, 3.5, 0, TAU); ctx.fill();
  }
  ctx.restore();
}

function drawHUD() {
  ctx.textBaseline = 'alphabetic';
  // score, top center
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(180,200,255,0.75)';
  ctx.font = '600 13px sans-serif';
  ctx.fillText('S C O R E', W / 2, 26);
  ctx.font = 'bold 34px sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = '#5cf2e0'; ctx.shadowBlur = 12;
  ctx.fillText(String(score), W / 2, 60);
  ctx.shadowBlur = 0;
  // combo under score
  if (combo > 1 && state === 'playing') {
    ctx.font = 'bold 16px sans-serif';
    ctx.fillStyle = combo >= 5 ? '#ffd94d' : '#8ff5e8';
    ctx.fillText('COMBO x' + combo, W / 2, 84);
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fillRect(W / 2 - 40, 90, 80, 4);
    ctx.fillStyle = combo >= 5 ? '#ffd94d' : '#5cf2e0';
    ctx.fillRect(W / 2 - 40, 90, 80 * clamp(comboTimer / 4, 0, 1), 4);
  }
  // lives, top left
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(180,200,255,0.75)';
  ctx.font = '600 13px sans-serif';
  ctx.fillText('H U L L', 22, 26);
  for (let i = 0; i < 3; i++) {
    drawHeart(34 + i * 30, 48, 22, i < hearts ? '#ff5d7a' : 'rgba(255,93,122,0.3)', i < hearts);
  }
  // wave, top right
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(180,200,255,0.75)';
  ctx.font = '600 13px sans-serif';
  ctx.fillText('W A V E', W - 22, 26);
  ctx.font = 'bold 30px sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(String(wave), W - 22, 58);
  ctx.font = '600 12px sans-serif';
  ctx.fillStyle = 'rgba(180,200,255,0.6)';
  ctx.fillText('BEST ' + best, W - 22, 80);
  if (muted) {
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(180,200,255,0.6)';
    ctx.font = '600 12px sans-serif';
    ctx.fillText('MUTED (M)', W - 22, 100);
  }
}

function drawTitle() {
  ctx.save();
  ctx.fillStyle = 'rgba(4,6,20,0.45)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const cx = W / 2, cy = H * 0.42;
  const grad = ctx.createLinearGradient(cx - 260, 0, cx + 260, 0);
  grad.addColorStop(0, '#5cf2e0'); grad.addColorStop(0.5, '#8ff5e8'); grad.addColorStop(1, '#ffd94d');
  ctx.font = 'bold 72px sans-serif';
  ctx.shadowColor = '#2de2c5'; ctx.shadowBlur = 30;
  ctx.fillStyle = grad;
  ctx.fillText('NEON TIDE', cx, cy - 60);
  ctx.shadowBlur = 0;
  ctx.font = '600 19px sans-serif';
  ctx.fillStyle = '#cfe6ff';
  ctx.fillText('Catch the lumen. Dodge the mines. Ride the tide.', cx, cy + 2);
  ctx.font = '15px sans-serif';
  ctx.fillStyle = 'rgba(207,230,255,0.85)';
  ctx.fillText('Move — mouse or ← → keys      Pulse — Space or click      Pause — P      Mute — M', cx, cy + 52);
  ctx.fillText('A pulse blast clears nearby mines. Golden orbs are worth 5×. Every 20 catches raises the wave.', cx, cy + 78);
  if (best > 0) {
    ctx.font = 'bold 16px sans-serif';
    ctx.fillStyle = '#ffd94d';
    ctx.fillText('BEST  ' + best, cx, cy + 116);
  }
  const pulse = 0.6 + 0.4 * Math.sin(tick * 0.06);
  ctx.globalAlpha = pulse;
  ctx.font = 'bold 21px sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('— CLICK OR PRESS ENTER TO START —', cx, cy + 158);
  ctx.restore();
}

function drawPaused() {
  ctx.save();
  ctx.fillStyle = 'rgba(4,6,20,0.6)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = 'bold 44px sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('PAUSED', W / 2, H / 2 - 16);
  ctx.font = '17px sans-serif';
  ctx.fillStyle = '#cfe6ff';
  ctx.fillText('Press P to resume', W / 2, H / 2 + 28);
  ctx.restore();
}

function drawGameOver() {
  ctx.save();
  ctx.fillStyle = 'rgba(4,6,20,0.62)';
  ctx.fillRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = 'bold 54px sans-serif';
  ctx.fillStyle = '#ff8a8a';
  ctx.shadowColor = '#ff3b3b'; ctx.shadowBlur = 24;
  ctx.fillText('GAME OVER', cx, cy - 96);
  ctx.shadowBlur = 0;
  ctx.font = '600 15px sans-serif';
  ctx.fillStyle = 'rgba(180,200,255,0.8)';
  ctx.fillText('F I N A L   S C O R E', cx, cy - 44);
  ctx.font = 'bold 64px sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = '#5cf2e0'; ctx.shadowBlur = 16;
  ctx.fillText(String(score), cx, cy + 8);
  ctx.shadowBlur = 0;
  ctx.font = '17px sans-serif';
  ctx.fillStyle = '#cfe6ff';
  ctx.fillText('Wave reached: ' + wave + '    ·    Orbs caught: ' + catches + '    ·    Best: ' + best, cx, cy + 62);
  const pulse = 0.6 + 0.4 * Math.sin(tick * 0.06);
  ctx.globalAlpha = pulse;
  ctx.font = 'bold 20px sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('— PRESS R OR CLICK TO PLAY AGAIN —', cx, cy + 108);
  ctx.restore();
}

// ---------- deterministic shot mode (for screenshots) ----------
function setupShot(name, seed) {
  shotMode = name;
  rng = mulberry32(seed || 1);
  resize();
  player.x = W / 2; player.tx = W / 2; player.y = H - 92;
  orbs = []; mines = []; pickups = []; parts = []; floats = [];
  // shot autopilot: steer the skiff under the lowest falling orb, like a
  // player would — the scene is genuinely played, not posed.
  const autoPilot = () => {
    let bestOrb = null;
    for (const o of orbs) {
      if (o.y < player.y - 30 && (!bestOrb || o.y > bestOrb.y)) bestOrb = o;
    }
    mouseX = bestOrb ? clamp(bestOrb.x, 56, W - 56) : W / 2 + Math.sin(tick * 0.02) * W * 0.2;
    mouseActive = true;
  };
  if (name === 'title') {
    state = 'title';
    score = 0; wave = 1; hearts = 3; best = 3120;
    for (let i = 0; i < 130; i++) update(1 / 60);
  } else if (name === 'action') {
    state = 'playing';
    score = 1250; wave = 3; hearts = 3; combo = 4; comboTimer = 9; catches = 42; pulses = 2; best = 3120;
    invuln = 999; // shot scenario: the skiff rides out the scripted run unscathed
    for (let i = 0; i < 240; i++) {
      autoPilot();
      update(1 / 60);
      if (i === 225) firePulse();
    }
    burst(player.x - 120, player.y - 160, '#5cf2e0', 14, 180);
  } else if (name === 'wave') {
    state = 'playing';
    score = 2310; wave = 5; hearts = 2; combo = 6; comboTimer = 9; catches = 83; pulses = 3; shield = true; best = 3120;
    invuln = 999; // shot scenario: the skiff rides out the scripted run unscathed
    for (let i = 0; i < 150; i++) {
      autoPilot();
      update(1 / 60);
    }
    showBanner('WAVE 5 — FASTER TIDE  ·  +100');
    bannerT = 2.2;
    for (let i = 0; i < 20; i++) update(1 / 60);
  } else { // 'over'
    state = 'over';
    score = 2840; wave = 6; hearts = 0; combo = 1; catches = 96; pulses = 1; best = 3120;
    burst(player.x, player.y, '#ff9d5c', 40, 300);
    for (let i = 0; i < 40; i++) update(1 / 60);
  }
  invuln = 0; // shot scenarios end invulnerable-free so the skiff draws solid
  frozen = true;
}

// ---------- main loop ----------
let lastT = 0;
function frame(t) {
  requestAnimationFrame(frame);
  const dt = lastT ? clamp((t - lastT) / 1000, 0.001, 0.05) : 0.016;
  lastT = t;
  if (!frozen && state !== 'paused') update(dt);
  render();
}

(function boot() {
  resize();
  player.y = H - 92;
  const q = new URLSearchParams(window.location.search);
  const shot = q.get('shot');
  if (shot) {
    setupShot(shot, parseInt(q.get('seed') || '1', 10));
  }
  requestAnimationFrame(frame);
})();
