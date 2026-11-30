// Semantic B-roll & beat matcher.
// 1) scores every spoken word for emphasis -> bold key words
// 2) picks well-spaced trigger words -> underlined events
// 3) assigns the best picture to each event (filename tokens vs. nearby words),
//    preferring fresh uploads, then pictures never used in other reels.
import { quoteFor, defaultWidgetText } from '../public/js/shared.js';

const STOP = new Set(`a an the and or but if then so of to in on at by for with from up out as is are was were be been being am
i me my mine we us our you your yours he him his she her it its they them their this that these those there here
do does did doing have has had having will would can could should shall may might must not no yes just very really
what which who whom whose when where why how all any both each few more most other some such only own same than too
s t don't im i'm it's that's you're we're they're i've you've i'll you'll gonna wanna like um uh okay ok yeah oh well
about into over after before again further once also even still because while during until against between through
get got go going went make made know think say said thing things way lot kind sort`.split(/\s+/));

const POWER = new Set(`never nobody nothing everyone everybody everything always secret truth real actually biggest best worst
free money million billion thousand hundred double doubled triple half zero only first last stop start mistake wrong
right important crazy insane huge massive simple easy hard fast slow love hate fear rich broke smart stupid change
focus results proof lie lies honest exactly problem solution save lose win`.split(/\s+/));

const SYNONYMS = {
  coffee: ['cup', 'espresso', 'latte', 'cafe', 'mug', 'morning'],
  phone: ['iphone', 'mobile', 'screen', 'scroll', 'scrolling', 'notification', 'notifications', 'app', 'apps'],
  money: ['cash', 'dollar', 'dollars', 'income', 'salary', 'paid', 'pay', 'rich', 'wealth', 'invest', 'investing'],
  notebook: ['journal', 'write', 'writing', 'notes', 'pen', 'paper', 'lines', 'diary'],
  chart: ['graph', 'growth', 'data', 'numbers', 'stats', 'results', 'focus', 'doubled', 'percent'],
  city: ['street', 'town', 'downtown', 'buildings', 'traffic', 'wakes', 'urban'],
  sunrise: ['morning', 'sun', 'dawn', 'early', 'wake', 'tomorrow', 'day'],
  books: ['book', 'read', 'reading', 'library', 'learn', 'study'],
  plant: ['grow', 'growth', 'garden', 'green', 'nature', 'habit', 'habits'],
  laptop: ['computer', 'work', 'email', 'emails', 'desk', 'office', 'code'],
  gym: ['workout', 'train', 'training', 'run', 'running', 'fitness', 'body'],
  calendar: ['days', 'thirty', 'week', 'weeks', 'month', 'schedule', 'date'],
  brain: ['mind', 'think', 'focus', 'decision', 'decisions', 'attention', 'idea'],
  clock: ['time', 'minutes', 'hour', 'hours', 'routine', 'late'],
};

