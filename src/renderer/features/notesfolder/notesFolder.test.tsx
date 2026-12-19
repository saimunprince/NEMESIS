import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setLanguage } from '../../i18n';
import { setAssistantName } from '../../i18n/name';
import type { NotesStatus } from '../../services/notesFolder';
import { SettingsView, SECTIONS } from '../settings/SettingsView';
import { NotesFolderSection, notesError, nx } from './NotesFolderSection';

const client = (answers: Record<string, unknown>) => {
  const fake = fakeBridge(answers);
  return { ipc: createIpcClient(fake.bridge), invoke: fake.invoke, emit: fake.emit };
};

const status = (over: Partial<NotesStatus> = {}): NotesStatus => ({
  ok: true,
  enabled: false,
  folder: 'C:\\Users\\me\\Notes',
  readOnly: ['_raw'],
  writeFolder: '_jarvis',
  folderProblem: '',
  subfolders: ['_raw', 'Daily', 'Projects'],
  people: false,
  index: null,
  ...over,
});

const blank = (): NotesStatus => status({ folder: null, subfolders: [], readOnly: ['_raw'], writeFolder: '_jarvis' });

afterEach(() => {
  setAssistantName('Jarvis');
  setLanguage('en');
});

describe('Settings > Memory', () => {
  it('is its own section in the Intelligence group of the sidebar', async () => {
    const memory = SECTIONS.find((s) => s.id === 'memory');
    expect(memory?.group).toBe('ai');
    const { ipc } = client({ 'notes:status': blank(), 'voice-beta:get-config': { ok: true } });
    render(<SettingsView ipc={ipc} open onClose={() => {}} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection="memory" />);
    expect(await screen.findByRole('button', { name: nx('notesdir.choose') })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Memory/ }).getAttribute('aria-current')).toBe('page');
  });
});

