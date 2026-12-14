import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { pick } from '../../test/select';
import { MeetingNotes, buildNote, clock } from './MeetingNotes';
import { MEETING_BN, MEETING_EN, meetingError } from './strings';
import { PieceCutter, pcm16Base64, MAX_PIECE_SECS, MIN_PIECE_SECS, RATE, type CaptureMedia } from '../../services/meetingCapture';
import { SPEECH_LANGUAGES } from '../../services/speechLanguages';
import { MeetingNotesGroup, SpeechLanguagesGroup } from '../settings/SpeechLanguages';
import type { MeetingStatus } from '../../services/meeting';
import type { VoiceConfigApi } from '../settings/useVoiceConfig';
import type { VoiceConfig } from '../../types/ipc';

const status = (over: Partial<MeetingStatus> = {}): MeetingStatus => ({
  ok: true,
  session: null,
  settings: { offer: true, keepAudio: false, summary: true },
  route: 'google',
  brain: 'anthropic',
  ...over,
});

const session = { id: 'm-abc123def', app: 'Zoom', state: 'recording' as const, startedAt: Date.now(), seconds: 0, pieces: 0, keepAudio: false, summary: true, route: 'google', stoppedBy: null };

/** Microphone + PC sound + audio graph stand-ins: a test feeds samples through `feed`. */
function fakeMedia({ micFails = false, system = true } = {}) {
  const stopped: string[] = [];
  let proc: { onaudioprocess: ((e: unknown) => void) | null } | null = null;
  const track = (kind: string) => ({ kind, stop: () => stopped.push(kind), addEventListener: () => {} });
  const stream = (tracks: ReturnType<typeof track>[]) => ({
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio' || t.kind === 'system'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  });
  class Ctx {
    destination = {};
    audioWorklet = { addModule: () => Promise.reject(new Error('no worklet in tests')) };
    createGain() { return { gain: { value: 1 }, connect: () => {} }; }
    createMediaStreamSource() { return { connect: () => {} }; }
    createScriptProcessor() { proc = { onaudioprocess: null, connect: () => {} } as never; return proc as never; }
    close() { stopped.push('context'); return Promise.resolve(); }
  }
  const media: CaptureMedia = {
    getUserMedia: vi.fn(async () => {
      if (micFails) throw new Error('denied');
      return stream([track('audio')]) as never;
    }),
    getDisplayMedia: vi.fn(async () => stream(system ? [track('video'), track('system')] : [track('video')]) as never),
    AudioContext: Ctx as never,
  };
  const feed = (secs: number, value = 0.2) => {
    const block = new Float32Array(Math.round(secs * RATE)).fill(value);
    proc?.onaudioprocess?.({ inputBuffer: { getChannelData: () => block } });
  };
  return { media, stopped, feed };
}

function setup(answers: Record<string, unknown> = {}, mediaOpts = {}) {
  const fake = fakeBridge({
    'facelock:status': { ok: true, enabled: false, locked: false },
    'meeting:status': status(),
    'meeting:start': { ok: true, session },
    'meeting:piece': { ok: true, text: 'we ship on friday', at: 0, route: 'google' },
    'meeting:stop': { ok: true, session: { ...session, state: 'stopped' } },
    'meeting:finish': { ok: true, app: 'Zoom', startedAt: Date.UTC(2026, 11, 9, 9, 0), seconds: 125, transcript: '[00:00] we ship on friday', summary: '## Summary\nShip Friday.', summaryCode: '', audioFile: null },
    'meeting:close': { ok: true },
    'jarvis-cloud-supabase-config': { url: 'http://store.test', anonKey: 'anon' },
    'jarvis-cloud-token': { success: false },
    ...answers,
  });
  const saved: unknown[] = [];
  const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
    saved.push(JSON.parse(String(init?.body ?? '{}')));
    return new Response(JSON.stringify([{ id: '11111111-2222-3333-4444-555555555555', title: 't', body: 'b', pinned: false, updated_at: '' }]), { status: 200 });
  });
  const m = fakeMedia(mediaOpts);
  const ipc = createIpcClient(fake.bridge);
  return { ...fake, ipc, fetchImpl, saved, ...m };
}

