#!/usr/bin/env node
// Rolik Studio — local-first Reel/TikTok editing studio.
// Zero npm dependencies: Node 18+ built-ins, plus ffmpeg and (optionally) Python Whisper.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseMultipart, safeName } from './lib/multipart.js';
import { ensureAudioAssets } from './lib/audiogen.js';
import { buildDemoState, DEMO_IMAGES, DEMO_VERSION } from './lib/demo.js';
import { matchProject } from './lib/matcher.js';
import { transcribe } from './lib/transcribe.js';
import { renderProject, pickEncoder } from './lib/render.js';
import { cutPauses } from './lib/pauses.js';
import { trackFaces } from './lib/face.js';
import { run, has, probe } from './lib/proc.js';
import { quoteFor, FONTS, SFX, registerSfx, FPS, EVENT_TYPES, projectDuration, firstSentence } from './public/js/shared.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const DIR = {
  public: path.join(ROOT, 'public'),
  broll: path.join(ROOT, 'assets', 'broll'),
  sfx: path.join(ROOT, 'assets', 'sfx'),
  music: path.join(ROOT, 'assets', 'music'),
  fonts: path.join(ROOT, 'assets', 'fonts'),
  demo: path.join(ROOT, 'assets', 'demo'),
  projects: path.join(ROOT, 'projects'),
  exports: path.join(ROOT, 'exports'),
  inbox: path.join(ROOT, 'inbox'),
  cache: path.join(ROOT, '.cache'),
};
const HISTORY = path.join(ROOT, 'usage-history.json');
const IMG_RE = /\.(jpe?g|png|webp)$/i;
const VID_RE = /\.(mp4|mov|m4v|webm|mkv)$/i;
const AUD_RE = /\.(mp3|wav|m4a|aac|ogg|flac)$/i;

// ---------- .env ----------
(function loadEnv() {
  const f = path.join(ROOT, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
})();

for (const d of Object.values(DIR)) fs.mkdirSync(d, { recursive: true });
fs.mkdirSync(path.join(DIR.inbox, 'broll'), { recursive: true });

// ---------- helpers ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

function send(res, code, body, type = 'application/json') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(data);
}
const json = (res, obj, code = 200) => send(res, code, obj);
const fail = (res, code, msg) => json(res, { error: msg }, code);

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function serveFile(req, res, file, { download = false } = {}) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return fail(res, 404, 'not found');
  const st = fs.statSync(file);
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  if (download) headers['Content-Disposition'] = `attachment; filename="${path.basename(file)}"`;
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  if (range) {
    let start = range[1] ? parseInt(range[1], 10) : 0;
    let end = range[2] ? parseInt(range[2], 10) : st.size - 1;
    if (!range[1] && range[2]) { start = st.size - parseInt(range[2], 10); end = st.size - 1; }
    end = Math.min(end, st.size - 1);
    if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    fs.createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }
}

function inside(base, p) {
  const r = path.resolve(base, p);
  return r.startsWith(path.resolve(base) + path.sep) ? r : null;
}

function uniquePath(dir, name) {
  let n = safeName(name);
  const ext = path.extname(n);
  const stem = n.slice(0, n.length - ext.length);
  let k = 1;
  while (fs.existsSync(path.join(dir, n))) n = `${stem}-${++k}${ext}`;
  return path.join(dir, n);
}

