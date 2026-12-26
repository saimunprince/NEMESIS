'use strict';
/**
 * The legal documents have one source: docs/legal/*.md. This writes from them
 *   site/legal/privacy.html, terms.html, eula.html, index.html   (public-ready pages, also bundled
 *                                                                  in the app as resources/legal and
 *                                                                  opened by Settings > About / Account)
 *   build/eula.txt                                                (the licence page of the Windows
 *                                                                  installer, electron-builder nsis.license)
 *
 *   node tools/build-legal.js           write them
 *   node tools/build-legal.js --check   exit 1 when a written file is out of date (tests/node/legal-docs.test.js)
 *
 * The Markdown is deliberately plain: #/##/### headings, paragraphs, "- " lists, **bold**, `code`
 * and [text](https://...) links. Pages have no script and load nothing from elsewhere.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'docs', 'legal');
const OUT = path.join(ROOT, 'site', 'legal');
const DOCS = [
  { md: 'PRIVACY_POLICY.md', html: 'privacy.html' },
  { md: 'TERMS_OF_USE.md', html: 'terms.html' },
  { md: 'EULA.md', html: 'eula.html' },
];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(text) {
  let out = '';
  // `code` first, so nothing inside it is touched.
  const parts = text.split(/(`[^`]+`)/);
  for (const part of parts) {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 1) { out += `<code>${esc(part.slice(1, -1))}</code>`; continue; }
    let s = esc(part);
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+|[a-z]+\.html)\)/g, (_, label, href) => `<a href="${href}">${label}</a>`);
    out += s;
  }
  return out;
}

/** Markdown (the subset above) → HTML body and the first heading. */
function toHtml(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let title = '';
  let para = [];
  let list = null;
  const flushPara = () => { if (para.length) { html.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  const flushList = () => { if (list) { html.push(`<ul>\n${list.map((li) => `  <li>${inline(li)}</li>`).join('\n')}\n</ul>`); list = null; } };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = /^(#{1,3}) (.+)$/.exec(line);
    if (h) {
      flushPara(); flushList();
      const level = h[1].length;
      if (level === 1 && !title) title = h[2];
      const id = h[2].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      html.push(`<h${level} id="${id}">${inline(h[2])}</h${level}>`);
      continue;
    }
    const li = /^- (.+)$/.exec(line);
    if (li) { flushPara(); (list = list || []).push(li[1]); continue; }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    if (list) { list[list.length - 1] += ` ${line.trim()}`; continue; }
    para.push(line.trim());
  }
  flushPara(); flushList();
  return { title, body: html.join('\n') };
}

const STYLE = `body{font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1.25rem;color:#1d1d1f;background:#fff}
h1{font-size:1.8rem;margin-bottom:.25rem}h2{font-size:1.25rem;margin-top:2rem}h3{font-size:1.05rem}
code{font:.9em ui-monospace,Consolas,monospace;background:#f2f2f4;padding:.05em .3em;border-radius:3px;overflow-wrap:anywhere}
nav{font-size:.9rem;margin-bottom:1.5rem}nav a{margin-right:1rem}a{color:#0b57d0}
@media (prefers-color-scheme:dark){body{color:#e8e8ea;background:#141416}code{background:#26262a}a{color:#8ab4f8}}`;

const NAV = '<nav><a href="privacy.html">Privacy Policy</a><a href="terms.html">Terms of Use</a><a href="eula.html">Licence Agreement</a></nav>';

function page(title, body) {
  return `<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="initial-scale=1, width=device-width">
<title>${esc(title)}</title>
<style>${STYLE}</style>
</head>
<body>
${NAV}
<!-- Generated from docs/legal by tools/build-legal.js. Edit the Markdown, not this file. -->
${body}
</body>
</html>
`;
}

/** Plain text for the installer's licence page: ASCII only, wrapped at 78 columns. */
function toText(md) {
  const ascii = md
    .replace(/\r\n/g, '\n')
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...')
    .replace(/[^\x09\x0a\x20-\x7e]/g, '');
  const out = [];
  const wrap = (text, indent = '', first = indent) => {
    const words = text.split(/\s+/).filter(Boolean);
    let line = first;
    for (const w of words) {
      if (line.trim() && (line + w).length > 78) { out.push(line.trimEnd()); line = indent; }
      line += `${w} `;
    }
    if (line.trim()) out.push(line.trimEnd());
  };
  let para = [];
  const flush = () => { if (para.length) { wrap(para.join(' ')); out.push(''); para = []; } };
  for (const raw of ascii.split('\n')) {
    const line = raw.trimEnd().replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');
    const h = /^(#{1,3}) (.+)$/.exec(line);
    if (h) { flush(); out.push(h[1].length === 1 ? h[2].toUpperCase() : h[2]); out.push(''); continue; }
    const li = /^- (.+)$/.exec(line);
    if (li) { flush(); wrap(li[1], '    ', '  - '); continue; }
    if (!line.trim()) { flush(); if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
    para.push(line.trim());
  }
  flush();
  return `${out.join('\r\n').replace(/(\r\n){3,}/g, '\r\n\r\n').trim()}\r\n`;
}

function outputs() {
  const files = new Map();
  const titles = [];
  for (const d of DOCS) {
    const md = fs.readFileSync(path.join(SRC, d.md), 'utf8');
    const { title, body } = toHtml(md);
    titles.push({ title, html: d.html });
    files.set(path.join(OUT, d.html), page(title, body));
    if (d.md === 'EULA.md') files.set(path.join(ROOT, 'build', 'eula.txt'), toText(md));
  }
  files.set(path.join(OUT, 'index.html'), page('Legal', `<h1>Legal</h1>\n<ul>\n${titles.map((x) => `  <li><a href="${x.html}">${esc(x.title)}</a></li>`).join('\n')}\n</ul>`));
  return files;
}

function main() {
  const check = process.argv.includes('--check');
  const stale = [];
  for (const [file, text] of outputs()) {
    let have = null;
    try { have = fs.readFileSync(file, 'utf8'); } catch { /* missing */ }
    // Git may change line endings on checkout: compare without them.
    if (have !== null && have.replace(/\r\n/g, '\n') === text.replace(/\r\n/g, '\n')) continue;
    if (check) { stale.push(path.relative(ROOT, file)); continue; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
    console.log('wrote', path.relative(ROOT, file));
  }
  if (check && stale.length) {
    console.error(`Out of date (run node tools/build-legal.js):\n  ${stale.join('\n  ')}`);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { toHtml, toText, outputs, DOCS };
