'use strict';
// Unit tests for electron/main/ipc/validate.js (B2 IPC input validation helpers).
const test = require('node:test');
const assert = require('node:assert');

const v = require('../../electron/main/ipc/validate');

const WIN = process.platform === 'win32';
const winOnly = { skip: !WIN && 'Windows path syntax' };

const code = (fn) => {
  try { fn(); } catch (err) {
    assert.ok(err instanceof v.ValidationError, `expected ValidationError, got ${err && err.name}`);
    return err.code;
  }
  assert.fail('expected a ValidationError');
  return null;
};

test('objectArg: undefined / null become {}, plain objects pass', () => {
  assert.deepStrictEqual(v.objectArg(undefined), {});
  assert.deepStrictEqual(v.objectArg(null), {});
  const o = { a: 1, nested: { b: [1, { c: 2 }] } };
  assert.strictEqual(v.objectArg(o), o);
  assert.strictEqual(v.objectArg(Object.assign(Object.create(null), { a: 1 })).a, 1);
});

test('objectArg: required, wrong types and class instances are refused', () => {
  assert.strictEqual(code(() => v.objectArg(undefined, { optional: false })), 'required');
  for (const bad of ['x', 5, true, [1, 2], new Date(), new Map()]) {
    assert.strictEqual(code(() => v.objectArg(bad)), 'not_object', String(bad));
  }
});

test('objectArg: __proto__ / constructor / prototype keys are refused at any depth', () => {
  assert.strictEqual(code(() => v.objectArg(JSON.parse('{"__proto__":{"polluted":1}}'))), 'forbidden_key');
  assert.strictEqual(code(() => v.objectArg({ constructor: { prototype: {} } })), 'forbidden_key');
  assert.strictEqual(code(() => v.objectArg({ a: { b: JSON.parse('{"__proto__":1}') } })), 'forbidden_key');
  assert.strictEqual(code(() => v.objectArg({ list: [{ ok: 1 }, { prototype: 1 }] })), 'forbidden_key');
  // Deeper than `depth` is not walked.
  assert.doesNotThrow(() => v.objectArg({ a: { b: { c: JSON.parse('{"__proto__":1}') } } }, { depth: 2 }));
  // depth 0: only the top level.
  assert.doesNotThrow(() => v.objectArg({ details: { constructor: 1 } }, { depth: 0 }));
  assert.strictEqual(({}).polluted, undefined);
});

test('hasForbiddenKey: huge payloads count as unsafe instead of being walked forever', () => {
  const wide = { items: Array.from({ length: 30000 }, () => ({ a: 1 })) };
  assert.strictEqual(v.hasForbiddenKey(wide), true);
  // Typed arrays and number arrays are cheap and fine.
  assert.strictEqual(v.hasForbiddenKey({ f: new Float32Array(128), n: new Array(5000).fill(1) }), false);
});

test('stringArg: type, min/max length, optional, pattern', () => {
  assert.strictEqual(v.stringArg('abc', { max: 3 }), 'abc');
  assert.strictEqual(code(() => v.stringArg('abcd', { max: 3 })), 'too_long');
  assert.strictEqual(code(() => v.stringArg('', { min: 1 })), 'too_short');
  assert.strictEqual(code(() => v.stringArg(12)), 'not_string');
  assert.strictEqual(code(() => v.stringArg(undefined)), 'required');
  assert.strictEqual(v.stringArg(null, { optional: true }), undefined);
  assert.strictEqual(code(() => v.stringArg('a b', { pattern: /^\w+$/ })), 'bad_format');
});

test('clip keeps the old truncate behaviour', () => {
  assert.strictEqual(v.clip('abcdef', 3), 'abc');
  assert.strictEqual(v.clip(5), '');
  assert.strictEqual(v.clip({ toString: () => 'x' }), '');
});

