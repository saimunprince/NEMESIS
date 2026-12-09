import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { chatReducer, initialChatState, type ChatAction, type ChatState, type Message } from '../../state/chatMachine';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge, fakeRtc } from '../../test/fakes';
import { asMadeFile, sizeText, type MadeFile } from '../../services/docFiles';
import { VoiceSession } from '../../services/voiceSession';
import { MicManager } from '../../services/micManager';
import { MessageList } from '../chat/MessageList';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { asEngineMessage } from '../../types/engine';
import { setLanguage } from '../../i18n';
import { FileCard } from './FileCard';
import { DOCS_BN, DOCS_EN, docsError, docsText } from './strings';

afterEach(() => {
  setLanguage('en');
  vi.restoreAllMocks();
});

const PATH = 'C:\\Users\\me\\Documents\\Jarvis\\Weekly report.docx';
const FILE: MadeFile = { kind: 'docx', name: 'Weekly report.docx', path: PATH, size: 36_619, action: 'made' };
const run = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(chatReducer, from);

function ipcWith(answers: Record<string, unknown>) {
  const fake = fakeBridge(answers);
  return { ...fake, ipc: createIpcClient(fake.bridge) };
}

describe('strings', () => {
  it('Bangla has every key, in Bengali script', () => {
    expect(Object.keys(DOCS_BN).sort()).toEqual(Object.keys(DOCS_EN).sort());
    for (const [key, value] of Object.entries(DOCS_BN)) if (key !== 'docs.cardLabel') expect(value).toMatch(/[ঀ-৿]/);
  });

  it('Bangla is used when the app is in Bangla; unknown error codes get the general line', () => {
    setLanguage('bn');
    expect(docsText('docs.open')).toBe('খুলুন');
    setLanguage('en');
    expect(docsError('locked')).toBe('Unlock Jarvis first.');
    expect(docsError('something_new')).toBe(DOCS_EN['docs.err.failed']);
  });
});

