import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { t } from '../../i18n';
import { SECTIONS, SettingsView, type SectionId } from './SettingsView';

beforeEach(() => localStorage.removeItem('jarvis-next:settings-advanced'));

const ids = () => [...document.querySelectorAll('.nx-settings-tab')].map((el) => el.getAttribute('data-section'));
// People is listed only with its speaker-print model on this PC (version 1); these tests are about the
// short and the full list, so the model is "there". The hidden case: features/people/people.test.tsx.
const PEOPLE_THERE = { 'identity:status': { supported: true, available: true, enabled: false, speakerModel: true } };
const show = (section: SectionId) =>
  render(<SettingsView ipc={createIpcClient(fakeBridge(PEOPLE_THERE).bridge)} open onClose={() => {}} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection={section} />);

describe('advanced settings', () => {
  it('starts short; the switch shows everything and is remembered', async () => {
    const user = userEvent.setup();
    const { unmount } = show('interface');
    await waitFor(() => expect(ids()).toContain('people'));
    expect(ids()).toEqual(['keys', 'voice', 'safety', 'people', 'interface', 'profile', 'account', 'mail', 'phone', 'about']);
    expect(screen.getByText(t('iface.language'))).toBeTruthy();
    expect(screen.queryByText(t('iface.quality'))).toBeNull();
    await user.click(screen.getByRole('button', { name: t('settings.advanced') }));
    expect(ids()).toHaveLength(SECTIONS.length);
    expect(screen.getAllByText(t('iface.quality')).length).toBeGreaterThan(0);
    unmount();
    show('keys');
    await waitFor(() => expect(ids()).toHaveLength(SECTIONS.length));
  });

  it('a link to an advanced section still opens it and lists it', () => {
    show('brain');
    expect(document.querySelector('.nx-settings-tab[aria-current="page"]')?.getAttribute('data-section')).toBe('brain');
  });
});