describe('NotesFolderSection', () => {
  it('starts off, with no folder, and the switch cannot be turned on yet', async () => {
    const { ipc } = client({ 'notes:status': blank() });
    render(<NotesFolderSection ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: nx('notesdir.enable') })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);
    expect(screen.getByText(nx('notesdir.noFolder'))).toBeTruthy();
    // Read-only, write folder and remove appear once there is a folder.
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: nx('notesdir.remove') })).toBeNull();
  });

  it('the folder comes from the picker in main: no path is sent', async () => {
    let current = blank();
    const { ipc, invoke } = client({
      'notes:status': () => current,
      'notes:pick-folder': () => (current = status()),
    });
    const user = userEvent.setup();
    render(<NotesFolderSection ipc={ipc} />);
    await user.click(await screen.findByRole('button', { name: nx('notesdir.choose') }));
    expect(invoke.mock.calls.find((c) => c[0] === 'notes:pick-folder')).toEqual(['notes:pick-folder']);
    expect(await screen.findByText('C:\\Users\\me\\Notes')).toBeTruthy();
    expect(screen.getByRole('button', { name: nx('notesdir.change') })).toBeTruthy();
  });

  it('a refused folder says why in plain words; a cancelled picker says nothing', async () => {
    let answer: unknown = { ok: false, code: 'system_folder' };
    const { ipc } = client({ 'notes:status': blank(), 'notes:pick-folder': () => answer });
    const user = userEvent.setup();
    render(<NotesFolderSection ipc={ipc} />);
    await user.click(await screen.findByRole('button', { name: nx('notesdir.choose') }));
    expect(await screen.findByText(nx('notesdir.problem.system_folder'))).toBeTruthy();
    answer = { ok: false, code: 'cancelled' };
    await user.click(screen.getByRole('button', { name: nx('notesdir.choose') }));
    await waitFor(() => expect(screen.queryByText(nx('notesdir.problem.system_folder'))).toBeNull());
  });

  it('switch, read-only folders (app Select, no native select) and the write folder go to main', async () => {
    let current = status();
    const { ipc, invoke } = client({
      'notes:status': () => current,
      'notes:set': (patch: Partial<NotesStatus>) => (current = { ...current, ...patch }),
    });
    const user = userEvent.setup();
    const { container } = render(<NotesFolderSection ipc={ipc} />);
    await user.click(await screen.findByRole('checkbox', { name: nx('notesdir.enable') }));
    expect(invoke).toHaveBeenCalledWith('notes:set', { enabled: true });
    expect(container.querySelector('select')).toBeNull();

    // Add "Daily" as read-only.
    await user.click(screen.getByRole('combobox', { name: nx('notesdir.pickSub') }));
    const list = screen.getByRole('listbox');
    expect(within(list).queryByRole('option', { name: '_raw' })).toBeNull();
    expect(within(list).queryByRole('option', { name: '_jarvis' })).toBeNull();
    await user.click(within(list).getByRole('option', { name: 'Daily' }));
    await user.click(screen.getByRole('button', { name: nx('notesdir.add') }));
    expect(invoke).toHaveBeenCalledWith('notes:set', { readOnly: ['_raw', 'Daily'] });
    expect(within(await screen.findByTestId('notes-readonly')).getByText('Daily')).toBeTruthy();

    // Remove "_raw" from the list.
    await user.click(screen.getByRole('button', { name: nx('notesdir.removeItemLabel', { folder: '_raw' }) }));
    expect(invoke).toHaveBeenCalledWith('notes:set', { readOnly: ['Daily'] });

    // The write folder: read-only folders are not offered; "do not write" sends null.
    const write = await screen.findByRole('combobox', { name: nx('notesdir.write') });
    expect(write.textContent).toBe(nx('notesdir.writeMissing', { folder: '_jarvis' }));
    await user.click(write);
    const choices = within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent);
    expect(choices).not.toContain('Daily');
    await user.click(screen.getByRole('option', { name: nx('notesdir.writeNone') }));
    expect(invoke).toHaveBeenCalledWith('notes:set', { writeFolder: null });
  });

  it('remove asks first, then clears the setting and the index in main', async () => {
    let current = status({ enabled: true, index: { files: 4, chunks: 9, running: false, mode: 'words', lastRun: null } });
    const { ipc, invoke } = client({
      'notes:status': () => current,
      'notes:remove': () => (current = blank()),
    });
    const user = userEvent.setup();
    render(<NotesFolderSection ipc={ipc} />);
    expect((await screen.findByTestId('notes-index')).textContent).toBe(nx('notesdir.indexed', { files: 4 }));
    await user.click(screen.getByRole('button', { name: nx('notesdir.remove') }));
    expect(invoke.mock.calls.some((c) => c[0] === 'notes:remove')).toBe(false);
    await user.click(screen.getByRole('button', { name: nx('notesdir.removeNo') }));
    await user.click(screen.getByRole('button', { name: nx('notesdir.remove') }));
    await user.click(screen.getByRole('button', { name: nx('notesdir.removeYes') }));
    expect(invoke.mock.calls.filter((c) => c[0] === 'notes:remove')).toEqual([['notes:remove']]);
    expect(await screen.findByText(nx('notesdir.removed'))).toBeTruthy();
    expect(screen.getByText(nx('notesdir.noFolder'))).toBeTruthy();
  });

  it('People on: says the folder is the Owner\'s; refusals from main read plainly', async () => {
    const { ipc } = client({ 'notes:status': status({ people: true }), 'notes:set': { ok: false, code: 'owner_only' } });
    const user = userEvent.setup();
    render(<NotesFolderSection ipc={ipc} />);
    expect(await screen.findByText(nx('notesdir.people'))).toBeTruthy();
    await user.click(screen.getByRole('checkbox', { name: nx('notesdir.enable') }));
    expect(await screen.findByText(nx('notesdir.err.owner_only'))).toBeTruthy();
    expect(notesError({ ok: false, code: 'something_new' })).toBe(nx('notesdir.err.failed'));
  });

  it('a saved folder that is gone is shown with the reason', async () => {
    const { ipc } = client({ 'notes:status': status({ folderProblem: 'missing', subfolders: [] }) });
    render(<NotesFolderSection ipc={ipc} />);
    expect(await screen.findByText(nx('notesdir.problem.missing'))).toBeTruthy();
  });

  it('uses the assistant\'s chosen name, in English and Bangla; file names stay as they are', async () => {
    setAssistantName('Nova');
    const { ipc } = client({ 'notes:status': blank() });
    const { unmount } = render(<NotesFolderSection ipc={ipc} />);
    const intro = await screen.findByText(/Obsidian vault/);
    expect(intro.textContent).toContain('Nova can use a folder');
    expect(intro.textContent).toContain('AGENTS.md');
    expect(intro.textContent).toContain('JARVIS.md');
    unmount();
    setLanguage('bn');
    render(<NotesFolderSection ipc={ipc} />);
    expect(await screen.findByText(/Obsidian vault/)).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: nx('notesdir.enable') })).toBeTruthy();
    expect(nx('notesdir.enable')).toMatch(/[ঀ-৿]/);
    expect(nx('notesdir.enableHint')).toContain('Nova');
  });

  it('the main window learns of changes made elsewhere', async () => {
    let current = blank();
    const { ipc, emit } = client({ 'notes:status': () => current });
    render(<NotesFolderSection ipc={ipc} />);
    await screen.findByText(nx('notesdir.noFolder'));
    current = status();
    emit('notes:event', { type: 'changed' });
    expect(await screen.findByText('C:\\Users\\me\\Notes')).toBeTruthy();
  });
});
