import { describe, expect, it } from 'vitest';
import { bootEnabled, setBootEnabled } from './logic';

describe('opening fade', () => {
  it('remembers being switched off', () => {
    setBootEnabled(true);
    expect(bootEnabled()).toBe(true);
    setBootEnabled(false);
    expect(bootEnabled()).toBe(false);
    setBootEnabled(true);
    expect(bootEnabled()).toBe(true);
  });
});
