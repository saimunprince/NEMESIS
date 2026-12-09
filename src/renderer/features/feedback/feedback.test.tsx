import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FeedbackButton } from './FeedbackButton';
import { FB_BN, FB_EN } from './strings';
import { clock, type VoiceMedia } from './useVoiceNote';
import { createIpcClient } from '../../services/ipc';
import { FEEDBACK_ROUTE, type FeedbackFetch } from '../../services/feedback';
import { fakeBridge } from '../../test/fakes';

type Answer = { ok: boolean; body: unknown };

function fakeFetch(...answers: Answer[]) {
  const queue = [...answers];
  return vi.fn<FeedbackFetch>(async () => {
    const next = queue.shift() ?? { ok: true, body: { success: true } };
    return { ok: next.ok, json: async () => next.body };
  });
}

/** A microphone and a recorder that give three bytes of "sound" when stopped. */
function fakeMedia(fail?: { name: string }) {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  class Recorder {
    state = 'inactive';
    mimeType = 'audio/webm;codecs=opus';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['abc'], { type: 'audio/webm' }) });
      this.onstop?.();
    }
  }
  const getUserMedia = vi.fn(async () => {
    if (fail) throw fail;
    return stream;
  });
  return { media: { getUserMedia, Recorder } as unknown as VoiceMedia, getUserMedia, track };
}

let now = 0;

function setup(options: { answers?: Record<string, unknown>; fetch?: ReturnType<typeof fakeFetch>; media?: VoiceMedia | null } = {}) {
  const { bridge, invoke } = fakeBridge({
    'load-user-profile': { name: 'Asha Rahman' },
    'cloud-account:status': { configured: true, signedIn: false, email: '' },
    'get-app-version': '9.9.9',
    'app-config:get': { hasSupport: false, hasPayment: false, payment: null },
    ...options.answers,
  });
  const fetchImpl = options.fetch ?? fakeFetch();
  render(<FeedbackButton ipc={createIpcClient(bridge)} fetchImpl={fetchImpl} media={options.media ?? null} />);
  return { invoke, fetchImpl };
}

const openDialog = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Feedback' }));
  await screen.findByText(/Sending as|Sent without a name/);
};
const sendButton = () => screen.getByRole('button', { name: /Send Feedback|Send Voice Note|Try Again/ }) as HTMLButtonElement;
const bodyOf = (fetchImpl: ReturnType<typeof fakeFetch>, call = 0) => JSON.parse(fetchImpl.mock.calls[call][1].body) as Record<string, unknown>;

