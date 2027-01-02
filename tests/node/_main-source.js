'use strict';
/**
 * The main process's own source, for tests that check it by its text.
 *
 * Version 1 split electron/main.js into modules under electron/main/ with no behaviour change. What
 * these tests looked for in main.js is now in main.js or in one of those modules, so they read all of
 * it through here, as one file: main.js with each moved block put back in place of the statement that
 * hands over to it, written the way it was written in main.js:
 *
 *   - a name of main.js the module reads as `ctx.<name>` is the bare name again;
 *   - the `(ctx)` parameter and the `const { … } = ctx;` lines at the top of a moved function are left out;
 *   - a relative require() path is as seen from electron/, and ELECTRON_DIR is __dirname;
 *   - the body of a factory module (createWakeWord, createNotifyReminders) is at the left margin.
 *
 * Nothing else is changed, so a test reads the same words in the same order as before the split.
 * A test that must see a file as it is on disk reads that file itself.
 */
const fs = require('fs');
const path = require('path');

const ELECTRON = path.join(__dirname, '..', '..', 'electron');
/** The modules main.js was split into (electron/main/<name>.js), and what each gives. */
const MODULES = {
  'wake-word': { factory: 'createWakeWord' },
  'session-setup': { functions: ['setupSession'] },
  'main-handlers': { functions: ['registerClipboardActions', 'registerMainHandlers'] },
  'build-services': { functions: ['buildServices'] },
  'notify-reminders': { factory: 'createNotifyReminders' },
  'status-sources': { functions: ['statusProbes', 'diagnosticSources'] },
};

const read = (...parts) => fs.readFileSync(path.join(ELECTRON, ...parts), 'utf8').replace(/\r\n/g, '\n');
const isComment = (line) => /^\s*(\/\/|\/\*|\*)/.test(line) && !/^\/\/ ───/.test(line);

/** The module's words as main.js had them: ctx reads, require paths and ELECTRON_DIR. */
function asInMain(text) {
  return text
    .replace(/\b([A-Za-z_$][\w$]*): ctx\.\1\b/g, '$1')
    .replace(/\bctx\.([A-Za-z_$][\w$]*)/g, '$1')
    .replace(/\bELECTRON_DIR\b/g, '__dirname')
    .replace(/\brequire(\.resolve)?\('(\.\.?\/[^']*)'\)/g, (_all, resolve, rel) => {
      let back = path.posix.relative('electron', path.posix.join('electron/main', rel));
      if (!back.startsWith('.')) back = `./${back}`;
      return `require${resolve || ''}('${back}${rel.endsWith('/') ? '/' : ''}')`;
    });
}

/** Lines [from, to) of `lines` without a leading `const { … } = ctx;` block. */
function withoutCtxNames(lines) {
  const at = lines.findIndex((l) => /^\s*const \{$/.test(l));
  const end = lines.findIndex((l, i) => i > at && /^\s*\} = ctx;$/.test(l));
  return at >= 0 && end > at ? [...lines.slice(0, at), ...lines.slice(end + 1)] : lines;
}

/** A moved function, with the comment above it, as it stood in main.js. */
function movedFunction(moduleLines, name) {
  const head = moduleLines.findIndex((l) => new RegExp(`^(async )?function ${name}\\(ctx[,)]`).test(l));
  if (head < 0) throw new Error(`no function ${name}(ctx…) in its module`);
  let start = head;
  while (start > 0 && isComment(moduleLines[start - 1])) start -= 1;
  const end = moduleLines.findIndex((l, i) => i > head && l === '}');
  const lines = moduleLines.slice(start, end + 1);
  const at = head - start;
  lines[at] = lines[at].replace(/\(ctx(?:, )?/, '(');
  return [...lines.slice(0, at + 1), ...withoutCtxNames(lines.slice(at + 1))];
}

/** A factory module's body, at the left margin, as it stood in main.js. */
function factoryBody(moduleLines, name) {
  const head = moduleLines.findIndex((l) => l === `function ${name}(ctx) {`);
  const end = moduleLines.findIndex((l, i) => i > head && l === '  return {');
  if (head < 0 || end < 0) throw new Error(`no factory ${name} in its module`);
  const body = withoutCtxNames(moduleLines.slice(head + 1, end));
  while (body.length && body[body.length - 1] === '') body.pop();
  return body.map((l) => l.replace(/^ {2}/, ''));
}

function mainSource() {
  let lines = read('main.js').split('\n');
  for (const [file, gives] of Object.entries(MODULES)) {
    const moduleLines = asInMain(read('main', `${file}.js`)).split('\n');
    const load = `require('./main/${file}')`;
    if (gives.factory) {
      // const { … } = require('./main/<file>').<factory>({ … });   with a one-line comment above it
      const call = lines.findIndex((l) => l.includes(`${load}.${gives.factory}(`));
      if (call < 0) throw new Error(`main.js does not make ${gives.factory}`);
      let start = call;
      while (start > 0 && lines[start] !== 'const {') start -= 1;
      if (isComment(lines[start - 1])) start -= 1;
      const end = lines.findIndex((l, i) => i >= call && l === '});');
      lines = [...lines.slice(0, start), ...factoryBody(moduleLines, gives.factory), ...lines.slice(end + 1)];
    } else {
      for (const name of gives.functions) {
        // function <name>(…) { return require('./main/<file>').<name>({ … }); }
        const call = lines.findIndex((l) => l.includes(`${load}.${name}(`));
        if (call < 0) throw new Error(`main.js does not call ${name}`);
        const start = call - 1;
        if (!new RegExp(`^(async )?function ${name}\\(`).test(lines[start])) throw new Error(`no wrapper for ${name} in main.js`);
        const end = lines.findIndex((l, i) => i > call && l === '}');
        lines = [...lines.slice(0, start), ...movedFunction(moduleLines, name), ...lines.slice(end + 1)];
      }
    }
  }
  return lines.join('\n');
}

module.exports = { mainSource, MODULES };
