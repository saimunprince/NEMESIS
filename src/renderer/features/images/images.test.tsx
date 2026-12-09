import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { chatReducer, initialChatState, type ChatAction, type ChatState, type Message } from '../../state/chatMachine';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge, fakeRtc } from '../../test/fakes';
import { asMadeFile, type MadeFile } from '../../services/docFiles';
import { VoiceSession } from '../../services/voiceSession';
import { MicManager } from '../../services/micManager';
import { imagesIdle, imagesRunning } from '../../services/imageActivity';
import { useVoiceConfig } from '../settings/useVoiceConfig';
import { setLanguage } from '../../i18n';
import { FileCard } from '../docs/FileCard';
import { DOCS_EN } from '../docs/strings';
import { ImageFlag } from './ImageFlag';
import { PicturesGroup, parsePictureModels } from './PicturesGroup';
import { IMAGES_BN, IMAGES_EN, imagesText } from './strings';

afterEach(() => {
  setLanguage('en');
  imagesIdle();
  vi.restoreAllMocks();
});

const PATH = 'C:\\Users\\me\\Documents\\Jarvis\\Images\\Fox logo.png';
const PIC: MadeFile = { kind: 'png', name: 'Fox logo.png', path: PATH, size: 120_000, action: 'made' };
const DATA = 'data:image/png;base64,iVBORw0KGgo=';
const run = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(chatReducer, from);

function ipcWith(answers: Record<string, unknown>) {
  const fake = fakeBridge(answers);
  return { ...fake, ipc: createIpcClient(fake.bridge) };
}

describe('strings', () => {
  it('Bangla has every key, in Bengali script', () => {
    expect(Object.keys(IMAGES_BN).sort()).toEqual(Object.keys(IMAGES_EN).sort());
    for (const value of Object.values(IMAGES_BN)) expect(value).toMatch(/[ঀ-৿]/);
    setLanguage('bn');
    expect(imagesText('images.ai')).toBe('এআই-তৈরি');
  });
});

describe('asMadeFile', () => {
  it('takes a picture only with a .png name', () => {
    expect(asMadeFile({ type: 'jarvis-document', action: 'made', kind: 'png', name: 'Fox logo.png', path: PATH, size: 120000 })).toEqual(PIC);
    expect(asMadeFile({ kind: 'png', name: 'x.exe', path: 'C:\\x.exe' })).toBeNull();
    expect(asMadeFile({ kind: 'jpg', name: 'x.jpg', path: 'C:\\x.jpg' })).toBeNull();
  });
});

describe('chat state', () => {
  it('the picture card goes on the make_image line; more pictures get their own lines', () => {
    const second = { ...PIC, name: 'Fox logo (2).png', path: PATH.replace('.png', ' (2).png') };
    const s = run([
      { type: 'user-typed', id: 'u1', text: 'draw me a logo idea', at: 1 },
      { type: 'tool-start', id: 'tool-1', label: 'Drawing a picture', tool: 'make_image', at: 2 },
      { type: 'file-made', id: 'f1', file: PIC, label: 'Made a picture', at: 3 },
      { type: 'file-made', id: 'f2', file: second, label: 'Made a picture', at: 3 },
      { type: 'tool-done', id: 'tool-1', ok: true },
    ]);
    expect((s.messages.find((m) => m.id === 'tool-1') as Message).file).toEqual(PIC);
    expect(s.messages.at(-1)).toMatchObject({ id: 'f2', role: 'tool', text: 'Made a picture', file: second });
  });
});