beforeEach(() => {
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  URL.createObjectURL = vi.fn(() => 'blob:note');
  URL.revokeObjectURL = vi.fn();
  window.HTMLMediaElement.prototype.pause = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Feedback', () => {
  it('opens from the button with the classic words, and Send waits for a star', async () => {
    setup();
    expect(screen.queryByRole('dialog')).toBeNull();
    await openDialog();
    const dialog = screen.getByRole('dialog', { name: 'Say anything.' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByText('Help')).toBeTruthy();
    expect(screen.getByText('How was your experience?')).toBeTruthy();
    expect(screen.getByText('Tap a star')).toBeTruthy();
    expect(screen.getByText('Sending as Asha Rahman')).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: '4 stars' }));
    expect(sendButton().disabled).toBe(false);
    expect(screen.getByText('4 of 5')).toBeTruthy();
  });

  it('the stars are radios: arrow keys move the rating', async () => {
    const user = userEvent.setup();
    setup();
    await openDialog();
    expect(screen.getAllByRole('radio')).toHaveLength(5);
    await user.click(screen.getByRole('radio', { name: '2 stars' }));
    await user.keyboard('{ArrowRight}');
    expect((screen.getByRole('radio', { name: '3 stars' }) as HTMLInputElement).checked).toBe(true);
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect((screen.getByRole('radio', { name: '1 star' }) as HTMLInputElement).checked).toBe(true);
  });

  it('sends the rating, the words, the saved name and the version to the app route, then says sent', async () => {
    const { fetchImpl } = setup({ answers: { 'cloud-account:status': { configured: true, signedIn: true, email: 'asha@example.com' } } });
    await openDialog();
    expect(screen.getByText('Sending as Asha Rahman · asha@example.com')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  Works well.  ' } });
    expect(screen.getByText('Tap a star to send')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '5 stars' }));
    expect(fetchImpl).not.toHaveBeenCalled();
    fireEvent.click(sendButton());
    expect(await screen.findByText('Sent. Thank you.')).toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(FEEDBACK_ROUTE);
    expect(fetchImpl.mock.calls[0][1].method).toBe('POST');
    expect(bodyOf(fetchImpl)).toEqual({ rating: 5, category: 'general', message: 'Works well.', email: 'asha@example.com', name: 'Asha Rahman', app_version: '9.9.9', source: 'desktop_app_next' });
  });

  it('says so when no name is known, and sends none', async () => {
    const { fetchImpl } = setup({ answers: { 'load-user-profile': null } });
    await openDialog();
    expect(screen.getByText('Sent without a name')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '3 stars' }));
    fireEvent.click(sendButton());
    await screen.findByText('Sent. Thank you.');
    expect(bodyOf(fetchImpl)).toMatchObject({ name: '', email: '' });
  });

  it('a refusal shows the reason and keeps what was written; Try Again sends it again', async () => {
    const fetchImpl = fakeFetch({ ok: false, body: { success: false, error: 'The server did not accept it. Please try again later.' } }, { ok: true, body: { success: true } });
    setup({ fetch: fetchImpl });
    await openDialog();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('radio', { name: '2 stars' }));
    fireEvent.click(sendButton());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('It was not sent: The server did not accept it. Please try again later.');
    expect(screen.queryByText('Sent. Thank you.')).toBeNull();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Hello');
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('Sent. Thank you.')).toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('never says sent when the request fails or the answer is not a success', async () => {
    const fetchImpl = vi.fn<FeedbackFetch>(async () => {
      throw new TypeError('Failed to fetch');
    });
    setup({ fetch: fetchImpl as ReturnType<typeof fakeFetch> });
    await openDialog();
    fireEvent.click(screen.getByRole('radio', { name: '1 star' }));
    fireEvent.click(sendButton());
    expect((await screen.findByRole('alert')).textContent).toBe('It was not sent: the app did not answer. Try again.');
    fetchImpl.mockImplementationOnce(async () => ({ ok: true, json: async () => ({}) }));
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('It was not sent. Try again later.'));
  });

  it('with no server on this copy: says feedback is not set up and sends nothing', async () => {
    const { fetchImpl } = setup({ answers: { 'cloud-account:status': { configured: false, signedIn: false, email: '' } } });
    await openDialog();
    expect(screen.getByText('Feedback is not set up on this copy of Jarvis yet.')).toBeTruthy();
    for (const radio of screen.getAllByRole('radio')) fireEvent.click(radio);
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(sendButton());
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('offers no recording, and never touches the microphone, while this copy cannot keep voice notes', async () => {
    const mic = fakeMedia();
    setup({ media: mic.media });
    await openDialog();
    expect(screen.getByText('Voice notes cannot be received by this copy of Jarvis yet. Type your message instead.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record a voice note' })).toBeNull();
    expect(screen.getByRole('textbox')).toBeTruthy();
    expect(mic.getUserMedia).not.toHaveBeenCalled();
  });

  it('Escape closes it and the focus goes back to the button; Tab stays inside', async () => {
    setup();
    const opener = screen.getByRole('button', { name: 'Feedback' });
    opener.focus();
    await openDialog();
    const dialog = screen.getByRole('dialog');
    expect(document.activeElement).toBe(dialog);
    const close = screen.getByRole('button', { name: 'Close' });
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(dialog);
    close.focus();
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    // One full round by Tab: every stop is inside the window, and the five stars are one stop.
    const seen: Element[] = [];
    for (let i = 0; i < 12; i += 1) {
      fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Tab' });
      if (seen.includes(document.activeElement as Element)) break;
      seen.push(document.activeElement as Element);
    }
    expect(seen.every((el) => dialog.contains(el))).toBe(true);
    expect(seen.filter((el) => (el as HTMLInputElement).type === 'radio')).toHaveLength(1);
    expect(seen).toContain(screen.getByRole('textbox'));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe('Feedback voice note (a copy whose server keeps them)', () => {
  const voiceOn = { 'app-config:get': { hasSupport: false, hasPayment: false, payment: null, feedbackVoice: true } };

  const record = async (seconds: number) => {
    fireEvent.click(screen.getByRole('button', { name: 'Record a voice note' }));
    await screen.findByRole('button', { name: 'Stop recording' });
    now += seconds * 1000;
  };

  it('shows the microphone only while recording, with a running timer; the note can be played, deleted and recorded again', async () => {
    const mic = fakeMedia();
    setup({ answers: voiceOn, media: mic.media });
    await openDialog();
    expect(screen.getByText('Tap to talk')).toBeTruthy();
    expect(screen.getByText('Up to 2 minutes, in any language')).toBeTruthy();
    expect(screen.getByText('Microphone off. It is used only while you record.')).toBeTruthy();
    expect(mic.getUserMedia).not.toHaveBeenCalled();

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Record a voice note' }));
      await act(async () => {});
      expect(mic.getUserMedia).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Microphone on: recording')).toBeTruthy();
      expect(screen.getByRole('timer').textContent).toBe('0:00 / 2:00');
      fireEvent.click(screen.getByRole('radio', { name: '5 stars' }));
      expect(sendButton().disabled).toBe(true);
      now += 7000;
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(screen.getByRole('timer').textContent).toBe('0:07 / 2:00');
      fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    } finally {
      vi.useRealTimers();
    }
    expect(mic.track.stop).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Microphone off. It is used only while you record.')).toBeTruthy();
    expect(screen.getByText('Voice note · 0:07')).toBeTruthy();
    expect(sendButton().disabled).toBe(false);
    expect(sendButton().textContent).toContain('Send Voice Note');

    const play = vi.spyOn(window.HTMLMediaElement.prototype, 'play');
    fireEvent.click(screen.getByRole('button', { name: 'Play your note' }));
    expect(play).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Delete the note' }));
    expect(screen.queryByText(/Voice note ·/)).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:note');
    expect(sendButton().textContent).toContain('Send Feedback');
    await record(3);
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    expect(screen.getByText('Voice note · 0:03')).toBeTruthy();
    expect(mic.track.stop).toHaveBeenCalledTimes(2);
  });

  it('stops by itself at two minutes', async () => {
    const mic = fakeMedia();
    setup({ answers: voiceOn, media: mic.media });
    await openDialog();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Record a voice note' }));
      await act(async () => {});
      now += 121_000;
      act(() => {
        vi.advanceTimersByTime(250);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(screen.getByText('Voice note · 2:00')).toBeTruthy();
    expect(mic.track.stop).toHaveBeenCalledTimes(1);
  });

  it('discarding keeps nothing, and closing the window lets the microphone go', async () => {
    const mic = fakeMedia();
    setup({ answers: voiceOn, media: mic.media });
    await openDialog();
    await record(4);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    expect(screen.queryByText(/Voice note ·/)).toBeNull();
    expect(screen.getByText('Tap to talk')).toBeTruthy();
    expect(mic.track.stop).toHaveBeenCalledTimes(1);
    await record(1);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mic.track.stop).toHaveBeenCalledTimes(2);
  });

  it('says why when the microphone is blocked', async () => {
    setup({ answers: voiceOn, media: fakeMedia({ name: 'NotAllowedError' }).media });
    await openDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Record a voice note' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Microphone access is blocked.');
    expect(screen.getByText('Microphone off. It is used only while you record.')).toBeTruthy();
  });

  it('sends the note with the feedback, and says "with your voice note" only when the server kept it', async () => {
    const fetchImpl = fakeFetch({ ok: true, body: { success: true, voiceStored: true } });
    setup({ answers: voiceOn, media: fakeMedia().media, fetch: fetchImpl });
    await openDialog();
    await record(5);
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    fireEvent.click(screen.getByRole('radio', { name: '4 stars' }));
    fireEvent.click(sendButton());
    expect(await screen.findByText('Sent, with your voice note. Thank you.')).toBeTruthy();
    expect(bodyOf(fetchImpl)).toMatchObject({ rating: 4, audio: 'YWJj', audio_mime: 'audio/webm', audio_seconds: 5 });
  });

  it('says plainly when the words went but the note was not kept', async () => {
    const fetchImpl = fakeFetch({ ok: true, body: { success: true } });
    setup({ answers: voiceOn, media: fakeMedia().media, fetch: fetchImpl });
    await openDialog();
    await record(5);
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    fireEvent.click(screen.getByRole('radio', { name: '4 stars' }));
    fireEvent.click(sendButton());
    expect(await screen.findByText(/The voice note was not kept/)).toBeTruthy();
    expect(screen.queryByText('Sent, with your voice note. Thank you.')).toBeNull();
  });

  it('names the reason: storage not set up on the server, signed out, a failed upload', async () => {
    const cases: [string, RegExp][] = [
      ['bucket_missing', /voice note storage is not set up on the server yet/],
      ['signed_out', /sign in to send voice notes/],
      ['upload_failed', /could not be saved this time/],
    ];
    for (const [voiceReason, text] of cases) {
      const fetchImpl = fakeFetch({ ok: true, body: { success: true, voiceStored: false, voiceReason } });
      setup({ answers: voiceOn, media: fakeMedia().media, fetch: fetchImpl });
      await openDialog();
      await record(5);
      fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
      fireEvent.click(screen.getByRole('radio', { name: '4 stars' }));
      fireEvent.click(sendButton());
      expect(await screen.findByText(text)).toBeTruthy();
      expect(document.querySelector('[data-reason]')?.getAttribute('data-reason')).toBe(voiceReason);
      cleanup();
    }
  });
});

describe('Feedback words', () => {
  it('has every string in Bangla too, and formats the clock', () => {
    expect(Object.keys(FB_BN).sort()).toEqual(Object.keys(FB_EN).sort());
    for (const text of Object.values(FB_BN)) expect(text.trim().length).toBeGreaterThan(0);
    expect(clock(0)).toBe('0:00');
    expect(clock(75.9)).toBe('1:15');
  });
});
