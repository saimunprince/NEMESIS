import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setLanguage, t } from '../../i18n';
import { Group, Toggle } from './ui';

const here = fileURLToPath(import.meta.url).replace(/\\/g, '/');
const css = readFileSync(`${here.slice(0, here.lastIndexOf('/features/'))}/styles/app.css`, 'utf8');
const LONG = 'Off until you turn it on. ' + 'It reads the open window and suggests the next step, and it never acts without asking. '.repeat(3);

describe('Settings polish', () => {
  afterEach(() => setLanguage('en'));

  it('disabled buttons (Test, Connect…) are clearly dimmed with a not-allowed cursor', () => {
    const rule = /:root \.nx-btn:disabled,\s*:root \.nx-btn\[aria-disabled='true'\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/opacity:\s*0\.3\d/);
    expect(rule).toMatch(/cursor:\s*not-allowed/);
    expect(rule).toMatch(/grayscale/);
  });

  it('the "Never run" placeholder reads as an example and is lighter', () => {
    expect(t('blocked.placeholder')).toBe('e.g. shutdown');
    setLanguage('bn');
    expect(t('blocked.placeholder')).toMatch(/^যেমন /);
    expect(css).toMatch(/\.nx-blocked-text::placeholder\s*\{[^}]*font-style:\s*italic/);
  });

  it('a long hint with fold keeps its first sentence and opens the rest with "Learn more"; short and unfolded hints are whole', async () => {
    render(
      <>
        <Toggle label="Long one" checked={false} onChange={() => {}} hint={LONG} fold />
        <Toggle label="Short one" checked={false} onChange={() => {}} hint="Short help." fold />
        <Group title="Plain" hint={LONG.replace('Off until', 'Plain: off until')}>
          <span />
        </Group>
      </>,
    );
    expect(screen.getByText('Off until you turn it on.')).toBeTruthy();
    expect(screen.getByText('Short help.')).toBeTruthy();
    expect(screen.getByText(/^Plain: off until/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Learn more' })).toHaveLength(1);
    // The switch is still described by its hint.
    const box = screen.getByRole('checkbox', { name: 'Long one' });
    expect(document.getElementById(box.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(/^Off until you turn it on\./);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Learn more' }));
    expect(screen.getByText(LONG.trim())).toBeTruthy();
  });
});
