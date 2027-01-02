import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { holdMic, micUses, resetMicUsesForTests } from '../../services/micUse';
import { MAX_SECS, MIN_SECS, SAMPLE_RATE, micProblemOf, recordVoiceSample, type SampleMedia, type VoiceTake } from '../../services/voiceSample';
import { setLanguage } from '../../i18n';
import type { IdentityStatusRaw } from '../../types/ipc';
import { PrivacyStrip } from '../command/PrivacyStrip';
import { PeopleSection } from './PeopleSection';
import { VOICE_MAX, VOICE_MIN, resetVoiceEnrolMemoryForTests } from './VoiceEnrolDialog';
import { PEOPLE_BN } from './strings';
import { FREE_AT, PHRASES_BN, PHRASES_EN, voicePlan } from './voicePhrases';

// ── a made-up microphone: no real device, no real sound, no real voice ───────────────────────────

function fakeMic(options: { fail?: string; rate?: number } = {}) {
  const log = { opened: 0, stopped: 0, closed: 0 };
  let feed: ((block: Float32Array) => void) | null = null;
  const gone: (() => void)[] = [];
  const track = {
    stop: () => {
      log.stopped += 1;
    },
    addEventListener: (_type: string, fn: () => void) => {
      gone.push(fn);
    },
  };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
  class Ctx {
    sampleRate: number;
    state = 'running';
    destination = {};
    constructor(asked?: { sampleRate?: number }) {
      this.sampleRate = options.rate ?? asked?.sampleRate ?? 48000;
    }
    createMediaStreamSource() {
      return { connect: () => {} };
    }
    createGain() {
      return { gain: { value: 1 }, connect: () => {} };
    }
    // No AudioWorklet here, so the recorder falls back to this, as it does on an older engine.
    createScriptProcessor() {
      const proc = { onaudioprocess: null as ((e: unknown) => void) | null, connect: () => {} };
      feed = (block) => proc.onaudioprocess?.({ inputBuffer: { getChannelData: () => block } });
      return proc;
    }
    close() {
      log.closed += 1;
      return Promise.resolve();
    }
  }
  const media: SampleMedia = {
    openMic: async () => {
      log.opened += 1;
      if (options.fail) throw Object.assign(new Error(options.fail), { name: options.fail });
      return stream;
    },
    AudioContext: Ctx as never,
  };
  /** Sound arrives for this long: a made-up tone. */
  const speak = (seconds: number) => {
    const block = new Float32Array(Math.round(seconds * SAMPLE_RATE));
    for (let i = 0; i < block.length; i += 1) block[i] = 0.25 * Math.sin(i / 9);
    feed?.(block);
  };
  return { media, log, speak, unplug: () => gone.forEach((fn) => fn()) };
}

afterEach(() => {
  setLanguage('en');
  resetMicUsesForTests();
  resetVoiceEnrolMemoryForTests();
});

describe('the sentences read aloud for a voice', () => {
  it('at least twenty in each language, none twice, each in its own script and of a length to read in a few seconds', () => {
    expect(PHRASES_EN.length).toBeGreaterThanOrEqual(20);
    expect(PHRASES_BN.length).toBeGreaterThanOrEqual(20);
    expect(new Set([...PHRASES_EN, ...PHRASES_BN]).size).toBe(PHRASES_EN.length + PHRASES_BN.length);
    expect(PHRASES_EN.filter((s) => !/^[A-Za-z ,.?]+$/.test(s))).toEqual([]);
    expect(PHRASES_BN.filter((s) => !/^[ঀ-৿ ,.?।]+$/.test(s))).toEqual([]);
    const words = (s: string) => s.trim().split(/\s+/).length;
    expect([...PHRASES_EN, ...PHRASES_BN].filter((s) => words(s) < 7 || words(s) > 14)).toEqual([]);
  });

  it('one enrolment: every sentence once, the two languages in turn, and one step of free speech among the first four', () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const plan = voicePlan('bn', random);
    expect(plan).toHaveLength(PHRASES_EN.length + PHRASES_BN.length + 1);
    expect(plan[FREE_AT]).toEqual({ kind: 'free' });
    expect(FREE_AT).toBeLessThan(VOICE_MIN);
    const read = plan.flatMap((s) => (s.kind === 'read' ? [s] : []));
    expect(new Set(read.map((s) => s.text)).size).toBe(read.length);
    expect(read.map((s) => s.text).sort()).toEqual([...PHRASES_EN, ...PHRASES_BN].sort());
    // Bangla leads when asked to, and the languages take turns.
    expect(read.map((s) => s.lang).join('')).toBe('bnen'.repeat(PHRASES_BN.length));
    expect(read.every((s) => (s.lang === 'bn' ? PHRASES_BN : PHRASES_EN).includes(s.text))).toBe(true);
    expect(voicePlan('en', random)[0]).toMatchObject({ kind: 'read', lang: 'en' });
    // Picked at random: another draw gives another order.
    const again = voicePlan('bn', random).flatMap((s) => (s.kind === 'read' ? [s.text] : []));
    expect(again).not.toEqual(read.map((s) => s.text));
  });
});

