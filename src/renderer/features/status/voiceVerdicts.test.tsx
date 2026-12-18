import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { VoiceDiagnostics as Snapshot } from '../../services/voiceSession';
import { ago, ears, mouth, STALE_MS } from './voiceVerdicts';
import { POLL_MS, VoiceDiagnostics } from './VoiceDiagnostics';

const base: Snapshot = {
  engine: 'ready', online: true, micOpen: true, micLevel: 0, micSoundAt: 0, speechStarts: 0, heard: 0, lastHeard: '', lastHeardAt: 0, interimAt: 0,
  botTrack: true, botStarts: 0, botLevel: 0, botSoundAt: 0, replies: 0, disconnects: 0, errors: 0, lastError: '', lastErrorAt: 0, since: 1000,
};
const at = 100_000;

describe('voice diagnostics verdicts', () => {
  it('ears: names the first link of the listening half that is not working', () => {
    expect(ears({ ...base, micOpen: false }, at)).toBe('off');
    expect(ears({ ...base, online: false }, at)).toBe('no-engine');
    expect(ears(base, at)).toBe('no-sound');
    expect(ears({ ...base, micSoundAt: at - STALE_MS - 1 }, at)).toBe('no-sound');
    expect(ears({ ...base, micSoundAt: at - 500 }, at)).toBe('no-words');
    expect(ears({ ...base, micSoundAt: at - 500, interimAt: at - 400 }, at)).toBe('ok');
    expect(ears({ ...base, heard: 2 }, at)).toBe('ok');
  });

  it('mouth: not yet, no stream, a silent stream, or sound out', () => {
    expect(mouth(base)).toBe('not-yet');
    expect(mouth({ ...base, botStarts: 1, botTrack: false })).toBe('no-track');
    expect(mouth({ ...base, botStarts: 1 })).toBe('no-sound');
    expect(mouth({ ...base, botStarts: 1, botSoundAt: at })).toBe('ok');
  });

  it('ago reads plainly', () => {
    expect(ago(0, at)).toBe('');
    expect(ago(at - 3200, at)).toBe('3.2 s');
    expect(ago(at - 180_000, at)).toBe('3 min');
  });
});

describe('voice diagnostics panel', () => {
  afterEach(() => vi.useRealTimers());

  it('states both verdicts, follows the counters live, and closes on Esc', () => {
    vi.useFakeTimers();
    let snap: Snapshot = { ...base, micSoundAt: at - 500 };
    const read = vi.fn(() => snap);
    const onClose = vi.fn();
    render(<VoiceDiagnostics read={read} onClose={onClose} now={() => at} />);
    expect(screen.getByRole('dialog', { name: 'Voice diagnostics' })).toBeTruthy();
    expect(screen.getByText(/no words recognised yet/)).toBeTruthy();
    expect(screen.getByText(/Has not spoken yet/)).toBeTruthy();

    snap = { ...snap, heard: 1, lastHeard: 'what time is it', lastHeardAt: at - 1000, botStarts: 1, botSoundAt: at - 200, micLevel: 0.5 };
    act(() => vi.advanceTimersByTime(POLL_MS));
    expect(screen.getByText('● Hearing you').getAttribute('data-ok')).toBe('true');
    expect(screen.getByText(/sound reaches your speakers/).getAttribute('data-ok')).toBe('true');
    expect(screen.getByText(/“what time is it” · 1.0 s ago/)).toBeTruthy();
    expect(screen.getByRole('meter', { name: 'Microphone level' }).getAttribute('aria-valuenow')).toBe('50');

    snap = { ...snap, lastError: 'The key was refused', lastErrorAt: at - 2000, disconnects: 1 };
    act(() => vi.advanceTimersByTime(POLL_MS));
    expect(screen.getByText(/The key was refused · 2.0 s ago/).getAttribute('data-bad')).toBe('true');

    // A closed microphone is a state, not a fault: neither green nor red.
    snap = { ...snap, micOpen: false };
    act(() => vi.advanceTimersByTime(POLL_MS));
    expect(screen.getByText('● Microphone is off').hasAttribute('data-ok')).toBe(false);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('stops reading when it closes', () => {
    vi.useFakeTimers();
    const read = vi.fn(() => base);
    const view = render(<VoiceDiagnostics read={read} onClose={() => {}} now={() => at} />);
    view.unmount();
    const calls = read.mock.calls.length;
    vi.advanceTimersByTime(POLL_MS * 4);
    expect(read.mock.calls.length).toBe(calls);
  });
});
