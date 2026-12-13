'use strict';
// exceljs behaviour test (BL-01 / BL-03): a real .xlsx is written with exceljs, then read back
// through the app's own path, the `read-file-content` IPC handler in
// electron/main/ipc/system-handlers.js (workbook.xlsx.load + the cell-to-text rules). Also
// reads the same file with exceljs's streaming reader, which is the only exceljs code that loads
// `unzipper`, and checks that the unzipper exceljs resolves is the fixed one (pnpm override).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// A fake user profile: system-handlers builds its read policy from os.homedir() at registration,
// and Node reads that from USERPROFILE (Windows) / HOME. Must be set before the handlers load.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jv-xlsx-')));
const home = path.join(tmp, 'home');
const docs = path.join(home, 'Documents');
const downloads = path.join(home, 'Downloads');
const appData = path.join(home, 'AppData', 'Roaming');
for (const d of [docs, downloads, appData]) fs.mkdirSync(d, { recursive: true });
process.env.USERPROFILE = home;
process.env.HOME = home;
assert.strictEqual(os.homedir(), home);

const { invoke, electronStub } = require('./_ipc-electron-stub');
const dirs = { home, documents: docs, downloads, desktop: path.join(home, 'Desktop'), pictures: path.join(home, 'Pictures'), music: path.join(home, 'Music'), videos: path.join(home, 'Videos'), appData, userData: path.join(appData, 'jarvis') };
electronStub.app.getPath = (name) => dirs[name] || tmp;
require('../../electron/main/ipc/system-handlers').registerSystemHandlers();

const ExcelJS = require('exceljs');

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });

async function writeWorkbook(file) {
  const wb = new ExcelJS.Workbook();
  const sales = wb.addWorksheet('Sales');
  sales.addRow(['Item', 'Qty', 'Price', 'Total', 'Date', 'Note']);
  sales.addRow(['Laptop', 2, 950.5, { formula: 'B2*C2', result: 1901 }, new Date(Date.UTC(2026, 11, 9)), 'needs a "check", soon']);
  sales.addRow(['Mouse', 10, 12, { formula: 'B3*C3', result: 120 }, new Date(Date.UTC(2026, 0, 31)), { richText: [{ text: 'bold ', font: { bold: true } }, { text: 'plain' }] }]);
  sales.addRow(['Cable', 3, null, null, null, { text: 'the site', hyperlink: 'https://example.com/' }]);
  sales.addRow(['বাংলা নাম', 1, 5, { formula: 'B5*C5', result: 5 }, null, '  extra\n  spaces  ']);
  const big = wb.addWorksheet('Big');
  for (let i = 1; i <= 450; i++) big.addRow([i, `row ${i}`]);
  wb.addWorksheet('Empty');
  wb.addWorksheet('Fourth').addRow(['never read']);
  await wb.xlsx.writeFile(file);
}

test('exceljs writes an .xlsx and the app reads it back through read-file-content', async () => {
  const file = path.join(docs, 'sales.xlsx');
  await writeWorkbook(file);
  // A real zip (PK header), not an empty placeholder.
  const head = fs.readFileSync(file).subarray(0, 2).toString('latin1');
  assert.strictEqual(head, 'PK');

  const r = await invoke('read-file-content', { path: file });
  assert.ok(!r.error, `read failed: ${r.error}`);
  const sheets = r.content.split('\n\n');
  // First three sheets only; the empty one adds no block, the fourth is never read.
  assert.strictEqual(sheets.length, 2);
  assert.ok(!r.content.includes('never read'));

  const sales = sheets[0].split('\n');
  assert.strictEqual(sales[0], '# Sheet: Sales (5 rows)');
  assert.strictEqual(sales[1], 'Item,Qty,Price,Total,Date,Note');
  // Formula -> its result; date -> YYYY-MM-DD; a cell with a quote or comma is CSV-quoted.
  assert.strictEqual(sales[2], 'Laptop,2,950.5,1901,2026-12-09,"needs a ""check"", soon"');
  // Rich text -> its plain text.
  assert.strictEqual(sales[3], 'Mouse,10,12,120,2026-01-31,bold plain');
  // Empty cells inside the row stay as empty fields; a hyperlink -> its text.
  assert.strictEqual(sales[4], 'Cable,3,,,,the site');
  // Unicode survives; whitespace is collapsed.
  assert.strictEqual(sales[5], 'বাংলা নাম,1,5,5,,extra spaces');

  const big = sheets[1].split('\n');
  assert.strictEqual(big[0], '# Sheet: Big (450 rows)');
  assert.strictEqual(big.length, 1 + 400, 'at most 400 rows per sheet');
  assert.strictEqual(big[400], '400,row 400');
});