// ---------- project state ----------
const projFile = (id) => path.join(DIR.projects, id, 'project-state.json');
function loadProject(id) {
  if (!/^[\w-]+$/.test(id)) return null;
  const f = projFile(id);
  if (!fs.existsSync(f)) return null;
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}
function saveProject(state) {
  state.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.join(DIR.projects, state.id), { recursive: true });
  const f = projFile(state.id);
  fs.writeFileSync(f + '.tmp', JSON.stringify(state, null, 2));
  fs.renameSync(f + '.tmp', f);
  updateHistory(state);
  broadcast('project', { id: state.id, status: state.status, updatedAt: state.updatedAt });
}
function listProjects() {
  return fs.readdirSync(DIR.projects).filter((d) => fs.existsSync(projFile(d))).map((d) => {
    const s = loadProject(d);
    return { id: s.id, name: s.name, status: s.status, demo: !!s.demo, updatedAt: s.updatedAt || s.createdAt };
  }).sort((a, b) => (a.demo ? 1 : 0) - (b.demo ? 1 : 0) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

// ---------- usage history (which pictures appeared in which reels) ----------
function readHistory() {
  try { return JSON.parse(fs.readFileSync(HISTORY, 'utf8')); } catch { return {}; }
}
function updateHistory(state) {
  const h = readHistory();
  for (const k of Object.keys(h)) {
    h[k] = (h[k] || []).filter((p) => p !== state.id);
    if (!h[k].length) delete h[k];
  }
  for (const ev of state.events || []) {
    if (!ev.image) continue;
    h[ev.image] = Array.from(new Set([...(h[ev.image] || []), state.id]));
  }
  fs.writeFileSync(HISTORY, JSON.stringify(h, null, 2));
}
function brollLibrary(projectId) {
  const h = readHistory();
  return fs.readdirSync(DIR.broll).filter((f) => IMG_RE.test(f)).map((f) => {
    const usedIn = (h[f] || []).filter((p) => p !== projectId);
    const st = fs.statSync(path.join(DIR.broll, f));
    return { file: f, used: usedIn.length > 0, usedIn, inThis: (h[f] || []).includes(projectId), mtime: st.mtimeMs };
  }).sort((a, b) => b.mtime - a.mtime);
}

// ---------- server-sent events (live status + hot reload) ----------
const clients = new Set();
function broadcast(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(msg);
}
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 20000);

let reloadTimer = null;
try {
  fs.watch(DIR.public, { recursive: true }, () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => broadcast('reload', {}), 150);
  });
} catch { /* recursive watch unsupported on some Linux builds */ }

// ---------- pipeline ----------
async function processVideo(state, videoPath, freshImages) {
  const log = (m) => {
    state.log.push(m);
    console.log(`  [${state.id}] ${m}`);
    saveProject(state);
  };
  try {
    state.status = 'probing'; log('Reading video…');
    let info = await probe(videoPath);
    const dir = path.dirname(videoPath);
    state.pipeline = { originalDuration: info.duration };

    // 1. cut pauses
    if (info.hasAudio && process.env.CUT_PAUSES !== '0') {
      state.status = 'cutting'; log('Finding pauses in your voice…');
      try {
        const cut = await cutPauses(videoPath, dir, info.duration, log);
        state.pipeline.pauses = cut.pauses;
        state.pipeline.removed = +cut.removed.toFixed(2);
        if (cut.file) { videoPath = cut.file; info = await probe(videoPath); }
      } catch (e) { log(`(pause cutting skipped: ${e.message.slice(0, 200)})`); }
    }
    state.video = { file: path.basename(videoPath), ...info };

    // 2. face tracking runs alongside transcription
    state.status = 'transcribing'; log('Extracting voice and transcribing word-level timestamps…');
    const facing = trackFaces(ROOT, videoPath, dir, log).then((f) => {
      state.face = f;
      log(f.coverage ? `Face found in ${Math.round(f.coverage * 100)}% of frames.` : 'No face found, the frame stays centred.');
    }).catch((e) => { state.pipeline.faceError = e.message.slice(0, 200); log(`(face tracking unavailable: ${e.message.slice(0, 160)})`); });
    const tr = await transcribe(ROOT, videoPath, dir, log);
    state.transcript = { engine: tr.engine, language: tr.language };
    log(`Transcribed ${tr.words.length} words with ${tr.engine}.`);
    await facing;

    // 3. events
    state.status = 'matching'; log('Matching key words to events…');
    const fresh = new Set(freshImages);
    const pool = brollLibrary(state.id).map((b) => ({ file: b.file, used: b.used, fresh: fresh.has(b.file) }));
    const m = matchProject(tr.words, pool, info.duration || tr.words[tr.words.length - 1].e + 1);
    state.words = m.words;
    state.events = m.events;
    if (!state.settings.hook.text) state.settings.hook.text = firstSentence(m.words);
    state.status = 'ready';
    const kinds = {};
    for (const e of m.events) kinds[e.type] = (kinds[e.type] || 0) + 1;
    log(`Ready: ${m.words.filter((w) => w.bold).length} key words, ${m.events.length} events (${Object.entries(kinds).map(([k, v]) => `${v} ${k}`).join(', ')}).`);
  } catch (e) {
    state.status = 'error';
    state.error = e.message;
    log(`Error: ${e.message}`);
  }
}

