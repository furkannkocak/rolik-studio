// Canvas renderer. The live preview AND the MP4 export use this exact code:
// the export draws the overlay layer (everything except the camera video) frame by frame
// into transparent PNGs, and FFmpeg composites them over the reframed video.
import {
  W, H, LAYOUT, FONTS, HOOK_FONTS, KEY_COLOR, ENDING_DUR,
  computePages, computeZoomBeats, zoomAt, eventWindows, animState, spring,
  faceAt, cropRect, faceOut, captionLayout, zoneFor, titleWindows, titleAnim, formatTag,
} from './shared.js';

const imgCache = new Map();
export function loadImage(src) {
  if (imgCache.has(src)) return imgCache.get(src);
  const img = new Image();
  img.decoding = 'async';
  img.src = src;
  imgCache.set(src, img);
  return img;
}
export function imageReady(src) {
  const img = loadImage(src);
  if (img.complete) return Promise.resolve(img);
  return new Promise((res) => { img.onload = () => res(img); img.onerror = () => res(img); });
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapLines(ctx, text, maxWidth) {
  const out = [];
  for (const para of String(text).split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && line) { out.push(line); line = w; } else line = test;
    }
    out.push(line);
  }
  return out;
}

// Like wrapLines, but evens out line lengths so a title never ends on a lonely word.
function balancedLines(ctx, text, maxWidth) {
  const lines = wrapLines(ctx, text, maxWidth);
  if (lines.length < 2) return lines;
  const words = String(text).split(/\s+/).filter(Boolean);
  let lo = maxWidth * 0.4;
  let hi = maxWidth;
  let best = lines;
  for (let k = 0; k < 14; k++) {
    const mid = (lo + hi) / 2;
    const l = wrapLines(ctx, words.join(' '), mid);
    if (l.length <= lines.length && l.every((x) => ctx.measureText(x).width <= mid + 1)) { best = l; hi = mid; } else lo = mid;
  }
  return best;
}

const brollSrc = (f) => `/assets/broll/${encodeURIComponent(f)}`;

export class Preview {
  constructor(canvas, video, { fixed = false } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.video = video;
    this.state = null;
    this.demoImg = loadImage('/assets/demo/demo-speaker.png');
    if (fixed) {
      canvas.width = W;
      canvas.height = H;
    } else {
      this.resize();
      new ResizeObserver(() => this.resize()).observe(canvas);
    }
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.max(270, Math.round(r.width * dpr));
    this.canvas.height = Math.round(this.canvas.width * (H / W));
  }

  setState(state, duration) {
    this.state = state;
    this.duration = duration;
    this.pages = computePages(state.words);
    this.zoomSegs = computeZoomBeats(state.words, duration);
    this.wins = eventWindows(state.events, duration);
    this.titles = titleWindows(state, duration);
    for (const w of this.wins) if (w.image && w.type === 'picture') loadImage(brollSrc(w.image));
  }

  // Resolves once every picture used by the reel has loaded (needed before exporting frames).
  async ready() {
    await Promise.all(this.wins.filter((w) => w.type === 'picture' && w.image).map((w) => imageReady(brollSrc(w.image))));
    await imageReady('/assets/demo/demo-speaker.png');
  }

  draw(t, { overlay = false } = {}) {
    const { ctx, state } = this;
    if (!state) return;
    const set = state.settings;
    const k = this.canvas.width / W;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const tg = set.toggles || {};
    const z = tg.zoom !== false ? zoomAt(this.zoomSegs, t) : 1;

    // 1. camera (export: FFmpeg does this part with the same crop rules)
    if (!overlay) {
      ctx.fillStyle = '#2A2421';
      ctx.fillRect(0, 0, W, H);
      const v = this.video;
      const face = faceAt(state.face && state.face.track, t);
      let src = null;
      let sw = 0;
      let sh = 0;
      if (state.video && state.video.file && v && v.readyState >= 2 && v.videoWidth) { src = v; sw = v.videoWidth; sh = v.videoHeight; }
      else if (this.demoImg.complete && this.demoImg.naturalWidth) { src = this.demoImg; sw = this.demoImg.naturalWidth; sh = this.demoImg.naturalHeight; }
      if (src) {
        const r = cropRect(sw, sh, z, face);
        ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, W, H);
      }
    }

