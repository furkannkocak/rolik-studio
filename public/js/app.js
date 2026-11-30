import { Preview, loadImage } from './preview.js';
import {
  FONTS, HOOK_FONTS, HOOK_COLORS, ANIMATIONS, SUB_POSITIONS, EVENT_TYPES, FPS, W, H,
  SFX, sfxFile, fmtTime, eventWindows, projectDuration, quoteFor, evType, isVisibleEvent,
  withDefaults, defaultWidgetText, computeZoomBeats, registerSfx, eventSfx, soundCues, SFX_TYPES, ANIM_SFX,
} from './shared.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (url, opts = {}) => {
  const r = await fetch(url, { headers: opts.body && typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : {}, ...opts });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${r.status}`);
  return j;
};
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

// ------------------------------------------------------------------ state
let config = { music: [], sfx: SFX, fonts: Object.keys(FONTS) };
let state = null;
let duration = 10;
let library = [];
let playing = false;
let clockT = 0;
let lastFrame = 0;
let prevT = 0;
let speed = 1;
let drawerEventId = null;
let lastWordIdx = -2;
let lastLogIdx = -2;
let cues = [];

const video = $('#video');
const preview = new Preview($('#canvas'), video);

// ------------------------------------------------------------------ audio engine (Web Audio)
const audio = {
  ctx: null,
  buffers: new Map(),
  music: null,
  musicGain: null,
  ensure() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.comp = this.ctx.createDynamicsCompressor();
      this.comp.threshold.value = -10;
      this.comp.ratio.value = 4;
      this.comp.connect(this.ctx.destination);
      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = 0;
      this.musicGain.connect(this.comp);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },
  async load(url) {
    if (this.buffers.has(url)) return this.buffers.get(url);
    const p = fetch(url).then((r) => r.arrayBuffer()).then((b) => this.ensure().decodeAudioData(b));
    this.buffers.set(url, p);
    return p;
  },
  async sfx(file, vol) {
    if (!file) return;
    const ctx = this.ensure();
    const buf = await this.load(`/assets/sfx/${file}`);
    const src = ctx.createBufferSource();
    const g = ctx.createGain();
    g.gain.value = vol;
    src.buffer = buf;
    src.connect(g).connect(this.comp);
    src.start();
  },
  async startMusic(t) {
    this.stopMusic();
    if (!state || state.settings.toggles.music === false || !state.settings.music) return;
    const ctx = this.ensure();
    const token = Symbol('m');
    this.token = token;
    const buf = await this.load(`/assets/music/${encodeURIComponent(state.settings.music)}`).catch(() => null);
    if (!buf || this.token !== token || !playing) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.playbackRate.value = speed;
    src.connect(this.musicGain);
    src.start(0, t % buf.duration);
    this.music = src;
  },
  stopMusic() {
    this.token = null;
    if (this.music) { try { this.music.stop(); } catch { /* */ } this.music.disconnect(); this.music = null; }
  },
  duck(t) {
    if (!this.ctx || !this.musicGain) return;
    const s = state.settings;
    const base = s.toggles.music === false ? 0 : s.musicVolume ?? 0.3;
    let level = base;
    if (s.duck !== false && voiceActive(t)) level = base * 0.28;
    if (!playing) level = 0;
    this.musicGain.gain.setTargetAtTime(level, this.ctx.currentTime, level < this.musicGain.gain.value ? 0.03 : 0.18);
  },
};

function voiceActive(t) {
  // gain envelope follows the transcript: speech = duck, pauses = release
  const w = state.words;
  let lo = 0;
  let hi = w.length - 1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (w[m].e + 0.12 < t) lo = m + 1;
    else if (w[m].s - 0.05 > t) hi = m - 1;
    else return true;
  }
  return false;
}

// ------------------------------------------------------------------ time / transport
const hasVideo = () => !!(state && state.video && state.video.file);
const now = () => (hasVideo() ? video.currentTime : clockT);

function seek(t) {
  t = Math.max(0, Math.min(duration - 0.01, t));
  if (hasVideo()) video.currentTime = t;
  clockT = t;
  prevT = t;
  if (playing) audio.startMusic(t);
  paint(true);
}

function setPlaying(p) {
  if (!state) return;
  playing = p;
  $('#playIcon').innerHTML = p ? '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>' : '<path d="M8 5v14l11-7z"/>';
  if (p) {
    audio.ensure();
    if (now() >= duration - 0.05) seek(0);
    if (hasVideo()) { video.playbackRate = speed; video.play().catch(() => {}); }
    lastFrame = performance.now();
    prevT = now();
    audio.startMusic(now());
  } else {
    if (hasVideo()) video.pause();
    audio.stopMusic();
  }
}

function tick(ts) {
  if (state) {
    if (playing && !hasVideo()) clockT += ((ts - lastFrame) / 1000) * speed;
    lastFrame = ts;
    let t = now();
    if (playing && t >= duration) { t = duration; clockT = duration; setPlaying(false); }
    if (playing) {
      const s = state.settings;
      if (t > prevT && t - prevT < 0.5) {
        for (const c of cues) if (c.t > prevT && c.t <= t) audio.sfx(c.file, s.sfxVolume ?? 0.8);
      }
      prevT = t;
    }
    audio.duck(t);
    paint();
  }
  requestAnimationFrame(tick);
}

function paint() {
  const t = Math.min(now(), duration);
  preview.draw(t);
  const p = duration ? t / duration : 0;
  $('#scrubFill').style.width = `${p * 100}%`;
  $('#scrubThumb').style.left = `${p * 100}%`;
  $('#timeLabel').textContent = fmtTime(t);
  highlightTranscript(t);
}

// scrubbing
(() => {
  const el = $('#scrub');
  let drag = false;
  let wasPlaying = false;
  const at = (e) => {
    const r = el.getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * duration);
  };
  el.addEventListener('pointerdown', (e) => { drag = true; wasPlaying = playing; if (playing) setPlaying(false); el.setPointerCapture(e.pointerId); at(e); });
  el.addEventListener('pointermove', (e) => drag && at(e));
  el.addEventListener('pointerup', () => { drag = false; if (wasPlaying) setPlaying(true); });
})();

$('#playBtn').onclick = () => setPlaying(!playing);
$('#speedPill').onclick = () => {
  speed = speed === 1 ? 2 : 1;
  $('#speedPill').textContent = `${speed}x`;
  video.playbackRate = speed;
  if (audio.music) audio.music.playbackRate.value = speed;
};
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select')) return;
  if (e.code === 'Space') { e.preventDefault(); setPlaying(!playing); }
  if (e.key === 'ArrowLeft') seek(now() - (e.shiftKey ? 1 : 0.1));
  if (e.key === 'ArrowRight') seek(now() + (e.shiftKey ? 1 : 0.1));
  if (e.key === 'Escape') { closeDrawer(); hideCtx(); closeModal(); }
});
video.addEventListener('seeked', () => paint());
video.addEventListener('loadeddata', () => paint());

// ------------------------------------------------------------------ persistence
let saveTimer = null;
function save() {
  if (!state) return;
  $('#saveState').textContent = 'saving…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await api(`/api/project/${state.id}`, {
        method: 'PUT',
        body: payload(),
      });
      $('#saveState').textContent = 'saved';
      refreshLibrary();
    } catch (e) { $('#saveState').textContent = 'not saved'; toast(e.message); }
  }, 350);
}

const payload = () => JSON.stringify({ words: state.words.map((w) => ({ bold: !!w.bold, chapter: !!w.chapter })), events: state.events, settings: state.settings });

function changed({ timeline = false } = {}) {
  state.events.sort((a, b) => a.time - b.time);
  state.events.forEach((e) => { e.quote = quoteFor(state.words, e.wordIndex); });
  preview.setState(state, duration);
  cues = soundCues(state, duration);
  if (timeline) { renderTranscript(); renderPics(); renderLog(); renderMarks(); }
  renderPipeline();
  save();
}

// ------------------------------------------------------------------ loading projects
async function loadProjects(selectId) {
  const list = await api('/api/projects');
  const sel = $('#projectSelect');
  sel.innerHTML = list.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${p.demo ? ' (demo)' : ''}${p.status !== 'ready' ? ` · ${esc(p.status)}` : ''}</option>`).join('');
  const want = selectId || store.get('rolik.project');
  const id = list.find((p) => p.id === want) ? want : list[0]?.id;
  if (id) { sel.value = id; await openProject(id); }
}
$('#projectSelect').onchange = (e) => openProject(e.target.value);