describe('engine messages', () => {
  async function session() {
    const fake = fakeBridge({ 'facelock:status': { locked: false } });
    const rtc = fakeRtc();
    const actions: ChatAction[] = [];
    vi.spyOn(MicManager.prototype, 'acquire').mockResolvedValue(undefined);
    const voice = new VoiceSession({ ipc: createIpcClient(fake.bridge), dispatch: (a) => actions.push(a), history: () => [], createClient: rtc.factory, fetchImpl: vi.fn(async () => new Response('{}')), newId: () => 'n1', now: () => 7 });
    await voice.init();
    await voice.send('draw a fox');
    return { rtc, actions, voice };
  }

  it('a picture card is labelled "Made a picture"', async () => {
    const { rtc, actions } = await session();
    rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-document', action: 'made', kind: 'png', name: 'Fox logo.png', path: PATH, size: 120000 });
    expect(actions.filter((a) => a.type === 'file-made')).toEqual([{ type: 'file-made', id: 'n1', file: PIC, label: 'Made a picture', at: 7 }]);
  });

  it('the privacy flag is on exactly while a picture tool runs', async () => {
    const { rtc } = await session();
    render(<ImageFlag />);
    expect(screen.queryByTestId('image-flag')).toBeNull();
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'working', id: 't1', tool: 'mcp__images__make_image', label: 'Drawing a picture' }));
    expect(screen.getByTestId('image-flag').textContent).toContain(IMAGES_EN['images.flag']);
    // Another tool does not turn it on or off.
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'working', id: 't2', tool: 'mcp__docs__make_word', label: 'x' }));
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'step_done', id: 't2', ok: true }));
    expect(imagesRunning()).toBe(1);
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'step_done', id: 't1', ok: false }));
    expect(screen.queryByTestId('image-flag')).toBeNull();
    // A turn that ends (or a dropped call) never leaves it on.
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'working', id: 't3', tool: 'mcp__images__edit_image', label: 'Editing a picture' }));
    expect(screen.getByTestId('image-flag')).toBeTruthy();
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'idle' }));
    expect(screen.queryByTestId('image-flag')).toBeNull();
  });
});

