'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// Request listener for the packaged app's local page server: serves the built files under
// distPath (and nothing outside it), with byte ranges for audio and video and a weak validator
// plus no-cache for everything else, so a new build is never hidden behind an old index.html.

const fs = require('fs');
const path = require('path');
const { isInside } = require('./path-guard');

// Extension -> Content-Type, grouped by family. Anything else is served as bytes.
const TYPES = new Map();
const family = (prefix, entries) => {
  for (const [subtype, exts] of Object.entries(entries)) {
    for (const ext of exts.split(' ')) TYPES.set(`.${ext}`, `${prefix}/${subtype}`);
  }
};
family('font', { ttf: 'ttf', woff: 'woff', woff2: 'woff2' });
family('image', { 'x-icon': 'ico', 'svg+xml': 'svg', gif: 'gif', jpeg: 'jpg', png: 'png' });
family('audio', { mpeg: 'mp3', wav: 'wav' });
family('video', { mp4: 'mp4' });
family('text', { css: 'css', html: 'html' });
// .mjs: the map worker is an ES module and is refused under any other type.
// .wasm: streaming compile needs the exact type. .task: model files, plain bytes.
family('application', { wasm: 'wasm', json: 'json', javascript: 'mjs js', 'octet-stream': 'task' });
const FALLBACK_TYPE = 'application/octet-stream';

function typeFor(file) {
  return TYPES.get(path.extname(file).toLowerCase()) || FALLBACK_TYPE;
}

function finish(res, status, body, headers = {}) {
  res.writeHead(status, headers);
  res.end(body);
}

/** Parse `bytes=a-b` against `size`; null when it is not one satisfiable range. */
function byteRange(header, size) {
  const m = /^bytes=(\d+)-(\d*)$/.exec(String(header).trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Number(m[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (start > end || end >= size) return null;
  return { start, end };
}

function pipeFile(file, res, range) {
  const stream = range ? fs.createReadStream(file, range) : fs.createReadStream(file);
  stream.on('error', (err) => {
    console.error('[Production Server] Stream failed:', file, err && err.code);
    res.destroy();
  });
  stream.pipe(res);
}

function createStaticHandler({ distPath }) {
  return function handle(req, res) {
    let wanted = req.url || '/';
    try {
      wanted = decodeURIComponent(wanted);
    } catch (err) {
      console.warn('[Production Server] Failed to decode URL:', req.url, err && err.message);
    }
    const q = wanted.indexOf('?');
    if (q !== -1) wanted = wanted.slice(0, q);

    const file = path.join(distPath, wanted);
    if (!isInside(distPath, file)) {
      finish(res, 403, 'Forbidden');
      return;
    }

    fs.stat(file, (err, info) => {
      if (err) {
        if (err.code === 'ENOENT') finish(res, 404, 'Not Found');
        else finish(res, 500, `Server Error: ${err.code}`);
        return;
      }
      if (!info.isFile()) {
        finish(res, 404, 'Not Found');
        return;
      }

      const type = typeFor(file);
      const size = info.size;

      if (type.startsWith('audio/') || type.startsWith('video/')) {
        const asked = req.headers.range;
        if (asked) {
          const range = byteRange(asked, size);
          if (!range) {
            finish(res, 416, undefined, { 'Content-Range': `bytes */${size}` });
            return;
          }
          res.writeHead(206, {
            'Content-Type': type,
            'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': range.end - range.start + 1,
          });
          pipeFile(file, res, range);
          return;
        }
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
        pipeFile(file, res, null);
        return;
      }

      const tag = `W/"${size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
      const headers = { 'Content-Type': type, ETag: tag, 'Cache-Control': 'no-cache' };
      if (req.headers['if-none-match'] === tag) {
        finish(res, 304, undefined, headers);
        return;
      }
      res.writeHead(200, { ...headers, 'Content-Length': size });
      pipeFile(file, res, null);
    });
  };
}

module.exports = { createStaticHandler };