test('numberArg: finite, range, integer, numeric strings only when allowed', () => {
  assert.strictEqual(v.numberArg(5, { min: 1, max: 10 }), 5);
  assert.strictEqual(code(() => v.numberArg(11, { max: 10 })), 'out_of_range');
  assert.strictEqual(code(() => v.numberArg(NaN)), 'not_number');
  assert.strictEqual(code(() => v.numberArg(Infinity)), 'not_number');
  assert.strictEqual(code(() => v.numberArg('5')), 'not_number');
  assert.strictEqual(v.numberArg('5.5', { allowString: true }), 5.5);
  assert.strictEqual(code(() => v.numberArg('abc', { allowString: true })), 'not_number');
  assert.strictEqual(code(() => v.numberArg(1.5, { integer: true })), 'not_integer');
  assert.strictEqual(v.numberArg(undefined, { optional: true }), undefined);
  assert.strictEqual(code(() => v.numberArg(undefined)), 'required');
});

test('boolArg / enumArg / arrayArg', () => {
  assert.strictEqual(v.boolArg(true), true);
  assert.strictEqual(v.boolArg(undefined), undefined);
  assert.strictEqual(code(() => v.boolArg('true')), 'not_boolean');
  assert.strictEqual(v.enumArg('a', ['a', 'b']), 'a');
  assert.strictEqual(code(() => v.enumArg('c', ['a', 'b'])), 'not_allowed');
  assert.strictEqual(v.enumArg(undefined, ['a'], { optional: true }), undefined);
  assert.deepStrictEqual(v.arrayArg([1, 2], { max: 2 }), [1, 2]);
  assert.strictEqual(code(() => v.arrayArg([1, 2, 3], { max: 2 })), 'too_many');
  assert.strictEqual(code(() => v.arrayArg([], { min: 1 })), 'too_few');
  assert.strictEqual(code(() => v.arrayArg('x')), 'not_array');
});

test('vectorArg / vectorListArg: exact dimension of finite numbers', () => {
  const good = Array.from({ length: 128 }, (_, i) => i / 128);
  assert.strictEqual(v.vectorArg(good), good);
  assert.ok(v.vectorArg(new Float32Array(128)));
  assert.strictEqual(code(() => v.vectorArg(good.slice(1))), 'bad_length');
  assert.strictEqual(code(() => v.vectorArg([...good.slice(1), NaN])), 'not_number');
  assert.strictEqual(code(() => v.vectorArg([...good.slice(1), '1'])), 'not_number');
  assert.strictEqual(code(() => v.vectorArg({ length: 128 })), 'not_vector');
  assert.strictEqual(v.vectorListArg([good, good], { max: 2 }).length, 2);
  assert.strictEqual(code(() => v.vectorListArg([good, good, good], { max: 2 })), 'too_many');
  assert.strictEqual(code(() => v.vectorListArg([good, [1]], { max: 4 })), 'bad_length');
});

test('localPathArg: absolute local paths pass', winOnly, () => {
  assert.strictEqual(v.localPathArg('C:\\Users\\me\\Pictures\\a.jpg'), 'C:\\Users\\me\\Pictures\\a.jpg');
  assert.strictEqual(v.localPathArg('D:/photos/b.png'), 'D:/photos/b.png');
});

