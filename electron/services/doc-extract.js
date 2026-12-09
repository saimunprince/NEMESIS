'use strict';
/**
 * Text out of the user's documents for the document index (doc-index.js), in parts that remember
 * where they came from: a PDF page, a heading in a Word file or a Markdown file, a line number.
 *
 *   .txt   one part, line numbers from 1
 *   .md    one part per heading (# … ######), with the heading and its line number
 *   .pdf   one part per page (pdf-parse, already used by read-file-content)
 *   .docx  one part per heading (mammoth → HTML, already used by read-file-content)
 *
 * Why the main process and not the engine's pypdf / python-docx: read-file-content already reads
 * PDF and Word files here with pdf-parse and mammoth (package.json dependencies), so the index,
 * the fs-policy checks and the file reading stay in one process, and indexing works whether or not
 * the voice engine is running. No new dependency either way.
 *
 * Pure apart from the file read and the two loaders (injectable for tests).
 */
const fs = require('fs');
const path = require('path');

const DOC_EXTS = ['.txt', '.md', '.pdf', '.docx'];
const MAX_DOC_BYTES = 25 * 1024 * 1024; // the read-file-content cap
const MAX_TEXT_CHARS = 2_000_000; // per file, after extraction

const defaultLoaders = {
  pdf: () => require('pdf-parse').PDFParse,
  mammoth: () => require('mammoth'),
};

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Markdown: a part per heading. Lines before the first heading are a part with no section. */
function markdownParts(text) {
  const lines = text.split(/\r?\n/);
  const parts = [];
  let cur = { section: '', line: 1, lines: [] };
  lines.forEach((line, i) => {
    const m = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      if (cur.lines.join('').trim()) parts.push(cur);
      cur = { section: m[1].trim().slice(0, 160), line: i + 1, lines: [] };
    }
    cur.lines.push(line);
  });
  if (cur.lines.join('').trim()) parts.push(cur);
  return parts.map((p) => ({ text: p.lines.join('\n'), section: p.section, line: p.line }));
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** mammoth's HTML → parts per heading (h1–h6), paragraphs and list items as lines. */
function htmlParts(html) {
  const parts = [];
  let cur = { section: '', text: [] };
  const re = /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi;
  let last = 0;
  const flushBody = (body) => {
    const plain = decodeEntities(body.replace(/<\/(p|li|tr|h[1-6])>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<\/t[dh]>/gi, '\t').replace(/<[^>]+>/g, ''));
    if (plain.trim()) cur.text.push(plain);
  };
  let m;
  while ((m = re.exec(html))) {
    flushBody(html.slice(last, m.index));
    if (cur.text.join('').trim()) parts.push(cur);
    const heading = decodeEntities(m[2].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    cur = { section: heading.slice(0, 160), text: [heading] };
    last = re.lastIndex;
  }
  flushBody(html.slice(last));
  if (cur.text.join('').trim()) parts.push(cur);
  return parts.map((p) => ({ text: p.text.join('\n').replace(/\n{3,}/g, '\n\n'), section: p.section }));
}

/**
 * @param {string} file  an already policy-checked path
 * @returns {Promise<{ kind: 'txt'|'md'|'pdf'|'docx', parts: Array<{ text: string, page?: number, section?: string, line?: number }> }>}
 */
async function extractParts(file, { loaders = defaultLoaders, maxBytes = MAX_DOC_BYTES } = {}) {
  const ext = path.extname(file).toLowerCase();
  if (!DOC_EXTS.includes(ext)) throw Object.assign(new Error('Not a document type the index reads.'), { code: 'unsupported' });
  const st = await fs.promises.stat(file);
  if (st.size > maxBytes) throw Object.assign(new Error('The file is larger than 25 MB.'), { code: 'too_large' });
  const buffer = await fs.promises.readFile(file);
  let out;
  if (ext === '.txt') {
    out = { kind: 'txt', parts: [{ text: stripBom(buffer.toString('utf8')), line: 1 }] };
  } else if (ext === '.md') {
    out = { kind: 'md', parts: markdownParts(stripBom(buffer.toString('utf8'))) };
  } else if (ext === '.pdf') {
    const PDFParse = loaders.pdf();
    const parser = new PDFParse({ data: buffer });
    let data;
    try {
      data = await parser.getText();
    } finally {
      try { await parser.destroy(); } catch { /* already released */ }
    }
    const pages = Array.isArray(data && data.pages) && data.pages.length
      ? data.pages.map((p) => ({ text: String(p.text || ''), page: Number(p.num) || 0 }))
      : [{ text: String((data && data.text) || ''), page: 1 }];
    out = { kind: 'pdf', parts: pages };
  } else {
    const result = await loaders.mammoth().convertToHtml({ buffer });
    out = { kind: 'docx', parts: htmlParts(String((result && result.value) || '')) };
  }
  // One cap for every kind: a huge text file does not fill the index.
  let room = MAX_TEXT_CHARS;
  const parts = [];
  for (const p of out.parts) {
    if (room <= 0) break;
    const text = p.text.length > room ? p.text.slice(0, room) : p.text;
    room -= text.length;
    if (text.trim()) parts.push({ ...p, text });
  }
  return { kind: out.kind, parts };
}

module.exports = { extractParts, markdownParts, htmlParts, decodeEntities, DOC_EXTS, MAX_DOC_BYTES };
