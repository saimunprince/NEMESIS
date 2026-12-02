const test = require('node:test');
const assert = require('node:assert/strict');
const cron = require('../../electron/services/cron');

const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi);
const next = (expr, from) => cron.nextAfter(expr, from)?.getTime() ?? null;

test('parse rejects malformed expressions', () => {
  for (const bad of ['', '* * * *', '* * * * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '*/0 * * * *', '5-1 * * * *', 'x * * * *']) {
    assert.equal(cron.parse(bad), null, bad);
    assert.equal(cron.nextAfter(bad, new Date()), null, bad);
  }
  assert.ok(cron.parse('*/5 9-17 1,15 JAN-MAR mon-fri'));
});

test('every minute and steps', () => {
  assert.equal(next('* * * * *', at(2026, 12, 2, 10, 0)), at(2026, 12, 2, 10, 1).getTime());
  // Seconds inside a minute: the next whole minute.
  assert.equal(next('* * * * *', new Date(2026, 11, 2, 10, 0, 30)), at(2026, 12, 2, 10, 1).getTime());
  assert.equal(next('*/15 * * * *', at(2026, 12, 2, 10, 14)), at(2026, 12, 2, 10, 15).getTime());
  assert.equal(next('*/15 * * * *', at(2026, 12, 2, 10, 45)), at(2026, 12, 2, 11, 0).getTime());
  assert.equal(next('10/20 * * * *', at(2026, 12, 2, 10, 31)), at(2026, 12, 2, 10, 50).getTime());
  assert.equal(next('0 */6 * * *', at(2026, 12, 2, 13, 0)), at(2026, 12, 2, 18, 0).getTime());
});

test('lists and ranges', () => {
  assert.equal(next('0 9,13,18 * * *', at(2026, 12, 2, 13, 0)), at(2026, 12, 2, 18, 0).getTime());
  assert.equal(next('30 8-10 * * *', at(2026, 12, 2, 10, 30)), at(2026, 12, 3, 8, 30).getTime());
  assert.equal(next('0-10/5 12 * * *', at(2026, 12, 2, 12, 5)), at(2026, 12, 2, 12, 10).getTime());
});

test('weekdays: Sunday is 0 or 7, ranges and names', () => {
  // 2 Dec 2026 is a Wednesday.
  assert.equal(at(2026, 12, 2, 0, 0).getDay(), 3);
  assert.equal(next('0 9 * * 0', at(2026, 12, 2, 10, 0)), at(2026, 12, 6, 9, 0).getTime());
  assert.equal(next('0 9 * * 7', at(2026, 12, 2, 10, 0)), at(2026, 12, 6, 9, 0).getTime());
  assert.equal(next('0 9 * * SUN', at(2026, 12, 2, 10, 0)), at(2026, 12, 6, 9, 0).getTime());
  // Weekdays from Friday evening → Monday.
  assert.equal(next('0 9 * * 1-5', at(2026, 12, 4, 18, 0)), at(2026, 12, 7, 9, 0).getTime());
  assert.equal(next('0 10 * * 6,7', at(2026, 12, 2, 10, 0)), at(2026, 12, 5, 10, 0).getTime());
});

test('day-of-month and weekday both restricted: either one matches', () => {
  // The 15th (Tue 15 Dec) or any Friday (4 Dec): the Friday comes first.
  assert.equal(next('0 8 15 * 5', at(2026, 12, 2, 10, 0)), at(2026, 12, 4, 8, 0).getTime());
  assert.equal(next('0 8 15 * 5', at(2026, 12, 11, 9, 0)), at(2026, 12, 15, 8, 0).getTime());
  // Only one restricted: it alone decides.
  assert.equal(next('0 8 15 * *', at(2026, 12, 2, 10, 0)), at(2026, 12, 15, 8, 0).getTime());
});

test('months, year rollover and impossible dates', () => {
  assert.equal(next('0 0 1 1 *', at(2026, 12, 2, 10, 0)), at(2027, 1, 1, 0, 0).getTime());
  assert.equal(next('0 0 31 * *', at(2027, 2, 1, 0, 0)), at(2027, 3, 31, 0, 0).getTime());
  assert.equal(next('0 0 29 2 *', at(2026, 12, 2, 0, 0)), at(2028, 2, 29, 0, 0).getTime());
  assert.equal(next('0 0 31 2 *', at(2026, 12, 2, 0, 0)), null);
});

test('matches', () => {
  assert.equal(cron.matches('30 14 * * *', at(2026, 12, 2, 14, 30)), true);
  assert.equal(cron.matches('30 14 * * *', at(2026, 12, 2, 14, 31)), false);
  assert.equal(cron.matches('0 9 * * 1-5', at(2026, 12, 5, 9, 0)), false); // Saturday
  assert.equal(cron.matches('0 8 15 * 5', at(2026, 12, 4, 8, 0)), true); // Friday (OR rule)
  assert.equal(cron.matches('bad', at(2026, 12, 2, 0, 0)), false);
});

test('oneShotTime: pinned date, year picked from creation', () => {
  const created = at(2026, 12, 2, 10, 0).getTime();
  assert.equal(cron.oneShotTime('30 14 2 12 *', created), at(2026, 12, 2, 14, 30).getTime());
  // Already past in this year when created → next year.
  assert.equal(cron.oneShotTime('0 9 1 12 *', created), at(2027, 12, 1, 9, 0).getTime());
  assert.equal(cron.oneShotTime('0 9 5 1 *', created), at(2027, 1, 5, 9, 0).getTime());
  // A slot a minute before creation still counts (the harness may write :00 / :30 just before).
  assert.equal(cron.oneShotTime('59 9 2 12 *', created), at(2026, 12, 2, 9, 59).getTime());
  // Not pinned → null.
  assert.equal(cron.oneShotTime('*/5 * * * *', created), null);
  assert.equal(cron.oneShotTime('0 9 * * 1', created), null);
  assert.equal(cron.oneShotTime('0 9 31 11 *', created), null);
});
