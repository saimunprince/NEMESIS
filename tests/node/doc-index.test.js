'use strict';
// P12 "My documents" meaning search (electron/services/doc-index.js + doc-extract.js + doc-index-handlers.js).
// The chunker tests are ported from the owner's ai-os repo (tests/tools/knowledge-tools.test.ts).
// Real fs-policy, real pdf-parse / mammoth on files made here, node:sqlite through the test shim,
// a deterministic fake embedding model, and a local fake Ollama server for the HTTP path.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { createFsPolicy } = require('../../electron/services/fs-policy');
const { createDocIndex, chunkText, chunkSpans, queryTerms } = require('../../electron/services/doc-index');
const { extractParts, markdownParts, htmlParts } = require('../../electron/services/doc-extract');
const { listFiles } = require('../../electron/services/file-content-search');
const { embedPlace } = require('../../electron/services/memory/embeddings');
const { registerDocIndex } = require('../../electron/main/ipc/doc-index-handlers');

// ── a deterministic fake embedding model (same idea as memory-embeddings.test.js) ──
const DIM = 64;
const CONCEPTS = [
  ['invoice', 'bill', 'payment', 'paid', 'owe', 'amount'],
  ['holiday', 'vacation', 'trip', 'travel', 'flight'],
  ['doctor', 'physician', 'clinic', 'medicine', 'prescription'],
];
const conceptOf = new Map();
CONCEPTS.forEach((words, i) => words.forEach((w) => conceptOf.set(w, i)));
const hashDim = (w) => { let h = 7; for (const c of w) h = (h * 31 + c.charCodeAt(0)) % 100003; return CONCEPTS.length + (h % (DIM - CONCEPTS.length)); };
function fakeVector(text) {
  const v = new Array(DIM).fill(0);
  const words = String(text).toLowerCase().replace(/^search_(query|document): /, '').match(/[a-z]+/g) || [];
  for (const w of words) {
    if (w.length < 3) continue;
    const c = conceptOf.get(w);
    if (c != null) v[c] += 3; else v[hashDim(w)] += 1;
  }
  return v;
}

// ── tiny real files ─────────────────────────────────────────────────────────

/** A minimal two-page PDF with plain text (pdf.js rebuilds the xref if offsets are off). */
function makePdf(pages) {
  const objs = [];
  const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  const fontId = 3 + pages.length * 2;
  pages.forEach((text, i) => {
    const content = `BT /F1 12 Tf 72 720 Td (${text.replace(/[()\\]/g, '')}) Tj ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`);
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A minimal .docx (stored zip, no compression) with a heading and paragraphs. */
function makeDocx(blocks) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const body = blocks.map((b) => (b.heading
    ? `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${esc(b.heading)}</w:t></w:r></w:p>`
    : `<w:p><w:r><w:t>${esc(b.text)}</w:t></w:r></w:p>`)).join('');
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/_rels/document.xml.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'word/styles.xml': '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>',
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  };
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// ── helpers ─────────────────────────────────────────────────────────────────

function world(t, { url = 'http://localhost:11434', embed = true, limits } = {}) {
  // The long name (not C:\Users\RUNNER~1): the file policy compares real paths.
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-docidx-')));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* windows lock */ } });
  const home = path.join(root, 'home');
  const docs = path.join(home, 'Documents', 'Work');
  const userData = path.join(root, 'userData');
  fs.mkdirSync(docs, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  const policy = createFsPolicy({ writeRoots: [path.join(home, 'Documents')], readRoots: [home], denyRoots: [userData] });
  const state = { locked: false, url, calls: [] };
  const events = [];
  const index = createDocIndex({
    dir: path.join(userData, 'doc-index'),
    policy,
    isLocked: () => state.locked,
    getEmbedder: () => ({ url: state.url, model: 'nomic-embed-text' }),
    ...(embed ? { embed: async (texts, o) => { state.calls.push({ texts, o }); return texts.map(fakeVector); } } : null),
    openDb: (file) => new ShimDatabase(file),
    emit: (e) => events.push(e),
    log: { warn() {} },
    ...(limits ? { limits } : null),
  });
  t.after(() => index.stop());
  return { root, home, docs, userData, policy, state, events, index };
}

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };

// ── chunking (ported) ───────────────────────────────────────────────────────

test('chunkText splits long text into overlapping chunks on boundaries (ai-os)', () => {
  const text = Array.from({ length: 40 }, (_v, i) => `sentence number ${i} here.`).join(' ');
  const chunks = chunkText(text, 200, 40);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.length <= 220));
  assert.ok(chunks.join(' ').includes('sentence number 39'));
});