async function openProject(id) {
  setPlaying(false);
  const s = await api(`/api/project/${id}`);
  state = s;
  state.settings = withDefaults(state.settings, state.words);
  store.set('rolik.project', id);
  duration = projectDuration(state);
  clockT = 0;
  prevT = 0;
  if (hasVideo()) {
    const src = `/media/${state.id}/${encodeURIComponent(state.video.file)}`;
    if (!video.src.endsWith(src)) { video.src = src; video.load(); }
  } else {
    video.removeAttribute('src');
    video.load();
  }
  $('#demoChip').hidden = !state.demo;
  preview.setState(state, duration);
  cues = soundCues(state, duration);
  await refreshLibrary();
  renderAll();
  renderStatus();
  paint();
}

function renderStatus() {
  const box = $('#stageStatus');
  if (!state || state.status === 'ready') { box.hidden = true; return; }
  box.hidden = false;
  const lastLines = (state.log || []).slice(-4).join('\n');
  if (state.status === 'error') {
    box.innerHTML = `<h4>Something went wrong</h4><pre>${esc(state.error || lastLines)}</pre>`;
  } else {
    box.innerHTML = `<div class="spinner"></div><h4>${esc({ uploading: 'Uploading…', probing: 'Reading video…', cutting: 'Cutting pauses…', transcribing: 'Listening…', matching: 'Matching pictures…' }[state.status] || 'Working…')}</h4><pre>${esc(lastLines)}</pre>`;
  }
}

async function refreshLibrary() {
  if (!state) return;
  library = await api(`/api/broll?project=${encodeURIComponent(state.id)}`);
  if (drawerEventId) renderDrawer();
  renderPics();
}

// ------------------------------------------------------------------ render modules
function renderAll() {
  renderFontsCard(); renderAnimCard(); renderPipeline();
  renderSfx(); renderMusic(); renderToggles(); renderPics(); renderTranscript(); renderLog(); renderMarks();
  $('#endingText').value = state.settings.endingText || '';
}

// ------------------------------------------------------------------ pipeline header (live telemetry)
function renderPipeline() {
  if (!state) return;
  const words = state.words.length;
  const secs = duration.toFixed(1);
  const pl = state.pipeline || {};
  const on = (ok) => `<span class="dot${ok ? '' : ' off'}"></span>`;

  $('#pipe1').textContent = 'You film a video. Pauses are cut automatically and your face is tracked frame by frame.';
  let s1;
  if (state.demo) s1 = `${on(true)}demo speaker · no camera file yet`;
  else if (!state.video) s1 = `${on(false)}waiting for a video`;
  else {
    const cut = pl.pauses != null
      ? (pl.pauses ? `${pl.pauses} pause${pl.pauses === 1 ? '' : 's'} cut · ${pl.removed.toFixed(1)} s removed` : 'no long pauses found')
      : 'pause cutting off';
    const face = state.face && state.face.coverage != null
      ? `face found in ${Math.round(state.face.coverage * 100)}% of frames`
      : (pl.faceError ? 'face tracking unavailable' : 'face not tracked');
    s1 = `${on(pl.pauses != null)}${esc(cut)}<br/>${on(!!(state.face && state.face.coverage))}${esc(face)}`;
  }
  $('#pipe1s').innerHTML = s1;

  $('#pipe2').innerHTML = `Your speech is transcribed word by word with exact timing (Whisper): <b>${words}</b> words, <b>${secs}</b> seconds.`;
  const tr = state.transcript || {};
  $('#pipe2s').innerHTML = `${on(words > 0)}${esc(tr.engine || 'whisper')}${tr.language ? ` · ${esc(tr.language)}` : ''} · ${state.words.filter((w) => w.bold).length} key words`;

  $('#pipe3').textContent = 'Key words get events: a picture from your Pinterest board, a label, a flip clock, Notes, a zoom.';
  const c = { picture: 0, label: 0, clock: 0, notes: 0 };
  for (const ev of state.events) c[evType(ev)]++;
  const zooms = state.settings.toggles.zoom !== false ? computeZoomBeats(state.words, duration).length : 0;
  const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
  $('#pipe3s').innerHTML = `${on(state.events.length > 0)}${[plural(c.picture, 'picture', 'pictures'), plural(c.label, 'label', 'labels'), plural(c.clock, 'clock', 'clocks'), plural(c.notes, 'note', 'notes'), plural(zooms, 'zoom', 'zooms')].join(' · ')}`;

  $('#pipe4').textContent = 'Every event gets a sound, Canvas draws the frames, FFmpeg encodes the video and music at 1080x1920 60fps.';
  const sfx = state.settings.toggles.sfx !== false
    ? (state.settings.sfxMode === 'smart' && hasPack() ? `${new Set(cues.map((c) => c.file)).size} sounds (earshot)` : (sfxFile(state.settings.sfx) || 'no sound'))
    : 'sounds off';
  $('#pipe4s').innerHTML = `${on(config.ffmpeg)}${esc(sfx)} · ${Math.ceil(duration * FPS)} frames · ${esc(config.encoder || 'ffmpeg missing')}`;
}