    // 2. glow above head
    if (tg.glow !== false) {
      const g = LAYOUT.glow;
      const grad = ctx.createRadialGradient(g.cx, g.cy, 0, g.cx, g.cy, g.r);
      for (let i = 0; i <= 10; i++) {
        const a = (150 / 255) * Math.pow(1 - i / 10, 2);
        grad.addColorStop(i / 10, `rgba(255,214,165,${a.toFixed(3)})`);
      }
      ctx.fillStyle = grad;
      ctx.fillRect(g.cx - g.r, g.cy - g.r, g.r * 2, g.r * 2);
    }

    // 3. event widgets
    for (const win of this.wins) {
      const st = animState(set.animation, win, t);
      if (!st || st.a <= 0.001) continue;
      this.drawWidget(win, st, zoneFor(win.zone, set), t);
    }

    const endStart = this.duration - ENDING_DUR;
    // 4. captions
    if (t < endStart) this.drawCaptions(t, faceOut(state, t, z));

    // 5. hook + chapter titles
    for (const win of this.titles) {
      const st = titleAnim(win, t);
      if (st) this.drawTitle(win, st);
    }

    // 6. ending sticker
    const txt = (set.endingText || '').trim();
    if (txt && t >= endStart && t <= this.duration + 0.05) this.drawEnding(txt, t - endStart);
  }

  // ---------------------------------------------------------------- widgets
  drawWidget(win, st, zone, t) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(zone.cx, zone.cy + st.dy);
    ctx.rotate(((zone.tilt + st.rot) * Math.PI) / 180);
    ctx.scale(st.s, st.s);
    ctx.globalAlpha = st.a;
    let box;
    const dt = t - win.start;
    if (win.type === 'label') box = this.drawLabel(win);
    else if (win.type === 'clock') box = this.drawClock(win, dt);
    else if (win.type === 'notes') box = this.drawNotes(win, zone);
    else box = this.drawPicture(win, zone);
    if (st.flash > 0 && box) {
      ctx.globalAlpha = st.a * st.flash * 0.95;
      roundRect(ctx, -box.w / 2, -box.h / 2, box.w, box.h, box.r);
      ctx.fillStyle = '#FFFDF6';
      ctx.fill();
    }
    ctx.restore();
  }

  shadow(blur = 34, y = 12, a = 0.3) {
    const { ctx } = this;
    ctx.shadowColor = `rgba(0,0,0,${a})`;
    ctx.shadowBlur = blur;
    ctx.shadowOffsetY = y;
  }

  noShadow() {
    const { ctx } = this;
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  }

  drawPicture(win, zone) {
    const { ctx } = this;
    const img = loadImage(brollSrc(win.image));
    const size = zone.size;
    const B = Math.round(size * 0.035);
    const inner = size + 2 * B;
    const R = Math.round(size * 0.05);
    this.shadow();
    roundRect(ctx, -inner / 2, -inner / 2, inner, inner, R);
    ctx.fillStyle = '#FBF9F4';
    ctx.fill();
    this.noShadow();
    if (img.complete && img.naturalWidth) {
      ctx.save();
      roundRect(ctx, -size / 2, -size / 2, size, size, Math.max(2, R - B));
      ctx.clip();
      const sc = Math.max(size / img.naturalWidth, size / img.naturalHeight);
      const w = img.naturalWidth * sc;
      const h = img.naturalHeight * sc;
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      ctx.restore();
    }
    return { w: inner, h: inner, r: R };
  }

  drawLabel(win) {
    const { ctx } = this;
    const text = (win.text || win.quote || '').trim() || '…';
    ctx.font = '600 64px "DM Sans", Inter, "Helvetica Neue", sans-serif';
    const tw = Math.min(ctx.measureText(text).width, 820);
    const dot = 22;
    const w = tw + 84 + dot + 24;
    const h = 128;
    this.shadow(30, 10, 0.26);
    roundRect(ctx, -w / 2, -h / 2, w, h, h / 2);
    ctx.fillStyle = '#F7F5F0';
    ctx.fill();
    this.noShadow();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(30,30,30,0.08)';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-w / 2 + 42 + dot / 2, 0, dot / 2, 0, Math.PI * 2);
    ctx.fillStyle = this.state.settings.hookColor || '#E8B4BC';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(30,30,30,0.18)';
    ctx.stroke();
    ctx.fillStyle = '#1E1E1E';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, -w / 2 + 42 + dot + 24, 4, 820);
    return { w, h, r: h / 2 };
  }

  drawClock(win, dt) {
    const { ctx } = this;
    const chars = [...String(win.text || '06:00').slice(0, 8)];
    const TW = 156;
    const TH = 220;
    const GAP = 14;
    const CW = 46;
    const widths = chars.map((c) => (c === ':' || c === '.' ? CW : TW));
    const inner = widths.reduce((a, b) => a + b, 0) + GAP * (chars.length - 1);
    const P = 26;
    const w = inner + P * 2;
    const h = TH + P * 2;
    this.shadow(40, 14, 0.35);
    roundRect(ctx, -w / 2, -h / 2, w, h, 30);
    ctx.fillStyle = '#121212';
    ctx.fill();
    this.noShadow();
    let x = -inner / 2;
    const top = -TH / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    chars.forEach((c, i) => {
      const cw = widths[i];
      if (cw === CW) {
        ctx.fillStyle = '#EDEBE6';
        for (const yy of [-34, 34]) { ctx.beginPath(); ctx.arc(x + cw / 2, yy, 9, 0, Math.PI * 2); ctx.fill(); }
        x += cw + GAP;
        return;
      }
      // split-flap: the lower flap swings down into place, staggered per tile
      const p = Math.max(0, Math.min(1, (dt - i * 0.06) / 0.3));
      const flap = p < 1 ? Math.cos((1 - p) * Math.PI / 2) : 1;
      const glyph = () => {
        ctx.font = '700 172px "Helvetica Neue", Inter, Arial, sans-serif';
        ctx.fillStyle = '#F4F2ED';
        ctx.fillText(c, x + cw / 2, 8);
      };
      // top half
      ctx.save();
      roundRect(ctx, x, top, cw, TH / 2 - 2, 14);
      ctx.fillStyle = '#262626';
      ctx.fill();
      ctx.clip();
      glyph();
      ctx.restore();
      // bottom half (flap)
      ctx.save();
      ctx.translate(0, 0);
      ctx.scale(1, flap);
      roundRect(ctx, x, 2, cw, TH / 2 - 2, 14);
      ctx.fillStyle = '#1D1D1D';
      ctx.fill();
      ctx.clip();
      glyph();
      ctx.restore();
      // hinge
      ctx.fillStyle = '#0A0A0A';
      ctx.fillRect(x, -2, cw, 4);
      ctx.fillStyle = '#3A3A3A';
      ctx.fillRect(x - 3, -10, 6, 20);
      ctx.fillRect(x + cw - 3, -10, 6, 20);
      x += cw + GAP;
    });
    return { w, h, r: 30 };
  }

  drawNotes(win, zone) {
    const { ctx } = this;
    const w = zone.size < 500 ? 560 : 640;
    const raw = (win.text || win.quote || '').replace(/\s+$/, '');
    const [titleLine, ...rest] = raw.split('\n');
    ctx.font = '700 46px "Helvetica Neue", Inter, Arial, sans-serif';
    const titleLines = wrapLines(ctx, titleLine || 'Note', w - 88).slice(0, 2);
    ctx.font = '400 36px "Helvetica Neue", Inter, Arial, sans-serif';
    const body = rest.join('\n').trim();
    const bodyLines = body ? wrapLines(ctx, body, w - 88).slice(0, 6) : [];
    const HEAD = 92;
    const h = HEAD + 34 + titleLines.length * 54 + 40 + bodyLines.length * 48 + 40;
    const x0 = -w / 2;
    const y0 = -h / 2;
    this.shadow(40, 14, 0.3);
    roundRect(ctx, x0, y0, w, h, 34);
    ctx.fillStyle = '#FFFDF6';
    ctx.fill();
    this.noShadow();
    ctx.save();
    roundRect(ctx, x0, y0, w, h, 34);
    ctx.clip();
    // yellow header
    const hg = ctx.createLinearGradient(0, y0, 0, y0 + HEAD);
    hg.addColorStop(0, '#FFE27A');
    hg.addColorStop(1, '#FBD54E');
    ctx.fillStyle = hg;
    ctx.fillRect(x0, y0, w, HEAD);
    ctx.fillStyle = 'rgba(120,90,0,0.18)';
    ctx.fillRect(x0, y0 + HEAD - 2, w, 2);
    // paper texture: faint rules
    ctx.fillStyle = 'rgba(180,160,110,0.10)';
    for (let yy = y0 + HEAD + 70; yy < y0 + h - 10; yy += 48) ctx.fillRect(x0 + 30, yy, w - 60, 1.5);
    ctx.restore();
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = '600 36px "Helvetica Neue", Inter, Arial, sans-serif';
    ctx.fillStyle = '#7A5A00';
    ctx.fillText('‹ Notes', x0 + 30, y0 + HEAD / 2 + 2);
    ctx.textAlign = 'right';
    ctx.font = '600 34px "Helvetica Neue", Inter, Arial, sans-serif';
    ctx.fillText('Done', x0 + w - 30, y0 + HEAD / 2 + 2);
    ctx.textAlign = 'left';
    let y = y0 + HEAD + 34 + 27;
    ctx.fillStyle = '#1C1C1E';
    ctx.font = '700 46px "Helvetica Neue", Inter, Arial, sans-serif';
    for (const l of titleLines) { ctx.fillText(l, x0 + 44, y); y += 54; }
    ctx.font = '400 26px "Helvetica Neue", Inter, Arial, sans-serif';
    ctx.fillStyle = '#9A958B';
    ctx.fillText('today at 9:41', x0 + 44, y - 8);
    y += 40;
    ctx.font = '400 36px "Helvetica Neue", Inter, Arial, sans-serif';
    ctx.fillStyle = '#2C2C2E';
    for (const l of bodyLines) { ctx.fillText(l, x0 + 44, y); y += 48; }
    return { w, h, r: 34 };
  }

  // ---------------------------------------------------------------- text layers
  drawTitle(win, st) {
    const { ctx, state } = this;
    const set = state.settings;
    const hf = HOOK_FONTS[set.hookFont] || HOOK_FONTS['Playfair Display'];
    const size = Math.round((win.kind === 'hook' ? 96 : 84) * hf.scale);
    ctx.save();
    ctx.globalAlpha = st.a;
    ctx.translate(0, st.dy);
    ctx.font = `${hf.weight} ${size}px ${hf.css}`;
    const lines = balancedLines(ctx, win.text, LAYOUT.hook.maxWidth).slice(0, 3);
    const lh = size * 1.08;
    let y = LAYOUT.hook.y - ((lines.length - 1) * lh) / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.38)';
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = set.hookColor || '#E8B4BC';
    for (const l of lines) { ctx.fillText(l, W / 2, y); y += lh; }
    const tag = formatTag(win.tag);
    if (tag) {
      ctx.font = '500 40px "Helvetica Neue", Inter, Arial, sans-serif';
      ctx.shadowBlur = 14;
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fillText(tag, W / 2, y - lh / 2 + size * 0.62 + 18);
    }
    ctx.restore();
  }

  drawCaptions(t, face) {
    const { ctx, state } = this;
    const words = state.words;
    const page = this.pages.find((p) => t >= p.s && t < p.end);
    if (!page) return;
    const set = state.settings;
    const f = FONTS[set.font] || FONTS['Helvetica Neue'];
    const size = Math.round(f.size * (set.subSize || 1));
    const lay = captionLayout(set, face);
    const fontFor = (bold) => `${bold ? f.boldWeight : f.weight} ${size}px ${f.css}`;
    const space = size * 0.28;
    const items = page.idx.map((i) => {
      ctx.font = fontFor(words[i].bold);
      return { i, w: ctx.measureText(words[i].w).width };
    });
    const lines = [[]];
    let lw = 0;
    for (const it of items) {
      const add = (lines[lines.length - 1].length ? space : 0) + it.w;
      if (lw + add > lay.maxWidth && lines[lines.length - 1].length) { lines.push([]); lw = 0; }
      lines[lines.length - 1].push(it);
      lw += (lines[lines.length - 1].length > 1 ? space : 0) + it.w;
    }
    const lh = size * 1.18;
    let y = lay.y - ((lines.length - 1) * lh) / 2;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const active = page.idx.filter((i, j) => j === 0 || words[i].s <= t).pop();
    for (const line of lines) {
      const total = line.reduce((a, it, j) => a + it.w + (j ? space : 0), 0);
      let x = lay.x - total / 2;
      for (const it of line) {
        const w = words[it.i];
        const shown = it.i === page.idx[0] || w.s <= t;
        if (shown) {
          ctx.save();
          const pop = it.i === active ? 1 + 0.12 * Math.max(0, 1 - (t - Math.max(w.s, page.s)) / 0.14) : 1;
          ctx.translate(x + it.w / 2, y);
          ctx.scale(pop, pop);
          ctx.font = fontFor(w.bold);
          ctx.lineJoin = 'round';
          ctx.shadowColor = 'rgba(0,0,0,0.45)';
          ctx.shadowBlur = 14;
          ctx.shadowOffsetY = 3;
          ctx.strokeStyle = 'rgba(16,16,16,0.32)';
          ctx.lineWidth = 6;
          ctx.strokeText(w.w, -it.w / 2, 0);
          ctx.shadowColor = 'transparent';
          ctx.fillStyle = w.bold ? KEY_COLOR : '#FFFFFF';
          ctx.fillText(w.w, -it.w / 2, 0);
          ctx.restore();
        }
        x += it.w + space;
      }
      y += lh;
    }
  }

  drawEnding(txt, dt) {
    const { ctx } = this;
    const s = dt < 0.18 ? 0.4 + (1.06 - 0.4) * (dt / 0.18) : dt < 0.32 ? 1.06 - 0.06 * ((dt - 0.18) / 0.14) : 1;
    ctx.save();
    ctx.translate(LAYOUT.ending.cx, LAYOUT.ending.cy);
    ctx.rotate((-4 * Math.PI) / 180);
    ctx.scale(s, s);
    ctx.font = 'italic 400 84px "Instrument Serif", Georgia, serif';
    const tw = Math.min(ctx.measureText(txt).width, 840);
    const pw = tw + 56 * 2;
    const ph = 84 + 46;
    ctx.shadowColor = 'rgba(0,0,0,0.3)';
    ctx.shadowBlur = 30;
    ctx.shadowOffsetY = 10;
    roundRect(ctx, -pw / 2, -ph / 2, pw, ph, 18);
    ctx.fillStyle = '#F7F5F0';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = '#1E1E1E';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, 0, 4, 840);
    ctx.restore();
  }
}

export { spring };