test('chunkText returns a single chunk for short text and terminates (ai-os)', () => {
  assert.deepEqual(chunkText('hello world', 1200), ['hello world']);
  assert.deepEqual(chunkText('', 1200), []);
  // Default sizes are the ai-os ones: 1200 characters, 150 overlap.
  const long = 'word '.repeat(1000);
  const spans = chunkSpans(long);
  assert.ok(spans.every((c) => c.text.length <= 1200));
  assert.ok(spans[1].start < spans[0].start + spans[0].text.length, 'chunks overlap');
});

test('queryTerms keeps Bangla words and drops one-letter noise', () => {
  assert.deepEqual(queryTerms('Where is my  invoice? a'), ['where', 'is', 'my', 'invoice']);
  assert.deepEqual(queryTerms('আমার বিল কোথায়'), ['আমার', 'বিল', 'কোথায়']);
});

// ── extraction ──────────────────────────────────────────────────────────────

test('markdown and Word HTML are split by heading, with line numbers for Markdown', () => {
  const md = markdownParts('intro line\n\n# Budget\nrent 500\n\n## Travel\nflight to Sylhet\n');
  assert.deepEqual(md.map((p) => [p.section, p.line]), [['', 1], ['Budget', 3], ['Travel', 6]]);
  const html = htmlParts('<p>Cover</p><h1>Bills &amp; payments</h1><p>Paid the electricity bill.</p><ul><li>water</li></ul><h2>Next</h2><p>x</p>');
  assert.deepEqual(html.map((p) => p.section), ['', 'Bills & payments', 'Next']);
  assert.match(html[1].text, /electricity bill\.\nwater/);
});

test('real PDF pages and a real .docx come out with page and section (pdf-parse, mammoth)', async (t) => {
  const { docs } = world(t);
  const pdf = path.join(docs, 'report.pdf');
  fs.writeFileSync(pdf, makePdf(['The first page talks about the invoice.', 'Second page is about the holiday trip.']));
  const got = await extractParts(pdf);
  assert.equal(got.kind, 'pdf');
  assert.deepEqual(got.parts.map((p) => p.page), [1, 2]);
  assert.match(got.parts[1].text, /holiday trip/);

  const docx = path.join(docs, 'notes.docx');
  fs.writeFileSync(docx, makeDocx([{ text: 'Opening words.' }, { heading: 'Clinic visit' }, { text: 'The physician changed the prescription.' }]));
  const word = await extractParts(docx);
  assert.equal(word.kind, 'docx');
  assert.deepEqual(word.parts.map((p) => p.section), ['', 'Clinic visit']);
  assert.match(word.parts[1].text, /prescription/);
});

test('listFiles walks with the search rules: secrets, dot folders and other types skipped', (t) => {
  const { docs, policy } = world(t);
  write(path.join(docs, 'a.txt'), 'a');
  write(path.join(docs, 'deep', 'b.md'), 'b');
  write(path.join(docs, '.env'), 'SECRET=1');
  write(path.join(docs, 'server.key'), 'x');
  write(path.join(docs, '.hidden', 'c.txt'), 'c');
  write(path.join(docs, 'node_modules', 'd.txt'), 'd');
  write(path.join(docs, 'e.exe'), 'e');
  const { files } = listFiles({ basePath: docs, exts: ['.txt', '.md', '.key', '.env'], isReadable: policy.readFilter() });
  assert.deepEqual(files.map((f) => path.relative(docs, f.path)).sort(), ['a.txt', path.join('deep', 'b.md')]);
});

test('embedPlace: only this PC is local; the LAN and the internet are remote', () => {
  assert.equal(embedPlace('').place, 'none');
  assert.equal(embedPlace('http://localhost:11434').place, 'local');
  assert.equal(embedPlace('http://127.0.0.1:11434/v1').place, 'local');
  assert.equal(embedPlace('http://[::1]:11434').place, 'local');
  assert.equal(embedPlace('http://192.168.1.20:11434').place, 'remote');
  assert.equal(embedPlace('https://gpu.example.com').host, 'gpu.example.com');
});