// ------------------------------------------------------------------ Fonts card
const fontReady = (css, weight = 500) => document.fonts.load(`${weight} 40px ${css}`).catch(() => {});

function renderFontsCard() {
  const s = state.settings;
  $('#hookFonts').innerHTML = Object.entries(HOOK_FONTS).map(([name, f]) => {
    const act = name === s.hookFont;
    return `<button class="fbtn ${act ? 'active' : ''}" data-hookfont="${esc(name)}"><span class="fname" style="font-family:${esc(f.css)};font-weight:${f.weight}">${esc(name)}</span><span class="fsub">${esc(f.sub)}</span>${act ? '<span class="tag">current choice</span>' : ''}</button>`;
  }).join('');
  $('#hookColors').innerHTML = HOOK_COLORS.map((c) =>
    `<button class="swatch ${c.hex.toLowerCase() === String(s.hookColor).toLowerCase() ? 'active' : ''}" data-color="${c.hex}" style="background:${c.hex}" title="${esc(c.name)} ${c.hex}" aria-label="${esc(c.name)}"></button>`).join('');
  $('#subFonts').innerHTML = Object.entries(FONTS).map(([name, f]) => {
    const act = name === s.font;
    return `<button class="fbtn ${act ? 'active' : ''}" data-subfont="${esc(name)}"><span class="fname" style="font-family:${esc(f.css)};font-weight:${f.weight}">${esc(name)}</span><span class="fsub">${esc(f.sub)}</span>${act ? '<span class="tag">current choice</span>' : ''}</button>`;
  }).join('');
  if (document.activeElement !== $('#hookText')) $('#hookText').value = s.hook.text || '';
  if (document.activeElement !== $('#hookTag')) $('#hookTag').value = s.hook.tag || '';
  $('#hookOn').checked = s.hook.on !== false;
  document.documentElement.style.setProperty('--hook', s.hookColor);
}
$('#hookFonts').onclick = (e) => {
  const b = e.target.closest('[data-hookfont]');
  if (!b) return;
  state.settings.hookFont = b.dataset.hookfont;
  renderFontsCard();
  const f = HOOK_FONTS[b.dataset.hookfont];
  fontReady(f.css, f.weight).finally(() => { preview.setState(state, duration); paint(); });
  showHook();
  changed();
};
$('#hookColors').onclick = (e) => {
  const b = e.target.closest('[data-color]');
  if (!b) return;
  state.settings.hookColor = b.dataset.color;
  renderFontsCard();
  showHook();
  changed();
};
$('#subFonts').onclick = (e) => {
  const b = e.target.closest('[data-subfont]');
  if (!b) return;
  state.settings.font = b.dataset.subfont;
  renderFontsCard();
  const f = FONTS[b.dataset.subfont];
  Promise.all([fontReady(f.css, f.weight), fontReady(f.css, f.boldWeight)]).finally(() => paint());
  changed();
};
$('#hookText').oninput = (e) => { state.settings.hook.text = e.target.value; showHook(); changed(); };
$('#hookTag').oninput = (e) => { state.settings.hook.tag = e.target.value; showHook(); changed(); };
$('#hookOn').onchange = (e) => { state.settings.hook.on = e.target.checked; showHook(); changed(); };
// Jump to the hook so changes are visible right away.
function showHook() {
  if (!playing && now() > (state.settings.hook.dur || 2.6) - 0.3) seek(0.9);
}

// ------------------------------------------------------------------ Picture animation card
const ICONS = {
  bounce: '<svg viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1.5"/><path d="M2 2l2 2M14 2l-2 2M2 14l2-2M14 14l-2-2"/></svg>',
  sticker: '<svg viewBox="0 0 16 16"><rect x="4" y="5" width="8" height="8" rx="1.5" transform="rotate(-10 8 9)"/><path d="M8 1v3"/></svg>',
  flash: '<svg viewBox="0 0 16 16"><path d="M9 1L4 9h4l-1 6 5-8H8z"/></svg>',
  slide: '<svg viewBox="0 0 16 16"><rect x="4" y="3" width="8" height="7" rx="1.5"/><path d="M8 15v-3M6 13.5L8 12l2 1.5"/></svg>',
  cut: '<svg viewBox="0 0 16 16"><path d="M8 1v14"/><rect x="2" y="4" width="4" height="8" rx="1"/><rect x="10" y="4" width="4" height="8" rx="1"/></svg>',
  cushion: '<svg viewBox="0 0 16 16"><rect x="3" y="1" width="10" height="14" rx="2"/><path d="M5 9.5h6"/></svg>',
  head: '<svg viewBox="0 0 16 16"><rect x="3" y="1" width="10" height="14" rx="2"/><circle cx="6.5" cy="5.5" r="1.6"/><path d="M9 5.5h2.5"/></svg>',
  lower: '<svg viewBox="0 0 16 16"><rect x="3" y="1" width="10" height="14" rx="2"/><path d="M5 12h6"/></svg>',
};
const choiceBtn = (item, attr, cur) => `<button class="choice ${item.id === cur ? 'active' : ''}" data-${attr}="${item.id}"><span class="cico">${ICONS[item.id] || ''}</span><b>${esc(item.label)}</b><small>${esc(item.sub)}</small>${item.id === cur ? '<span class="tag">current choice</span>' : ''}</button>`;

