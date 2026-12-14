'use strict';
// exceljs behaviour test (BL-01 / BL-03): a real .xlsx is written with exceljs, then read
// with exceljs's streaming reader, which is the only exceljs code that loads
// `unzipper`, and checks that the unzipper exceljs resolves is the fixed one (pnpm override).
// (The `read-file-content` IPC handler that read .xlsx files was removed on 14 Dec 2026.)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jv-xlsx-')));
const home = path.join(tmp, 'home');
const docs = path.join(home, 'Documents');
fs.mkdirSync(docs, { recursive: true });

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