// ── the index ───────────────────────────────────────────────────────────────

test('off by default: nothing is read until switched on and a folder is added', async (t) => {
  const { index, docs } = world(t);
  write(path.join(docs, 'bills.txt'), 'I paid the electricity invoice.');
  const s = index.status();
  assert.equal(s.enabled, false);
  assert.deepEqual(s.folders, []);
  assert.equal((await index.run()).code, 'off');
  assert.equal((await index.search('invoice')).code, 'off');
  index.setEnabled(true);
  assert.equal((await index.search('invoice')).code, 'no_folders');
});

test('folders: only readable real folders, no drive root, no secrets area, no duplicates, parent replaces child', async (t) => {
  const { index, docs, home, userData } = world(t);
  index.setEnabled(true);
  assert.equal(index.addFolder(userData).code, 'refused', 'app data is never indexed');
  assert.equal(index.addFolder(path.join(docs, 'nope')).code, 'not_folder');
  assert.equal(index.addFolder(path.parse(docs).root).code !== undefined, true);
  assert.equal(index.addFolder(docs).ok, true);
  assert.equal(index.addFolder(docs).code, 'already_covered');
  assert.equal(index.addFolder(path.join(home, 'Documents')).ok, true);
  assert.deepEqual(index.status().folders.map((f) => f.path), [path.join(home, 'Documents')]);
  await index.run();
});

test('index → meaning search with file + page / section / line; re-run skips unchanged files and drops deleted ones', async (t) => {
  const { index, docs, state, events } = world(t);
  write(path.join(docs, 'money.txt'), 'line one\nline two\nWe still owe the landlord for March; the amount is 15000 taka.\n');
  write(path.join(docs, 'plans.md'), '# Plans\nnothing yet\n\n## Holiday\nBook the flight to Coxs Bazar in January.\n');
  fs.writeFileSync(path.join(docs, 'clinic.pdf'), makePdf(['Cover page', 'The physician wrote a new prescription.']));
  write(path.join(docs, '.env'), 'OPENAI_KEY=sk-secret');
  index.setEnabled(true);
  index.addFolder(docs);
  const first = await index.run();
  assert.equal(first.ok, true);
  assert.equal(first.added, 3);
  assert.ok(first.embedded >= 3);
  const st = index.status();
  assert.equal(st.files, 3);
  assert.equal(st.mode, 'meaning');
  assert.equal(st.folders[0].files, 3);
  assert.ok(st.lastRun && st.lastRun.at > 0);
  assert.ok(events.some((e) => e.type === 'busy' && e.reading === true), 'privacy flag while reading');
  assert.equal(events.at(-1).type === 'busy' ? events.at(-1).reading : false, false);

  // Different words, same meaning.
  const bill = await index.search('how much do I need to pay for the bill', 3);
  assert.equal(bill.ok, true);
  assert.equal(bill.mode, 'meaning');
  assert.equal(bill.results[0].name, 'money.txt');
  assert.equal(bill.results[0].line, 1);
  const trip = await index.search('vacation travel');
  assert.equal(trip.results[0].name, 'plans.md');
  assert.equal(trip.results[0].section, 'Holiday');
  const doc = await index.search('doctor medicine');
  assert.equal(doc.results[0].name, 'clinic.pdf');
  assert.equal(doc.results[0].page, 2);
  assert.ok(!JSON.stringify([bill, trip, doc]).includes('sk-secret'), 'secret files never enter the index');
  assert.ok(state.calls.every((c) => !c.texts.join(' ').includes('sk-secret')));

  // Unchanged files are skipped; a deleted file leaves the index.
  fs.rmSync(path.join(docs, 'plans.md'));
  const second = await index.run();
  assert.equal(second.unchanged, 2);
  assert.equal(second.removed, 1);
  assert.equal(index.status().files, 2);

  // Removing the folder deletes its entries.
  index.removeFolder(docs);
  assert.equal(index.status().files, 0);
  assert.equal(index.status().chunks, 0);
});

