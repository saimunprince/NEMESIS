import { describe, expect, it } from 'vitest';
import { mask, maskStrict } from './mask';
import rules from '../../../electron/services/mask-rules.json';

describe('shared masking (electron/services/mask-rules.json)', () => {
  it('hides provider keys, tokens and passwords with the same placeholders main uses', () => {
    expect(mask('using sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123 now')).toBe('using <anthropic-key> now');
    expect(mask('Authorization: Bearer abcdef0123456789.xyz')).toBe('Authorization: Bearer <token>');
    expect(mask('AIzaSyD3x4mpl3K3yV4lu3Abcdefghijklmno12')).toBe('<google-key>');
    const out = mask('GET /api?key=abc123secretvalue&q=weather password: hunter2hunter2');
    expect(out).not.toContain('abc123secretvalue');
    expect(out).not.toContain('hunter2hunter2');
    expect(out).toContain('q=weather');
  });

  it('hides the user folder name and e-mail addresses', () => {
    expect(mask('/home/prince/Documents/a.txt')).toBe('/home/<user>/Documents/a.txt');
    expect(mask('C:\\Users\\Prince\\Desktop')).toBe('C:\\Users\\<user>\\Desktop');
    expect(mask('/Users/someone/x')).toBe('/Users/<user>/x');
    expect(mask('mail me at someone@example.com please')).toBe('mail me at <email> please');
  });

  it('leaves ordinary text alone and never throws', () => {
    expect(mask('Clicking the Save button')).toBe('Clicking the Save button');
    expect(mask(undefined)).toBe('');
    expect(mask(42)).toBe('42');
    expect(typeof mask({ toString() { throw new Error('x'); } })).toBe('string');
  });

  it('reads one rule file with secrets and personal rules', () => {
    expect(rules.secrets.length).toBeGreaterThan(5);
    expect(rules.personal.map((r) => r.to)).toEqual(['$1<user>', '$1<user>', '<email>']);
    expect(rules.opaque.map((r) => r.to)).toEqual(['<redacted>']);
  });

  it('maskStrict also hides long key-like runs (Status > Logs); mask leaves them', () => {
    const id = '0123456789abcdef0123456789abcdef0123';
    expect(mask(`id ${id}`)).toBe(`id ${id}`);
    expect(maskStrict(`id ${id} for /home/prince/x`)).toBe('id <redacted> for /home/<user>/x');
  });
});

describe('a named PIN or one-time code (SEC-15, the same rule file as main)', () => {
  it('is hidden in the Console and Status > Logs, and ordinary numbers stay', () => {
    expect(mask('[FaceLock] pin=482913 wrong')).toBe('[FaceLock] pin=<redacted> wrong');
    expect(mask('my PIN is 4821')).toBe('my PIN is <redacted>');
    expect(mask('otp 55 12 00 typed')).toBe('otp <redacted> typed');
    expect(maskStrict('Verification code: 889900')).toBe('Verification code: <redacted>');
    for (const line of ['pinLength: 6', 'GPIO pin 13 high', 'port 47931', 'status code 404', 'pinned 2024 items']) expect(mask(line)).toBe(line);
  });
});