describe('strings', () => {
  it('Bangla has every key, in Bengali script', () => {
    expect(Object.keys(MEETING_BN).sort()).toEqual(Object.keys(MEETING_EN).sort());
    for (const value of Object.values(MEETING_BN)) expect(value).toMatch(/[ঀ-৿]|Jarvis Cloud/);
  });
  it('unknown error codes read as the general one', () => {
    expect(meetingError('zzz')).toBe(MEETING_EN['meet.err.failed']);
    expect(meetingError('gemini_key_missing')).toMatch(/Gemini key/);
  });
});

describe('the sound pieces', () => {
  it('cuts at a pause after the minimum, or at the maximum', () => {
    const pieces: number[] = [];
    const cut = new PieceCutter((s) => pieces.push(s.length / RATE));
    cut.push(new Float32Array(RATE * 5).fill(0.3));
    cut.push(new Float32Array(RATE * 0.5).fill(0)); // a pause before the minimum: no cut
    expect(pieces).toEqual([]);
    cut.push(new Float32Array(RATE * 4).fill(0.3));
    cut.push(new Float32Array(RATE * 0.5).fill(0)); // a pause after it: cut
    expect(pieces).toEqual([10]);
    cut.push(new Float32Array(RATE * (MAX_PIECE_SECS + 1)).fill(0.3));
    expect(pieces).toHaveLength(2);
    cut.push(new Float32Array(RATE).fill(0.3));
    cut.flush();
    expect(pieces).toHaveLength(3);
    expect(MIN_PIECE_SECS).toBeLessThan(MAX_PIECE_SECS);
  });
  it('PCM16 little-endian base64', () => {
    const b64 = pcm16Base64(new Float32Array([0, 1, -1]));
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    expect([view.getInt16(0, true), view.getInt16(2, true), view.getInt16(4, true)]).toEqual([0, 32767, -32768]);
  });
});