test('no embedder: the index is built without vectors and search falls back to words, saying so', async (t) => {
  const { index, docs, state } = world(t, { url: '', embed: false });
  write(path.join(docs, 'money.txt'), 'We still owe the landlord; the invoice is due.');
  index.setEnabled(true);
  index.addFolder(docs);
  const r = await index.run();
  assert.equal(r.embedded, 0);
  assert.equal(index.status().embedder.place, 'none');
  const words = await index.search('invoice');
  assert.equal(words.mode, 'words');
  assert.equal(words.reason, 'no_embedder');
  assert.equal(words.results[0].name, 'money.txt');
  assert.equal(state.calls.length, 0);
});

test('a remote embedder gets no document text until the user says yes for that address', async (t) => {
  const { index, docs, state, events } = world(t, { url: 'http://192.168.1.20:11434' });
  write(path.join(docs, 'money.txt'), 'We still owe the landlord; the invoice is due.');
  index.setEnabled(true);
  index.addFolder(docs);
  await index.run();
  assert.equal(state.calls.length, 0, 'nothing sent to another computer');
  assert.equal(index.status().embedder.place, 'remote');
  assert.equal(index.status().embedder.allowed, false);
  const before = await index.search('payment');
  assert.equal(before.mode, 'words');
  assert.equal(before.reason, 'remote_not_allowed');
  assert.equal(state.calls.length, 0, 'not even the query');

  assert.equal(index.allowRemote(true).embedder.allowed, true);
  await index.run();
  assert.ok(state.calls.length > 0);
  assert.ok(events.some((e) => e.type === 'busy' && e.sending === '192.168.1.20:11434'), 'the flag names where text goes');
  const after = await index.search('payment');
  assert.equal(after.mode, 'meaning');
  assert.equal(after.sentTo, '192.168.1.20:11434');

  // A different address needs a new yes.
  state.url = 'http://10.0.0.9:11434';
  assert.equal(index.status().embedder.allowed, false);
  assert.equal((await index.search('payment')).reason, 'remote_not_allowed');
  assert.equal(index.allowRemote(true).ok, true);
  state.url = 'http://localhost:11434';
  assert.equal(index.allowRemote(true).code, 'not_remote');
});

test('the embedder going down mid-way: search says so and uses words', async (t) => {
  const { index, docs } = world(t);
  write(path.join(docs, 'money.txt'), 'We still owe the landlord; the invoice is due.');
  index.setEnabled(true);
  index.addFolder(docs);
  await index.run();
  const failing = createDocIndex({
    dir: path.join(path.dirname(path.dirname(docs)), '..', 'userData', 'doc-index'),
    policy: createFsPolicy({ readRoots: [path.dirname(docs)], writeRoots: [] }),
    getEmbedder: () => ({ url: 'http://localhost:11434', model: 'nomic-embed-text' }),
    embed: async () => { throw Object.assign(new Error('down'), { code: 'unreachable' }); },
    openDb: (file) => new ShimDatabase(file),
    log: { warn() {} },
  });
  t.after(() => failing.stop());
  index.stop();
  const r = await failing.search('invoice');
  assert.equal(r.mode, 'words');
  assert.equal(r.reason, 'embedder_down');
  assert.equal(r.results[0].name, 'money.txt');
  assert.equal(failing.status().embedder.problem, 'unreachable');
});

test('Face Lock: no run, no search, no folder change; a lock during a run stops it', async (t) => {
  const { index, docs, state } = world(t);
  for (let i = 0; i < 5; i += 1) write(path.join(docs, `f${i}.txt`), `invoice number ${i}`);
  index.setEnabled(true);
  index.addFolder(docs);
  state.locked = true;
  assert.equal((await index.run()).code, 'locked');
  assert.equal((await index.search('invoice')).code, 'locked');
  assert.equal(index.addFolder(docs).code, 'locked');
  assert.equal(index.removeFolder(docs).code, 'locked');
  state.locked = false;
  // Lock after the second file is read.
  let reads = 0;
  const slow = createDocIndex({
    dir: path.join(docs, '..', '..', '..', 'userData', 'doc-index-2'),
    policy: createFsPolicy({ readRoots: [path.dirname(docs)], writeRoots: [] }),
    isLocked: () => state.locked,
    getEmbedder: () => ({ url: '' }),
    openDb: (file) => new ShimDatabase(file),
    extract: async (file) => { reads += 1; if (reads === 2) state.locked = true; return extractParts(file); },
    log: { warn() {} },
  });
  t.after(() => slow.stop());
  slow.setEnabled(true);
  state.locked = false;
  slow.addFolder(docs);
  const r = await slow.run();
  assert.equal(r.reason, 'locked');
  assert.equal(reads, 2);
  state.locked = false;
  assert.ok(slow.status().files <= 1, 'the file read while locking is not stored');
});

