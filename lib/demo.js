// Builds the pre-populated "rolik-demo" project: synthetic word-level timestamps,
// curated picture events and settings, so the studio looks complete on first launch.
import { quoteFor } from '../public/js/shared.js';
import { scoreWords } from './matcher.js';

const SCRIPT = "Nobody's saying it, so I will. Your morning routine is not about coffee. It's about the first decision you make. " +
  'I used to grab my phone before my eyes were even open. Now I write three lines in a notebook. That\'s it. Three lines. ' +
  "After thirty days, my focus doubled, and the chart doesn't lie. So tomorrow, before the city wakes up, try it. Be smart, stay sexy.";

export const DEMO_VERSION = 2;

const PLAN = [
  { word: "Nobody's", image: 'hush-secret.png', zone: 'bottom' },
  { word: 'coffee.', image: 'coffee-cup.png', zone: 'above head' },
  { word: 'decision', type: 'label', text: 'the first decision', zone: 'bottom' },
  { word: 'phone', image: 'phone-scroll.png', zone: 'bottom' },
  { word: 'notebook.', type: 'notes', text: 'Three lines\n1. what matters today\n2. one thing to skip\n3. who to thank', zone: 'bottom' },
  { word: 'thirty', type: 'clock', text: '30', zone: 'above head' },
  { word: 'chart', image: 'chart-growth.png', zone: 'bottom' },
  { word: 'city', image: 'city-sunrise.png', zone: 'above head' },
];

export const DEMO_IMAGES = [
  'hush-secret.png', 'coffee-cup.png', 'first-decision.png', 'phone-scroll.png', 'notebook-lines.png',
  'calendar-thirty-days.png', 'chart-growth.png', 'city-sunrise.png', 'clock-routine.png', 'plant-desk.png', 'books-stack.png',
];

export function buildDemoState() {
  const toks = SCRIPT.split(/\s+/);
  let t = 0.3;
  const words = toks.map((w) => {
    const len = w.replace(/[^a-z']/gi, '').length;
    const d = Math.max(0.16, Math.min(0.58, 0.1 + 0.052 * len));
    const word = { w, s: +t.toFixed(2), e: +(t + d).toFixed(2) };
    t += d + 0.035;
    if (/[,]$/.test(w)) t += 0.16;
    if (/[.!?]$/.test(w)) t += 0.34;
    return word;
  });
  const scores = scoreWords(words);
  const KEY = new Set(["nobody's", 'coffee.', 'decision', 'phone', 'three', 'notebook.', 'thirty', 'doubled,', 'lie.', 'tomorrow,', 'smart,']);
  words.forEach((w, i) => { w.bold = KEY.has(w.w.toLowerCase()) || scores[i] >= 4; });

  const events = [];
  let from = 0;
  PLAN.forEach((p, n) => {
    const i = words.findIndex((w, k) => k >= from && w.w === p.word);
    if (i < 0) return;
    from = i + 1;
    events.push({ id: `ev${String(n + 1).padStart(2, '0')}`, wordIndex: i, time: words[i].s, type: p.type || 'picture', image: p.image || null, text: p.text || '', zone: p.zone, quote: quoteFor(words, i) });
  });
  const last = words[words.length - 1];
  return {
    id: 'rolik-demo',
    name: 'Rolik demo — morning routine',
    demo: true,
    version: DEMO_VERSION,
    createdAt: new Date().toISOString(),
    status: 'ready',
    log: ['Demo project with sample word-level timestamps.'],
    video: { file: null, duration: +(last.e + 2.4).toFixed(2), width: 1080, height: 1920, hasAudio: false },
    transcript: { engine: 'demo', language: 'en' },
    words,
    events,
    settings: {
      font: 'Helvetica Neue',
      hookFont: 'Playfair Display',
      hookColor: '#E8B4BC',
      hook: { on: true, text: "nobody's saying it, so I will", tag: '[about editing]', dur: 2.6 },
      animation: 'bounce',
      subPos: 'cushion',
      subSize: 1,
      sfx: 'double-click',
      sfxVolume: 0.8,
      music: 'warm-lofi.wav',
      musicVolume: 0.35,
      duck: true,
      endingText: 'be smart, stay sexy',
      speed: 1,
      toggles: { sfx: true, music: true, zoom: true, glow: true },
    },
  };
}