describe('meeting notes', () => {
  it('offers when a call app holds the microphone, never starts by itself', async () => {
    const s = setup();
    render(<MeetingNotes ipc={s.ipc} media={s.media} fetchImpl={s.fetchImpl} />);
    act(() => s.emit('awareness:event', { type: 'tick', micInCallBy: 'Zoom' }));
    expect(await screen.findByText('Zoom is using your microphone. Take notes of this meeting?')).toBeTruthy();
    expect(s.invoke).not.toHaveBeenCalledWith('meeting:start', expect.anything());
    expect(s.media.getUserMedia).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    act(() => s.emit('awareness:event', { type: 'tick', micInCallBy: 'Zoom' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Take notes of this meeting/)).toBeNull();
  });

  it('no offer when the setting is off', async () => {
    const s = setup({ 'meeting:status': status({ settings: { offer: false, keepAudio: false, summary: true } }) });
    render(<MeetingNotes ipc={s.ipc} media={s.media} />);
    act(() => s.emit('awareness:event', { type: 'tick', micInCallBy: 'Teams' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Take notes/)).toBeNull();
  });

  it('start panel says where speech goes, the consent line; then records with a red badge, Stop saves to Notes', async () => {
    const user = userEvent.setup();
    const s = setup();
    render(<MeetingNotes ipc={s.ipc} media={s.media} fetchImpl={s.fetchImpl} />);
    act(() => s.emit('awareness:event', { type: 'tick', micInCallBy: 'Zoom' }));
    await user.click(await screen.findByRole('button', { name: 'Take notes' }));
    expect(await screen.findByText(/Speech is written down by: Google \(Gemini speech-to-text, with your own Gemini key\)/)).toBeTruthy();
    expect(screen.getByText(/The summary is written by your AI brain: Claude/)).toBeTruthy();
    expect(screen.getByText(/Tell everyone in the meeting that you are recording it/)).toBeTruthy();
    expect(screen.getByText(/The sound itself is not kept/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Start recording' }));
    expect(s.invoke).toHaveBeenCalledWith('meeting:start', { app: 'Zoom', keepAudio: false, summary: true });
    expect(await screen.findByText('Others in the meeting must be told that it is being recorded.')).toBeTruthy();
    expect(screen.getByTitle(/Jarvis is recording your microphone and this PC's sound/)).toBeTruthy();
    expect(screen.getAllByText(/Recording meeting 00:0\d/).length).toBeGreaterThan(0);
    expect(s.stopped).toContain('video'); // the screen picture is dropped at once
    act(() => s.feed(MAX_PIECE_SECS + 1));
    await waitFor(() => expect(s.invoke).toHaveBeenCalledWith('meeting:piece', expect.objectContaining({ id: session.id, seq: 0, rate: 16000 })));
    expect(await screen.findByText('we ship on friday')).toBeTruthy();
    // One click: the badge's Stop.
    await user.click(screen.getAllByRole('button', { name: 'Stop' })[0]);
    expect(s.invoke).toHaveBeenCalledWith('meeting:stop', { id: session.id });
    expect(await screen.findByText(/Saved to Notes: Meeting notes: Zoom,/)).toBeTruthy();
    expect(s.stopped).toEqual(expect.arrayContaining(['audio', 'system', 'context']));
    const body = (s.saved[0] as { body: string }).body;
    expect(body).toContain('## Summary\nShip Friday.');
    expect(body).toContain('## Transcript');
    expect(body).toContain('[00:00] we ship on friday');
    expect(body).toContain('Written down by: Google');
  });

  it('says so when only the microphone could be recorded', async () => {
    const user = userEvent.setup();
    const s = setup({}, { system: false });
    render(<MeetingNotes ipc={s.ipc} media={s.media} />);
    act(() => window.dispatchEvent(new CustomEvent('jarvis:meeting-start')));
    await user.click(await screen.findByRole('button', { name: 'Start recording' }));
    expect(await screen.findByText(/only your microphone is in the notes/)).toBeTruthy();
  });

  it('a closed microphone: nothing records, the meeting is dropped', async () => {
    const user = userEvent.setup();
    const s = setup({}, { micFails: true });
    render(<MeetingNotes ipc={s.ipc} media={s.media} />);
    act(() => window.dispatchEvent(new CustomEvent('jarvis:meeting-start')));
    await user.click(await screen.findByRole('button', { name: 'Start recording' }));
    expect(await screen.findByText(/microphone could not be opened/)).toBeTruthy();
    expect(s.invoke).toHaveBeenCalledWith('meeting:close', { id: session.id, deleteAudio: true });
  });

  it('cannot start without a speech path, and says why', async () => {
    const s = setup({ 'meeting:status': status({ route: '', code: 'gemini_key_missing' }) });
    render(<MeetingNotes ipc={s.ipc} media={s.media} />);
    act(() => window.dispatchEvent(new CustomEvent('jarvis:meeting-start')));
    expect(await screen.findByText(/needs your Gemini key/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Start recording' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('Face Lock stops the recording at once', async () => {
    const user = userEvent.setup();
    const s = setup();
    render(<MeetingNotes ipc={s.ipc} media={s.media} />);
    act(() => window.dispatchEvent(new CustomEvent('jarvis:meeting-start')));
    await user.click(await screen.findByRole('button', { name: 'Start recording' }));
    await screen.findByText(/must be told/);
    act(() => s.emit('facelock:event', { status: { ok: true, enabled: true, locked: true } }));
    await waitFor(() => expect(s.invoke).toHaveBeenCalledWith('meeting:stop', { id: session.id }));
    expect(s.stopped).toEqual(expect.arrayContaining(['audio', 'context']));
    expect(screen.queryByText(/Recording meeting/)).toBeNull();
  });

  it('main stopping it (signed out) stops the capture', async () => {
    const user = userEvent.setup();
    const s = setup();
    render(<MeetingNotes ipc={s.ipc} media={s.media} />);
    act(() => window.dispatchEvent(new CustomEvent('jarvis:meeting-start')));
    await user.click(await screen.findByRole('button', { name: 'Start recording' }));
    await screen.findByText(/must be told/);
    act(() => s.emit('meeting:event', { type: 'stopped', by: 'locked', session: { ...session, state: 'stopped' } }));
    expect(await screen.findByText('Recording stopped because Jarvis was locked.')).toBeTruthy();
    expect(s.stopped).toContain('audio');
  });

  it('the note: summary, transcript, length and where speech went', () => {
    const note = buildNote({ ok: true, app: '', startedAt: 0, seconds: 30, transcript: '[00:00] hi', summary: '', summaryCode: 'brain_not_claude', audioFile: 'C:\\x\\meetings\\a.wav' }, 'offline');
    expect(note.title).toMatch(/^Meeting notes, /);
    expect(note.body).toMatch(/^No summary: /);
    expect(note.body).toContain('Length: 1 min');
    expect(note.body).toContain('this PC only (offline Whisper)');
    expect(note.body).toContain('Recording kept at: C:\\x\\meetings\\a.wav');
    expect(clock(3_725_000)).toBe('1:02:05');
  });
});

describe('Settings › Voice', () => {
  const voiceApi = (config: Partial<VoiceConfig> & { speechLanguages?: string[] }, save = vi.fn(async (patch: unknown) => ({ ok: true, ...config, ...(patch as object) }))) =>
    ({ config: { ok: true, mode: 'custom', provider: 'anthropic', models: {}, ready: true, missing: [], ...config }, error: null, reload: vi.fn(), save }) as unknown as VoiceConfigApi & { save: typeof save };

  it('speech languages: add, say what works offline, remove, at most three', async () => {
    const user = userEvent.setup();
    const api = voiceApi({ speechLanguages: ['hi-IN'] });
    const { rerender } = render(<SpeechLanguagesGroup voice={api} conversationLive={false} />);
    expect(screen.getByText('Hindi')).toBeTruthy();
    expect(screen.getByText(/Online only: offline voices on this PC speak English and Bangla only/)).toBeTruthy();
    expect(screen.getByText(/The app itself stays in English or Bangla/)).toBeTruthy();
    pick(screen.getByRole('combobox'), 'ur-PK');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(api.save).toHaveBeenCalledWith({ speechLanguages: ['hi-IN', 'ur-PK'] });
    await user.click(screen.getByRole('button', { name: 'Remove Hindi' }));
    expect(api.save).toHaveBeenCalledWith({ speechLanguages: [] });
    rerender(<SpeechLanguagesGroup voice={voiceApi({ speechLanguages: ['hi-IN', 'ur-PK', 'ar-EG'] })} conversationLive={false} />);
    expect(screen.getByText('At most 3 languages.')).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByText(/speaking is a Google preview/)).toBeTruthy(); // Urdu
  });

  it('the list matches the main process list', () => {
    const here = fileURLToPath(import.meta.url).replace(/\\/g, '/');
    const js = readFileSync(`${here.slice(0, here.lastIndexOf('/src/renderer/'))}/electron/services/speech-languages.js`, 'utf8');
    const codes = [...js.matchAll(/code: '([a-z]{2}-[A-Z]{2})'/g)].map((m) => m[1]);
    expect(SPEECH_LANGUAGES.map((l) => l.code)).toEqual(codes);
  });

  it('meeting notes group: toggles save, says where speech goes, starts on request', async () => {
    const user = userEvent.setup();
    const s = setup({ 'meeting:settings-set': (patch: unknown) => ({ ok: true, offer: true, keepAudio: false, summary: true, ...(patch as object) }) });
    const heard = vi.fn();
    window.addEventListener('jarvis:meeting-start', heard);
    render(<MeetingNotesGroup ipc={s.ipc} />);
    expect(await screen.findByText(/Speech goes to: Google/)).toBeTruthy();
    await user.click(screen.getByLabelText('Keep the recording on this PC'));
    expect(s.invoke).toHaveBeenCalledWith('meeting:settings-set', { keepAudio: true });
    await user.click(screen.getByRole('button', { name: 'Take meeting notes now' }));
    expect(heard).toHaveBeenCalled();
    window.removeEventListener('jarvis:meeting-start', heard);
  });
});
