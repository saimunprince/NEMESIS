import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { CX_BN, CX_EN } from '../chat/strings';
import { THEMES } from '../../services/theme';
import { VersionButton, WHATS_NEW } from './WhatsNew';

function setup(answers: Record<string, unknown>) {
  const { bridge } = fakeBridge(answers);
  const user = userEvent.setup();
  render(
    <div className="nx-app">
      <SessionDepsContext.Provider value={{ ipc: createIpcClient(bridge) }}>
        <VersionButton />
      </SessionDepsContext.Provider>
    </div>,
  );
  return { user };
}

const here = fileURLToPath(import.meta.url).split(String.fromCharCode(92)).join('/');
const root = here.slice(0, here.lastIndexOf('/features/'));
/** Is this source file there (and not empty)? */
const present = (file: string) => {
  try {
    return readFileSync(`${root}/${file}`, 'utf8').length > 0;
  } catch {
    return false;
  }
};

// The part of the app each line talks about: the line may stay only while the file is there.
const PROOF: Record<string, string[]> = {
  themes: ['features/theme/ThemeMenu.tsx'],
  profile: ['features/profile/ProfileMenu.tsx'],
  awareness: ['features/awareness/AwarenessMenu.tsx', 'features/awareness/ThoughtsPage.tsx'],
  explore: ['features/explore/Explore.tsx'],
  desktop: ['features/presence/DesktopMenu.tsx', 'features/presence/WallpaperPage.tsx'],
  gesture: ['features/visual/GestureSwitch.tsx'],
  chat: ['features/chat/MessageList.tsx', 'features/chat/retry.ts'],
  history: ['features/history/PastChatView.tsx'],
  logs: ['features/logs/LogsView.tsx'],
  todos: ['features/todos/quickDue.ts', 'features/skills/SkillsPage.tsx'],
};

describe("what's new", () => {
  it('every line has words in both languages and a part of the app behind it', () => {
    for (const item of WHATS_NEW) {
      for (const part of ['t', 'b']) {
        const key = `whatsnew.${item.id}.${part}` as keyof typeof CX_EN;
        expect(CX_EN[key], key).toBeTruthy();
        expect(CX_BN[key], key).toBeTruthy();
      }
      expect(PROOF[item.id], item.id).toBeTruthy();
      for (const file of PROOF[item.id]) expect(present(file), file).toBe(true);
    }
  });

  it('shows the version from the app and opens the list from it', async () => {
    const { user } = setup({ 'get-app-version': '1.2.3' });
    const button = await screen.findByRole('button', { name: 'v1.2.3' });
    await user.click(button);
    const dialog = screen.getByRole('dialog', { name: "What's new in 1.2.3" });
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(WHATS_NEW.length);
    // The number of themes is counted, not typed.
    expect(within(dialog).getByText(new RegExp(`^${THEMES.length} themes in the top bar`))).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('without a version it says so and never invents one', async () => {
    const { user } = setup({});
    await user.click(screen.getByRole('button', { name: "What's new" }));
    const dialog = screen.getByRole('dialog', { name: "What's new" });
    expect(within(dialog).getByText('Version: Unavailable')).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/v\d/);
  });
});
