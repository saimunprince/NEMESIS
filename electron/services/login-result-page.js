'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// What the browser tab shows on the localhost callback once a Google sign-in is over: a single
// message in the onboarding look (deep blue, Barlow type). Fonts and logo are inlined as data:
// URLs, so the tab fetches nothing. It takes no action by itself: it neither closes nor pulls the
// app to the front.

const fs = require('fs');
const path = require('path');
// The page's words, English and Bangla by the interface language; the chosen assistant name goes in through named().
const { notice, currentLanguage } = require('./notice-strings');
const { named } = require('./assistant-name');

/** One line of the page: the words for `key`, with the chosen name, safe as the text of an element (never used inside an attribute). */
const say = (key) => String(named(notice(key))).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const ENTITY_OF = new Map([['<', '&lt;'], ['>', '&gt;'], ['"', '&quot;'], ["'", '&#39;'], ['&', '&amp;']]);

function escapeHtml(s) {
  let out = '';
  for (const ch of String(s)) out += ENTITY_OF.get(ch) || ch;
  return out;
}

// public/ in a checkout, dist/ in a packaged build. A file found in neither is simply left out.
const LOOKUP = ['public', 'dist'].map((dir) => path.resolve(__dirname, '..', '..', dir));

function dataUrl(rel, type) {
  for (const base of LOOKUP) {
    let bytes = null;
    try {
      bytes = fs.readFileSync(path.join(base, ...rel.split('/')));
    } catch {
      bytes = null;
    }
    if (bytes) return `data:${type};base64,${bytes.toString('base64')}`;
  }
  return '';
}

// [css family name, weight, file stem under onboarding/fonts]
const FACES = [
  ['OB Condensed', 500, 'barlow-condensed-latin-500-normal'],
  ['OB Condensed', 600, 'barlow-condensed-latin-600-normal'],
  ['OB Sans', 400, 'barlow-latin-400-normal'],
  ['OB Sans', 500, 'barlow-latin-500-normal'],
];

let kit; // read once per process

function loadKit() {
  if (!kit) {
    const css = [];
    for (const [family, weight, stem] of FACES) {
      const src = dataUrl(`onboarding/fonts/${stem}.woff2`, 'font/woff2');
      if (src) css.push(`@font-face{src:url(${src}) format('woff2');font-weight:${weight};font-family:'${family}';font-display:swap}`);
    }
    kit = { faceCss: css.join('\n'), logo: dataUrl('logo_withoutbackground.png', 'image/png') };
  }
  return kit;
}