test('read-file-content: a damaged .xlsx answers with an error, not a crash', async () => {
  const bad = path.join(docs, 'broken.xlsx');
  fs.writeFileSync(bad, 'this is not a zip file');
  const r = await invoke('read-file-content', { path: bad });
  assert.strictEqual(typeof r.error, 'string');
  assert.ok(r.error.length > 0);
});

// exceljs's own writer puts xl/workbook.xml and xl/sharedStrings.xml AFTER the sheets, and the
// exceljs 4.4.0 streaming reader cannot read that order: it needs the sheet list before the first
// sheet ("Cannot read properties of undefined (reading 'sheets')", with any unzipper version) and
// leaves strings as {sharedString: n} when they come after the sheets. Files saved by Excel put
// workbook.xml first. So the streaming test re-packs the same entries with the workbook, its rels,
// shared strings and styles ahead of the sheets.
const READER_ORDER = [/^\[Content_Types\]\.xml$/, /^_rels\//, /^xl\/workbook\.xml$/, /^xl\/_rels\//, /^xl\/sharedStrings\.xml$/, /^xl\/styles\.xml$/, /^xl\/theme\//, /^xl\/worksheets\//, /^docProps\//];
async function repackForStreaming(file) {
  const JSZip = require(require.resolve('jszip', { paths: [path.dirname(require.resolve('exceljs'))] }));
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const rank = (n) => { const i = READER_ORDER.findIndex((re) => re.test(n)); return i < 0 ? READER_ORDER.length : i; };
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort((a, b) => rank(a) - rank(b));
  const out = new JSZip();
  for (const n of names) out.file(n, await zip.file(n).async('nodebuffer'));
  fs.writeFileSync(file, await out.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return names;
}

test('the same workbook with its entries re-ordered reads the same through read-file-content', async () => {
  const file = path.join(docs, 'excel-order.xlsx');
  await writeWorkbook(file);
  const before = (await invoke('read-file-content', { path: file })).content;
  const names = await repackForStreaming(file);
  assert.ok(names.indexOf('xl/workbook.xml') < names.indexOf('xl/worksheets/sheet1.xml'));
  const after = await invoke('read-file-content', { path: file });
  assert.ok(!after.error, after.error);
  assert.strictEqual(after.content, before);
});

test('exceljs streaming reader (the code that loads unzipper) reads the same workbook', async () => {
  const file = path.join(docs, 'stream.xlsx');
  await writeWorkbook(file);
  await repackForStreaming(file);
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(file, { worksheets: 'emit', sharedStrings: 'cache' });
  const seen = {};
  for await (const ws of reader) {
    let rows = 0; let first = null;
    for await (const row of ws) { rows++; if (!first) first = row.values.slice(1); }
    seen[ws.name || ws.id] = { rows, first };
  }
  const names = Object.keys(seen);
  assert.strictEqual(names.length, 4, `sheets: ${names.join(', ')}`);
  const sales = Object.values(seen).find((s) => s.first && s.first[0] === 'Item');
  assert.ok(sales, `the Sales sheet is read: ${JSON.stringify(seen)}`);
  assert.strictEqual(sales.rows, 5);
  assert.deepStrictEqual(sales.first, ['Item', 'Qty', 'Price', 'Total', 'Date', 'Note']);
  assert.ok(seen.Sales && seen.Big && seen.Empty && seen.Fourth, 'sheet names come from workbook.xml');
  assert.ok(Object.values(seen).some((s) => s.rows === 450), 'the 450-row sheet is read');
});

test('exceljs resolves the fixed unzipper (>= 0.12.5: GHSA-2756-j7rr-9464 and the later Zip Slip advisory)', () => {
  const exceljsDir = path.dirname(require.resolve('exceljs/package.json'));
  const unzipperPkg = require.resolve('unzipper/package.json', { paths: [exceljsDir] });
  const { version } = JSON.parse(fs.readFileSync(unzipperPkg, 'utf8'));
  const [major, minor, patch] = version.split('.').map(Number);
  assert.ok(major > 0 || minor > 12 || (minor === 12 && patch >= 5), `unzipper ${version} is still vulnerable`);
});
