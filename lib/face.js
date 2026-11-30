// Face tracking for the 9:16 auto-reframe: FFmpeg samples frames, Apple Vision finds the face,
// then the track is gap-filled and smoothed so the crop glides instead of jittering.
import fs from 'node:fs';
import path from 'node:path';
import { run } from './proc.js';

const SAMPLE_FPS = 4;

async function ensureBinary(root) {
  const src = path.join(root, 'scripts', 'facetrack.swift');
  const bin = path.join(root, '.cache', 'facetrack-v1');
  if (fs.existsSync(bin) && fs.statSync(bin).mtimeMs >= fs.statSync(src).mtimeMs) return bin;
  if (process.platform !== 'darwin') throw new Error('face tracking needs macOS (Vision framework)');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  await run('swiftc', ['-O', '-swift-version', '5', src, '-o', bin], { timeoutMs: 180000 });
  return bin;
}

export function smoothTrack(raw, sampleFps = SAMPLE_FPS) {
  const n = raw.length;
  const found = raw.map((r, i) => (r ? i : -1)).filter((i) => i >= 0);
  if (!found.length) return { track: [], coverage: 0 };
  // gap-fill: linear between detections, hold at the edges
  const xs = new Array(n);
  const ys = new Array(n);
  let k = 0;
  for (let i = 0; i < n; i++) {
    while (k < found.length - 1 && found[k + 1] <= i) k++;
    const a = found[k];
    const b = found[Math.min(k + 1, found.length - 1)];
    if (i <= found[0]) { xs[i] = raw[found[0]].x; ys[i] = raw[found[0]].y; continue; }
    if (i >= found[found.length - 1]) { xs[i] = raw[found[found.length - 1]].x; ys[i] = raw[found[found.length - 1]].y; continue; }
    const p = b === a ? 0 : (i - a) / (b - a);
    xs[i] = raw[a].x + (raw[b].x - raw[a].x) * p;
    ys[i] = raw[a].y + (raw[b].y - raw[a].y) * p;
  }
  // moving average over ~1.75 s
  const R = Math.round(sampleFps * 0.875);
  const avg = (arr, i) => {
    let s = 0;
    let c = 0;
    for (let j = Math.max(0, i - R); j <= Math.min(n - 1, i + R); j++) { s += arr[j]; c++; }
    return s / c;
  };
  const track = [];
  const step = Math.max(1, Math.round(sampleFps / 2)); // keyframe every 0.5 s
  for (let i = 0; i < n; i += step) track.push({ t: +((i + 0.5) / sampleFps).toFixed(3), x: +avg(xs, i).toFixed(4), y: +avg(ys, i).toFixed(4) });
  const sizes = found.map((i) => raw[i].h).sort((a, b) => a - b);
  return { track, coverage: +(found.length / n).toFixed(3), faceHeight: sizes[Math.floor(sizes.length / 2)] };
}

export async function trackFaces(root, video, dir, log = () => {}) {
  const bin = await ensureBinary(root);
  const frames = path.join(dir, '.face-frames');
  fs.rmSync(frames, { recursive: true, force: true });
  fs.mkdirSync(frames, { recursive: true });
  log('Tracking your face frame by frame…');
  await run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', video, '-vf', `fps=${SAMPLE_FPS},scale=480:-2`, '-q:v', '5', path.join(frames, '%06d.jpg')]);
  const r = await run(bin, [frames], { timeoutMs: 15 * 60 * 1000 });
  fs.rmSync(frames, { recursive: true, force: true });
  const raw = JSON.parse(r.stdout.trim() || '[]');
  return smoothTrack(raw);
}