function renderAnimCard() {
  const s = state.settings;
  $('#animList').innerHTML = ANIMATIONS.map((a) => choiceBtn(a, 'anim', s.animation)).join('');
  $('#subPosList').innerHTML = SUB_POSITIONS.map((a) => choiceBtn(a, 'subpos', s.subPos)).join('');
  setSlider($('#subSize'), s.subSize, null, 0.6, 1.5);
  $('#subSizeVal').textContent = `${Math.round(s.subSize * 100)}%`;
}
$('#animList').onclick = (e) => {
  const b = e.target.closest('[data-anim]');
  if (!b) return;
  state.settings.animation = b.dataset.anim;
  renderAnimCard();
  renderSfx(); renderLog();
  changed();
  // replay the nearest event entrance so the new physics is visible
  const t = now();
  const ev = state.events.filter(isVisibleEvent).reduce((best, x) => (!best || Math.abs(x.time - t) < Math.abs(best.time - t) ? x : best), null);
  if (ev) { seek(Math.max(0, ev.time - 0.15)); if (!playing) setPlaying(true); setTimeout(() => { if (playing && now() > ev.time + 0.9) setPlaying(false); }, 1200 / speed); }
};
$('#subPosList').onclick = (e) => {
  const b = e.target.closest('[data-subpos]');
  if (!b) return;
  state.settings.subPos = b.dataset.subpos;
  renderAnimCard();
  preview.setState(state, duration);
  paint();
  changed();
};
$('#subSize').oninput = (e) => {
  state.settings.subSize = +e.target.value;
  renderAnimCard();
  paint();
  changed();
};

