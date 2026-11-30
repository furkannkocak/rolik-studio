// Automatic pause trimming: FFmpeg silencedetect finds the gaps in the voice,
// then the video is re-cut without them (keeping a short breath on each side).
import fs from 'node:fs';
import path from 'node:path';
import { run } from './proc.js';
import { pickEncoder } from './render.js';

const NOISE = process.env.PAUSE_NOISE_DB || '-35dB';
const MIN_PAUSE = Number(process.env.PAUSE_MIN || 0.5); // seconds of silence before we cut
const PAD = 0.12; // silence kept on each side of a cut
const TAIL = 1.0; // silence kept after the last word

export async function detectSilences(src) {
  const r = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', src, '-vn', '-af', `silencedetect=noise=${NOISE}:d=${MIN_PAUSE}`, '-f', 'null', '-'], { allowFail: true });
  const out = [];
  let cur = null;
  for (const line of r.stderr.split('\n')) {
    let m = line.match(/silence_start: (-?[\d.]+)/);
    if (m) { cur = { s: Math.max(0, +m[1]) }; continue; }
    m = line.match(/silence_end: ([\d.]+)/);
    if (m && cur) { cur.e = +m[1]; out.push(cur); cur = null; }
  }
  if (cur) out.push({ s: cur.s, e: null });
  return out;
}

export function planCuts(silences, duration) {
  const cuts = [];
  for (const sil of silences) {
    const e = sil.e == null ? duration : sil.e;
    if (sil.s <= 0.05) { if (e - PAD > 0.15) cuts.push({ s: 0, e: e - PAD }); continue; }
    if (sil.e == null || e >= duration - 0.05) { if (e - sil.s > TAIL + 0.2) cuts.push({ s: sil.s + TAIL, e: duration }); continue; }
    if (e - sil.s - 2 * PAD >= 0.25) cuts.push({ s: sil.s + PAD, e: e - PAD });
  }
  const keep = [];
  let t = 0;
  for (const c of cuts) {
    if (c.s - t > 0.05) keep.push({ s: t, e: c.s });
    t = c.e;
  }
  if (duration - t > 0.05) keep.push({ s: t, e: duration });
  const removed = cuts.reduce((a, c) => a + (c.e - c.s), 0);
  return { cuts, keep, removed };
}

/** @returns {Promise<{file:string|null, pauses:number, removed:number, originalDuration:number}>} */
export async function cutPauses(src, dir, duration, log = () => {}) {
  const silences = await detectSilences(src);
  const { cuts, keep, removed } = planCuts(silences, duration);
  if (!cuts.length || removed < 0.3 || !keep.length) {
    log('No long pauses to cut.');
    return { file: null, pauses: 0, removed: 0, originalDuration: duration };
  }
  log(`Cutting ${cuts.length} pause(s), ${removed.toFixed(1)} s in total…`);
  const f = (n) => n.toFixed(3);
  const graph = [];
  keep.forEach((k, i) => {
    graph.push(`[0:v]trim=start=${f(k.s)}:end=${f(k.e)},setpts=PTS-STARTPTS[v${i}]`);
    graph.push(`[0:a]atrim=start=${f(k.s)}:end=${f(k.e)},asetpts=PTS-STARTPTS,afade=t=in:d=0.012,afade=t=out:st=${f(Math.max(0, k.e - k.s - 0.012))}:d=0.012[a${i}]`);
  });
  graph.push(`${keep.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${keep.length}:v=1:a=1[v][a]`);
  const gfile = path.join(dir, 'cut-filtergraph.txt');
  fs.writeFileSync(gfile, graph.join(';\n'));
  const out = path.join(dir, 'cut.mp4');
  const enc = await pickEncoder();
  const vargs = enc.name === 'h264_videotoolbox' ? ['-c:v', 'h264_videotoolbox', '-b:v', '20M', '-profile:v', 'high', '-allow_sw', '1'] : enc.args;
  await run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-/filter_complex', gfile, '-map', '[v]', '-map', '[a]',
    ...vargs, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', out]);
  return { file: out, pauses: cuts.length, removed, originalDuration: duration };
}