describe('picture card (FileCard for a png)', () => {
  it('shows the preview, AI-generated, name and size; Open / Show in folder / Copy use the path', async () => {
    const { ipc, invoke } = ipcWith({
      'docs:stat': { ok: true, exists: true, size: 120000 },
      'docs:preview': { ok: true, dataUrl: DATA },
      'docs:open': { ok: true },
      'docs:reveal': { ok: true },
      'docs:copy-image': { ok: true },
    });
    render(<FileCard file={PIC} ipc={ipc} />);
    expect(screen.getByRole('group', { name: 'AI-generated picture: Fox logo.png' })).toBeTruthy();
    expect(screen.getByText('AI-generated')).toBeTruthy();
    expect(screen.getByText(/Picture · 117 KB/)).toBeTruthy();
    const img = (await screen.findByRole('img', { name: 'AI-generated picture: Fox logo.png' })) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(DATA);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('button', { name: 'Show in folder' }));
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(invoke).toHaveBeenCalledWith('docs:preview', { path: PATH });
    expect(invoke).toHaveBeenCalledWith('docs:open', { path: PATH });
    expect(invoke).toHaveBeenCalledWith('docs:reveal', { path: PATH });
    expect(invoke).toHaveBeenCalledWith('docs:copy-image', { path: PATH });
    expect(screen.getByRole('status').textContent).toBe(IMAGES_EN['images.copied.ok']);
  });

  it('no preview channel: says "Preview unavailable", buttons stay; an error is said plainly', async () => {
    const { ipc } = ipcWith({ 'docs:stat': { ok: true, exists: true, size: 1 }, 'docs:copy-image': { ok: false, code: 'locked' } });
    render(<FileCard file={PIC} ipc={ipc} />);
    await screen.findByText(IMAGES_EN['images.previewOff']);
    expect(screen.queryByRole('img')).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Copy' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Unlock Jarvis first.');
  });

  it('a fake data URL is never shown', async () => {
    const { ipc } = ipcWith({ 'docs:stat': { ok: true, exists: true, size: 1 }, 'docs:preview': { ok: true, dataUrl: 'javascript:alert(1)' } });
    render(<FileCard file={PIC} ipc={ipc} />);
    await screen.findByText(IMAGES_EN['images.previewOff']);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('an undone picture says it is gone and offers no buttons', async () => {
    const { ipc } = ipcWith({ 'docs:stat': { ok: true, exists: false, size: 0 }, 'docs:preview': { ok: false, code: 'missing' } });
    render(<FileCard file={PIC} ipc={ipc} />);
    await screen.findByText(DOCS_EN['docs.gone']);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('Settings → Pictures', () => {
  const CONFIG = { ok: true, mode: 'custom', provider: 'anthropic', models: {}, ready: true, missing: [], keys: { gemini: { set: true } }, imageModel: '' };
  const IMAGES = [
    { id: 'cat-a-image', label: 'Catalogue A', note: 'Default: fast', edits: true, offered: true },
    { id: 'cat-b-image', label: 'Catalogue B', note: 'Needs billing', edits: true, offered: false },
    { id: '../bad', label: 'x', note: '', offered: true },
  ];

  function Harness({ ipc }: { ipc: ReturnType<typeof createIpcClient> }) {
    const voice = useVoiceConfig(ipc);
    return <PicturesGroup ipc={ipc} voice={voice} />;
  }

  it('parses only well-formed model rows', () => {
    expect(parsePictureModels({ ok: true, images: IMAGES })).toEqual({
      ok: true,
      models: [
        { id: 'cat-a-image', label: 'Catalogue A', note: 'Default: fast', offered: true },
        { id: 'cat-b-image', label: 'Catalogue B', note: 'Needs billing', offered: false },
      ],
    });
    expect(parsePictureModels({ ok: false, code: 'gemini_key_invalid' })).toEqual({ ok: false, code: 'gemini_key_invalid' });
  });

  it('without an own Gemini key, or on Jarvis Cloud: not connected', async () => {
    const { ipc } = ipcWith({ 'voice-beta:get-config': { ...CONFIG, keys: { gemini: { set: false } } } });
    const { unmount } = render(<Harness ipc={ipc} />);
    expect((await screen.findByTestId('pictures-off')).textContent).toBe(IMAGES_EN['images.set.noKey']);
    unmount();
    const cloud = ipcWith({ 'voice-beta:get-config': { ...CONFIG, mode: 'cloud' } });
    render(<Harness ipc={cloud.ipc} />);
    expect((await screen.findByTestId('pictures-off')).textContent).toBe(IMAGES_EN['images.set.cloud']);
  });

  it('lists the catalogue on asking, marks what the key lacks, and saves the choice', async () => {
    let saved = '';
    const { ipc, invoke } = ipcWith({
      'voice-beta:get-config': () => ({ ...CONFIG, imageModel: saved }),
      'voice-beta:check-provider': { ok: true, models: [], images: IMAGES },
      'voice-beta:save-config': (patch: { imageModel: string }) => {
        saved = patch.imageModel;
        return { ...CONFIG, imageModel: saved };
      },
    });
    render(<Harness ipc={ipc} />);
    expect((await screen.findByTestId('pictures-current')).textContent).toBe('Now: Default (Jarvis chooses)');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: IMAGES_EN['images.set.load'] }));
    expect(invoke).toHaveBeenCalledWith('voice-beta:check-provider', { provider: 'gemini' });
    await screen.findByText('Catalogue A');
    expect(screen.getAllByText(IMAGES_EN['images.set.notOffered'])).toHaveLength(1);
    await user.click(screen.getByRole('radio', { name: /Catalogue B/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { imageModel: 'cat-b-image' }));
    await screen.findByText(IMAGES_EN['images.set.saved']);
    expect(screen.getByTestId('pictures-current').textContent).toBe('Now: cat-b-image');
  });

  it('another model id is checked before it is saved', async () => {
    const { ipc, invoke } = ipcWith({ 'voice-beta:get-config': CONFIG, 'voice-beta:save-config': { ...CONFIG, imageModel: 'my-image-model' } });
    render(<Harness ipc={ipc} />);
    const user = userEvent.setup();
    const input = await screen.findByLabelText(IMAGES_EN['images.set.other']);
    await user.type(input, 'bad id!');
    await user.click(screen.getByRole('button', { name: IMAGES_EN['images.set.use'] }));
    expect(await screen.findByText(IMAGES_EN['images.set.bad'])).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('voice-beta:save-config', expect.anything());
    await user.clear(input);
    await user.type(input, 'My-Image-Model');
    await user.click(screen.getByRole('button', { name: IMAGES_EN['images.set.use'] }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { imageModel: 'my-image-model' }));
  });

  it('a key problem while listing is said plainly', async () => {
    const { ipc } = ipcWith({ 'voice-beta:get-config': CONFIG, 'voice-beta:check-provider': { ok: false, code: 'gemini_key_invalid' } });
    render(<Harness ipc={ipc} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: IMAGES_EN['images.set.load'] }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Could not read the models on your key: /);
  });
});
