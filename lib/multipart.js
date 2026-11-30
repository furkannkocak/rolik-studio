// Small streaming multipart/form-data parser (no dependencies).
// Files stream straight to disk, so multi-GB talking-head videos never sit in memory.
import fs from 'node:fs';
import path from 'node:path';

export function safeName(name) {
  const base = path.basename(String(name || 'file')).normalize('NFC');
  const clean = base.replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '-').replace(/^-+/, '');
  return clean || `file-${Date.now()}`;
}

/**
 * @param req http.IncomingMessage
 * @param destFor (fieldName, filename) => absolute path to write to (or null to skip)
 * @returns Promise<{fields: Record<string,string>, files: Array<{field, filename, path, size}>}>
 */
export function parseMultipart(req, destFor) {
  return new Promise((resolve, reject) => {
    const ct = req.headers['content-type'] || '';
    const m = ct.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
    if (!m) return reject(new Error('Expected multipart/form-data'));
    const boundary = Buffer.from(`\r\n--${m[1] || m[2]}`);
    const fields = {};
    const files = [];
    let buf = Buffer.from('\r\n'); // so the very first boundary matches the same pattern
    let state = 'boundary';
    let part = null;
    let pending = [];

    const finishPart = () => {
      if (!part) return;
      if (part.stream) {
        const p = part;
        pending.push(new Promise((res) => p.stream.end(res)));
        files.push({ field: p.field, filename: p.filename, path: p.path, size: p.size });
      } else if (part.field) {
        fields[part.field] = Buffer.concat(part.chunks).toString('utf8');
      }
      part = null;
    };

    const writeBody = (chunk) => {
      if (!part || !chunk.length) return;
      if (part.stream) { part.stream.write(chunk); part.size += chunk.length; }
      else if (!part.skip) part.chunks.push(chunk);
    };

    const process = () => {
      for (;;) {
        if (state === 'boundary') {
          const i = buf.indexOf(boundary);
          if (i < 0) return;
          const after = i + boundary.length;
          if (buf.length < after + 2) return;
          const tail = buf.slice(after, after + 2).toString();
          if (tail === '--') { state = 'done'; return; }
          buf = buf.slice(after + 2); // skip CRLF
          state = 'headers';
        }
        if (state === 'headers') {
          const i = buf.indexOf('\r\n\r\n');
          if (i < 0) return;
          const head = buf.slice(0, i).toString('utf8');
          buf = buf.slice(i + 4);
          const disp = /content-disposition:[^\n]*/i.exec(head)?.[0] || '';
          const field = /name="([^"]*)"/i.exec(disp)?.[1] || '';
          const fnRaw = /filename\*?=(?:UTF-8'')?"?([^";\r\n]*)"?/i.exec(disp)?.[1];
          part = { field, chunks: [], size: 0 };
          if (fnRaw !== undefined && fnRaw !== '') {
            const filename = decodeURIComponent(fnRaw.replace(/%(?![0-9a-f]{2})/gi, '%25'));
            const dest = destFor(field, filename);
            if (dest) {
              fs.mkdirSync(path.dirname(dest), { recursive: true });
              part.stream = fs.createWriteStream(dest);
              part.path = dest;
              part.filename = filename;
            } else part.skip = true;
          } else if (fnRaw === '') part.skip = true;
          state = 'body';
        }
        if (state === 'body') {
          const i = buf.indexOf(boundary);
          if (i < 0) {
            const keep = boundary.length + 2;
            if (buf.length > keep) { writeBody(buf.slice(0, buf.length - keep)); buf = buf.slice(buf.length - keep); }
            return;
          }
          writeBody(buf.slice(0, i));
          buf = buf.slice(i);
          finishPart();
          state = 'boundary';
        }
        if (state === 'done') return;
      }
    };

    req.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      try { process(); } catch (e) { reject(e); }
    });
    req.on('end', async () => {
      finishPart();
      await Promise.all(pending);
      resolve({ fields, files });
    });
    req.on('error', reject);
  });
}