export function stem(w) {
  let s = String(w).toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9']/g, '');
  s = s.replace(/'s$/, '');
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  return s;
}

function bare(w) { return String(w).toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9']/g, ''); }

export function imageTokens(filename) {
  const base = filename.replace(/\.[a-z0-9]+$/i, '').toLowerCase();
  const toks = base.split(/[^a-z]+/).filter((t) => t.length > 2 && !/^(img|dsc|image|photo|broll|pic|copy|final|edit)$/.test(t));
  const out = new Set();
  for (const t of toks) {
    out.add(stem(t));
    for (const [k, syn] of Object.entries(SYNONYMS)) {
      if (stem(k) === stem(t) || syn.map(stem).includes(stem(t))) { out.add(stem(k)); syn.forEach((x) => out.add(stem(x))); }
    }
  }
  return out;
}

// Conversational filler never makes a good event ("all right", "gotcha", "I appreciate it").
const FILLER = new Set(`right alright okay ok yeah yep yes no nope gotcha absolutely sure thanks thank appreciate appreciated
hey hi hello bye guys man dude literally basically honestly totally definitely probably maybe whatever anyway`.split(/\s+/));

export function scoreWords(words) {
  return words.map((w, i) => {
    const b = bare(w.w);
    if (!b || STOP.has(b)) return 0;
    let sc = 0;
    if (b.length >= 5) sc += 1;
    if (b.length >= 8) sc += 0.5;
    if (/\d/.test(b) || /^(one|two|three|four|five|ten|twenty|thirty|hundred|thousand|million)$/.test(b)) sc += 2;
    if (POWER.has(b) || POWER.has(stem(b))) sc += 2;
    if (/[.!?,]$/.test(w.w)) sc += 0.75;
    if (i > 0 && /^[A-Z]/.test(w.w) && !/[.!?]$/.test(words[i - 1].w)) sc += 0.75;
    const dur = (w.e - w.s);
    if (dur > 0.42) sc += 0.5;
    return sc;
  });
}

/**
 * @param words [{w,s,e}]
 * @param pool [{file, used:boolean, fresh:boolean}]
 * @param duration seconds
 */
export function matchProject(words, pool, duration) {
  const scores = scoreWords(words);
  const content = scores.filter((s) => s > 0).sort((a, b) => b - a);
  const cut = content.length ? content[Math.floor(content.length * 0.2)] : 99;
  const out = words.map((w, i) => ({ ...w, bold: scores[i] >= Math.max(2, cut) }));

  const poolTok = pool.map((p) => ({ ...p, tokens: imageTokens(p.file) }));
  // a trigger whose short phrase is mostly filler is skipped
  const isFiller = (i) => {
    const toks = quoteFor(words, i).split(/\s+/).map(bare).filter((t) => t && !STOP.has(t));
    return FILLER.has(bare(words[i].w)) || !toks.length || toks.every((t) => FILLER.has(t));
  };
  const nearTokens = (i) => {
    const set = new Set();
    for (let k = Math.max(0, i - 3); k <= Math.min(words.length - 1, i + 3); k++) set.add(stem(words[k].w));
    return set;
  };
  const matchScore = (img, i) => {
    let m = 0;
    const near = nearTokens(i);
    for (const t of img.tokens) if (near.has(t)) m += t === stem(words[i].w) ? 3 : 1;
    return m;
  };

  // Candidate triggers: emphasis score + bonus if a picture semantically matches.
  const cands = words.map((w, i) => {
    let sc = scores[i];
    let best = 0;
    for (const img of poolTok) best = Math.max(best, matchScore(img, i));
    sc += best * 1.5;
    if (w.s < 1.2 && sc > 0) sc += 1.5; // hook in the first second
    return { i, t: w.s, sc };
  }).filter((c) => c.sc >= 2 && !isFiller(c.i));

  const target = Math.max(1, Math.round((duration - 2) / 2.4));
  const seenQuotes = new Set();
  const chosen = [];
  for (const c of [...cands].sort((a, b) => b.sc - a.sc)) {
    if (chosen.length >= target) break;
    if (c.t > duration - 2.3) continue;
    if (chosen.some((x) => Math.abs(x.t - c.t) < 1.7)) continue;
    const q = quoteFor(words, c.i).toLowerCase().replace(/[^a-z0-9 ]/g, '');
    if (seenQuotes.has(q)) continue; // never the same phrase twice
    seenQuotes.add(q);
    chosen.push(c);
  }
  chosen.sort((a, b) => a.t - b.t);

  // Event type: a picture only when one really belongs to this video — its filename matches
  // the words, or it was uploaded together with this video. Otherwise numbers become a flip
  // clock, lists / writing a Notes card, and everything else a label (never a random picture).
  const NUMWORD = /^(one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|forty|fifty|sixty|hundred|thousand|million)$/;
  const NOTEWORD = /^(note|notes|write|wrote|writing|list|lists|step|steps|rule|rules|tip|tips|journal|remember|notebook)$/;
  let freshLeft = poolTok.filter((p) => p.fresh).length;
  const typed = chosen.map((c) => {
    const near = words.slice(Math.max(0, c.i - 1), c.i + 3).map((w) => bare(w.w));
    let best = 0;
    for (const img of poolTok) best = Math.max(best, matchScore(img, c.i));
    if (best > 0) return { ...c, type: 'picture' };
    if (near.some((w) => /\d/.test(w) || NUMWORD.test(w))) return { ...c, type: 'clock' };
    if (near.some((w) => NOTEWORD.test(w))) return { ...c, type: 'notes' };
    if (freshLeft > 0) { freshLeft--; return { ...c, type: 'picture' }; }
    return { ...c, type: 'label' };
  });

  // Picture assignment
  const taken = new Set();
  const clocks = new Set();
  const events = typed.map((c, n) => {
    const base = {
      id: `ev${String(n + 1).padStart(2, '0')}`,
      wordIndex: c.i,
      time: Math.round(words[c.i].s * 100) / 100,
      type: c.type,
      zone: n % 3 === 1 ? 'above head' : 'bottom',
      quote: quoteFor(words, c.i),
    };
    if (c.type !== 'picture') {
      let type = c.type;
      let text = defaultWidgetText(type, words, c.i);
      if (type === 'clock' && clocks.has(text)) { type = 'label'; text = defaultWidgetText('label', words, c.i); }
      if (type === 'clock') clocks.add(text);
      return { ...base, type, image: null, text };
    }
    let best = null;
    let bestSc = -1e9;
    for (const img of poolTok) {
      let sc = matchScore(img, c.i) * 10;
      if (img.fresh) sc += 4;
      if (!img.used) sc += 3;
      if (taken.has(img.file)) sc -= 100;
      if (sc > bestSc) { bestSc = sc; best = img; }
    }
    if (best) taken.add(best.file);
    return { ...base, image: best ? best.file : null, text: '' };
  });
  return { words: out, events };
}
