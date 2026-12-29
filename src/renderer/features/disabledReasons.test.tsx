import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { english, setLanguage, t } from '../i18n';
import { bn as bangla } from '../i18n/bn';
import type { IpcClient } from '../services/ipc';
import { NoteEditor } from './notes/NotesPage';

afterEach(() => { cleanup(); setLanguage('en'); });

const KEYS = ['why.chatEmpty', 'why.typeFirst', 'why.noChanges', 'why.keyFirst', 'why.typeWordFirst', 'why.nothingHere', 'why.memoryPaused'] as const;

describe('a disabled button says why (UI_UX_FINAL open item 2)', () => {
  it('the reasons exist in English and Bangla', () => {
    for (const key of KEYS) {
      expect(english[key], key).toBeTruthy();
      expect((bangla as Record<string, string>)[key], key).toMatch(/[\u0980-\u09FF]/);
    }
  });

  it('the note Save button carries the reason while nothing has changed, and loses it once something has', async () => {
    const ipc = { available: true, invoke: async () => ({ ok: false }), on: () => () => {} } as unknown as IpcClient;
    render(<NoteEditor ipc={ipc} note={null} onSaved={() => {}} onDeleted={() => {}} onCancel={() => {}} />);
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(save.title).toBe(t('why.noChanges'));
    await userEvent.type(screen.getByLabelText('Title'), 'Milk');
    expect(save.disabled).toBe(false);
    expect(save.title).toBe('');
  });
});
