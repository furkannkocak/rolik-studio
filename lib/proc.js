import { spawn } from 'node:child_process';

// Promise wrapper around child processes with optional progress callback on stderr.
export function run(cmd, args, { allowFail = false, timeoutMs = 0, onStderr, cwd } = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try {
      p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return allowFail ? resolve({ code: -1, stdout: '', stderr: String(e) }) : reject(e);
    }
    let stdout = '';
    let stderr = '';
    let timer = null;
    if (timeoutMs) timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => {
      const s = d.toString();
      stderr += s;
      if (stderr.length > 200000) stderr = stderr.slice(-100000);
      if (onStderr) onStderr(s);
    });
    p.on('error', (e) => {
      if (timer) clearTimeout(timer);
      if (allowFail) resolve({ code: -1, stdout, stderr: stderr + String(e) });
      else reject(new Error(`${cmd} not found or failed to start: ${e.message}`));
    });
    p.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (code !== 0 && !allowFail) reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-1200)}`));
      else resolve({ code, stdout, stderr });
    });
  });
}

export async function has(cmd, args = ['-version']) {
  const r = await run(cmd, args, { allowFail: true });
  return r.code === 0;
}

export async function probe(file) {
  const r = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]);
  const j = JSON.parse(r.stdout);
  const v = (j.streams || []).find((s) => s.codec_type === 'video');
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  let width = v ? v.width : 0;
  let height = v ? v.height : 0;
  const rot = v && (v.tags?.rotate || v.side_data_list?.find((x) => x.rotation !== undefined)?.rotation);
  if (rot && Math.abs(Number(rot)) % 180 === 90) [width, height] = [height, width];
  return {
    duration: Math.round(parseFloat(j.format?.duration || v?.duration || 0) * 100) / 100,
    width,
    height,
    hasAudio: !!a,
  };
}
