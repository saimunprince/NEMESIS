import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { setLanguage, t } from '../i18n';
import { PrivacyStrip } from '../features/command/PrivacyStrip';

const here = fileURLToPath(import.meta.url).replace(/\\/g, '/');
const css = readFileSync(`${here.slice(0, here.lastIndexOf('/components/'))}/styles/app.css`, 'utf8');

describe('top bar status flags can show icons only (Bangla under 1400px, or an overflowing bar)', () => {
  afterEach(() => setLanguage('en'));

  it('every flag has an icon, its label in its own element (kept for screen readers) and the label leading the tooltip', () => {
    setLanguage('bn');
    const { container } = render(<PrivacyStrip sub={{ mic: 'on', vision: false } as never} place="cloud" onMute={() => {}} />);
    const flags = [...container.querySelectorAll('.nx-flag')];
    expect(flags.length).toBeGreaterThanOrEqual(3);
    for (const flag of flags) {
      const label = flag.querySelector('.nx-flag-text')?.textContent ?? '';
      expect(label).not.toBe('');
      expect(flag.querySelector('svg.nx-flag-icon')).not.toBeNull();
      expect(flag.getAttribute('title')?.startsWith(label)).toBe(true);
    }
    expect(container.querySelector('.nx-flag-text')?.textContent).toBe(t('privacy.micOn'));
  });

  it('the stylesheet hides the labels (not the flags) for a Bangla bar under 1400px and at fit level 2+', () => {
    expect(css).toMatch(/@media \(max-width: 1399px\)\s*\{\s*html\[lang='bn'\] \.nx-topbar \.nx-flag-icon/);
    expect(css).toMatch(/\[data-fit='2'\][^{]*:is\(\.nx-flag-text/);
    expect(css).not.toMatch(/\.nx-privacy[^{}]*\{[^}]*display:\s*none/);
  });
});