const svg = (body) => `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const GLYPH = {
  tick: svg('<path stroke-width="2.4" d="M5 12.5l4.5 4.5L19 7.5"/>'),
  bang: svg('<path stroke-width="2.4" d="M12 7v6M12 16.5v.5"/>'),
  next: svg('<path stroke-width="2.2" d="M5 12h13M13 6l6 6-6 6"/>'),
};

function viewFor(kind, message, email) {
  switch (kind) {
    case 'ok':
      return {
        title: say('login.ok.title'),
        h1: say('login.ok.h1'),
        line: email ? `<i class="dot good">${GLYPH.tick}</i>${escapeHtml(email)}` : say('login.ok.line'),
        closing: say('login.closeAfter'),
      };
    case 'fail':
      return {
        title: say('login.fail.title'),
        h1: say('login.fail.h1'),
        line: `<i class="dot bad">${GLYPH.bang}</i>${message ? escapeHtml(message) : say('login.fail.fallback')}`,
        closing: say('login.closeAfter'),
      };
    default: // 'done': the tab was opened again after the sign-in had finished
      return {
        title: escapeHtml(named('Jarvis')),
        h1: say('login.done.h1'),
        line: say('login.done.line'),
        closing: say('login.done.closing'),
      };
  }
}

const LOOK = `
:root{color-scheme:dark;--cyan:95 225 255;--green:120 235 170;--red:255 107 116}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
background:#02060a radial-gradient(ellipse at 50% 25%,rgb(var(--cyan)/.09),transparent 65%);
color:#d6e8f1;font:16px/1.5 'OB Sans',system-ui,sans-serif}
.card{width:min(440px,100% - 40px);text-align:center;animation:enter .45s ease-out}
.mark{display:block;margin:0 auto 16px;width:72px;height:72px;object-fit:contain}
h1{font:600 34px/1.15 'OB Condensed',system-ui,sans-serif;letter-spacing:.02em;margin:0 0 10px}
.line{margin:0;color:#9fbccb;display:flex;justify-content:center;align-items:center;gap:8px;overflow-wrap:anywhere}
.dot{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:999px;font-style:normal}
.dot.good{color:rgb(var(--green));background:rgb(var(--green)/.15)}
.dot.bad{color:rgb(var(--red));background:rgb(var(--red)/.15)}
.btn{margin-top:24px;padding:11px 20px;border:none;border-radius:8px;cursor:pointer;display:inline-flex;gap:8px;align-items:center;
background:rgb(var(--cyan));color:#031821;font:600 15px 'OB Condensed',system-ui,sans-serif;text-transform:uppercase;letter-spacing:.08em}
.btn[disabled]{opacity:.55;cursor:default}
.note{margin-top:20px;color:#6b8999;font-size:14px}
.note.is-done{color:rgb(var(--green))}
@keyframes enter{from{opacity:0;transform:translateY(6px)}}
@media (prefers-reduced-motion:reduce){.card{animation:none}}`;

const inScript = (text) => JSON.stringify(String(text)).replace(/</g, '\\u003c');

function returnScript(nonce) {
  // The nonce only ever enters as a JSON string of its URL-encoded form.
  const n = JSON.stringify(encodeURIComponent(nonce));
  return [
    '<script>',
    "var backBtn = document.getElementById('back'), noteEl = document.getElementById('note');",
    // The words enter the script only as JSON strings ("<" escaped, so none can end the script element).
    `var NOT_OPENED = ${inScript(named(notice('login.notOpened')))};`,
    'function settle(text, done) {',
    '  noteEl.textContent = text;',
    "  if (done) noteEl.classList.add('is-done');",
    '  setTimeout(function () { backBtn.disabled = false; }, 1500);',
    '}',
    'backBtn.onclick = function () {',
    '  backBtn.disabled = true;',
    `  fetch('/return?n=' + ${n}, { method: 'POST' }).then(function (r) {`,
    `    if (r.ok) settle(${inScript(named(notice('login.opened')))}, true);`,
    '    else settle(NOT_OPENED, false);',
    '  }, function () { settle(NOT_OPENED, false); });',
    '};',
    '</script>',
  ].join('\n');
}

function loginResultPage({ kind, message = '', email = '', nonce = '' } = {}) {
  const v = viewFor(kind, message, email);
  const { faceCss, logo } = loadKit();
  const parts = [
    '<!doctype html>',
    `<html lang="${currentLanguage() === 'bn' ? 'bn' : 'en'}"><head>`,
    '<meta charset="utf-8">',
    '<meta content="width=device-width,initial-scale=1" name="viewport">',
    `<title>${v.title}</title>`,
  ];
  if (logo) parts.push(`<link href="${logo}" type="image/png" rel="icon">`);
  parts.push(`<style>${faceCss}${LOOK}</style>`, '</head><body><main class="card">');
  if (logo) parts.push(`<img class="mark" alt="${escapeHtml(named('Jarvis'))}" src="${logo}">`);
  parts.push(`<h1>${v.h1}</h1>`, `<p class="line">${v.line}</p>`);
  if (nonce) {
    parts.push(`<button type="button" id="back" class="btn">${say('login.back')} ${GLYPH.next}</button>`);
    parts.push(`<p class="note" id="note">${v.closing}</p>`);
  } else {
    parts.push(`<p class="note" id="note">${say('login.goBack')} ${v.closing}</p>`);
  }
  parts.push('</main>');
  if (nonce) parts.push(returnScript(nonce));
  parts.push('</body></html>', '');
  return parts.join('\n');
}

module.exports = { escapeHtml, loginResultPage };
