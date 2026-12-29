import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { english, setLanguage, t } from '../i18n';
import { bn as bangla } from '../i18n/bn';
import type { IpcClient } from '../services/ipc';
import { NoteEditor } from './notes/NotesPage';
import { createIpcClient } from '../services/ipc';
import { fakeBridge } from '../test/fakes';
import { BrowserPanel } from './browser/BrowserPanel';
import { ProblemsView } from './problems/ProblemsView';
import { AddonCard } from './settings/AddonCard';
import { finishWhy } from './geomap/state';
import type { BrowserTab } from '../types/ipc';

afterEach(() => { cleanup(); setLanguage('en'); });

const KEYS = ['why.chatEmpty', 'why.typeFirst', 'why.noChanges', 'why.keyFirst', 'why.typeWordFirst', 'why.nothingHere', 'why.memoryPaused',
  'why.noBack', 'why.noForward', 'why.noTab', 'why.noPage', 'why.mapNeedPoints', 'why.mapRouting', 'why.agreeFirst', 'why.nothingToClear'] as const;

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

  const WS = 'w_0123456789abcdef';
  const tab = (over: Partial<BrowserTab> = {}): BrowserTab => ({
    id: 't_0000000000000001', workspaceId: WS, url: 'https://example.com/', title: 'Example', favicon: '', loading: false,
    canGoBack: true, canGoForward: true, zoom: 1, live: true, crashed: false, userControl: false, automating: false, position: 0, error: '', ...over,
  });
  const browser = (tabs: BrowserTab[]) => {
    const state = { ok: true, workspaceId: WS, activeId: tabs[0]?.id ?? null, tabs };
    const fake = fakeBridge({ 'browser:restore': state, 'browser:list': state, 'browser:set-view': { ok: true, shown: true }, 'browser:overlay': { ok: true, hidden: false } });
    render(<BrowserPanel workspaceId={WS} ipc={createIpcClient(fake.bridge)} />);
  };
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

  it('browser: back, forward and zoom say why they are off, and say nothing while they work', async () => {
    browser([tab({ canGoBack: false, canGoForward: false, live: false, url: '' })]);
    await screen.findByRole('tab', { selected: true });
    for (const [name, why] of [['Back', 'why.noBack'], ['Forward', 'why.noForward'], ['Zoom out', 'why.noPage'], ['Zoom in', 'why.noPage'], ['Bookmark this page', 'why.noPage']] as const) {
      expect(button(name).disabled, name).toBe(true);
      expect(button(name).title, name).toBe(t(why));
    }
    cleanup();
    browser([tab()]);
    await screen.findByRole('tab', { selected: true });
    for (const name of ['Back', 'Forward', 'Zoom out', 'Zoom in', 'Reload']) {
      expect(button(name).disabled, name).toBe(false);
      expect(button(name).title, name).toBe('');
    }
  });

  it('browser, in Bangla: the reason is Bangla', async () => {
    setLanguage('bn');
    browser([tab({ canGoBack: false })]);
    await screen.findByRole('tab', { selected: true });
    const back = screen.getByRole('button', { name: t('br.back') }) as HTMLButtonElement;
    expect(back.title).toBe((bangla as Record<string, string>)['why.noBack']);
  });

  it('the map Finish button: how many points it still needs, or that the route is being worked out', () => {
    expect(finishWhy('route', 0, false)).toBe(t('why.mapNeedPoints', { n: 2 }));
    expect(finishWhy('route', 1, false)).toBe(t('why.mapNeedPoints', { n: 2 }));
    expect(finishWhy('route', 2, false)).toBeUndefined();
    expect(finishWhy('area', 2, false)).toBe(t('why.mapNeedPoints', { n: 3 }));
    expect(finishWhy('area', 3, false)).toBeUndefined();
    expect(finishWhy('route', 5, true)).toBe(t('why.mapRouting'));
    setLanguage('bn');
    expect(finishWhy('area', 0, false)).toMatch(/[\u0980-\u09FF]/);
  });

  it('an add-on: Set up says to agree first, and loses the reason once the box is ticked', async () => {
    const addon = { id: 'offline-speech', state: 'missing', where: '', sizeMb: 120, version: '1', source: 'https://example.com', requires: null, licences: [], progress: null, error: null };
    const fake = fakeBridge({ 'addons:list': { ok: true, addons: [addon] } });
    render(<AddonCard ipc={createIpcClient(fake.bridge)} id="offline-speech" />);
    const box = (await screen.findByRole('checkbox')) as HTMLInputElement;
    const setUp = box.closest('label')!.parentElement!.querySelector('button.nx-btn-primary') as HTMLButtonElement;
    expect(setUp.disabled).toBe(true);
    expect(setUp.title).toBe(t('why.agreeFirst'));
    await userEvent.click(box);
    expect(setUp.disabled).toBe(false);
    expect(setUp.title).toBe('');
  });

  it('Problems: Clear says there is nothing to clear while the list is empty', async () => {
    const ipc = { available: true, invoke: async (ch: string) => (ch === 'problems:list' ? { ok: true, items: [], summary: { error: 0, failed: 0, unmet: 0, warning: 0 }, file: '' } : { ok: true }), on: () => () => {} } as unknown as IpcClient;
    render(<ProblemsView ipc={ipc} />);
    const clear = (await screen.findByRole('button', { name: 'Clear' })) as HTMLButtonElement;
    expect(clear.disabled).toBe(true);
    expect(clear.title).toBe(t('why.nothingToClear'));
  });
});