const SPEAKER = '<svg viewBox="0 0 10 10"><path d="M2 1.5v7l6.5-3.5z"/></svg>';
const PLAY = '<svg viewBox="0 0 10 10"><path d="M2 1.5v7l6.5-3.5z"/></svg>';
const hasPack = () => config.sfx.some((x) => x.pack);
function renderSfx() {
  const s = state.settings;
  const smart = s.sfxMode === 'smart' && hasPack();
  for (const b of $$('#sfxMode button')) b.classList.toggle('on', (b.dataset.mode === 'smart') === smart);
  $('#sfxMode').hidden = !hasPack();
  $('#sfxPackNote').textContent = hasPack() ? `${config.sfx.filter((x) => x.pack).length} earshot sounds` : '';
  $('#sfxTypes').hidden = !smart;
  $('#sfxSingle').hidden = smart;
  const cur = s.sfx;
  $('#sfxGrid').innerHTML = config.sfx.map((x) =>
    `<button class="opt ${x.id === cur ? 'active' : ''}" data-sfx="${x.id}"><span class="ico">${SPEAKER}</span>${esc(x.label)}${x.id === cur ? '<span class="tag">current choice</span>' : ''}</button>`).join('');
  if (smart) {
    const opts = (sel, withAuto) => (withAuto ? [`<option value="auto" ${sel === 'auto' ? 'selected' : ''}>Auto · matches the animation</option>`] : [])
      .concat(config.sfx.map((x) => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.label)}${x.pack || x.id === 'none' ? '' : ' (classic)'}</option>`)).join('');
    $('#sfxTypes').innerHTML = SFX_TYPES.map((t) => {
      const sel = s.sfxByType[t.id] ?? t.def;
      const autoNote = t.id === 'picture' && sel === 'auto' ? ` title="now: ${esc((config.sfx.find((x) => x.id === ANIM_SFX[s.animation]) || {}).label || '')}"` : '';
      return `<div class="sfx-row"${autoNote}><span class="what">${esc(t.label)}</span><select data-stype="${t.id}">${opts(sel, t.id === 'picture')}</select><button class="play-s" data-splay="${t.id}" aria-label="Play ${esc(t.label)} sound">${PLAY}</button></div>`;
    }).join('');
  }
  setSlider($('#sfxVol'), s.sfxVolume ?? 0.8, $('#sfxVolVal'));
}
$('#sfxMode').onclick = (e) => {
  const b = e.target.closest('[data-mode]');
  if (!b) return;
  state.settings.sfxMode = b.dataset.mode;
  renderSfx(); renderLog();
  changed();
};
$('#sfxTypes').onchange = (e) => {
  const sel = e.target.closest('[data-stype]');
  if (!sel) return;
  state.settings.sfxByType = { ...state.settings.sfxByType, [sel.dataset.stype]: sel.value };
  audio.sfx(eventSfx(state.settings, sel.dataset.stype), state.settings.sfxVolume ?? 0.8);
  renderSfx(); renderLog();
  changed();
};
$('#sfxTypes').onclick = (e) => {
  const b = e.target.closest('[data-splay]');
  if (b) audio.sfx(eventSfx(state.settings, b.dataset.splay), state.settings.sfxVolume ?? 0.8);
};
$('#sfxGrid').onclick = (e) => {
  const b = e.target.closest('[data-sfx]');
  if (!b) return;
  state.settings.sfx = b.dataset.sfx;
  audio.sfx(sfxFile(b.dataset.sfx), state.settings.sfxVolume ?? 0.8);
  renderSfx(); renderLog();
  changed();
};
$('#sfxVol').oninput = (e) => { state.settings.sfxVolume = +e.target.value; setSlider(e.target, +e.target.value, $('#sfxVolVal')); changed(); };
$('#sfxVol').onchange = () => audio.sfx(eventSfx(state.settings, 'picture'), state.settings.sfxVolume);

function setSlider(el, v, label, min = 0, max = 1) {
  el.value = v;
  el.style.setProperty('--p', `${((v - min) / (max - min)) * 100}%`);
  if (label) label.textContent = `${Math.round(v * 100)}`;
}

function renderMusic() {
  const cur = state.settings.music;
  const pretty = (f) => f.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
  $('#musicSelect').innerHTML = `<option value="">— no music —</option>${config.music.map((m) => `<option value="${esc(m)}" ${m === cur ? 'selected' : ''}>${esc(pretty(m))}</option>`).join('')}`;
  setSlider($('#musicVol'), state.settings.musicVolume ?? 0.3, $('#musicVolVal'));
  $('#duckChk').checked = state.settings.duck !== false;
}
$('#musicSelect').onchange = (e) => { state.settings.music = e.target.value; if (playing) audio.startMusic(now()); changed(); };
$('#musicVol').oninput = (e) => { state.settings.musicVolume = +e.target.value; setSlider(e.target, +e.target.value, $('#musicVolVal')); changed(); };
$('#duckChk').onchange = (e) => { state.settings.duck = e.target.checked; changed(); };
$('#musicUpload').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const fd = new FormData();
  fd.append('music', f);
  const r = await fetch('/api/music', { method: 'POST', body: fd }).then((x) => x.json());
  config = await api('/api/config');
  if (r.added && r.added[0]) state.settings.music = r.added[0];
  renderMusic();
  changed();
  toast('Music added');
};

function renderToggles() {
  for (const el of $$('[data-toggle]')) el.checked = state.settings.toggles[el.dataset.toggle] !== false;
}
for (const el of $$('[data-toggle]')) {
  el.onchange = () => {
    state.settings.toggles[el.dataset.toggle] = el.checked;
    if (el.dataset.toggle === 'music') { if (el.checked && playing) audio.startMusic(now()); else if (!el.checked) audio.stopMusic(); }
    preview.setState(state, duration);
    renderLog();
    paint();
    changed();
  };
}

$('#endingText').oninput = (e) => { state.settings.endingText = e.target.value; changed(); };
$('#endingText').onfocus = () => { if (!playing) seek(duration - 1.2); };

function usedFor(file) { return library.find((l) => l.file === file); }
const typeLabel = (t) => (EVENT_TYPES.find((x) => x.id === t) || EVENT_TYPES[0]).label;

function widgetThumb(ev) {
  const type = evType(ev);
  const text = (ev.text || ev.quote || '').trim();
  if (type === 'label') return `<div class="wthumb label"><span>${esc(text)}</span></div>`;
  if (type === 'clock') return `<div class="wthumb clock"><span>${esc(ev.text || '06:00')}</span></div>`;
  if (type === 'notes') return `<div class="wthumb notes"><div><p>${esc(text.split('\n')[0])}</p></div></div>`;
  return ev.image ? `<img src="/assets/broll/${encodeURIComponent(ev.image)}" alt="" loading="lazy" />` : '<div class="empty-img">pick a picture</div>';
}

function renderPics() {
  if (!state) return;
  const evs = state.events;
  $('#picCount').textContent = `${evs.length} event${evs.length === 1 ? '' : 's'}`;
  $('#picGrid').innerHTML = evs.map((ev, n) => {
    const type = evType(ev);
    const lib = type === 'picture' ? usedFor(ev.image) : null;
    return `<button class="pic ${ev.id === drawerEventId ? 'active' : ''}" data-ev="${esc(ev.id)}">
      <div class="thumb">${widgetThumb(ev)}
      ${lib && lib.used ? '<span class="used">used</span>' : ''}</div>
      <div class="meta"><b>v${String(n + 1).padStart(2, '0')}</b> · ${type === 'picture' ? '' : `<span class="type-chip">${esc(typeLabel(type))}</span>`}${esc(ev.zone)}<span class="q">${ev.time.toFixed(1)} s · “${esc(ev.quote)}”</span></div>
    </button>`;
  }).join('') + '<button class="pic add" id="picAdd"><div class="thumb">+ add an event<br/>at the playhead</div></button>';
}
$('#picGrid').onclick = (e) => {
  if (e.target.closest('#picAdd')) {
    const t = now();
    let idx = state.words.findIndex((w) => w.e >= t);
    if (idx < 0) idx = state.words.length - 1;
    addEvent(idx);
    return;
  }
  const b = e.target.closest('[data-ev]');
  if (b) openDrawer(b.dataset.ev);
};

function renderTranscript() {
  const box = $('#transcript');
  if (!state.words.length) {
    box.innerHTML = `<span class="empty">${state.status === 'ready' ? 'No words were detected.' : 'Transcript appears here once Whisper is done…'}</span>`;
    return;
  }
  const evWords = new Map(state.events.map((e) => [e.wordIndex, evType(e)]));
  box.innerHTML = state.words.map((w, i) => `<span class="w${w.bold ? ' b' : ''}${evWords.has(i) ? ' ev' : ''}${w.chapter ? ' ch' : ''}" data-i="${i}"${evWords.has(i) ? ` title="${esc(typeLabel(evWords.get(i)))} event"` : ''}>${esc(w.w)}</span>`).join(' ');
  lastWordIdx = -2;
}

function highlightTranscript(t) {
  if (!state || !state.words.length) return;
  let idx = -1;
  for (let i = 0; i < state.words.length; i++) { if (state.words[i].s <= t + 0.01) idx = i; else break; }
  if (idx !== lastWordIdx) {
    const spans = $('#transcript').children;
    const prev = spans[lastWordIdx];
    if (prev) prev.classList.remove('now');
    const cur = spans[idx];
    if (cur && state.words[idx].e + 0.25 >= t) {
      cur.classList.add('now');
      if (playing) {
        const box = $('#transcript');
        const top = cur.offsetTop - box.offsetTop;
        if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - 40) box.scrollTo({ top: top - 60, behavior: 'smooth' });
      }
    }
    lastWordIdx = idx;
  }
  const rows = $('#logBody').children;
  let li = -1;
  const wins = eventWindows(state.events, duration);
  wins.forEach((w) => { if (t >= w.start && t <= w.end) li = state.events.findIndex((x) => x.id === w.id); });
  if (li !== lastLogIdx) {
    if (rows[lastLogIdx]) rows[lastLogIdx].classList.remove('now');
    if (rows[li]) rows[li].classList.add('now');
    lastLogIdx = li;
  }
}

$('#transcript').addEventListener('click', (e) => {
  const w = e.target.closest('.w');
  if (!w) return;
  const i = +w.dataset.i;
  if (e.altKey) return showCtx(i, e.clientX, e.clientY);
  const ev = state.events.find((x) => x.wordIndex === i);
  if (ev) return showCtx(i, e.clientX, e.clientY);
  seek(state.words[i].s);
});
$('#transcript').addEventListener('contextmenu', (e) => {
  const w = e.target.closest('.w');
  if (!w) return;
  e.preventDefault();
  showCtx(+w.dataset.i, e.clientX, e.clientY);
});

const KIND = { picture: 'picture / card', label: 'label pill', clock: 'flip clock', notes: 'Notes card' };
function renderLog() {
  if (!state) return;
  const s = state.settings;
  $('#logBody').innerHTML = state.events.map((ev) => {
    const type = evType(ev);
    const file = s.toggles.sfx !== false ? eventSfx(s, type) : null;
    const what = type === 'picture' ? '' : ` “${esc((ev.text || '').split('\n')[0])}”`;
    return `<tr data-ev="${esc(ev.id)}"><td class="t">${ev.time.toFixed(2)} s</td><td><span class="kind">${KIND[type]}${ev.zone === 'above head' ? ' (above head)' : ''}</span>${what} · “${esc(ev.quote)}”</td><td class="f">${file ? esc(file) : '—'}</td></tr>`;
  }).join('') +
    ((s.endingText || '').trim() ? `<tr><td class="t">${Math.max(0, duration - 2).toFixed(2)} s</td><td><span class="kind">ending sticker</span> · “${esc(s.endingText)}”</td><td class="f">—</td></tr>` : '') ||
    '<tr><td colspan="3" class="kind">No events yet — right-click a word to add one.</td></tr>';
  lastLogIdx = -2;
}
$('#logBody').onclick = (e) => {
  const r = e.target.closest('tr[data-ev]');
  if (!r) return;
  const ev = state.events.find((x) => x.id === r.dataset.ev);
  if (ev) seek(ev.time);
};

function renderMarks() {
  $('#scrubMarks').innerHTML = state.events.map((ev) => `<i style="left:${(ev.time / duration) * 100}%"></i>`).join('');
}

// ------------------------------------------------------------------ word context menu
function setEventType(ev, type) {
  if (evType(ev) === type) return;
  ev.type = type;
  if (type === 'picture' && !ev.image) {
    const inProject = new Set(state.events.map((e) => e.image));
    const pick = library.find((l) => !l.used && !inProject.has(l.file)) || library[0];
    ev.image = pick ? pick.file : null;
  }
  if (type !== 'picture') ev.text = defaultWidgetText(type, state.words, ev.wordIndex);
  changed({ timeline: true });
}

function showCtx(i, x, y) {
  const w = state.words[i];
  const ev = state.events.find((e) => e.wordIndex === i);
  const ctx = $('#ctx');
  const types = (cur) => `<div class="ctx-types">${EVENT_TYPES.map((t) => `<button data-type="${t.id}" class="${cur === t.id ? 'on' : ''}">${esc(t.label)}</button>`).join('')}</div>`;
  ctx.innerHTML = `<div class="ctx-head"><div class="micro">${w.s.toFixed(2)} s</div><b>${esc(w.w)}</b></div>
    <button data-a="bold">${w.bold ? 'Remove bold' : 'Make bold (key word)'}<kbd>B</kbd></button>
    <button data-a="chapter">${w.chapter ? 'Remove chapter title' : 'Start a chapter title here'}</button>
    <hr/>
    ${ev ? `<div class="micro ctx-sub">Event type</div>${types(evType(ev))}
      <button data-a="assign">${evType(ev) === 'picture' ? 'Change picture…' : 'Edit text…'}</button><button data-a="zone">Move to ${ev.zone === 'bottom' ? 'above head' : 'bottom'}</button><button data-a="remove">Remove event</button>`
    : `<div class="micro ctx-sub">Add an event here</div>${types(null)}`}
    <hr/><button data-a="seek">Play from here</button>`;
  ctx.hidden = false;
  ctxShownAt = performance.now();
  const r = ctx.getBoundingClientRect();
  ctx.style.left = `${Math.min(x, innerWidth - r.width - 10)}px`;
  ctx.style.top = `${Math.min(y, innerHeight - r.height - 10)}px`;
  ctx.onclick = (e) => {
    const tb = e.target.closest('[data-type]');
    if (tb) {
      hideCtx();
      if (ev) { setEventType(ev, tb.dataset.type); seek(ev.time + 0.45); } else addEvent(i, tb.dataset.type);
      return;
    }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    hideCtx();
    if (a === 'bold') { w.bold = !w.bold; changed({ timeline: true }); }
    if (a === 'chapter') { w.chapter = !w.chapter; changed({ timeline: true }); if (w.chapter) seek(w.s + 0.4); }
    if (a === 'remove') { state.events = state.events.filter((x) => x !== ev); changed({ timeline: true }); }
    if (a === 'assign') openDrawer(ev.id);
    if (a === 'zone') { ev.zone = ev.zone === 'bottom' ? 'above head' : 'bottom'; changed({ timeline: true }); }
    if (a === 'seek') { seek(w.s); setPlaying(true); }
  };
}
let ctxShownAt = 0;
function hideCtx() { $('#ctx').hidden = true; }
document.addEventListener('click', (e) => { if (!e.target.closest('#ctx') && !e.target.closest('.transcript .w') && !e.altKey) hideCtx(); });
window.addEventListener('scroll', () => { if (performance.now() - ctxShownAt > 400) hideCtx(); }, true);

function addEvent(i, type = 'picture') {
  const existing = state.events.find((e) => e.wordIndex === i);
  if (existing) return openDrawer(existing.id);
  const inProject = new Set(state.events.map((e) => e.image));
  const pick = library.find((l) => !l.used && !inProject.has(l.file)) || library.find((l) => !inProject.has(l.file)) || library[0];
  const prev = [...state.events].reverse().find((e) => e.time < state.words[i].s);
  const ev = {
    id: `ev${Date.now().toString(36)}`,
    wordIndex: i,
    time: state.words[i].s,
    type,
    image: type === 'picture' && pick ? pick.file : null,
    text: type === 'picture' ? '' : defaultWidgetText(type, state.words, i),
    zone: prev && prev.zone === 'bottom' ? 'above head' : 'bottom',
    quote: '',
  };
  state.events.push(ev);
  changed({ timeline: true });
  openDrawer(ev.id);
}

// ------------------------------------------------------------------ drawer
function openDrawer(id) {
  drawerEventId = id;
  const ev = state.events.find((e) => e.id === id);
  if (!ev) return;
  if (!playing) seek(ev.time + 0.45);
  renderDrawer();
  $('#scrim').hidden = false;
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
  renderPics();
}
function closeDrawer() {
  drawerEventId = null;
  $('#scrim').hidden = true;
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  if (state) renderPics();
}
$('#drawerClose').onclick = closeDrawer;
$('#scrim').onclick = closeDrawer;

const TEXT_HINTS = {
  label: ['Label text', 'One short phrase on a rounded pill. The dot uses your hook colour.'],
  clock: ['Digits', 'Numbers or a time, like 06:30 or 30. Up to 8 characters.'],
  notes: ['Note', 'First line is the bold title, the rest is the body.'],
};

function renderDrawer() {
  const ev = state.events.find((e) => e.id === drawerEventId);
  if (!ev) return closeDrawer();
  const type = evType(ev);
  const n = state.events.indexOf(ev) + 1;
  $('#drawerKicker').textContent = `${typeLabel(type)} v${String(n).padStart(2, '0')} · ${ev.time.toFixed(2)} s`;
  $('#drawerTitle').textContent = `“${ev.quote}”`;
  $('#typeSeg').innerHTML = EVENT_TYPES.map((t) => `<button data-type="${t.id}" class="${t.id === type ? 'on' : ''}">${esc(t.label)}</button>`).join('');
  const lib = type === 'picture' ? usedFor(ev.image) : null;
  const info = type === 'picture'
    ? `<b>${esc(ev.image || 'No picture yet')}</b><br/>Appears on “${esc(state.words[ev.wordIndex].w)}” at ${ev.time.toFixed(2)} s<br/>${lib && lib.used ? `Also used in: ${esc(lib.usedIn.join(', '))}` : 'Not used in other reels'}`
    : `<b>${esc(typeLabel(type))}</b><br/>Appears on “${esc(state.words[ev.wordIndex].w)}” at ${ev.time.toFixed(2)} s<br/>Animates with your picture animation setting`;
  $('#drawerCurrent').innerHTML = `<div class="dthumb">${widgetThumb(ev)}</div><div class="info">${info}</div>`;
  $('#widgetTextBox').hidden = type === 'picture';
  if (type !== 'picture') {
    $('#evTextLabel').textContent = TEXT_HINTS[type][0];
    $('#evTextHint').textContent = TEXT_HINTS[type][1];
    if (document.activeElement !== $('#evText')) $('#evText').value = ev.text || '';
    $('#evText').rows = type === 'notes' ? 5 : 2;
  }
  $('#libSection').hidden = type !== 'picture';
  for (const b of $$('#zoneSeg button')) b.classList.toggle('on', b.dataset.zone === ev.zone);
  if (type === 'picture') {
    $('#libGrid').innerHTML = library.map((l) => `<button class="lib-item ${l.file === ev.image ? 'sel' : ''} ${l.inThis && l.file !== ev.image ? 'in-this' : ''}" data-file="${esc(l.file)}" title="${esc(l.file)}">
      <div class="thumb"><img src="/assets/broll/${encodeURIComponent(l.file)}" alt="" loading="lazy" />${l.used ? '<span class="used">used</span>' : ''}</div>
      <div class="name">${esc(l.file)}</div></button>`).join('') || '<p class="sub">Your B-roll folder is empty — add pictures above.</p>';
  }
}
$('#typeSeg').onclick = (e) => {
  const b = e.target.closest('[data-type]');
  if (!b) return;
  const ev = state.events.find((x) => x.id === drawerEventId);
  setEventType(ev, b.dataset.type);
  renderDrawer();
  seek(ev.time + 0.45);
};
$('#evText').oninput = (e) => {
  const ev = state.events.find((x) => x.id === drawerEventId);
  if (!ev) return;
  ev.text = e.target.value;
  changed();
  renderPics();
  paint();
};
$('#libGrid').onclick = (e) => {
  const b = e.target.closest('[data-file]');
  if (!b) return;
  const ev = state.events.find((x) => x.id === drawerEventId);
  ev.image = b.dataset.file;
  loadImage(`/assets/broll/${encodeURIComponent(ev.image)}`);
  changed({ timeline: true });
  renderDrawer();
  seek(ev.time + 0.45);
};
$('#zoneSeg').onclick = (e) => {
  const b = e.target.closest('[data-zone]');
  if (!b) return;
  const ev = state.events.find((x) => x.id === drawerEventId);
  ev.zone = b.dataset.zone;
  changed({ timeline: true });
  renderDrawer();
  seek(ev.time + 0.45);
};
$('#deleteEvent').onclick = () => {
  state.events = state.events.filter((x) => x.id !== drawerEventId);
  closeDrawer();
  changed({ timeline: true });
};
$('#brollAdd').onchange = async (e) => {
  const files = [...e.target.files];
  if (!files.length) return;
  const fd = new FormData();
  files.forEach((f) => fd.append('broll', f));
  await fetch('/api/broll', { method: 'POST', body: fd });
  e.target.value = '';
  await refreshLibrary();
  toast(`${files.length} picture${files.length > 1 ? 's' : ''} added to your B-roll folder`);
};

// ------------------------------------------------------------------ upload modal
const modal = $('#uploadModal');
function closeModal() { modal.hidden = true; }
$('#uploadBtn').onclick = () => { modal.hidden = false; };
modal.addEventListener('click', (e) => { if (e.target === modal || e.target.closest('[data-close]')) closeModal(); });

const picked = { video: null, broll: [], music: null };
function bindDrop(id, kind) {
  const el = $(id);
  const input = el.querySelector('input');
  const hint = el.querySelector('[data-hint]');
  const take = (files) => {
    files = [...files];
    if (kind === 'video') picked.video = files.find((f) => /\.(mp4|mov|m4v|webm)$/i.test(f.name)) || null;
    if (kind === 'broll') picked.broll = picked.broll.concat(files.filter((f) => /\.(jpe?g|png|webp)$/i.test(f.name)));
    if (kind === 'music') picked.music = files.find((f) => /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(f.name)) || null;
    const has = kind === 'broll' ? picked.broll.length : picked[kind];
    el.classList.toggle('has', !!has);
    if (kind === 'broll') { $$('#brollDrop, #folderDrop').forEach((d) => { d.classList.toggle('has', !!picked.broll.length); d.querySelector('[data-hint]').textContent = `${picked.broll.length} picture(s) selected`; }); }
    else if (has) hint.textContent = picked[kind].name;
  };
  input.onchange = () => take(input.files);
  el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', (e) => { e.preventDefault(); el.classList.remove('over'); take(e.dataTransfer.files); });
}
bindDrop('#videoDrop', 'video');
bindDrop('#brollDrop', 'broll');
bindDrop('#folderDrop', 'broll');
bindDrop('#musicDrop', 'music');

$('#uploadForm').onsubmit = (e) => {
  e.preventDefault();
  if (!picked.video) return toast('Pick a talking-head video first');
  const fd = new FormData();
  fd.append('name', picked.video.name.replace(/\.[^.]+$/, ''));
  fd.append('video', picked.video);
  picked.broll.forEach((f) => fd.append('broll', f, f.name));
  if (picked.music) fd.append('music', picked.music);
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/process-video');
  $('#uploadProgress').hidden = false;
  xhr.upload.onprogress = (ev) => {
    const p = ev.lengthComputable ? Math.round((ev.loaded / ev.total) * 100) : 0;
    $('#uploadBar').style.width = `${p}%`;
    $('#uploadPct').textContent = `Uploading ${p}%`;
  };
  xhr.onload = async () => {
    const j = JSON.parse(xhr.responseText || '{}');
    $('#uploadProgress').hidden = true;
    if (xhr.status !== 200) return toast(j.error || 'Upload failed');
    closeModal();
    picked.video = null; picked.broll = []; picked.music = null;
    $$('.drop').forEach((d) => d.classList.remove('has'));
    config = await api('/api/config');
    await loadProjects(j.id);
  };
  xhr.onerror = () => toast('Upload failed — is the server running?');
  xhr.send(fd);
};
$('#inboxBtn').onclick = async () => {
  try {
    const j = await api('/api/process-inbox', { method: 'POST' });
    closeModal();
    await loadProjects(j.id);
  } catch (err) { toast(err.message); }
};

// ------------------------------------------------------------------ export
// Export: Canvas draws every overlay frame (same renderer as the preview), the server stores them,
// then FFmpeg composites them over the reframed camera video with the voice, sounds and music.
$('#exportBtn').onclick = async () => {
  if (!state) return;
  if (state.status !== 'ready') return toast('This reel is still processing');
  const btn = $('#exportBtn');
  btn.disabled = true;
  if (playing) setPlaying(false);
  const panel = $('#exportPanel');
  panel.hidden = false;
  $('#downloadLink').hidden = true;
  $('#exportErr').hidden = true;
  const bar = (label, pct) => {
    $('#exportLabel').textContent = label;
    $('#exportPct').textContent = `${Math.round(pct)}%`;
    $('#exportBar').style.width = `${pct}%`;
  };
  const fail = (msg) => {
    btn.disabled = false;
    $('#exportLabel').textContent = 'Export failed';
    $('#exportErr').hidden = false;
    $('#exportErr').textContent = msg;
  };
  try {
    await flushSave();
    bar('Loading fonts and pictures', 0);
    const s = state.settings;
    const hf = HOOK_FONTS[s.hookFont];
    const sf = FONTS[s.font];
    await Promise.all([
      fontReady(hf.css, hf.weight), fontReady(sf.css, sf.weight), fontReady(sf.css, sf.boldWeight),
      fontReady('"DM Sans"', 600), fontReady('"Helvetica Neue"', 700), fontReady('"Helvetica Neue"', 400),
      document.fonts.load('italic 400 40px "Instrument Serif"').catch(() => {}),
    ]);
    const canvas = document.createElement('canvas');
    const r = new Preview(canvas, null, { fixed: true });
    r.setState(state, duration);
    await r.ready();

    const job = await api(`/api/export/${state.id}`, { method: 'POST' });
    const frames = job.frames;
    // Frames that are pixel-identical to the previous one are not re-encoded:
    // the server simply links the earlier PNG. PNG encoding runs a few frames ahead in parallel.
    const ctx2 = canvas.getContext('2d', { willReadFrequently: true });
    let prev = null;
    let lastSent = -1;
    let lastUpload = Promise.resolve();
    let dupes = 0;
    const inflight = new Set();
    let done = 0;
    const t0 = performance.now();
    const track = (p) => { inflight.add(p); p.finally(() => inflight.delete(p)); return p; };
    for (let n = 0; n < frames; n++) {
      r.draw(n / FPS, { overlay: true });
      const px = new Uint32Array(ctx2.getImageData(0, 0, W, H).data.buffer);
      let same = !!prev;
      if (same) for (let i = 0; i < px.length; i += 1) { if (px[i] !== prev[i]) { same = false; break; } }
      if (same) {
        dupes++;
        const src = lastSent;
        track(lastUpload.then(() => fetch(`/api/export/${job.id}/frame/${n}?same=${src}`, { method: 'PUT' }))
          .then((x) => { if (!x.ok) throw new Error(`frame ${n} failed (${x.status})`); done++; }));
      } else {
        prev = px;
        lastSent = n;
        const blobP = new Promise((res) => canvas.toBlob(res, 'image/png'));
        const idx = n;
        lastUpload = track(blobP.then((blob) => fetch(`/api/export/${job.id}/frame/${idx}`, { method: 'PUT', body: blob }))
          .then((x) => { if (!x.ok) throw new Error(`frame ${idx} upload failed (${x.status})`); done++; }));
      }
      if (inflight.size >= 6) await Promise.race(inflight);
      if (n % 10 === 0) {
        const fps = (n + 1) / ((performance.now() - t0) / 1000);
        bar(`Canvas drawing frames · ${n + 1}/${frames} · ${fps.toFixed(0)} fps`, (done / frames) * 70);
      }
    }
    await Promise.all(inflight);
    console.log(`[export] ${frames} frames, ${dupes} reused, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    bar('FFmpeg encoding video + music', 70);
    await api(`/api/export/${job.id}/finish`, { method: 'POST' });
    const poll = async () => {
      const j = await api(`/api/jobs/${job.id}`);
      bar(j.status === 'encoding' ? 'FFmpeg encoding video + music' : $('#exportLabel').textContent, 70 + j.progress * 0.3);
      if (j.status === 'encoding') return setTimeout(poll, 600);
      btn.disabled = false;
      if (j.status === 'done') {
        bar(`Done in ${j.seconds}s · exports/${j.file}`, 100);
        const a = $('#downloadLink');
        a.href = `/exports/${encodeURIComponent(j.file)}?download=1`;
        a.hidden = false;
        toast('Your reel is ready');
      } else fail(j.error || 'unknown error');
    };
    poll();
  } catch (err) {
    fail(err.message);
  }
};
async function flushSave() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  await api(`/api/project/${state.id}`, { method: 'PUT', body: payload() });
  $('#saveState').textContent = 'saved';
}

