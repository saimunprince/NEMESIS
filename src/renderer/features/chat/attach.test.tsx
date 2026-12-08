import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { initialChatState } from '../../state/chatMachine';
import { splitAttachments, withAttachments } from '../../services/attachments';
import { Composer } from './Composer';

// The pattern the engine uses (jarvis_voice/gemini_relay.py _ATTACH_BLOCK).
const ENGINE_BLOCK = /\[Attached from the chat box[^\n]*open with your Read tool:\n((?:- [^\n]+\n?)+)\]/;

describe('attached files', () => {
  it('writes the block the engine reads, and reads it back for showing', () => {
    const sent = withAttachments(' Look at this ', [
      { name: 'a.png', path: 'C:/stage/a.png' },
      { name: 'b.pdf', path: 'D:/docs/b.pdf' },
    ]);
    expect(sent).toBe('Look at this\n\n[Attached from the chat box — open with your Read tool:\n- C:/stage/a.png\n- D:/docs/b.pdf]');
    expect(ENGINE_BLOCK.test(sent)).toBe(true);
    expect(splitAttachments(sent)).toEqual({ text: 'Look at this', names: ['a.png', 'b.pdf'] });
    expect(splitAttachments(withAttachments('', [{ name: 'c.png', path: String.raw`C:\stage\c.png` }]))).toEqual({ text: '', names: ['c.png'] });
    expect(withAttachments('plain', [])).toBe('plain');
    expect(splitAttachments('plain')).toEqual({ text: 'plain', names: [] });
  });

  it('a picked picture is staged, a document keeps its path, and both go with the message', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const { bridge, invoke } = fakeBridge({
      'pick-and-read-files': [
        { name: 'cat.png', data: 'AAAA', mimeType: 'image/png', path: 'D:/pics/cat.png' },
        { name: 'plan.pdf', data: 'BBBB', mimeType: 'application/pdf', path: 'D:/docs/plan.pdf' },
      ],
      'voice-beta:stage-files': { ok: true, paths: ['C:/app/voice-beta-attachments/1/cat.png'] },
    });
    render(<Composer state={initialChatState} onSend={onSend} onStop={() => {}} ipc={createIpcClient(bridge)} />);
    await user.click(screen.getByRole('button', { name: 'Attach files' }));
    expect(await screen.findByText('plan.pdf')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('voice-beta:stage-files', { files: [{ name: 'cat.png', data: 'AAAA', mimeType: 'image/png' }] });
    await user.click(screen.getByRole('button', { name: 'Remove plan.pdf' }));
    await waitFor(() => expect(screen.queryByText('plan.pdf')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).toHaveBeenCalledWith('[Attached from the chat box — open with your Read tool:\n- C:/app/voice-beta-attachments/1/cat.png]');
    expect(screen.queryByText('cat.png')).toBeNull();
  });

  it('says so when staging is refused, and attaches nothing', async () => {
    const user = userEvent.setup();
    const { bridge } = fakeBridge({
      'pick-and-read-files': [{ name: 'cat.png', data: 'AAAA', mimeType: 'image/png', path: 'D:/pics/cat.png' }],
      'voice-beta:stage-files': { ok: false, code: 'bad_files' },
    });
    render(<Composer state={initialChatState} onSend={() => {}} onStop={() => {}} ipc={createIpcClient(bridge)} />);
    await user.click(screen.getByRole('button', { name: 'Attach files' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The file could not be attached.');
    expect(screen.queryByText('cat.png')).toBeNull();
  });
});