test('localPathArg: UNC, device, ADS, traversal, relative and reserved names are refused', winOnly, () => {
  assert.strictEqual(code(() => v.localPathArg('\\\\evil-host\\share\\a.jpg')), 'unc_refused');
  assert.strictEqual(code(() => v.localPathArg('//evil-host/share/a.jpg')), 'unc_refused');
  assert.strictEqual(code(() => v.localPathArg('\\\\?\\C:\\a.jpg')), 'unc_refused');
  assert.strictEqual(code(() => v.localPathArg('\\\\.\\PhysicalDrive0')), 'unc_refused');
  assert.strictEqual(code(() => v.localPathArg('C:\\a.jpg:secret')), 'ads_refused');
  assert.strictEqual(code(() => v.localPathArg('C:\\Users\\..\\Windows\\a.png')), 'traversal');
  assert.strictEqual(code(() => v.localPathArg('C:pics\\a.png')), 'invalid_path');
  assert.strictEqual(code(() => v.localPathArg('pics\\a.png')), 'not_absolute');
  assert.strictEqual(code(() => v.localPathArg('C:\\temp\\con.png')), 'device_refused');
  assert.strictEqual(code(() => v.localPathArg('C:\\temp\\a.png ')), 'invalid_path');
  assert.strictEqual(code(() => v.localPathArg('C:\\a\0.png')), 'invalid_path');
  assert.strictEqual(code(() => v.localPathArg('C:\\' + 'a'.repeat(2000))), 'too_long');
  assert.strictEqual(code(() => v.localPathArg(42)), 'not_string');
});

test('urlArg: http(s) only, no credentials, capped', () => {
  assert.strictEqual(v.urlArg('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.strictEqual(v.urlArg('http://localhost:8787/api'), 'http://localhost:8787/api');
  assert.strictEqual(code(() => v.urlArg('http://example.com', { httpsOnly: true })), 'protocol_refused');
  for (const bad of ['file:///C:/x', 'javascript:alert(1)', 'ms-msdt:/id', 'data:text/html,x', 'ftp://h/x']) {
    assert.strictEqual(code(() => v.urlArg(bad)), 'protocol_refused', bad);
  }
  assert.strictEqual(code(() => v.urlArg('https://user:pw@example.com')), 'credentials_refused');
  assert.strictEqual(code(() => v.urlArg('not a url')), 'invalid_url');
  assert.strictEqual(code(() => v.urlArg('https://example.com/' + 'a'.repeat(3000))), 'too_long');
  assert.strictEqual(code(() => v.urlArg('')), 'too_short');
});

test('base64Arg caps the size', () => {
  assert.strictEqual(v.base64Arg('QUJD', { maxChars: 10 }), 'QUJD');
  assert.strictEqual(code(() => v.base64Arg('A'.repeat(11), { maxChars: 10 })), 'too_long');
});

test('logLine: one line, control characters replaced, capped', () => {
  assert.strictEqual(v.logLine('a\r\nfake 2026 [info] line\tb'), 'a fake 2026 [info] line b');
  assert.strictEqual(v.logLine('x'.repeat(500), 10), 'x'.repeat(10));
  assert.strictEqual(v.logLine(undefined), '');
  assert.strictEqual(v.logLine('a\u2028b'), 'a b');
});

test('looksCatastrophic: nested repeats refused, normal patterns pass', () => {
  for (const bad of ['(a+)+', '(\\w*)*b', '(x+y){2,}', '((ab)+)+', '(?:a|b+)*$', '([a-z]+)*@']) {
    assert.strictEqual(v.looksCatastrophic(bad), true, bad);
  }
  for (const ok of ['ammi|mother', '(?i)sister', '\\(a+\\)+', '[(a+)]+', 'birthday.*cake', '(foo|bar)+', '(a+)?', '\\d{4}-\\d{2}']) {
    assert.strictEqual(v.looksCatastrophic(ok), false, ok);
  }
});

test('guard: ValidationError → onInvalid, other errors → onError or rethrow', async () => {
  const fn = v.guard(() => { throw new v.ValidationError('too_long', 'x'); }, (e) => ({ bad: e.code }));
  assert.deepStrictEqual(await fn(), { bad: 'too_long' });
  const boom = v.guard(() => { throw new Error('secret path C:\\x'); }, () => 1, () => ({ ok: false }));
  assert.deepStrictEqual(await boom(), { ok: false });
  const rethrow = v.guard(() => { throw new Error('x'); }, () => 1);
  await assert.rejects(rethrow(), /x/);
  const okFn = v.guard((a) => a + 1, () => 0);
  assert.strictEqual(await okFn(1), 2);
});