describe('the microphone, held for a voice sample', () => {
  it('is on record from before it opens until its tracks have stopped', async () => {
    const mic = fakeMic();
    const pending = holdMic('voice-enrol', mic.media.openMic);
    expect(micUses()).toEqual(['voice-enrol']);
    const held = await pending;
    expect(micUses()).toEqual(['voice-enrol']);
    held.release();
    held.release();
    expect(micUses()).toEqual([]);
    expect(mic.log.stopped).toBe(1);
  });

  it('a refused microphone leaves nothing on record and says why', async () => {
    for (const [name, problem] of [['NotAllowedError', 'blocked'], ['NotFoundError', 'no-mic'], ['NotReadableError', 'busy'], ['Whatever', 'failed']] as const) {
      const mic = fakeMic({ fail: name });
      const err = await recordVoiceSample({ onAuto: () => {}, media: mic.media }).catch((e: unknown) => e);
      expect(micProblemOf(err)).toBe(problem);
      expect(micUses()).toEqual([]);
    }
    expect(micProblemOf(await recordVoiceSample({ onAuto: () => {}, media: null }).catch((e: unknown) => e))).toBe('unsupported');
  });

  it('records between start and stop only, closes the microphone first, and hands the sound over once', async () => {
    const mic = fakeMic();
    const autos: VoiceTake[] = [];
    mic.speak(1); // before Record: there is no recorder, so this goes nowhere
    const rec = await recordVoiceSample({ onAuto: (take) => autos.push(take), media: mic.media });
    expect(mic.log.opened).toBe(1);
    expect(micUses()).toEqual(['voice-enrol']);
    expect(rec.seconds()).toBe(0);
    mic.speak(1.5);
    mic.speak(1);
    expect(rec.seconds()).toBe(2.5);
    const take = rec.stop();
    expect(micUses()).toEqual([]);
    expect(mic.log).toEqual({ opened: 1, stopped: 1, closed: 1 });
    expect(take.seconds).toBe(2.5);
    expect(take.samples).toHaveLength(2.5 * SAMPLE_RATE);
    expect(take.samples.some((v) => v !== 0)).toBe(true);
    // Nothing stays behind, and sound that arrives after Stop is not recorded.
    mic.speak(1);
    expect(rec.seconds()).toBe(0);
    expect(rec.stop().samples).toHaveLength(0);
    expect(autos).toEqual([]);
  });

  it('stops by itself at the longest sample, and hands over no more than that', async () => {
    const mic = fakeMic();
    const autos: VoiceTake[] = [];
    const rec = await recordVoiceSample({ onAuto: (take) => autos.push(take), media: mic.media });
    mic.speak(MAX_SECS - 1);
    expect(autos).toHaveLength(0);
    mic.speak(3);
    expect(autos).toHaveLength(1);
    expect(autos[0].seconds).toBe(MAX_SECS);
    expect(autos[0].samples).toHaveLength(MAX_SECS * SAMPLE_RATE);
    expect(micUses()).toEqual([]);
    expect(mic.log.stopped).toBe(1);
    expect(rec.stop().samples).toHaveLength(0);
  });

  it('a microphone that goes away hands over what there was; cancel hands over nothing', async () => {
    const gone = fakeMic();
    const autos: VoiceTake[] = [];
    await recordVoiceSample({ onAuto: (take) => autos.push(take), media: gone.media });
    gone.speak(3);
    gone.unplug();
    expect(autos.map((take) => take.seconds)).toEqual([3]);
    expect(micUses()).toEqual([]);

    const mic = fakeMic();
    const rec = await recordVoiceSample({ onAuto: (take) => autos.push(take), media: mic.media });
    mic.speak(3);
    rec.cancel();
    expect(micUses()).toEqual([]);
    expect(mic.log.stopped).toBe(1);
    expect(rec.stop().samples).toHaveLength(0);
    expect(autos).toHaveLength(1);
  });

  it('a window that cannot record at 16 kHz records nothing and lets the microphone go', async () => {
    const mic = fakeMic({ rate: 44100 });
    const err = await recordVoiceSample({ onAuto: () => {}, media: mic.media }).catch((e: unknown) => e);
    expect(micProblemOf(err)).toBe('unsupported');
    expect(micUses()).toEqual([]);
    expect(mic.log.stopped).toBe(1);
  });

  it('the privacy strip says "Mic: voice sample" for exactly as long, and does not say "Mic off" meanwhile', async () => {
    const mic = fakeMic();
    render(<PrivacyStrip sub={{ mic: 'off', vision: false } as never} place={null} onMute={() => {}} />);
    expect(screen.getByText('Mic off')).toBeTruthy();
    expect(screen.queryByText('Mic: voice sample')).toBeNull();
    const rec = await act(async () => recordVoiceSample({ onAuto: () => {}, media: mic.media }));
    expect(screen.getByText('Mic: voice sample')).toBeTruthy();
    expect(screen.queryByText('Mic off')).toBeNull();
    act(() => rec.cancel());
    expect(screen.queryByText('Mic: voice sample')).toBeNull();
    expect(screen.getByText('Mic off')).toBeTruthy();
  });

  it('beside a live conversation the strip shows both', async () => {
    const mic = fakeMic();
    render(<PrivacyStrip sub={{ mic: 'listening', vision: false } as never} place={null} onMute={() => {}} />);
    const rec = await act(async () => recordVoiceSample({ onAuto: () => {}, media: mic.media }));
    expect(screen.getByText('Mic live')).toBeTruthy();
    expect(screen.getByText('Mic: voice sample')).toBeTruthy();
    act(() => rec.cancel());
  });
});

