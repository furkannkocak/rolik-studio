// FFmpeg export engine: composites the final 1080x1920 60fps reel.
//   camera video -> face-centred 9:16 reframe -> jump-cut zoom beats
//   -> overlay frames drawn by the studio's Canvas renderer (widgets, hook, captions, glow, ending)
//   audio: voice + one sound per event + looped music ducked under the voice (sidechaincompress)
import fs from 'node:fs';
import path from 'node:path';
import { run, probe } from './proc.js';
import {
  W, H, FPS, LAYOUT, computeZoomBeats, soundCues, projectDuration, faceAt, cropRect,
} from '../public/js/shared.js';

let encoderCache = null;
const X264 = { name: 'libx264', args: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-profile:v', 'high'] };

export async function pickEncoder() {
  if (encoderCache) return encoderCache;
  const r = await run('ffmpeg', ['-hide_banner', '-encoders'], { allowFail: true });
  const list = r.stdout || '';
  if (process.platform === 'darwin' && /h264_videotoolbox/.test(list) && process.env.DISABLE_HWACCEL !== '1') {
    encoderCache = { name: 'h264_videotoolbox', args: ['-c:v', 'h264_videotoolbox', '-b:v', '16M', '-maxrate', '22M', '-profile:v', 'high', '-allow_sw', '1'] };
  } else if (/libx264/.test(list)) {
    encoderCache = X264;
  } else {
    encoderCache = { name: 'mpeg4', args: ['-c:v', 'mpeg4', '-q:v', '2'] };
  }
  return encoderCache;
}

// Piecewise-linear expression of t through keyframes [{t, v}], simplified to stay short.
function pwl(keys) {
  if (!keys.length) return '0';
  // drop keys that a straight line between their neighbours already predicts within 1.5px
  const kept = [keys[0]];
  for (let i = 1; i < keys.length - 1; i++) {
    const a = kept[kept.length - 1];
    const b = keys[i + 1];
    const k = (keys[i].t - a.t) / (b.t - a.t);
    if (Math.abs(a.v + (b.v - a.v) * k - keys[i].v) > 1.5) kept.push(keys[i]);
  }
  if (keys.length > 1) kept.push(keys[keys.length - 1]);
  if (kept.every((k) => Math.abs(k.v - kept[0].v) < 0.5)) return kept[0].v.toFixed(1);
  const f = (n) => n.toFixed(3);
  const parts = [`lt(t,${f(kept[0].t)})*${kept[0].v.toFixed(1)}`];
  for (let i = 0; i < kept.length - 1; i++) {
    const a = kept[i];
    const b = kept[i + 1];
    const slope = (b.v - a.v) / (b.t - a.t || 1);
    parts.push(`gte(t,${f(a.t)})*lt(t,${f(b.t)})*(${a.v.toFixed(1)}+${slope.toFixed(4)}*(t-${f(a.t)}))`);
  }
  const l = kept[kept.length - 1];
  parts.push(`gte(t,${f(l.t)})*${l.v.toFixed(1)}`);
  return parts.join('+');
}

// crop filter that reframes the source to 9:16 at a given zoom, following the face track.
function reframe(sw, sh, zoom, track, duration) {
  const r0 = cropRect(sw, sh, zoom, faceAt(track, 0));
  const cw = Math.round(r0.w / 2) * 2;
  const ch = Math.round(r0.h / 2) * 2;
  const xs = [];
  const ys = [];
  const step = 0.5;
  for (let t = 0; t <= duration + step; t += step) {
    const r = cropRect(sw, sh, zoom, faceAt(track, t));
    xs.push({ t, v: Math.min(r.x, sw - cw) });
    ys.push({ t, v: Math.min(r.y, sh - ch) });
  }
  return `crop=w=${cw}:h=${ch}:x='${pwl(xs)}':y='${pwl(ys)}',scale=${W}:${H}:flags=lanczos,setsar=1`;
}

/**
 * Composite a project to MP4.
 * @param framesDir directory holding the Canvas overlay frames 000000.png …
 * @returns {Promise<string>} output path
 */
export async function renderProject(root, state, { framesDir, onProgress = () => {}, log = () => {} } = {}) {
  const projDir = path.join(root, 'projects', state.id);
  const exportsDir = path.join(root, 'exports');
  fs.mkdirSync(exportsDir, { recursive: true });
  const duration = projectDuration(state);
  const D = duration.toFixed(3);
  const set = state.settings;
  const tg = set.toggles || {};
  const enc = await pickEncoder();
  log(`Encoder: ${enc.name}`);

  const args = ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:2'];
  let nIn = 0;
  const addInput = (arr) => { args.push(...arr); return nIn++; };

  // 0: camera
  let baseIdx;
  let hasVoice = false;
  let sw;
  let sh;
  if (state.video && state.video.file) {
    const file = path.join(projDir, state.video.file);
    baseIdx = addInput(['-i', file]);
    hasVoice = !!state.video.hasAudio;
    sw = state.video.width;
    sh = state.video.height;
    if (!sw || !sh) { const p = await probe(file); sw = p.width; sh = p.height; }
  } else {
    const demo = path.join(root, 'assets', 'demo', 'demo-speaker.png');
    baseIdx = addInput(['-loop', '1', '-framerate', String(FPS), '-t', D, '-i', demo]);
    const p = await probe(demo);
    sw = p.width;
    sh = p.height;
  }
  // 1: overlay frames from the Canvas renderer
  const ovIdx = addInput(['-framerate', String(FPS), '-start_number', '0', '-i', path.join(framesDir, '%06d.png')]);

  const track = state.face && state.face.track;
  const vf = [];
  vf.push(`[${baseIdx}:v]fps=${FPS},trim=duration=${D},setpts=PTS-STARTPTS[src]`);
  const segs = tg.zoom !== false ? computeZoomBeats(state.words, duration) : [];
  if (segs.length) {
    const enable = segs.map((s) => `between(t,${s.s.toFixed(3)},${(s.e - 0.001).toFixed(3)})`).join('+');
    vf.push('[src]split[sa][sb]');
    vf.push(`[sa]${reframe(sw, sh, 1, track, duration)}[n1]`);
    vf.push(`[sb]${reframe(sw, sh, LAYOUT.zoom.level, track, duration)}[z1]`);
    vf.push(`[n1][z1]overlay=0:0:enable='${enable}'[cam]`);
  } else {
    vf.push(`[src]${reframe(sw, sh, 1, track, duration)}[cam]`);
  }
  vf.push(`[${ovIdx}:v]format=rgba,setpts=PTS-STARTPTS[ov]`);
  vf.push('[cam][ov]overlay=0:0:format=auto:eof_action=pass,format=yuv420p[vout]');

  // ---- Audio ----
  const af = [];
  if (hasVoice) {
    af.push(`[${baseIdx}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=duration=${D},asetpts=PTS-STARTPTS[voice]`);
  } else {
    const si = addInput(['-f', 'lavfi', '-t', D, '-i', 'anullsrc=r=48000:cl=stereo']);
    af.push(`[${si}:a]anull[voice]`);
  }
  const mixIns = [];
  const musicOn = tg.music !== false && set.music && fs.existsSync(path.join(root, 'assets', 'music', set.music));
  if (musicOn && set.duck !== false) { af.push('[voice]asplit=2[vmain][vkey]'); mixIns.push('[vmain]'); } else mixIns.push('[voice]');

  // every event gets a sound (per event type when "a sound per event type" is on)
  const cues = soundCues(state, duration);
  const byFile = new Map();
  for (const c of cues) { if (!byFile.has(c.file)) byFile.set(c.file, []); byFile.get(c.file).push(c.t); }
  const sfxLabels = [];
  let g = 0;
  for (const [file, times] of byFile) {
    const src = path.join(root, 'assets', 'sfx', file);
    if (!fs.existsSync(src)) { log(`missing sound ${file}, skipped`); continue; }
    const fi = addInput(['-i', src]);
    const N = times.length;
    af.push(`[${fi}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${(set.sfxVolume ?? 0.8).toFixed(2)}${N > 1 ? `,asplit=${N}` : ''}${times.map((_, i) => `[sx${g}_${i}]`).join('')}`);
    times.forEach((t, i) => { af.push(`[sx${g}_${i}]adelay=${Math.round(t * 1000)}:all=1[sd${g}_${i}]`); sfxLabels.push(`[sd${g}_${i}]`); });
    g++;
  }
  if (sfxLabels.length) {
    af.push(`${sfxLabels.join('')}amix=inputs=${sfxLabels.length}:normalize=0:duration=longest[sfx]`);
    mixIns.push('[sfx]');
  }

  if (musicOn) {
    const mi = addInput(['-stream_loop', '-1', '-i', path.join(root, 'assets', 'music', set.music)]);
    const vol = (set.musicVolume ?? 0.3).toFixed(2);
    af.push(`[${mi}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=duration=${D},asetpts=PTS-STARTPTS,volume=${vol},afade=t=in:d=0.6,afade=t=out:st=${Math.max(0, duration - 1.5).toFixed(2)}:d=1.5[mus]`);
    if (set.duck !== false) {
      af.push('[mus][vkey]sidechaincompress=threshold=0.015:ratio=12:attack=20:release=420:makeup=1[musd]');
      mixIns.push('[musd]');
    } else mixIns.push('[mus]');
  }
  af.push(`${mixIns.join('')}amix=inputs=${mixIns.length}:normalize=0:duration=first,alimiter=limit=0.95[aout]`);

  const graph = [...vf, ...af].join(';\n');
  const graphFile = path.join(projDir, 'last-filtergraph.txt');
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(graphFile, graph);
  const outName = `${state.id}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.mp4`;
  const out = path.join(exportsDir, outName);
  const tail = ['-/filter_complex', graphFile, '-map', '[vout]', '-map', '[aout]'];
  const finish = (e) => [...e.args, '-pix_fmt', 'yuv420p', '-r', String(FPS), '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-t', D, '-movflags', '+faststart', out];

  let lastPct = 0;
  const go = (e) => run('ffmpeg', [...args, ...tail, ...finish(e)], {
    onStderr: (s) => {
      const m = s.match(/out_time_(?:us|ms)=(\d+)/g);
      if (m) {
        const us = Number(m[m.length - 1].split('=')[1]);
        const pct = Math.min(99, Math.round((us / 1e6 / duration) * 100));
        if (pct > lastPct) { lastPct = pct; onProgress(pct); }
      }
    },
  });
  try {
    await go(enc);
  } catch (e) {
    if (enc.name !== 'h264_videotoolbox') throw e;
    log('VideoToolbox failed, retrying with libx264…');
    encoderCache = X264;
    lastPct = 0;
    await go(X264);
  }
  onProgress(100);
  return out;
}
