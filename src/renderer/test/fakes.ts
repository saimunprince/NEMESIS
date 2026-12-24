import { vi } from 'vitest';
import type { ElectronBridge } from '../types/ipc';
import type { RtcCallbacks, RtcClient } from '../services/voiceSession';
import type { MicManager } from '../services/micManager';

type Handler = (args?: unknown) => unknown;

/** A stand-in for window.electronAPI: canned answers per channel, and a way to fire events. */
export function fakeBridge(answers: Record<string, Handler | unknown> = {}) {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const defaults: Record<string, Handler | unknown> = {
    'voice-beta:status': { ok: true, state: 'stopped', error: null, running: false },
    'ptt:get-state': { mode: 'conversation' },
    'voice-beta:start': { ok: true, url: 'http://127.0.0.1:7777', token: 'tok', agent: false, clip: false },
    'voice-beta:hangup': { ok: true },
    'chats:upsert': { success: true },
    // The sign-in gate fails closed, so app-level tests start signed in unless they say otherwise.
    'cloud-account:status': { configured: true, signedIn: true, email: 'me@example.com', userId: 'u1', phoneUrl: '' },
  };
  const table = { ...defaults, ...answers };
  const invoke = vi.fn(async (channel: string, args?: unknown) => {
    const answer = table[channel];
    return typeof answer === 'function' ? (answer as Handler)(args) : answer;
  });
  const bridge: ElectronBridge = {
    invoke: invoke as ElectronBridge['invoke'],
    on: (channel, callback) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel)!.add(callback as (payload: unknown) => void);
      return () => listeners.get(channel)?.delete(callback as (payload: unknown) => void);
    },
  };
  const emit = (channel: string, payload: unknown) => listeners.get(channel)?.forEach((cb) => cb(payload));
  return { bridge, invoke, emit };
}

/** A stand-in for the Pipecat client: records what was sent and lets a test play the engine. */
export function fakeRtc(options: { failConnect?: unknown } = {}) {
  const state = {
    callbacks: {} as RtcCallbacks,
    mic: null as MicManager | null,
    connectParams: null as unknown,
    sent: [] as { text: string; options?: unknown }[],
    micEnabled: [] as boolean[],
    disconnected: 0,
  };
  const client: RtcClient = {
    connect: vi.fn(async (params: unknown) => {
      state.connectParams = params;
      if (options.failConnect) throw options.failConnect;
      return {};
    }),
    disconnect: vi.fn(async () => {
      state.disconnected += 1;
    }),
    sendText: vi.fn(async (text: string, opts?: unknown) => {
      state.sent.push({ text, options: opts });
      return 'id';
    }),
    enableMic: vi.fn((on: boolean) => {
      state.micEnabled.push(on);
    }),
  };
  const factory = vi.fn((callbacks: RtcCallbacks, mic: MicManager) => {
    state.callbacks = callbacks;
    state.mic = mic;
    return client;
  });
  return { state, client, factory };
}
