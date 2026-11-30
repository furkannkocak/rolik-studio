// Shared timeline logic — imported by both the browser studio and the Node export engine,
// so the preview and the final MP4 are computed from exactly the same rules.
// The export draws its overlay frames with the very same Canvas renderer as the preview.

export const W = 1080;
export const H = 1920;
export const FPS = 60;

export const LAYOUT = {
  zones: {
    bottom: { cx: 540, cy: 1530, size: 560, tilt: -3 },
    'above head': { cx: 540, cy: 380, size: 440, tilt: 3 },
  },
  glow: { cx: 540, cy: 640, r: 560 },
  ending: { cx: 540, cy: 960 },
  hook: { y: 300, maxWidth: 920 },
  zoom: { level: 1.08 },
  faceAnchorY: 0.42, // the face sits at this height of the frame when cropping
};

// ---------- typography ----------
// Hook, chapters and big phrases.
export const HOOK_FONTS = {
  'Playfair Display': { css: '"Playfair Display", Georgia, serif', weight: 500, scale: 1, sub: 'editorial classic' },
  'Cormorant Garamond': { css: '"Cormorant Garamond", Garamond, Georgia, serif', weight: 500, scale: 1.14, sub: 'finer, bookish' },
  'Bodoni Moda': { css: '"Bodoni Moda", Didot, Georgia, serif', weight: 500, scale: 1, sub: 'Vogue magazine' },
  'DM Serif Display': { css: '"DM Serif Display", Georgia, serif', weight: 400, scale: 1, sub: 'bold' },
  'Instrument Serif': { css: '"Instrument Serif", Georgia, serif', weight: 400, scale: 1.12, sub: 'trendy, narrow' },
  Fraunces: { css: '"Fraunces", Georgia, serif', weight: 400, scale: 1, sub: 'soft' },
};

export const HOOK_COLORS = [
  { hex: '#F3F5B8', name: 'soft lemon' },
  { hex: '#F5F2EB', name: 'warm cream' },
  { hex: '#E5E0D8', name: 'stone' },
  { hex: '#E8B4BC', name: 'dusty pink' },
  { hex: '#E11D2E', name: 'editorial red' },
];

// Subtitles.
export const FONTS = {
  'Helvetica Neue': { css: '"Helvetica Neue", Helvetica, Arial, sans-serif', size: 72, weight: 500, boldWeight: 700, sub: 'classic' },
  Inter: { css: 'Inter, "Helvetica Neue", Arial, sans-serif', size: 70, weight: 600, boldWeight: 800, sub: 'clean' },
  Montserrat: { css: 'Montserrat, "Helvetica Neue", Arial, sans-serif', size: 66, weight: 600, boldWeight: 800, sub: 'rounder' },
  'DM Sans': { css: '"DM Sans", Inter, system-ui, sans-serif', size: 74, weight: 600, boldWeight: 800, sub: 'soft' },
  'Courier Prime': { css: '"Courier Prime", "Courier New", monospace', size: 68, weight: 400, boldWeight: 700, sub: 'typewriter' },
};

export const ANIMATIONS = [
  { id: 'bounce', label: 'Bounce pop', sub: 'springs in, overshoots a touch' },
  { id: 'sticker', label: 'Sticker', sub: 'drops in with a twist' },
  { id: 'flash', label: 'Flash', sub: 'develops out of light' },
  { id: 'slide', label: 'Slide up', sub: 'rises softly' },
  { id: 'cut', label: 'Hard cut', sub: 'instant snap' },
];

export const SUB_POSITIONS = [
  { id: 'cushion', label: 'On the cushion', sub: 'lower-mid, at lap level' },
  { id: 'head', label: 'Next to the head', sub: 'like the reference' },
  { id: 'lower', label: 'Lower', sub: 'just above the Reels bar' },
];

export const EVENT_TYPES = [
  { id: 'picture', label: 'Picture', sub: 'from your board' },
  { id: 'label', label: 'Label', sub: 'rounded tag' },
  { id: 'clock', label: 'Flip clock', sub: 'split-flap digits' },
  { id: 'notes', label: 'Notes', sub: 'iOS Notes card' },
];