describe('asMadeFile / sizeText', () => {
  it('takes a well-formed engine message', () => {
    expect(asMadeFile({ type: 'jarvis-document', action: 'made', kind: 'docx', name: 'Weekly report.docx', path: PATH, size: 36619 })).toEqual(FILE);
    expect(asMadeFile({ kind: 'xlsx', path: 'C:\\D\\Jarvis\\Budget.xlsx', size: 'x', action: 'odd' })).toEqual({ kind: 'xlsx', name: 'Budget.xlsx', path: 'C:\\D\\Jarvis\\Budget.xlsx', size: 0, action: 'made' });
  });

  it('refuses anything else', () => {
    expect(asMadeFile(null)).toBeNull();
    expect(asMadeFile({ kind: 'exe', name: 'a.exe', path: 'C:\\a.exe' })).toBeNull();
    expect(asMadeFile({ kind: 'docx', name: 'a.exe', path: 'C:\\a.exe' })).toBeNull();
    expect(asMadeFile({ kind: 'docx', name: 'a.docx', path: '' })).toBeNull();
    expect(asMadeFile({ kind: 'docx', name: 'a.docx', path: 'x'.repeat(2000) })).toBeNull();
  });

  it('sizes read plainly', () => {
    expect(sizeText(0)).toBe('');
    expect(sizeText(200)).toBe('1 KB');
    expect(sizeText(36_619)).toBe('36 KB');
    expect(sizeText(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});

describe('chat state: file-made', () => {
  const start: ChatAction[] = [
    { type: 'user-typed', id: 'u1', text: 'make a report as a Word file', at: 1 },
    { type: 'tool-start', id: 'tool-1', label: 'Making a Word file', tool: 'make_word', at: 2 },
  ];

  it('puts the card on the document tool line of this turn', () => {
    const s = run([...start, { type: 'file-made', id: 'f1', file: FILE, label: 'Made a file', at: 3 }, { type: 'tool-done', id: 'tool-1', ok: true }]);
    const tool = s.messages.find((m) => m.id === 'tool-1') as Message;
    expect(tool.file).toEqual(FILE);
    expect(tool.live).toBe(false);
    expect(s.messages).toHaveLength(2);
  });

  it('a second message about the same file is ignored; a file with no tool line gets its own line', () => {
    const once = run([...start, { type: 'file-made', id: 'f1', file: FILE, label: 'Made a file', at: 3 }]);
    expect(chatReducer(once, { type: 'file-made', id: 'f2', file: FILE, label: 'Made a file', at: 4 })).toBe(once);
    const alone = run([{ type: 'user-typed', id: 'u1', text: 'hi', at: 1 }, { type: 'file-made', id: 'f3', file: { ...FILE, action: 'copied' }, label: 'Saved a new copy', at: 2 }]);
    expect(alone.messages.at(-1)).toEqual({ id: 'f3', role: 'tool', text: 'Saved a new copy', live: false, file: { ...FILE, action: 'copied' }, at: 2 });
  });
});

describe('engine message → chat', () => {
  it('jarvis-document is a known engine message and becomes a file-made action', async () => {
    expect(asEngineMessage({ type: 'jarvis-document', kind: 'docx' })).not.toBeNull();
    const fake = fakeBridge({ 'facelock:status': { locked: false } });
    const rtc = fakeRtc();
    const actions: ChatAction[] = [];
    vi.spyOn(MicManager.prototype, 'acquire').mockResolvedValue(undefined);
    const voice = new VoiceSession({ ipc: createIpcClient(fake.bridge), dispatch: (a) => actions.push(a), history: () => [], createClient: rtc.factory, fetchImpl: vi.fn(async () => new Response('{}')), newId: () => 'n1', now: () => 7 });
    await voice.init();
    await voice.send('make slides');
    rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-document', action: 'edited', kind: 'xlsx', name: 'Log.xlsx', path: 'C:\\D\\Jarvis\\Log.xlsx', size: 2048 });
    rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-document', kind: 'exe', name: 'x.exe', path: 'C:\\x.exe' });
    const made = actions.filter((a) => a.type === 'file-made');
    expect(made).toEqual([{ type: 'file-made', id: 'n1', file: { kind: 'xlsx', name: 'Log.xlsx', path: 'C:\\D\\Jarvis\\Log.xlsx', size: 2048, action: 'edited' }, label: 'Changed a file', at: 7 }]);
  });
});

describe('FileCard', () => {
  it('shows type, name and size; Open and Show in folder go to the main process with the path', async () => {
    const { ipc, invoke } = ipcWith({ 'docs:stat': { ok: true, exists: true, size: 36619 }, 'docs:open': { ok: true }, 'docs:reveal': { ok: true } });
    render(<FileCard file={FILE} ipc={ipc} />);
    expect(screen.getByRole('group', { name: 'Word document: Weekly report.docx' })).toBeTruthy();
    expect(screen.getByText('Weekly report.docx').getAttribute('title')).toBe(PATH);
    expect(screen.getByText(/Word document · 36 KB/)).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('button', { name: 'Show in folder' }));
    expect(invoke).toHaveBeenCalledWith('docs:stat', { path: PATH });
    expect(invoke).toHaveBeenCalledWith('docs:open', { path: PATH });
    expect(invoke).toHaveBeenCalledWith('docs:reveal', { path: PATH });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says plainly when the file is gone (undone) and offers no buttons', async () => {
    const { ipc } = ipcWith({ 'docs:stat': { ok: true, exists: false, size: 0 } });
    render(<FileCard file={FILE} ipc={ipc} />);
    await screen.findByText(DOCS_EN['docs.gone']);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows why Open did not work; a missing file turns the card into the gone state', async () => {
    let code = 'locked';
    const { ipc } = ipcWith({ 'docs:stat': { ok: true, exists: true, size: 1 }, 'docs:open': () => ({ ok: false, code }) });
    render(<FileCard file={{ ...FILE, kind: 'pptx', name: 'Deck.pptx' }} ipc={ipc} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Unlock Jarvis first.');
    code = 'missing';
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await screen.findByText(DOCS_EN['docs.gone']);
  });

  it('an app without the channels keeps the buttons and says it is not connected', async () => {
    const { ipc } = ipcWith({});
    render(<FileCard file={{ ...FILE, kind: 'xlsx', name: 'B.xlsx' }} ipc={ipc} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Show in folder' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(docsError('failed')));
  });
});

describe('MessageList', () => {
  it('draws the file card right under the tool line that made it', () => {
    const { ipc } = ipcWith({ 'docs:stat': { ok: true, exists: true, size: 1 } });
    const messages: Message[] = [
      { id: 'u', role: 'user', text: 'make a spreadsheet', at: 1 },
      { id: 't', role: 'tool', tool: 'make_spreadsheet', text: 'Making a spreadsheet', file: { ...FILE, kind: 'xlsx', name: 'Budget.xlsx' }, at: 2 },
      { id: 'a', role: 'assistant', text: 'Done.', at: 3 },
    ];
    const { container } = render(
      <SessionDepsContext.Provider value={{ ipc }}>
        <MessageList messages={messages} />
      </SessionDepsContext.Provider>,
    );
    const rows = [...container.querySelectorAll('.nx-log > li')].map((li) => li.className.split(' ')[0]);
    expect(rows).toEqual(['nx-msg', 'nx-tool', 'nx-doc-row', 'nx-msg']);
    expect(screen.getByText('Budget.xlsx')).toBeTruthy();
  });
});