// ── the window ───────────────────────────────────────────────────────────────────────────────────

const OWNER_ID = 'aaaaaaaa11111111';
const KID_ID = 'bbbbbbbb22222222';
const ON: IdentityStatusRaw = { supported: true, available: true, enabled: true, hasOwner: true, biometrics: true, consentTextVersion: '2026-12-16', pinLength: 6, state: { state: 'authenticated', profileId: OWNER_ID, name: 'Rahim', role: 'owner', authenticated: true } };
const owner = { id: OWNER_ID, name: 'Rahim Uddin', nickname: 'Rahim', role: 'owner', language: '', enabled: true, consent: { voice: { granted: true } }, faceSamples: 0, voiceSamples: 0, hasPin: true, overrides: {}, permissions: {} };
const kid = { id: KID_ID, name: 'Mitu', nickname: '', role: 'family', language: 'bn', enabled: true, consent: {}, faceSamples: 0, voiceSamples: 0, hasPin: false, overrides: {}, permissions: {} };
const list = (profiles: unknown[] = [owner, kid]) => ({ ok: true, profiles, roles: ['owner', 'family'], actions: [], effects: ['allow', 'deny'] });

const called = (ipc: { invoke: { mock: { calls: unknown[][] } } }, channel: string) => ipc.invoke.mock.calls.filter((c) => c[0] === channel).map((c) => c[1]);

/** People with one person opened, a made-up microphone, and every recording the window was handed. */
function setup(answers: Record<string, unknown> = {}, props: Partial<Parameters<typeof PeopleSection>[0]> = {}) {
  let n = 0;
  const ipc = fakeBridge({
    'identity:status': ON,
    'identity:profiles': list(),
    'identity:voice-sample': () => ({ ok: true, samples: (n += 1), needed: VOICE_MIN, quality: { secs: 3, speechSecs: 2.6, levelDb: -24, clipped: false } }),
    'identity:voice-finish': { ok: true, profile: { ...owner, voiceSamples: VOICE_MIN } },
    'identity:voice-cancel': { ok: true },
    ...answers,
  });
  const mic = fakeMic();
  const takes: VoiceTake[] = [];
  const record: typeof recordVoiceSample = async (options) => {
    const made = await recordVoiceSample({
      ...options,
      media: mic.media,
      onAuto: (take) => {
        takes.push(take);
        options.onAuto(take);
      },
    });
    return {
      ...made,
      stop: () => {
        const take = made.stop();
        takes.push(take);
        return take;
      },
    };
  };
  const view = render(<PeopleSection ipc={createIpcClient(ipc.bridge)} record={record} {...props} />);
  const user = userEvent.setup();
  /** Press Record, let sound arrive for this long, press Stop. */
  const say = async (seconds: number) => {
    await user.click(screen.getByRole('button', { name: 'Record' }));
    await screen.findByRole('button', { name: 'Stop' });
    act(() => mic.speak(seconds));
    await user.click(screen.getByRole('button', { name: 'Stop' }));
  };
  const open = async (who = 'Rahim') => {
    await user.click(await screen.findByRole('button', { name: `Manage ${who}` }));
    await user.click(screen.getByRole('button', { name: 'Record voice' }));
    return screen.getByRole('dialog', { name: `Record a voice: ${who}` });
  };
  const begin = async (who = 'Rahim') => {
    const dialog = await open(who);
    await user.click(within(dialog).getByRole('button', { name: 'Start' }));
    return dialog;
  };
  const phrase = () => document.querySelector<HTMLElement>('.nx-voice-phrase');
  return { ...ipc, view, mic, takes, user, say, open, begin, phrase, record };
}

const sent = (ipc: { invoke: { mock: { calls: unknown[][] } } }) => called(ipc, 'identity:voice-sample') as { profileId: string; pcm: string; sampleRate: number }[];

