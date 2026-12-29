import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { t } from '../../i18n';
import { SECTIONS, SettingsView, type SectionId } from './SettingsView';

beforeEach(() => localStorage.removeItem('jarvis-next:settings-advanced'));

const ids = () => [...document.querySelectorAll('.nx-settings-tab')].map((el) => el.getAttribute('data-section'));
const show = (section: SectionId) =>
  render(<SettingsView ipc={createIpcClient(fakeBridge({}).bridge)} open onClose={() => {}} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection={section} />);

describe('advanced settings', () => {
  it('starts short; the switch shows everything and is remembered', async () => {
    const user = userEvent.setup();
    const { unmount } = show('interface');
    expect(ids()).toEqual(['keys', 'voice', 'safety', 'people', 'interface', 'profile', 'account', 'mail', 'phone', 'about']);
    expect(screen.getByText(t('iface.language'))).toBeTruthy();
    expect(screen.queryByText(t('iface.quality'))).toBeNull();
    await user.click(screen.getByRole('button', { name: t('settings.advanced') }));
    expect(ids()).toHaveLength(SECTIONS.length);
    expect(screen.getAllByText(t('iface.quality')).length).toBeGreaterThan(0);
    unmount();
    show('keys');
    expect(ids()).toHaveLength(SECTIONS.length);
  });

  it('a link to an advanced section still opens it and lists it', () => {
    show('brain');
    expect(document.querySelector('.nx-settings-tab[aria-current="page"]')?.getAttribute('data-section')).toBe('brain');
  });
});
