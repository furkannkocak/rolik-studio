// Procedural audio: the six picture sound effects + two preloaded music beds.
// Everything is synthesized in plain JS and written as 16-bit PCM WAV, so FFmpeg
// and the browser play exactly the same files.
import fs from 'node:fs';
import path from 'node:path';

const SR = 44100;

function writeWav(file, samples, sr = SR, channels = 1) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  fs.writeFileSync(file, buf);
}

// Deterministic noise so files are identical on every machine.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296 * 2 - 1;
  };
}

function buffer(sec) { return new Float32Array(Math.ceil(sec * SR)); }

function onePoleLP(x, cutoff) {
  const a = Math.exp(-2 * Math.PI * cutoff / SR);
  let y = 0;
  for (let i = 0; i < x.length; i++) { y = (1 - a) * x[i] + a * y; x[i] = y; }
  return x;
}

function onePoleHP(x, cutoff) {
  const a = Math.exp(-2 * Math.PI * cutoff / SR);
  let y = 0, px = 0;
  for (let i = 0; i < x.length; i++) { const v = a * (y + x[i] - px); px = x[i]; y = v; x[i] = v; }
  return x;
}

function addClick(out, at, { freq = 3200, decay = 0.006, noise = 0.6, gain = 0.9, seed = 1, lp = 0 } = {}) {
  const r = rng(seed);
  const start = Math.floor(at * SR);
  const len = Math.floor(decay * 8 * SR);
  const tmp = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const env = Math.exp(-t / decay);
    tmp[i] = env * (Math.sin(2 * Math.PI * freq * t) * (1 - noise) + r() * noise);
  }
  if (lp) onePoleLP(tmp, lp);
  for (let i = 0; i < len && start + i < out.length; i++) out[start + i] += tmp[i] * gain;
}

function normalize(x, peak = 0.89) {
  let m = 0;
  for (const v of x) m = Math.max(m, Math.abs(v));
  if (m > 0) for (let i = 0; i < x.length; i++) x[i] *= peak / m;
  // tiny fade-out to avoid end clicks
  const f = Math.min(200, x.length);
  for (let i = 0; i < f; i++) x[x.length - 1 - i] *= i / f;
  return x;
}

export const SFX_BUILDERS = {
  'mouse-double-click.wav': () => {
    const o = buffer(0.2);
    addClick(o, 0.0, { freq: 3600, decay: 0.0045, noise: 0.55, seed: 11 });
    addClick(o, 0.012, { freq: 1400, decay: 0.006, noise: 0.3, gain: 0.35, seed: 12 });
    addClick(o, 0.085, { freq: 3400, decay: 0.0045, noise: 0.55, seed: 13 });
    addClick(o, 0.097, { freq: 1300, decay: 0.006, noise: 0.3, gain: 0.35, seed: 14 });
    return normalize(onePoleHP(o, 300));
  },
  'mouse-single-click.wav': () => {
    const o = buffer(0.12);
    addClick(o, 0.0, { freq: 3500, decay: 0.005, noise: 0.55, seed: 21 });
    addClick(o, 0.013, { freq: 1350, decay: 0.006, noise: 0.3, gain: 0.35, seed: 22 });
    return normalize(onePoleHP(o, 300));
  },
  'soft-click.wav': () => {
    const o = buffer(0.12);
    addClick(o, 0.0, { freq: 1700, decay: 0.008, noise: 0.35, seed: 31, lp: 4200 });
    return normalize(o, 0.6);
  },
  'soft-pop.wav': () => {
    const o = buffer(0.18);
    let ph = 0;
    for (let i = 0; i < o.length; i++) {
      const t = i / SR;
      const f = 180 + 620 * Math.exp(-t / 0.018);
      ph += 2 * Math.PI * f / SR;
      const env = Math.min(1, t / 0.002) * Math.exp(-t / 0.035);
      o[i] = Math.sin(ph) * env;
    }
    return normalize(o, 0.8);
  },
  'sticker-slap.wav': () => {
    const o = buffer(0.32);
    const r = rng(51);
    const n = new Float32Array(o.length);
    for (let i = 0; i < o.length; i++) { const t = i / SR; n[i] = r() * Math.exp(-t / 0.025); }
    onePoleHP(n, 900); onePoleLP(n, 7000);
    let ph = 0;
    for (let i = 0; i < o.length; i++) {
      const t = i / SR;
      const f = 70 + 110 * Math.exp(-t / 0.03);
      ph += 2 * Math.PI * f / SR;
      o[i] = n[i] * 0.9 + Math.sin(ph) * Math.exp(-t / 0.07) * 0.8;
    }
    return normalize(o);
  },
  'camera-shutter.wav': () => {
    const o = buffer(0.3);
    const burst = (at, dur, seed, g) => {
      const r = rng(seed);
      const s = Math.floor(at * SR);
      const tmp = new Float32Array(Math.floor(dur * 6 * SR));
      for (let i = 0; i < tmp.length; i++) tmp[i] = r() * Math.exp(-(i / SR) / dur);
      onePoleHP(tmp, 1500);
      for (let i = 0; i < tmp.length && s + i < o.length; i++) o[s + i] += tmp[i] * g;
    };
    burst(0.0, 0.012, 61, 1.0);
    addClick(o, 0.0, { freq: 2400, decay: 0.004, noise: 0.2, gain: 0.5, seed: 62 });
    burst(0.11, 0.018, 63, 0.8);
    addClick(o, 0.11, { freq: 1900, decay: 0.005, noise: 0.2, gain: 0.45, seed: 64 });
    return normalize(o);
  },
};