// ------------------------------------------------------------------ misc
let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

function renderEnv() {
  const b = (ok, label, tip) => `<span class="badge ${ok ? 'ok' : 'no'}" title="${esc(tip)}">${esc(label)}</span>`;
  $('#envBadges').innerHTML = [
    b(config.ffmpeg, config.encoder ? `ffmpeg · ${config.encoder}` : 'ffmpeg', config.ffmpeg ? 'FFmpeg found' : 'Install with: brew install ffmpeg'),
    b(config.whisper || config.openai, config.whisper ? 'whisper · local' : config.openai ? 'whisper · api' : 'whisper', config.whisper ? 'faster-whisper / openai-whisper installed' : 'pip3 install faster-whisper  — or set OPENAI_API_KEY in .env'),
  ].join('');
}

// live updates (processing status) + hot reload on file changes
function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('reload', () => location.reload());
  es.addEventListener('project', async (e) => {
    const d = JSON.parse(e.data);
    if (state && d.id === state.id && state.status !== 'ready') {
      const s = await api(`/api/project/${d.id}`);
      const becameReady = s.status === 'ready';
      state.status = s.status; state.log = s.log; state.error = s.error;
      renderStatus();
      if (becameReady) { await loadProjects(d.id); toast('Transcript and pictures are ready'); }
    }
  });
}

(async function init() {
  config = await api('/api/config');
  registerSfx(config.sfx.filter((x) => x.pack));
  renderEnv();
  await loadProjects();
  connectEvents();
  for (const f of [...Object.values(HOOK_FONTS), ...Object.values(FONTS)]) fontReady(f.css, f.weight).then(() => paint());
  document.fonts.ready.then(() => paint());
  requestAnimationFrame(tick);
})();