function newProjectState(name) {
  const id = `reel-${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(2).toString('hex')}`;
  const base = buildDemoState().settings;
  return {
    id, name: name || id, demo: false, createdAt: new Date().toISOString(), status: 'uploading', log: [],
    video: null, words: [], events: [], settings: { ...base, hook: { ...base.hook, text: '', tag: '' }, toggles: { ...base.toggles } },
  };
}

// ---------- export jobs ----------
// 1) POST /api/export/:project       → job (the studio then draws every overlay frame with Canvas)
// 2) PUT  /api/export/:job/frame/:n  → one transparent PNG frame
// 3) POST /api/export/:job/finish    → FFmpeg composites camera + frames + audio
const jobs = new Map();
function createJob(state) {
  const id = crypto.randomBytes(4).toString('hex');
  const frames = Math.ceil(projectDuration(state) * FPS);
  const dir = path.join(DIR.cache, 'frames', id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const job = { id, project: state.id, status: 'receiving', progress: 0, frames, received: 0, log: [], file: null, error: null, startedAt: Date.now(), dir };
  jobs.set(id, job);
  return job;
}
const publicJob = (j) => { const { dir, ...rest } = j; return rest; };

function finishJob(job) {
  const state = loadProject(job.project);
  job.status = 'encoding';
  renderProject(ROOT, state, {
    framesDir: job.dir,
    onProgress: (p) => { job.progress = p; broadcast('export', publicJob(job)); },
    log: (m) => { job.log.push(m); console.log(`  [export ${job.id}] ${m}`); },
  }).then((out) => {
    job.status = 'done';
    job.file = path.basename(out);
    job.seconds = Math.round((Date.now() - job.startedAt) / 100) / 10;
    broadcast('export', publicJob(job));
    console.log(`  ✓ Exported ${path.relative(ROOT, out)} in ${job.seconds}s`);
  }).catch((e) => {
    job.status = 'error';
    job.error = e.message.slice(-1500);
    broadcast('export', publicJob(job));
    console.error(`  ✗ Export failed: ${e.message.slice(-600)}`);
  }).finally(() => {
    fs.rm(job.dir, { recursive: true, force: true }, () => {});
  });
}

// ---------- routes ----------
async function handle(req, res) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = decodeURIComponent(url.pathname);
  const M = req.method;

  if (p === '/' || p === '/index.html') return serveFile(req, res, path.join(DIR.public, 'index.html'));

  if (p === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 1500\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (p === '/api/config' && M === 'GET') {
    return json(res, {
      fonts: Object.keys(FONTS), sfx: SFX, fps: FPS,
      music: fs.readdirSync(DIR.music).filter((f) => AUD_RE.test(f)),
      ffmpeg: STATUS.ffmpeg, whisper: STATUS.whisper, openai: !!process.env.OPENAI_API_KEY, encoder: STATUS.encoder,
    });
  }

  if (p === '/api/projects' && M === 'GET') return json(res, listProjects());

  let m;
  if ((m = p.match(/^\/api\/project\/([\w-]+)$/))) {
    const st = loadProject(m[1]);
    if (!st) return fail(res, 404, 'project not found');
    if (M === 'GET') return json(res, st);
    if (M === 'PUT') {
      const body = await readJson(req);
      // Only editable fields are accepted from the studio.
      if (Array.isArray(body.words)) st.words = st.words.map((w, i) => ({ ...w, bold: !!(body.words[i] && body.words[i].bold), chapter: !!(body.words[i] && body.words[i].chapter) }));
      if (Array.isArray(body.events)) {
        st.events = body.events.filter((e) => st.words[e.wordIndex]).map((e, n) => ({
          id: e.id || `ev${n + 1}`, wordIndex: e.wordIndex, time: +(+e.time).toFixed(2),
          type: EVENT_TYPES.some((t) => t.id === e.type) ? e.type : 'picture',
          image: e.image || null, text: typeof e.text === 'string' ? e.text.slice(0, 600) : '',
          zone: e.zone === 'above head' ? 'above head' : 'bottom', quote: quoteFor(st.words, e.wordIndex),
        })).sort((a, b) => a.time - b.time);
      }
      if (body.settings) st.settings = { ...st.settings, ...body.settings, toggles: { ...st.settings.toggles, ...(body.settings.toggles || {}) } };
      if (typeof body.name === 'string') st.name = body.name.slice(0, 120);
      saveProject(st);
      return json(res, { ok: true, updatedAt: st.updatedAt });
    }
  }

  if (p === '/api/process-video' && M === 'POST') {
    const state = newProjectState();
    const dir = path.join(DIR.projects, state.id);
    fs.mkdirSync(dir, { recursive: true });
    const fresh = [];
    let video = null;
    const { fields, files } = await parseMultipart(req, (field, filename) => {
      if (field === 'video' && VID_RE.test(filename)) return path.join(dir, `source${path.extname(filename).toLowerCase()}`);
      if (field === 'broll' && IMG_RE.test(filename)) return uniquePath(DIR.broll, filename);
      if (field === 'music' && AUD_RE.test(filename)) return uniquePath(DIR.music, filename);
      return null;
    });
    for (const f of files) {
      if (f.field === 'video') video = f.path;
      if (f.field === 'broll') fresh.push(path.basename(f.path));
      if (f.field === 'music') state.settings.music = path.basename(f.path);
    }
    if (!video) return fail(res, 400, 'Please include a talking-head video (.mp4 or .mov).');
    state.name = fields.name || path.basename(files.find((f) => f.field === 'video').filename).replace(/\.[^.]+$/, '');
    state.log.push(`Uploaded video and ${fresh.length} B-roll picture(s).`);
    saveProject(state);
    json(res, { id: state.id });
    processVideo(state, video, fresh);
    return;
  }

  if (p === '/api/process-inbox' && M === 'POST') {
    const vids = fs.readdirSync(DIR.inbox).filter((f) => VID_RE.test(f))
      .map((f) => ({ f, t: fs.statSync(path.join(DIR.inbox, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    if (!vids.length) return fail(res, 400, `No video found in ${path.relative(process.cwd(), DIR.inbox) || 'inbox'}/`);
    const state = newProjectState(vids[0].f.replace(/\.[^.]+$/, ''));
    const dir = path.join(DIR.projects, state.id);
    fs.mkdirSync(dir, { recursive: true });
    const video = path.join(dir, `source${path.extname(vids[0].f).toLowerCase()}`);
    fs.copyFileSync(path.join(DIR.inbox, vids[0].f), video);
    const fresh = [];
    const ib = path.join(DIR.inbox, 'broll');
    for (const f of fs.readdirSync(ib).filter((x) => IMG_RE.test(x))) {
      const dest = path.join(DIR.broll, safeName(f));
      if (!fs.existsSync(dest)) fs.copyFileSync(path.join(ib, f), dest);
      fresh.push(path.basename(dest));
    }
    const mus = fs.readdirSync(DIR.inbox).find((f) => AUD_RE.test(f));
    if (mus) { const d = path.join(DIR.music, safeName(mus)); fs.copyFileSync(path.join(DIR.inbox, mus), d); state.settings.music = path.basename(d); }
    state.log.push(`Imported ${vids[0].f} and ${fresh.length} B-roll picture(s) from inbox/.`);
    saveProject(state);
    json(res, { id: state.id });
    processVideo(state, video, fresh);
    return;
  }

  if (p === '/api/broll' && M === 'GET') return json(res, brollLibrary(url.searchParams.get('project') || ''));
  if (p === '/api/broll' && M === 'POST') {
    const { files } = await parseMultipart(req, (field, fn) => (IMG_RE.test(fn) ? uniquePath(DIR.broll, fn) : null));
    return json(res, { added: files.map((f) => path.basename(f.path)) });
  }
  if (p === '/api/music' && M === 'POST') {
    const { files } = await parseMultipart(req, (field, fn) => (AUD_RE.test(fn) ? uniquePath(DIR.music, fn) : null));
    return json(res, { added: files.map((f) => path.basename(f.path)) });
  }

  if ((m = p.match(/^\/api\/export\/(\w+)\/frame\/(\d+)$/)) && M === 'PUT') {
    const job = jobs.get(m[1]);
    const n = Number(m[2]);
    if (!job || job.status !== 'receiving') return fail(res, 404, 'no such export job');
    if (n >= job.frames) return fail(res, 400, 'frame out of range');
    const file = path.join(job.dir, `${String(n).padStart(6, '0')}.png`);
    const same = url.searchParams.get('same');
    if (same != null) {
      // identical to an earlier frame: link it instead of storing another copy
      const src = path.join(job.dir, `${String(Number(same)).padStart(6, '0')}.png`);
      for (let k = 0; k < 200 && !fs.existsSync(src); k++) await new Promise((r) => setTimeout(r, 25));
      if (!fs.existsSync(src)) return fail(res, 409, `frame ${same} has not arrived`);
      fs.rmSync(file, { force: true });
      fs.linkSync(src, file);
      job.received++;
      return json(res, { ok: true });
    }
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(file);
      req.pipe(ws);
      ws.on('finish', resolve);
      ws.on('error', reject);
      req.on('error', reject);
    });
    job.received++;
    return json(res, { ok: true });
  }
  if ((m = p.match(/^\/api\/export\/(\w+)\/finish$/)) && M === 'POST') {
    const job = jobs.get(m[1]);
    if (!job || job.status !== 'receiving') return fail(res, 404, 'no such export job');
    const have = fs.readdirSync(job.dir).filter((f) => f.endsWith('.png')).length;
    if (have < job.frames) return fail(res, 409, `only ${have} of ${job.frames} frames arrived`);
    finishJob(job);
    return json(res, publicJob(job));
  }
  if ((m = p.match(/^\/api\/export\/([\w-]+)$/)) && M === 'POST') {
    if (!STATUS.ffmpeg) return fail(res, 500, 'ffmpeg was not found on PATH. Install it (brew install ffmpeg) and restart.');
    const st = loadProject(m[1]);
    if (!st) return fail(res, 404, 'project not found');
    if (st.status !== 'ready') return fail(res, 409, 'Project is still processing.');
    return json(res, publicJob(createJob(st)));
  }
  if ((m = p.match(/^\/api\/jobs\/(\w+)$/))) {
    const j = jobs.get(m[1]);
    return j ? json(res, publicJob(j)) : fail(res, 404, 'no such job');
  }

  // static
  if (M === 'GET' || M === 'HEAD') {
    let f = null;
    if (p.startsWith('/assets/')) f = inside(path.join(ROOT, 'assets'), p.slice(8));
    else if (p.startsWith('/exports/')) { f = inside(DIR.exports, p.slice(9)); if (f) return serveFile(req, res, f, { download: url.searchParams.has('download') }); }
    else if (p.startsWith('/media/')) {
      const [, id, file] = p.split('/').filter(Boolean);
      if (/^[\w-]+$/.test(id || '') && file && !file.includes('..') && VID_RE.test(file)) f = path.join(DIR.projects, id, path.basename(file));
    } else f = inside(DIR.public, p.slice(1));
    if (f) return serveFile(req, res, f);
  }
  fail(res, 404, 'not found');
}

// ---------- startup ----------
const STATUS = { ffmpeg: false, whisper: false, encoder: null, pack: 0 };

function ensureDemo() {
  const missingImg = DEMO_IMAGES.filter((f) => !fs.existsSync(path.join(DIR.broll, f)));
  for (const f of missingImg) {
    const src = path.join(DIR.demo, 'broll', f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(DIR.broll, f));
  }
  // Seed history once so the library shows "used" badges from earlier reels.
  if (!fs.existsSync(HISTORY)) {
    fs.writeFileSync(HISTORY, JSON.stringify({
      'clock-routine.png': ['reel-week-47'], 'coffee-cup.png': ['reel-week-46'], 'books-stack.png': ['reel-week-46'],
    }, null, 2));
  }
  const demo = fs.existsSync(projFile('rolik-demo')) ? loadProject('rolik-demo') : null;
  if (!demo || (demo.version || 1) < DEMO_VERSION) saveProject(buildDemoState());
}

async function ensureFonts() {
  const want = {
    'CourierPrime-Regular.ttf': 'https://raw.githubusercontent.com/google/fonts/main/ofl/courierprime/CourierPrime-Regular.ttf',
    'CourierPrime-Bold.ttf': 'https://raw.githubusercontent.com/google/fonts/main/ofl/courierprime/CourierPrime-Bold.ttf',
    'InstrumentSerif-Regular.ttf': 'https://raw.githubusercontent.com/google/fonts/main/ofl/instrumentserif/InstrumentSerif-Regular.ttf',
    'InstrumentSerif-Italic.ttf': 'https://raw.githubusercontent.com/google/fonts/main/ofl/instrumentserif/InstrumentSerif-Italic.ttf',
  };
  for (const [name, u] of Object.entries(want)) {
    const f = path.join(DIR.fonts, name);
    if (fs.existsSync(f)) continue;
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
      if (r.ok) fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    } catch { /* offline: libass falls back to a system font */ }
  }
}

function loadSoundPack() {
  const f = path.join(DIR.sfx, 'earshot', 'manifest.json');
  if (!fs.existsSync(f)) return 0;
  try {
    const m = JSON.parse(fs.readFileSync(f, 'utf8'));
    registerSfx(m.sounds.filter((x) => fs.existsSync(path.join(DIR.sfx, x.file))));
    return m.sounds.length;
  } catch { return 0; }
}

async function main() {
  const made = ensureAudioAssets(ROOT);
  STATUS.pack = loadSoundPack();
  fs.rmSync(path.join(DIR.cache, 'frames'), { recursive: true, force: true }); // leftovers of interrupted exports
  ensureDemo();
  STATUS.ffmpeg = await has('ffmpeg') && await has('ffprobe');
  STATUS.whisper = (await run(process.env.PYTHON || 'python3', ['-c', 'import importlib.util as u,sys; sys.exit(0 if (u.find_spec("faster_whisper") or u.find_spec("whisper")) else 1)'], { allowFail: true })).code === 0;
  if (STATUS.ffmpeg) STATUS.encoder = (await pickEncoder()).name;
  ensureFonts();

  http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error(e);
      if (!res.headersSent) fail(res, 500, e.message);
      else res.end();
    });
  }).listen(PORT, '127.0.0.1', () => {
    const rel = (d) => path.relative(process.cwd(), d) || '.';
    const ok = (b) => (b ? '\x1b[32m✓\x1b[0m' : '\x1b[33m✗\x1b[0m');
    console.log(`
  \x1b[1mRolik Studio\x1b[0m  →  \x1b[36mhttp://localhost:${PORT}\x1b[0m

  ${ok(STATUS.ffmpeg)} ffmpeg ${STATUS.ffmpeg ? `(encoder: ${STATUS.encoder})` : '— install with: brew install ffmpeg'}
  ${ok(STATUS.whisper)} local Whisper ${STATUS.whisper ? '' : '— install with: pip3 install faster-whisper'}
  ${ok(!!process.env.OPENAI_API_KEY)} OpenAI API fallback ${process.env.OPENAI_API_KEY ? '' : '(optional: add OPENAI_API_KEY to .env)'}
  ${made ? `✓ generated ${made} sound/music files in assets/` : '✓ sound effects ready in assets/sfx/'}
  ${ok(STATUS.pack > 0)} earshot sound pack ${STATUS.pack ? `(${STATUS.pack} sounds)` : '— render it with: npm run sfx:earshot'}

  How to start a reel:
   • In the studio click "+ Upload Video & B-Roll", or
   • Drop a talking-head video (.mp4/.mov) into   ${rel(DIR.inbox)}/
     and B-roll pictures (.jpg/.png/.webp) into     ${rel(path.join(DIR.inbox, 'broll'))}/
     (optional music .mp3/.wav into ${rel(DIR.inbox)}/), then click "Import from inbox".
   • Your whole B-roll pool lives in                ${rel(DIR.broll)}/
   • Finished MP4s are written to                   ${rel(DIR.exports)}/
`);
  });
}

main();
