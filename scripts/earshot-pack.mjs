#!/usr/bin/env node
// Renders Rolik Studio's sound pack with earshot (https://github.com/Leonxlnx/earshot, MIT;
// rendered sounds are free for any use). Run once:  npm run sfx:earshot
// Output: assets/sfx/earshot/*.wav + manifest.json (the studio picks it up on start).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = process.env.EARSHOT || path.join(ROOT, '.tools', 'earshot', 'bin', 'earshot');
const OUT = path.join(ROOT, 'assets', 'sfx', 'earshot');

// id, label shown in the studio, and either a catalogue design (sound) or a request in words (want)
export const PACK = [
  { id: 'es-pop', label: 'Soft pop', sound: 'pop/mouth' },
  { id: 'es-bubble', label: 'Bubble pop', sound: 'bubblewrap/pop' },
  { id: 'es-sticker', label: 'Sticker slap', sound: 'book/place' },
  { id: 'es-shutter', label: 'Film shutter', sound: 'camera/shutter' },
  { id: 'es-whoosh', label: 'Airy whoosh', sound: 'whoosh/airy' },
  { id: 'es-trackpad', label: 'Trackpad click', sound: 'click/trackpad' },
  { id: 'es-toggle', label: 'Switch click', sound: 'toggle/up' },
  { id: 'es-key', label: 'Mechanical key', sound: 'keyboard/mechanical' },
  { id: 'es-dial', label: 'Dial notch', sound: 'dial/click' },
  { id: 'es-clock', label: 'Clock tick', sound: 'clock/mechanical' },
  { id: 'es-page', label: 'Page flick', sound: 'next/page' },
  { id: 'es-pen', label: 'Pen click', sound: 'pen/ballpoint' },
  { id: 'es-clapper', label: 'Clapperboard', sound: 'clapperboard/clap' },
  { id: 'es-chime', label: 'Soft chime', sound: 'notify/single' },
  { id: 'es-glass', label: 'Glass tick', sound: 'tick/glass' },
];

if (!fs.existsSync(BIN)) {
  console.error(`earshot not found at ${BIN}\nInstall it:  python3.12 -m venv .tools/earshot && .tools/earshot/bin/pip install "earshot @ git+https://github.com/Leonxlnx/earshot"`);
  process.exit(1);
}
fs.mkdirSync(OUT, { recursive: true });
const manifest = [];
for (const p of PACK) {
  const file = path.join(OUT, `${p.id}.wav`);
  const args = ['make', ...(p.want ? [p.want] : []), ...(p.sound ? ['--sound', p.sound] : []), '-o', file, '--lufs', '-16', '--seed', '7'];
  if (p.dur) args.push('--dur', String(p.dur));
  const r = spawnSync(BIN, args, { encoding: 'utf8' });
  if (r.status !== 0) { console.error(`✗ ${p.id}: ${(r.stderr || r.stdout).trim().split('\n').pop()}`); continue; }
  console.log(`✓ ${p.id.padEnd(12)} ${r.stdout.trim().split('\n').pop()}`);
  manifest.push({ id: p.id, label: p.label, file: `earshot/${p.id}.wav`, source: p.sound || p.want });
}
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ generator: 'earshot', sounds: manifest }, null, 2));
console.log(`\n${manifest.length} sounds → ${path.relative(ROOT, OUT)}/`);
