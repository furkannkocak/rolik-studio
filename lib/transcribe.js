// Word-level transcription: local faster-whisper / openai-whisper first,
// then the OpenAI Whisper API when OPENAI_API_KEY is set in .env.
import fs from 'node:fs';
import path from 'node:path';
import { run } from './proc.js';

const PY = process.env.PYTHON || 'python3';

async function extractAudio(video, outMp3) {
  await run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', video, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '64k', outMp3]);
  return outMp3;
}

async function viaLocal(root, file, log) {
  const model = process.env.WHISPER_MODEL || 'small';
  const lang = process.env.WHISPER_LANGUAGE || '';
  log(`Transcribing locally with Whisper (${model})… first run downloads the model.`);
  const res = await run(PY, [path.join(root, 'scripts', 'transcribe.py'), file, model, lang], { allowFail: true, timeoutMs: 60 * 60 * 1000 });
  const line = res.stdout.trim().split('\n').filter(Boolean).pop() || '{}';
  let data;
  try { data = JSON.parse(line); } catch { data = { error: res.stderr.slice(-400) || 'python failed' }; }
  if (data.error) throw new Error(data.error);
  return data;
}

async function viaApi(file, log) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY not set');
  log('Transcribing with the OpenAI Whisper API…');
  const fd = new FormData();
  fd.append('file', new Blob([fs.readFileSync(file)], { type: 'audio/mpeg' }), 'audio.mp3');
  fd.append('model', 'whisper-1');
  fd.append('response_format', 'verbose_json');
  fd.append('timestamp_granularities[]', 'word');
  if (process.env.WHISPER_LANGUAGE) fd.append('language', process.env.WHISPER_LANGUAGE);
  const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: fd });
  if (!r.ok) throw new Error(`OpenAI API ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j = await r.json();
  // The API returns bare words without punctuation; re-attach punctuation from the text.
  const words = (j.words || []).map((w) => ({ w: w.word, s: +w.start.toFixed(2), e: +w.end.toFixed(2) }));
  reattachPunctuation(words, j.text || '');
  return { engine: 'openai-api/whisper-1', language: j.language, words };
}

function reattachPunctuation(words, text) {
  const toks = text.split(/\s+/).filter(Boolean);
  let k = 0;
  for (const w of words) {
    const target = w.w.toLowerCase().replace(/[^a-z0-9']/g, '');
    for (let j = k; j < Math.min(toks.length, k + 4); j++) {
      if (toks[j].toLowerCase().replace(/[^a-z0-9']/g, '') === target) { w.w = toks[j]; k = j + 1; break; }
    }
  }
}

export async function transcribe(root, videoFile, workDir, log = () => {}) {
  const audio = await extractAudio(videoFile, path.join(workDir, 'voice-16k.mp3'));
  const errors = [];
  const order = process.env.TRANSCRIBE_PREFER === 'api' ? ['api', 'local'] : ['local', 'api'];
  for (const how of order) {
    try {
      const data = how === 'local' ? await viaLocal(root, audio, log) : await viaApi(audio, log);
      if (!data.words || !data.words.length) throw new Error('no words detected');
      return data;
    } catch (e) {
      errors.push(`${how}: ${e.message}`);
      log(`(${how} transcription unavailable: ${e.message.slice(0, 160)})`);
    }
  }
  throw new Error(`Transcription failed. Install faster-whisper (pip3 install faster-whisper) or put OPENAI_API_KEY in .env.\n${errors.join('\n')}`);
}
