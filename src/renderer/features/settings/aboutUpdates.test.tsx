import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setLanguage } from '../../i18n';
import { AboutSection } from './AboutSection';
// @ts-expect-error a CommonJS module of the main process, read here only for its list of keys
import updateSignature from '../../../../electron/services/update-signature.js';

afterEach(() => setLanguage('en'));

// Version 1: the app has no release key, so it refuses every update. Settings says so in plain words.
describe('Settings, About: updates', () => {
  it('says updates are not available yet, and asks the main process for nothing about updates', async () => {
    const { bridge, invoke } = fakeBridge({ 'get-app-version': '1.0.0' });
    render(<AboutSection ipc={createIpcClient(bridge)} />);
    expect(await screen.findByText(/Updates are not available yet\./)).toBeTruthy();
    expect(screen.getByText(/does not update itself and does not look for a new version/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /update/i })).toBeNull();
    expect(invoke.mock.calls.map((c) => String(c[0])).filter((ch) => /update/i.test(ch))).toEqual([]);
  });

  it('says it in Bangla too', async () => {
    setLanguage('bn');
    const { bridge } = fakeBridge({ 'get-app-version': '1.0.0' });
    render(<AboutSection ipc={createIpcClient(bridge)} />);
    expect(await screen.findByText(/আপডেট এখনো পাওয়া যায় না।/)).toBeTruthy();
  });

  it('is true of this build: there is no release key, so every update is refused', () => {
    expect([...(updateSignature as { RELEASE_KEYS: readonly string[] }).RELEASE_KEYS]).toEqual([]);
  });
});
