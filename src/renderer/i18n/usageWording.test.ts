import { describe, expect, it } from 'vitest';
import { en } from './en';
import { bn } from './bn';

/**
 * Round 3 (outbound data): the usage records carry the account's sign-in when the user is signed in
 * (electron/services/events.js sends the account token; the table keeps the account id), and the
 * app cannot be used signed out. So the switch must not call them anonymous, and its hint says
 * that they are linked to the account. The privacy policy already says so.
 */
describe('usage statistics wording', () => {
  it('does not call the records anonymous', () => {
    for (const key of ['privacy.usageLabel', 'privacy.usageHint', 'privacy.usageOn'] as const) {
      expect(en[key]).not.toMatch(/anonymous/i);
      expect(bn[key]).not.toMatch(/বেনামি/);
    }
  });

  it('says the records are linked to the account, in both languages', () => {
    expect(en['privacy.usageHint']).toMatch(/linked to your account/);
    expect(bn['privacy.usageHint']).toMatch(/অ্যাকাউন্টের সাথে যুক্ত/);
  });
});
