// UI-04 on the page: opening Settings > Phone only reads; the page for phones on this Wi-Fi starts only on the button.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { en } from '../../i18n/en';
import { bn } from '../../i18n/bn';
import { PhoneSection } from './PhoneSection';

afterEach(cleanup);

function setup() {
  let running = false;
  const fake = fakeBridge({
    'phone-link:info': (args: unknown) => {
      if (args && (args as { start?: boolean }).start === true) running = true;
      return running
        ? { signedIn: true, hosted: false, urls: ['https://192.168.1.5:47899'], qr: '', lanRunning: true }
        : { signedIn: true, hosted: false, urls: [], qr: '', lanRunning: false };
    },
    'devices:list': { ok: true, devices: [] },
  });
  return { ...fake, ipc: createIpcClient(fake.bridge) };
}

describe('Settings > Phone (UI-04)', () => {
  it('opening the page asks without start; the button starts the phone link', async () => {
    const { ipc, invoke } = setup();
    render(<PhoneSection ipc={ipc} onAccount={() => {}} />);
    const button = await screen.findByRole('button', { name: en['phone.start'] });
    expect(screen.getByText(en['phone.startHint'])).toBeTruthy();
    const calls = invoke.mock.calls.filter(([channel]) => channel === 'phone-link:info');
    expect(calls.length).toBeGreaterThan(0);
    for (const [, args] of calls) expect((args as { start?: boolean } | undefined)?.start).not.toBe(true);
    await userEvent.click(button);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('phone-link:info', { start: true }));
    expect(await screen.findByText('https://192.168.1.5:47899')).toBeTruthy();
    expect(screen.queryByRole('button', { name: en['phone.start'] })).toBeNull();
  });

  it('has Bangla text with no fixed name', () => {
    for (const key of ['phone.start', 'phone.starting', 'phone.startHint'] as const) {
      expect(bn[key]).toBeTruthy();
      expect(en[key]).not.toMatch(/Jarvis/);
      expect(bn[key]).not.toMatch(/Jarvis/);
    }
  });
});
