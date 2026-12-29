import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage, t } from '../i18n';
import { brainErrorText } from './brainErrors';

describe('brainErrorText', () => {
  afterEach(() => setLanguage('en'));

  it("says the engine's empty reply (brain_empty_reply) in the app's own words, English and Bangla", () => {
    setLanguage('en');
    expect(brainErrorText('brain_empty_reply')).toBe('The brain sent back nothing usable.');
    expect(brainErrorText('brain_empty_reply', 'The model returned no text.')).toBe(t('brainError.empty'));
    expect(brainErrorText('brain_empty_reply')).toBe(brainErrorText('empty'));
    setLanguage('bn');
    expect(brainErrorText('brain_empty_reply')).toBe('ব্রেইন কাজে লাগার মতো কিছু ফেরত দেয়নি।');
    expect(brainErrorText('brain_empty_reply')).not.toContain('brain_empty_reply');
  });

  it('keeps the other codes as they were', () => {
    setLanguage('en');
    expect(brainErrorText('empty')).toBe(t('brainError.empty'));
    expect(brainErrorText('timeout')).toBe(t('brainError.timeout'));
    expect(brainErrorText('some_new_code')).toBe(t('brainError.code', { code: 'some_new_code' }));
    expect(brainErrorText('some_new_code', 'detail here')).toBe(t('brainError.detail', { detail: 'detail here' }));
    expect(brainErrorText(undefined)).toBe(t('brainError.plain'));
  });
});