// ---- Music: two gentle loops (stereo-free mono beds) -------------------------
function midi(n) { return 440 * Math.pow(2, (n - 69) / 12); }

function renderMusic({ bpm, chords, bars, seed, bright }) {
  const beat = 60 / bpm;
  const barLen = beat * 4;
  const total = barLen * bars;
  const o = buffer(total);
  const r = rng(seed);
  // Electric-piano-ish chords
  for (let b = 0; b < bars; b++) {
    const chord = chords[b % chords.length];
    for (const hit of [0, 2.5]) {
      const t0 = b * barLen + hit * beat;
      const len = beat * (hit === 0 ? 2.4 : 1.4);
      for (const n of chord) {
        const f = midi(n);
        const s0 = Math.floor(t0 * SR);
        const L = Math.floor(len * SR);
        for (let i = 0; i < L && s0 + i < o.length; i++) {
          const t = i / SR;
          const env = Math.min(1, t / 0.01) * Math.exp(-t / (len * 0.55));
          const trem = 1 + 0.12 * Math.sin(2 * Math.PI * 5 * t);
          o[s0 + i] += 0.05 * env * trem * (Math.sin(2 * Math.PI * f * t) + bright * 0.35 * Math.sin(4 * Math.PI * f * t) + 0.12 * Math.sin(6 * Math.PI * f * t));
        }
      }
      // bass root
      const fb = midi(chord[0] - 12);
      const s0 = Math.floor(t0 * SR);
      const L = Math.floor(len * SR);
      for (let i = 0; i < L && s0 + i < o.length; i++) {
        const t = i / SR;
        o[s0 + i] += 0.11 * Math.min(1, t / 0.005) * Math.exp(-t / 0.5) * Math.sin(2 * Math.PI * fb * t);
      }
    }
    // drums: soft kick on 1 & 3, snare-ish on 2 & 4, hats on 8ths
    for (let q = 0; q < 8; q++) {
      const t0 = b * barLen + q * beat / 2;
      const s0 = Math.floor(t0 * SR);
      if (q === 0 || q === 4 || q === 5) {
        let ph = 0;
        for (let i = 0; i < 0.25 * SR && s0 + i < o.length; i++) {
          const t = i / SR; const f = 48 + 90 * Math.exp(-t / 0.03); ph += 2 * Math.PI * f / SR;
          o[s0 + i] += 0.32 * Math.exp(-t / 0.12) * Math.sin(ph);
        }
      }
      if (q === 2 || q === 6) {
        for (let i = 0; i < 0.2 * SR && s0 + i < o.length; i++) {
          const t = i / SR; o[s0 + i] += 0.07 * Math.exp(-t / 0.05) * r();
        }
      }
      for (let i = 0; i < 0.05 * SR && s0 + i < o.length; i++) {
        const t = i / SR; o[s0 + i] += 0.025 * Math.exp(-t / 0.012) * r() * (q % 2 ? 0.6 : 1);
      }
    }
  }
  onePoleLP(o, 6500);
  return normalize(o, 0.7);
}

export const MUSIC_BUILDERS = {
  'warm-lofi.wav': () => renderMusic({ bpm: 82, bars: 8, seed: 7, bright: 0.6, chords: [[57, 60, 64, 67], [53, 57, 60, 64], [55, 59, 62, 65], [52, 55, 59, 62]] }),
  'soft-pulse.wav': () => renderMusic({ bpm: 96, bars: 8, seed: 9, bright: 1.0, chords: [[60, 64, 67, 71], [57, 60, 64, 67], [62, 65, 69, 72], [55, 59, 62, 67]] }),
};

export function ensureAudioAssets(root) {
  const sfxDir = path.join(root, 'assets', 'sfx');
  const musicDir = path.join(root, 'assets', 'music');
  fs.mkdirSync(sfxDir, { recursive: true });
  fs.mkdirSync(musicDir, { recursive: true });
  let made = 0;
  for (const [name, build] of Object.entries(SFX_BUILDERS)) {
    const f = path.join(sfxDir, name);
    if (!fs.existsSync(f)) { writeWav(f, build()); made++; }
  }
  for (const [name, build] of Object.entries(MUSIC_BUILDERS)) {
    const f = path.join(musicDir, name);
    if (!fs.existsSync(f)) { writeWav(f, build()); made++; }
  }
  return made;
}
