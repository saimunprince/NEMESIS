import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../../i18n';
import { photoProblem } from './logic';

afterEach(() => setLanguage('en'));

describe('picture memory failures are said in the interface language', () => {
  it('uses the code main sends; main\'s English sentence only when there is no code', () => {
    const refusal = { ok: false, text: 'The clipboard holds no picture. Copy one first.', code: 'emptyClipboard' };
    expect(photoProblem(refusal, 'fallback')).toBe('The clipboard holds no picture. Copy one first.');
    setLanguage('bn');
    expect(photoProblem(refusal, 'fallback')).toBe('ক্লিপবোর্ডে কোনো ছবি নেই। আগে একটা কপি করুন।');
    expect(photoProblem({ ok: false, text: 'Some words', code: 'notAKnownCode' }, 'fallback')).toBe('Some words');
    expect(photoProblem({ ok: false, text: 'Older main' }, 'fallback')).toBe('Older main');
  });

  it('never shows main\'s technical answers', () => {
    expect(photoProblem({ ok: false, reason: 'bad_input', text: 'path: too_long' }, 'fallback')).toBe('fallback');
    expect(photoProblem({ ok: false, reason: 'error', text: 'EBUSY' }, 'fallback')).toBe('fallback');
    expect(photoProblem(null, 'fallback')).toBe('fallback');
  });
});