describe('a person’s voice recordings', () => {
  it('are offered only with voice consent', async () => {
    const { user } = setup();
    await user.click(await screen.findByRole('button', { name: 'Manage Mitu' }));
    expect(screen.queryByRole('button', { name: 'Record voice' })).toBeNull();
    expect(screen.getByText('Recording a voice needs voice consent first.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Manage Rahim' }));
    expect(screen.getByRole('button', { name: 'Record voice' })).toBeTruthy();
    expect(screen.queryByText('Recording a voice needs voice consent first.')).toBeNull();
  });

  it('say what happens and what is kept before anything is recorded; opening and Start do not touch the microphone', async () => {
    const s = setup();
    const dialog = await s.open();
    expect(dialog.textContent).toContain('The microphone turns on only when you press Record');
    expect(dialog.textContent).toContain(`by itself after ${MAX_SECS} seconds`);
    expect(dialog.textContent).toContain('Some sentences are in Bangla and some in English, and once they say anything they like');
    expect(dialog.textContent).toContain(`${VOICE_MIN} recordings are needed; up to ${VOICE_MAX} can be made`);
    expect(dialog.textContent).toContain('No recording is kept');
    expect(dialog.textContent).toContain('goes to the voice engine on this PC, which computes the numbers and then drops the sound');
    expect(dialog.textContent).toContain('never uploaded');
    expect(dialog.textContent).toContain('Nothing is saved before Finish');
    expect(dialog.textContent).not.toContain('replaces the voice samples');
    expect(dialog.textContent).not.toContain('A conversation with Jarvis is open');
    await s.user.click(within(dialog).getByRole('button', { name: 'Start' }));
    expect(screen.getByText(`Recordings: 0 of ${VOICE_MIN}, up to ${VOICE_MAX}`)).toBeTruthy();
    expect(screen.getByText('Microphone off. It turns on only while you record.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Finish' }) as HTMLButtonElement).disabled).toBe(true);
    expect(s.mic.log.opened).toBe(0);
    expect(micUses()).toEqual([]);
    expect(sent(s)).toEqual([]);
  });

  it('"Not now" records nothing and asks the main process for nothing', async () => {
    const s = setup();
    const dialog = await s.open();
    await s.user.click(within(dialog).getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(s.mic.log.opened).toBe(0);
    expect(s.invoke.mock.calls.filter((c) => String(c[0]).startsWith('identity:voice-'))).toEqual([]);
  });

  it('record, stop, send: 16 kHz mono 16-bit sound as base64 for that person, and the sound is not kept', async () => {
    const s = setup();
    await s.begin();
    await s.user.click(screen.getByRole('button', { name: 'Record' }));
    await screen.findByRole('button', { name: 'Stop' });
    // The microphone is open now, and the window says so for as long as it is.
    expect(s.mic.log.opened).toBe(1);
    expect(micUses()).toEqual(['voice-enrol']);
    expect(screen.getByText(/^Microphone on: recording/)).toBeTruthy();
    expect(sent(s)).toEqual([]);
    act(() => s.mic.speak(3));
    await s.user.click(screen.getByRole('button', { name: 'Stop' }));
    await screen.findByText('Recording added. Now the next one.');
    expect(micUses()).toEqual([]);
    expect(s.mic.log.stopped).toBe(1);
    expect(screen.getByText('Microphone off. It turns on only while you record.')).toBeTruthy();
    const calls = sent(s);
    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0]).sort()).toEqual(['pcm', 'profileId', 'sampleRate']);
    expect(calls[0].profileId).toBe(OWNER_ID);
    expect(calls[0].sampleRate).toBe(16000);
    expect(calls[0].pcm).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    // 3 seconds x 16000 samples x 2 bytes, and it is sound, not silence.
    const bytes = atob(calls[0].pcm);
    expect(bytes).toHaveLength(3 * 16000 * 2);
    expect(/[^\0]/.test(bytes)).toBe(true);
    // What the window was handed is wiped once it is sent.
    expect(s.takes).toHaveLength(1);
    expect(s.takes[0].samples).toHaveLength(3 * 16000);
    expect(s.takes[0].samples.every((v) => v === 0)).toBe(true);
    expect(screen.getByText(`Recordings: 1 of ${VOICE_MIN}, up to ${VOICE_MAX}`)).toBeTruthy();
  });

  it('the count comes from the main process; Finish opens at four, saves, and the list is read again', async () => {
    const s = setup();
    await s.begin();
    for (let i = 1; i <= VOICE_MIN; i += 1) {
      expect((screen.getByRole('button', { name: 'Finish' }) as HTMLButtonElement).disabled).toBe(true);
      await s.say(3);
      await screen.findByText(i < VOICE_MIN ? `Recordings: ${i} of ${VOICE_MIN}, up to ${VOICE_MAX}` : `Recordings: ${VOICE_MIN}, enough to finish (up to ${VOICE_MAX})`);
    }
    expect(screen.getByText('Recording added. That is enough: press Finish, or add more for a surer match.')).toBeTruthy();
    const lists = called(s, 'identity:profiles').length;
    await s.user.click(screen.getByRole('button', { name: 'Finish' }));
    await screen.findByText(`Voice saved: ${VOICE_MIN} samples.`);
    expect(called(s, 'identity:voice-finish')).toEqual([{ profileId: OWNER_ID }]);
    expect(called(s, 'identity:profiles').length).toBeGreaterThan(lists);
    // Start dropped anything left waiting from before; nothing is cancelled after a save.
    expect(called(s, 'identity:voice-cancel')).toEqual([{ profileId: OWNER_ID }]);
    await s.user.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' })[0]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(called(s, 'identity:voice-cancel')).toHaveLength(1);
    expect(s.takes.every((take) => take.samples.every((v) => v === 0))).toBe(true);
  });

  it('sentences are not repeated, both languages are read in one enrolment, and one step is free speech', async () => {
    const s = setup();
    await s.begin();
    const seen: { lang: string; text: string }[] = [];
    for (let i = 0; i < PHRASES_EN.length + PHRASES_BN.length + 1; i += 1) {
      const el = s.phrase()!;
      seen.push({ lang: el.getAttribute('lang') ?? 'free', text: el.textContent ?? '' });
      await s.user.click(screen.getByRole('button', { name: 'Another sentence' }));
    }
    expect(new Set(seen.map((p) => p.text)).size).toBe(seen.length);
    // The app is in English and this person has no language of their own: English leads, Bangla follows.
    expect(seen.slice(0, 4).map((p) => p.lang)).toEqual(['en', 'bn', 'free', 'en']);
    expect(seen[2].text).toBe('Now say anything you like, in your own words, for about five seconds.');
    expect(PHRASES_EN).toContain(seen[0].text);
    expect(PHRASES_BN).toContain(seen[1].text);
    // Skipping a sentence records nothing.
    expect(s.mic.log.opened).toBe(0);
    expect(sent(s)).toEqual([]);
  }, 15_000); // 2.6 s alone; in a whole-suite run on a loaded PC it has passed the default 5 s twice

  it('a recording moves on to the next sentence; a refused one keeps the sentence', async () => {
    let n = 0;
    const s = setup({ 'identity:voice-sample': () => ((n += 1) === 2 ? { ok: false, reason: 'too_quiet', quality: { secs: 3, speechSecs: 0, levelDb: -60, clipped: false } } : { ok: true, samples: n === 1 ? 1 : 2, needed: VOICE_MIN }) });
    await s.begin();
    const first = s.phrase()!.textContent;
    await s.say(3);
    await screen.findByText('Recording added. Now the next one.');
    const second = s.phrase()!.textContent;
    expect(second).not.toBe(first);
    await s.say(3);
    await screen.findByText('That recording was too quiet. Come closer to the microphone or speak up, then record again.');
    expect(s.phrase()!.textContent).toBe(second);
    expect(screen.getByText(`Recordings: 1 of ${VOICE_MIN}, up to ${VOICE_MAX}`)).toBeTruthy();
    await s.say(3);
    await screen.findByText('Recording added. Now the next one.');
    expect(s.phrase()!.textContent).not.toBe(second);
    expect(screen.getByText(`Recordings: 2 of ${VOICE_MIN}, up to ${VOICE_MAX}`)).toBeTruthy();
  });

  it('a person spoken to in Bangla reads a Bangla sentence first', async () => {
    const s = setup({ 'identity:profiles': list([owner, { ...kid, consent: { voice: { granted: true } } }]) });
    await s.begin('Mitu');
    expect(s.phrase()!.getAttribute('lang')).toBe('bn');
    expect(PHRASES_BN).toContain(s.phrase()!.textContent);
  });

  it('under two seconds is refused here and never sent; nothing recorded is said as that', async () => {
    const s = setup();
    await s.begin();
    const first = s.phrase()!.textContent;
    await s.say(MIN_SECS - 0.5);
    await screen.findByText(`That was shorter than ${MIN_SECS} seconds, so it was not used. Read the whole sentence.`);
    expect(s.phrase()!.textContent).toBe(first);
    await s.say(0);
    await screen.findByText('Nothing was recorded. Press Record, read the sentence, then press Stop.');
    expect(sent(s)).toEqual([]);
    expect(s.mic.log).toMatchObject({ opened: 2, stopped: 2 });
    expect(s.takes.every((take) => take.samples.every((v) => v === 0))).toBe(true);
    expect(screen.getByText(`Recordings: 0 of ${VOICE_MIN}, up to ${VOICE_MAX}`)).toBeTruthy();
  });

  it('the engine’s sound checks are said in plain words, and nothing is counted', async () => {
    const said: Record<string, string> = {
      too_short: 'Too little speech was heard in that recording. Read the whole sentence aloud, without long pauses.',
      too_quiet: 'That recording was too quiet. Come closer to the microphone or speak up, then record again.',
      too_loud: 'That recording was too loud and the sound was distorted. Move back a little or speak more softly, then record again.',
      no_print: 'A voice print could not be made from that recording. Record it again.',
      engine_off: 'The voice engine is not running, or it did not answer properly. The recording was not used.',
      // A voice conversation is on: the main process takes no sample meanwhile.
      conversation_live: 'End the voice conversation first: while it is on, a new voice would end your proof.',
    };
    const reasons = Object.keys(said);
    let n = 0;
    const s = setup({ 'identity:voice-sample': () => ({ ok: false, reason: reasons[n++] }) });
    await s.begin();
    for (const reason of reasons) {
      await s.say(3);
      expect((await screen.findByRole('alert')).textContent).toBe(said[reason]);
      expect(screen.getByText(`Recordings: 0 of ${VOICE_MIN}, up to ${VOICE_MAX}`)).toBeTruthy();
      // Each of these can be tried again.
      expect((screen.getByRole('button', { name: 'Record' }) as HTMLButtonElement).disabled).toBe(false);
    }
    expect(sent(s)).toHaveLength(reasons.length);
  });

  it('a speaker model that is not installed (or did not load) is said exactly so, and no further recording is offered', async () => {
    const s = setup({ 'identity:voice-sample': { ok: false, reason: 'no_model' } });
    await s.begin();
    await s.say(3);
    await screen.findByText('The speaker model is not installed on this PC, or it could not be loaded, so Jarvis cannot make a voice print. The recording was not used.');
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Finish' })).toBeNull();
    expect(document.body.textContent).not.toContain('Recording added');
    await s.user.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' })[0]);
    expect(called(s, 'identity:voice-finish')).toEqual([]);
  });

  it('a recording that is not the first one’s voice is not added; "Start again" drops what is waiting', async () => {
    let n = 0;
    const s = setup({ 'identity:voice-sample': () => ((n += 1) === 1 ? { ok: true, samples: 1, needed: VOICE_MIN } : { ok: false, reason: 'incoherent', samples: 1, needed: VOICE_MIN }) });
    await s.begin();
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();
    await s.say(3);
    await screen.findByText('Recording added. Now the next one.');
    await s.say(3);
    await screen.findByText('That did not sound like the same person as the first recording, so it was not added. If the first one was wrong, press Start again.');
    expect(screen.getByText(`Recordings: 1 of ${VOICE_MIN}, up to ${VOICE_MAX}`)).toBeTruthy();
    const before = called(s, 'identity:voice-cancel').length;
    await s.user.click(screen.getByRole('button', { name: 'Start again' }));
    expect(called(s, 'identity:voice-cancel')).toHaveLength(before + 1);
    expect(screen.getByText(`Recordings: 0 of ${VOICE_MIN}, up to ${VOICE_MAX}`)).toBeTruthy();
    expect(screen.getByText('The recordings were dropped. Start with the first one.')).toBeTruthy();
  });

  it('recordings that had waited too long: the count is the main process’s, and the window says why it fell', async () => {
    let n = 0;
    const s = setup({ 'identity:voice-sample': () => ({ ok: true, samples: (n += 1) === 3 ? 1 : n, needed: VOICE_MIN }) });
    await s.begin();
    await s.say(3);
    await screen.findByText(`Recordings: 1 of ${VOICE_MIN}, up to ${VOICE_MAX}`);
    await s.say(3);
    await screen.findByText(`Recordings: 2 of ${VOICE_MIN}, up to ${VOICE_MAX}`);
    await s.say(3);
    await screen.findByText('The earlier recordings were no longer waiting (they are kept for 10 minutes), so this one counts as the first.');
    expect(screen.getByText(`Recordings: 1 of ${VOICE_MIN}, up to ${VOICE_MAX}`)).toBeTruthy();
  });

  it('Finish refused: more needed, none waiting, or a voice already saved for someone else, each in plain words', async () => {
    const answers = [
      { ok: false, reason: 'more_samples', samples: 3, needed: VOICE_MIN },
      { ok: false, reason: 'already_enrolled' },
      { ok: false, reason: 'incoherent' },
      { ok: false, reason: 'no_samples' },
    ];
    let f = 0;
    const s = setup({ 'identity:voice-sample': { ok: true, samples: VOICE_MIN, needed: VOICE_MIN }, 'identity:voice-finish': () => answers[f++] });
    await s.begin();
    await s.say(3);
    await screen.findByText(`Recordings: ${VOICE_MIN}, enough to finish (up to ${VOICE_MAX})`);
    await s.user.click(screen.getByRole('button', { name: 'Finish' }));
    await screen.findByText('1 more needed before Finish.');
    expect(screen.getByText(`Recordings: 3 of ${VOICE_MIN}, up to ${VOICE_MAX}`)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Finish' }) as HTMLButtonElement).disabled).toBe(true);
    await s.say(3);
    await screen.findByText(`Recordings: ${VOICE_MIN}, enough to finish (up to ${VOICE_MAX})`);
    await s.user.click(screen.getByRole('button', { name: 'Finish' }));
    await screen.findByText('This face or voice is already saved for another person. Nothing was saved.');
    await s.user.click(screen.getByRole('button', { name: 'Finish' }));
    await screen.findByText('The recordings did not sound like one person. Nothing was saved. Press Start again and record them anew.');
    await s.user.click(screen.getByRole('button', { name: 'Finish' }));
    await screen.findByText('No recordings are waiting: none was made, or they waited longer than 10 minutes and were dropped. Record them again.');
    expect(screen.getByText(`Recordings: 0 of ${VOICE_MIN}, up to ${VOICE_MAX}`)).toBeTruthy();
    expect(document.body.textContent).not.toContain('Voice saved');
  });

  it('ten is the most: no eleventh recording is offered, only Finish', async () => {
    let n = VOICE_MAX - 2;
    const s = setup({ 'identity:voice-sample': () => ((n += 1) <= VOICE_MAX ? { ok: true, samples: n, needed: VOICE_MIN } : { ok: false, reason: 'enough_samples', samples: VOICE_MAX, needed: VOICE_MIN }) });
    await s.begin();
    await s.say(3);
    await screen.findByText(`Recordings: ${VOICE_MAX - 1}, enough to finish (up to ${VOICE_MAX})`);
    await s.say(3);
    await screen.findByText('That is the most recordings one voice takes. Press Finish to save them.');
    expect(screen.getByText(`Recordings: ${VOICE_MAX}, enough to finish (up to ${VOICE_MAX})`)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Record' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Another sentence' }) as HTMLButtonElement).disabled).toBe(true);
    expect(s.phrase()).toBeNull();
    expect((screen.getByRole('button', { name: 'Finish' }) as HTMLButtonElement).disabled).toBe(false);
    expect(sent(s)).toHaveLength(2);
  });

  it('the longest sample ends by itself and is sent like any other', async () => {
    const s = setup();
    await s.begin();
    await s.user.click(screen.getByRole('button', { name: 'Record' }));
    await screen.findByRole('button', { name: 'Stop' });
    act(() => s.mic.speak(MAX_SECS + 2));
    await screen.findByText('Recording added. Now the next one.');
    expect(micUses()).toEqual([]);
    expect(atob(sent(s)[0].pcm)).toHaveLength(MAX_SECS * 16000 * 2);
    expect(screen.getByRole('button', { name: 'Record' })).toBeTruthy();
  });

  it('Cancel while recording closes the microphone, sends no sound, and tells the main process to drop what waits', async () => {
    const s = setup();
    await s.begin();
    await s.say(3);
    await screen.findByText('Recording added. Now the next one.');
    await s.user.click(screen.getByRole('button', { name: 'Record' }));
    await screen.findByRole('button', { name: 'Stop' });
    act(() => s.mic.speak(4));
    expect(micUses()).toEqual(['voice-enrol']);
    const before = called(s, 'identity:voice-cancel').length;
    await s.user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(micUses()).toEqual([]);
    expect(s.mic.log).toMatchObject({ opened: 2, stopped: 2 });
    expect(sent(s)).toHaveLength(1);
    expect(called(s, 'identity:voice-cancel')).toEqual(Array.from({ length: before + 1 }, () => ({ profileId: OWNER_ID })));
    expect(called(s, 'identity:voice-finish')).toEqual([]);
  });

  it('closed while the system is still asking about the microphone: it is let go the moment it opens, and nothing is recorded', async () => {
    const ipc = fakeBridge({ 'identity:status': ON, 'identity:profiles': list(), 'identity:voice-cancel': { ok: true } });
    const mic = fakeMic();
    let allow: () => void = () => {};
    const asking = new Promise<void>((resolve) => {
      allow = resolve;
    });
    const media: SampleMedia = { ...mic.media, openMic: async () => (await asking, mic.media.openMic()) };
    render(<PeopleSection ipc={createIpcClient(ipc.bridge)} record={(options) => recordVoiceSample({ ...options, media })} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Manage Rahim' }));
    await user.click(screen.getByRole('button', { name: 'Record voice' }));
    await user.click(screen.getByRole('button', { name: 'Start' }));
    await user.click(screen.getByRole('button', { name: 'Record' }));
    // The flag is up before the microphone is, and the window says so.
    expect(micUses()).toEqual(['voice-enrol']);
    expect(screen.getByText('Microphone on: starting…')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => {
      allow();
      await asking;
    });
    await waitFor(() => expect(micUses()).toEqual([]));
    expect(mic.log).toMatchObject({ opened: 1, stopped: 1 });
    mic.speak(3);
    expect(called(ipc, 'identity:voice-sample')).toEqual([]);
  });

  it('it cannot be closed while a recording is checked; if the page itself goes away then, what the recording left waiting is dropped', async () => {
    let answer: (reply: unknown) => void = () => {};
    const s = setup({ 'identity:voice-sample': () => new Promise((resolve) => { answer = resolve; }) });
    await s.begin();
    await s.say(3);
    await screen.findByText('Checking the recording…');
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' }).every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    expect(micUses()).toEqual([]);
    s.view.unmount();
    const before = called(s, 'identity:voice-cancel').length;
    expect(before).toBe(2); // Start, and leaving
    await act(async () => {
      answer({ ok: true, samples: 1, needed: VOICE_MIN });
    });
    await waitFor(() => expect(called(s, 'identity:voice-cancel')).toHaveLength(before + 1));
    expect(s.takes[0].samples.every((v) => v === 0)).toBe(true);
  });

  it('Escape closes it the same way', async () => {
    const s = setup();
    await s.begin();
    await s.say(3);
    await screen.findByText('Recording added. Now the next one.');
    screen.getByRole('button', { name: 'Record' }).focus();
    await s.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(called(s, 'identity:voice-cancel')).toHaveLength(2);
  });

  it('a microphone that cannot be opened is said plainly, and nothing is sent', async () => {
    const ipc = fakeBridge({ 'identity:status': ON, 'identity:profiles': list(), 'identity:voice-cancel': { ok: true } });
    let fail = 'NotAllowedError';
    const record: typeof recordVoiceSample = (options) => recordVoiceSample({ ...options, media: fakeMic({ fail }).media });
    render(<PeopleSection ipc={createIpcClient(ipc.bridge)} record={record} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Manage Rahim' }));
    await user.click(screen.getByRole('button', { name: 'Record voice' }));
    await user.click(screen.getByRole('button', { name: 'Start' }));
    await user.click(screen.getByRole('button', { name: 'Record' }));
    await screen.findByText(/^Microphone access was refused\. Allow the microphone for Jarvis in /);
    expect(micUses()).toEqual([]);
    fail = 'NotFoundError';
    await user.click(screen.getByRole('button', { name: 'Record' }));
    await screen.findByText('No microphone was found.');
    fail = 'NotReadableError';
    await user.click(screen.getByRole('button', { name: 'Record' }));
    await screen.findByText('The microphone is in use by another app.');
    expect(called(ipc, 'identity:voice-sample')).toEqual([]);
    expect(screen.getByText('Microphone off. It turns on only while you record.')).toBeTruthy();
  });

  it('refused for want of a proof: it says so, and closing leads to "Prove it is you"', async () => {
    const s = setup({ 'identity:voice-sample': { ok: false, reason: 'prove_first' } });
    await s.begin();
    expect(screen.queryByLabelText('Your PIN')).toBeNull();
    await s.say(3);
    await screen.findByText('Prove it is you first: choose your name below and type your PIN.');
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
    // No conversation is open, so nothing is said about one.
    expect(screen.getByRole('dialog').textContent).not.toContain('A conversation with Jarvis is open');
    await s.user.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' })[0]);
    await screen.findByLabelText('Your PIN');
  });

  it('samples saved before: it says a new set replaces them, and the card still removes them', async () => {
    const s = setup({ 'identity:profiles': list([{ ...owner, voiceSamples: 5 }]), 'identity:biometric-clear': { ok: true, profile: owner } });
    const dialog = await s.open();
    expect(dialog.textContent).toContain('Finishing replaces the voice samples saved before for this person.');
    await s.user.click(within(dialog).getByRole('button', { name: 'Not now' }));
    await s.user.click(screen.getByRole('button', { name: 'Remove voice samples' }));
    await screen.findByText('Samples removed.');
    expect(called(s, 'identity:biometric-clear')).toEqual([{ profileId: OWNER_ID, modality: 'voice' }]);
  });

  const LIVE = 'A conversation with Jarvis is open. If its microphone is on, Jarvis hears what is read here too. It may answer over it, and a voice it does not recognise as the proven person ends the proof, so recording stops. Mute it first.';
  const END_IT = 'End the voice conversation first: while it is on, a new voice would end your proof.';

  it('while a conversation is open nothing is recorded: it says so before the first recording, and Start does nothing', async () => {
    const s = setup({}, { conversationLive: true });
    const dialog = await s.open();
    expect(within(dialog).getByRole('alert').textContent).toBe(END_IT);
    const start = within(dialog).getByRole('button', { name: 'Start' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    await s.user.click(start);
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
    expect(s.mic.log.opened).toBe(0);
    expect(s.invoke.mock.calls.filter((c) => String(c[0]).startsWith('identity:voice-'))).toEqual([]);
  });

  it('a conversation that opens while recording: the recording is thrown away and the next one is refused', async () => {
    const s = setup();
    await s.begin();
    await s.user.click(screen.getByRole('button', { name: 'Record' }));
    await screen.findByRole('button', { name: 'Stop' });
    act(() => s.mic.speak(3));
    s.view.rerender(<PeopleSection ipc={createIpcClient(s.bridge)} record={s.record} conversationLive />);
    await screen.findByText(END_IT);
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Record' }) as HTMLButtonElement).disabled).toBe(true);
    expect(sent(s)).toEqual([]);
    await waitFor(() => expect(micUses()).toEqual([]));
  });

  it('a proof that ended while a conversation is open: the refusal comes with that warning again', async () => {
    const s = setup({ 'identity:voice-sample': { ok: false, reason: 'prove_first' } });
    await s.begin();
    await s.user.click(screen.getByRole('button', { name: 'Record' }));
    await screen.findByRole('button', { name: 'Stop' });
    act(() => s.mic.speak(3));
    await s.user.click(screen.getByRole('button', { name: 'Stop' }));
    s.view.rerender(<PeopleSection ipc={createIpcClient(s.bridge)} record={s.record} conversationLive />);
    await screen.findByText('Prove it is you first: choose your name below and type your PIN.');
    expect(screen.getByRole('dialog').textContent).toContain(LIVE);
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
  });

  it('another refusal that ends the recording says nothing about the conversation', async () => {
    const s = setup({ 'identity:voice-sample': { ok: false, reason: 'no_model' } });
    await s.begin();
    await s.say(3);
    await screen.findByText('The speaker model is not installed on this PC, or it could not be loaded, so Jarvis cannot make a voice print. The recording was not used.');
    expect(screen.getByRole('dialog').textContent).not.toContain('A conversation with Jarvis is open');
  });

  it('once the engine said "no speaker model", the next window says so before its first recording; a recording that works forgets it', async () => {
    let model = false;
    const s = setup({ 'identity:voice-sample': () => (model ? { ok: true, samples: 1, needed: VOICE_MIN } : { ok: false, reason: 'no_model' }) });
    const first = await s.open();
    expect(first.textContent).not.toContain('speaker model');
    await s.user.click(within(first).getByRole('button', { name: 'Start' }));
    await s.say(3);
    await screen.findByText(/The recording was not used/);
    await s.user.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' })[0]);
    await s.user.click(screen.getByRole('button', { name: 'Record voice' }));
    const again = screen.getByRole('dialog', { name: 'Record a voice: Rahim' });
    expect(within(again).getByRole('alert').textContent).toContain('A moment ago the voice engine said its speaker model is not installed');
    // It may have been installed since: Start stays, and the first recording shows how it is now.
    model = true;
    await s.user.click(within(again).getByRole('button', { name: 'Start' }));
    await s.say(3);
    await screen.findByText('Recording added. Now the next one.');
    await s.user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await s.user.click(screen.getByRole('button', { name: 'Record voice' }));
    expect(screen.getByRole('dialog', { name: 'Record a voice: Rahim' }).textContent).not.toContain('speaker model');
  });

  it('reads in Bangla', async () => {
    setLanguage('bn');
    const ipc = fakeBridge({ 'identity:status': ON, 'identity:profiles': list() });
    render(<PeopleSection ipc={createIpcClient(ipc.bridge)} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: PEOPLE_BN['people.manage'].replace('{name}', 'Rahim') }));
    await user.click(screen.getByRole('button', { name: PEOPLE_BN['people.recordVoice'] }));
    const dialog = screen.getByRole('dialog', { name: PEOPLE_BN['people.voiceTitle'].replace('{name}', 'Rahim') });
    expect(dialog.textContent).toContain(PEOPLE_BN['people.voiceFactEngine']);
    await user.click(within(dialog).getByRole('button', { name: PEOPLE_BN['people.voiceStart'] }));
    expect(screen.getByRole('button', { name: PEOPLE_BN['people.voiceRecord'] })).toBeTruthy();
    // The app is in Bangla, so a Bangla sentence leads.
    expect(document.querySelector('.nx-voice-phrase')!.getAttribute('lang')).toBe('bn');
  });
});