export const SFX = [
  { id: 'double-click', label: 'Double-click', file: 'mouse-double-click.wav' },
  { id: 'single-click', label: 'Single-click', file: 'mouse-single-click.wav' },
  { id: 'soft-click', label: 'Soft click', file: 'soft-click.wav' },
  { id: 'soft-pop', label: 'Soft pop', file: 'soft-pop.wav' },
  { id: 'sticker-slap', label: 'Sticker slap', file: 'sticker-slap.wav' },
  { id: 'camera-shutter', label: 'Camera shutter', file: 'camera-shutter.wav' },
  { id: 'none', label: 'No sound', file: null },
];

export const KEY_COLOR = '#FFD25A';
export const CARD_MAX = 1.9; // seconds a widget stays on screen
export const ENDING_DUR = 2.0;
export const CHAPTER_DUR = 1.8;

export const DEFAULT_SETTINGS = {
  font: 'Helvetica Neue',
  hookFont: 'Playfair Display',
  hookColor: '#E8B4BC',
  hook: { on: true, text: '', tag: '', dur: 2.6 },
  animation: 'bounce',
  subPos: 'cushion',
  subSize: 1,
  sfxMode: 'smart',
  sfxByType: {},
};

// Fill in settings added after a project was created, and repair unknown values.
export function withDefaults(settings = {}, words = []) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  s.hook = { ...DEFAULT_SETTINGS.hook, ...(settings.hook || {}) };
  if (!settings.hook && words.length) s.hook.text = firstSentence(words);
  if (!FONTS[s.font]) s.font = DEFAULT_SETTINGS.font;
  if (!HOOK_FONTS[s.hookFont]) s.hookFont = DEFAULT_SETTINGS.hookFont;
  if (!ANIMATIONS.some((a) => a.id === s.animation)) s.animation = 'bounce';
  if (!SUB_POSITIONS.some((a) => a.id === s.subPos)) s.subPos = 'cushion';
  s.subSize = Math.max(0.6, Math.min(1.5, Number(s.subSize) || 1));
  if (s.sfxMode !== 'single') s.sfxMode = 'smart';
  s.sfxByType = { ...(settings.sfxByType || {}) };
  s.toggles = { sfx: true, music: true, zoom: true, glow: true, ...(settings.toggles || {}) };
  return s;
}