test('caps: chunks per file and the whole index', async (t) => {
  const { index, docs } = world(t, { url: '', embed: false, limits: { maxChunksPerFile: 3, maxTotalChunks: 5 } });
  write(path.join(docs, 'a.txt'), 'alpha '.repeat(2000));
  write(path.join(docs, 'b.txt'), 'beta '.repeat(2000));
  index.setEnabled(true);
  index.addFolder(docs);
  const r = await index.run();
  assert.equal(r.failed, 1, 'the second file does not fit');
  const st = index.status();
  assert.equal(st.chunks, 3);
  assert.equal(st.failed, 1);
});

// ── IPC + the HTTP embedder path ────────────────────────────────────────────

function fakeIpc() {
  const handlers = new Map();
  return { handlers, handle: (ch, fn) => handlers.set(ch, fn), call: (ch, arg) => handlers.get(ch)({}, arg) };
}

test('docindex:* channels: folder only from the picker, checked input, lock, and a real local HTTP embedder', async (t) => {
  // A stand-in Ollama on 127.0.0.1 (this PC): /api/embed answers with the fake model.
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const j = JSON.parse(body);
      seen.push(j);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ embeddings: j.input.map(fakeVector) }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;

  const { docs, policy, userData } = world(t);
  write(path.join(docs, 'money.txt'), 'We still owe the landlord; the invoice is due.');
  const ipc = fakeIpc();
  let locked = false;
  let picked = docs;
  const sent = [];
  const index = registerDocIndex({
    userDataDir: userData,
    policy,
    isLocked: () => locked,
    getEmbedder: () => ({ url, model: 'nomic-embed-text' }),
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (ch, e) => sent.push([ch, e]) } }),
    pickFolder: async () => picked,
    openDb: (file) => new ShimDatabase(file),
    ipcMain: ipc,
    log: { warn() {} },
  });
  t.after(() => index.stop());
  assert.deepEqual([...ipc.handlers.keys()], ['docindex:status', 'docindex:set', 'docindex:add-folder', 'docindex:remove-folder', 'docindex:reindex', 'docindex:search']);
  assert.equal((await ipc.call('docindex:set', { enabled: 'yes' })).code, 'bad_request');
  assert.equal((await ipc.call('docindex:search', { query: '' })).code, 'bad_request');
  assert.equal((await ipc.call('docindex:reindex')).code, 'off');
  assert.equal((await ipc.call('docindex:set', { enabled: true })).enabled, true);
  picked = null;
  assert.equal((await ipc.call('docindex:add-folder', { path: 'C:\\Windows' })).code, 'cancelled', 'a page-sent path is ignored');
  picked = docs;
  const added = await ipc.call('docindex:add-folder');
  assert.equal(added.folders.length, 1);
  await index.run();
  assert.ok(seen.length > 0 && seen[0].input[0].startsWith('search_document: '));
  const found = await ipc.call('docindex:search', { query: 'payment owed', limit: 2 });
  assert.equal(found.mode, 'meaning');
  assert.equal(found.results[0].name, 'money.txt');
  assert.ok(sent.some(([ch, e]) => ch === 'docindex:event' && e.type === 'busy'));
  locked = true;
  assert.equal((await ipc.call('docindex:status')).code, 'locked');
  assert.equal((await ipc.call('docindex:add-folder')).code, 'locked');
  assert.equal((await ipc.call('docindex:search', { query: 'x' })).code, 'locked');
  locked = false;
  assert.equal((await ipc.call('docindex:remove-folder', { path: 'C:\\not-a-folder' })).code, 'unknown_folder');
  assert.equal((await ipc.call('docindex:remove-folder', { path: docs })).folders.length, 0);
});