export function firstSentence(words) {
  const out = [];
  for (const w of words) {
    out.push(w.w);
    if (/[.!?…]["')\]]*$/.test(w.w) || out.length >= 9) break;
  }
  return out.join(' ').replace(/[.!?…]+$/, '').toLowerCase();
}

export const evType = (ev) => (EVENT_TYPES.some((t) => t.id === ev.type) ? ev.type : 'picture');
export const isVisibleEvent = (ev) => evType(ev) !== 'picture' || !!ev.image;

export function sfxFile(id) {
  const s = SFX.find((x) => x.id === id);
  return s ? s.file : null;
}

// Extra sounds (the earshot pack) are registered at start-up, before "No sound".
export function registerSfx(list) {
  for (const x of list || []) {
    if (!x || !x.id || SFX.some((s) => s.id === x.id)) continue;
    SFX.splice(SFX.length - 1, 0, { id: x.id, label: x.label, file: x.file, pack: x.pack || 'earshot' });
  }
}

// "A sound per event type": what each kind of event plays by default.
// 'auto' for pictures = the sound that suits the picture animation.
export const SFX_TYPES = [
  { id: 'picture', label: 'Picture', def: 'auto' },
  { id: 'label', label: 'Label', def: 'es-toggle' },
  { id: 'clock', label: 'Flip clock', def: 'es-dial' },
  { id: 'notes', label: 'Notes', def: 'es-page' },
  { id: 'chapter', label: 'Chapter title', def: 'es-clapper' },
];
export const ANIM_SFX = { bounce: 'es-pop', sticker: 'es-sticker', flash: 'es-shutter', slide: 'es-whoosh', cut: 'es-trackpad' };

// The sound file an event of this type plays (null = silent).
export function eventSfx(settings, type) {
  if (settings.sfxMode !== 'smart') return sfxFile(settings.sfx);
  let id = (settings.sfxByType || {})[type];
  if (id == null) id = (SFX_TYPES.find((t) => t.id === type) || {}).def;
  if (id === 'auto') id = ANIM_SFX[settings.animation] || 'es-pop';
  if (id === 'none') return null;
  return sfxFile(id) || sfxFile(settings.sfx);
}

// Every sound cue of the reel: one per event, one per chapter title.
export function soundCues(state, duration) {
  const s = state.settings;
  if ((s.toggles || {}).sfx === false) return [];
  const cues = eventWindows(state.events, duration).map((w) => ({ t: w.start, file: eventSfx(s, w.type), what: w.type }));
  state.words.forEach((w) => { if (w.chapter && w.s < duration - ENDING_DUR) cues.push({ t: w.s, file: eventSfx(s, 'chapter'), what: 'chapter' }); });
  return cues.filter((c) => c.file).sort((a, b) => a.t - b.t);
}

// Damped spring: 0 -> 1 with a gentle overshoot.
export function spring(x) {
  if (x <= 0) return 0;
  return 1 - Math.exp(-7 * x) * Math.cos(13 * x);
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const easeOut = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
const easeInOut = (x) => { x = clamp(x, 0, 1); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const easeOutBack = (x) => { x = clamp(x, 0, 1); const c1 = 1.5; return 1 + (c1 + 1) * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };

export function cleanWord(w) {
  return String(w).trim();
}

const PUNCT_END = /[.!?…]["')\]]*$/;
const PUNCT_ANY = /[,;:.!?…—-]["')\]]*$/;

// Caption pages: small groups of words (max 3, break on punctuation or pauses).
export function computePages(words) {
  const pages = [];
  let cur = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    cur.push(i);
    const next = words[i + 1];
    const gap = next ? next.s - w.e : 99;
    const chars = cur.reduce((a, k) => a + words[k].w.length + 1, 0);
    if (cur.length >= 3 || PUNCT_ANY.test(w.w) || gap > 0.45 || chars > 18 || !next) {
      pages.push({ idx: cur, s: words[cur[0]].s, e: words[cur[cur.length - 1]].e });
      cur = [];
    }
  }
  for (let p = 0; p < pages.length; p++) {
    const next = pages[p + 1];
    pages[p].end = next ? Math.min(next.s, pages[p].e + 0.6) : pages[p].e + 0.8;
  }
  return pages;
}

// Jump-cut zoom beats: zoom state flips at sentence starts and on emphasized words.
export function computeZoomBeats(words, duration) {
  const beats = [];
  let zoomed = false;
  let last = -10;
  for (let i = 0; i < words.length; i++) {
    const prev = words[i - 1];
    const sentenceStart = i === 0 || (prev && PUNCT_END.test(prev.w));
    const trigger = (sentenceStart && i > 0) || (words[i].bold && !zoomed);
    if (trigger && words[i].s - last > 1.4) {
      zoomed = !zoomed;
      beats.push({ t: words[i].s, z: zoomed ? LAYOUT.zoom.level : 1.0 });
      last = words[i].s;
    }
  }
  const segs = [];
  let z = 1.0;
  let t0 = 0;
  for (const b of beats) {
    if (b.t > t0) segs.push({ s: t0, e: b.t, z });
    z = b.z;
    t0 = b.t;
  }
  segs.push({ s: t0, e: Math.max(duration, t0), z });
  return segs.filter((s) => s.z !== 1.0);
}

export function zoomAt(segs, t) {
  for (const s of segs) if (t >= s.s && t < s.e) return s.z;
  return 1.0;
}

// ---------- face tracking / reframing ----------
// track: [{t, x, y}] normalised (0..1) face centres in the source frame, already smoothed.
export function faceAt(track, t) {
  if (!track || !track.length) return null;
  if (t <= track[0].t) return track[0];
  const last = track[track.length - 1];
  if (t >= last.t) return last;
  let lo = 0;
  let hi = track.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (track[m].t <= t) lo = m; else hi = m;
  }
  const a = track[lo];
  const b = track[hi];
  const k = (t - a.t) / (b.t - a.t || 1);
  return { t, x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

// Which rectangle of the source frame fills the 9:16 output (cover-crop, zoom, face-centred).
export function cropRect(srcW, srcH, zoom, face) {
  const s = Math.max(W / srcW, H / srcH) * zoom;
  const w = W / s;
  const h = H / s;
  const fx = (face ? face.x : 0.5) * srcW;
  const fy = (face ? face.y : LAYOUT.faceAnchorY) * srcH;
  const anchor = face ? 0.38 : LAYOUT.faceAnchorY; // a tracked face sits slightly above centre
  return { x: clamp(fx - w / 2, 0, srcW - w), y: clamp(fy - h * anchor, 0, srcH - h), w, h };
}

// The face position in output (1080x1920) coordinates.
export function faceOut(state, t, zoom) {
  const v = state.video || {};
  const sw = v.width || W;
  const sh = v.height || H;
  const f = faceAt(state.face && state.face.track, t);
  const r = cropRect(sw, sh, zoom, f);
  const fx = (f ? f.x : 0.5) * sw;
  const fy = (f ? f.y : LAYOUT.faceAnchorY) * sh;
  return { x: ((fx - r.x) / r.w) * W, y: ((fy - r.y) / r.h) * H };
}

// ---------- layout rules driven by settings ----------
export function captionLayout(settings, face) {
  const pos = settings.subPos || 'cushion';
  if (pos === 'lower') return { x: W / 2, y: 1590, maxWidth: 900 };
  if (pos === 'head') {
    const f = face || { x: W / 2, y: 700 };
    const right = f.x < W / 2 + 1;
    const x = right ? clamp(f.x + 300, 300, W - 250) : clamp(f.x - 300, 250, W - 300);
    return { x, y: clamp(f.y + 40, 420, 1300), maxWidth: 470 };
  }
  return { x: W / 2, y: 1150, maxWidth: 900 };
}

export function zoneFor(zone, settings) {
  const z = LAYOUT.zones[zone] || LAYOUT.zones.bottom;
  if (zone !== 'above head' && settings && settings.subPos === 'lower') return { ...z, cy: 1120 };
  return z;
}

// Visible windows for events (a widget leaves when the next widget in the same zone arrives).
export function eventWindows(events, duration) {
  const sorted = events.filter(isVisibleEvent).sort((a, b) => a.time - b.time);
  return sorted.map((ev, i) => {
    let end = ev.time + CARD_MAX;
    for (let j = i + 1; j < sorted.length; j++) {
      if (sorted[j].zone === ev.zone) { end = Math.min(end, sorted[j].time - 0.04); break; }
    }
    end = Math.min(end, Math.max(duration - ENDING_DUR, ev.time + 0.4));
    return { ...ev, type: evType(ev), start: ev.time, end: Math.max(ev.time + 0.3, end) };
  });
}

// Entrance / exit physics for any widget. Returns null when not on screen.
//   s: scale, rot: extra degrees, dy: vertical offset (px), a: opacity, flash: white exposure 0..1
export function animState(kind, win, t) {
  if (t < win.start || t > win.end) return null;
  const dt = t - win.start;
  let s = 1;
  let rot = 0;
  let dy = 0;
  let a = 1;
  let flash = 0;
  switch (kind) {
    case 'cut':
      break;
    case 'sticker': {
      const e = easeOutBack(dt / 0.3);
      dy = -90 * (1 - e);
      rot = -6 * (1 - e);
      s = 1.1 - 0.1 * e;
      a = clamp(dt / 0.06, 0, 1);
      break;
    }
    case 'flash':
      a = clamp(dt / 0.2, 0, 1);
      flash = clamp(1 - dt / 0.5, 0, 1);
      s = 1.03 - 0.03 * easeOut(dt / 0.5);
      break;
    case 'slide': {
      const e = easeOut(dt / 0.38);
      dy = 150 * (1 - e);
      a = clamp(dt / 0.24, 0, 1);
      break;
    }
    default: // bounce pop: 0.6 -> 1.06 -> 1.0
      if (dt < 0.16) s = 0.6 + 0.46 * easeOut(dt / 0.16);
      else if (dt < 0.32) s = 1.06 - 0.06 * easeInOut((dt - 0.16) / 0.16);
      a = clamp(dt / 0.06, 0, 1);
  }
  if (kind !== 'cut') {
    const ex = clamp((win.end - t) / 0.14, 0, 1);
    s *= 0.86 + 0.14 * ex;
    a *= ex;
  }
  return { s, rot, dy, a, flash };
}

// Hook title (opening seconds) + chapter titles (words marked as chapters).
export function titleWindows(state, duration) {
  const s = state.settings;
  const out = [];
  const hook = s.hook || {};
  if (hook.on !== false && (hook.text || '').trim()) {
    out.push({ kind: 'hook', text: hook.text.trim(), tag: (hook.tag || '').trim(), start: 0, end: Math.min(hook.dur || 2.6, duration - ENDING_DUR) });
  }
  state.words.forEach((w, i) => {
    if (!w.chapter) return;
    out.push({ kind: 'chapter', text: quoteFor(state.words, i), tag: '', start: w.s, end: Math.min(w.s + CHAPTER_DUR, duration - ENDING_DUR) });
  });
  return out.filter((x) => x.end > x.start);
}

export function titleAnim(win, t) {
  if (t < win.start || t > win.end) return null;
  const dt = t - win.start;
  // the opening hook is fully visible on frame one (it doubles as the reel's cover)
  const e = win.start <= 0 ? 1 : easeOut(dt / 0.35);
  const ex = clamp((win.end - t) / 0.25, 0, 1);
  return { a: Math.min(e, ex), dy: 24 * (1 - e) };
}

export function formatTag(tag) {
  tag = String(tag || '').trim();
  if (!tag) return '';
  return /^\[.*\]$/.test(tag) ? tag : `[${tag.replace(/^\[|\]$/g, '')}]`;
}

// Default text for a non-picture widget.
export function defaultWidgetText(type, words, idx) {
  const q = quoteFor(words, idx);
  if (type === 'clock') {
    const near = words.slice(Math.max(0, idx - 2), idx + 4).map((w) => w.w).join(' ');
    const time = near.match(/\b(\d{1,2})[:.](\d{2})\b/);
    if (time) return `${time[1].padStart(2, '0')}:${time[2]}`;
    const num = near.match(/\b\d+\b/);
    if (num) return num[0].slice(0, 6);
    const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, hundred: 100 };
    for (const w of near.toLowerCase().split(/[^a-z]+/)) if (NUM[w]) return String(NUM[w]).padStart(2, '0');
    return '06:00';
  }
  if (type === 'notes') return `${q}\n`;
  return q;
}

// The quote shown next to a widget: the trigger word plus its short phrase.
export function quoteFor(words, idx) {
  if (!words[idx]) return '';
  const out = [];
  for (let i = idx; i < words.length && out.length < 4; i++) {
    out.push(words[i].w);
    if (PUNCT_ANY.test(words[i].w)) break;
  }
  if (out.length < 3) {
    for (let i = idx - 1; i >= 0 && out.length < 3; i--) {
      if (PUNCT_ANY.test(words[i].w)) break;
      out.unshift(words[i].w);
    }
  }
  return out.join(' ').replace(/[,;:.!?…—]+$/, '');
}

export function fmtTime(t) {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

export function projectDuration(state) {
  if (state.video && state.video.duration) return state.video.duration;
  const last = state.words[state.words.length - 1];
  return last ? last.e + ENDING_DUR + 0.4 : 10;
}
