import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { english, setLanguage, t } from '../../i18n';
import { bangla } from '../../i18n';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { Explore, tx } from './Explore';
import { ExploreButton } from './ExploreButton';
import { CHAPTERS, EXPLORE_STEPS, chapterStart, clipUrl, readingMs, voiceFor } from './script';
import type { ClipPlayer } from './narrator';

/** A stand-in for the audio: records what was asked and lets a test end or fail the line. */
function fakePlayer() {
  const calls = { played: [] as string[], paused: 0, stopped: 0, end: () => {}, fail: () => {} };
  const player: ClipPlayer = {
    play(src, onEnd, onFail) {
      calls.played.push(src);
      calls.end = onEnd;
      calls.fail = onFail;
    },
    pause() {
      calls.paused += 1;
    },
    resume(onEnd, onFail) {
      calls.end = onEnd;
      calls.fail = onFail;
      return calls.paused > 0;
    },
    stop() {
      calls.stopped += 1;
    },
  };
  return { player, calls };
}

function setup(options: { characterId?: string; autoPlay?: boolean; conversationLive?: boolean } = {}) {
  const fake = fakeBridge({ 'voice-beta:get-config': { ok: true, characterId: options.characterId ?? 'male_jarvis' } });
  const audio = fakePlayer();
  const onClose = vi.fn();
  render(<Explore ipc={createIpcClient(fake.bridge)} onClose={onClose} autoPlay={options.autoPlay ?? false} conversationLive={options.conversationLive} player={audio.player} />);
  return { onClose, ...audio };
}

const heading = (id: string, vars?: Record<string, string>) => screen.findByRole('heading', { name: tx(`explore.s.${id}.t`, vars) }, { timeout: 3000 });
const button = (name: string) => screen.getByRole('button', { name });

describe('the Explore tour', () => {
  it('greets with the chosen character and walks forward, back and by chapter', async () => {
    const user = userEvent.setup();
    const { onClose } = setup();
    await heading('intro', { name: 'Jarvis' });
    expect(screen.getByText(new RegExp(t('tour.count', { n: 1, total: EXPLORE_STEPS.length })))).toBeTruthy();
    expect((button(t('tour.back')) as HTMLButtonElement).disabled).toBe(true);
    await user.click(button(t('tour.next')));
    await heading('talk');
    await user.click(button(t('tour.back')));
    await heading('intro', { name: 'Jarvis' });
    // Chapter 3 starts at the Character stop.
    const chapters = within(screen.getByRole('navigation', { name: tx('explore.chapters') })).getAllByRole('button');
    expect(chapters).toHaveLength(CHAPTERS.length);
    expect(chapters[0].getAttribute('aria-current')).toBe('step');
    await user.click(chapters[2]);
    await heading('character');
    expect(chapters[2].getAttribute('aria-current')).toBe('step');
    expect(chapters[2].getAttribute('aria-label')).toBe(tx('explore.chapterN', { n: 3, name: tx('explore.ch.yours') }));
    await user.click(chapters[5]);
    for (let i = chapterStart(EXPLORE_STEPS, 'help'); i < EXPLORE_STEPS.length - 1; i += 1) await user.click(button(t('tour.next')));
    await heading('outro');
    expect(screen.queryByRole('button', { name: tx('explore.pause') })).toBeNull();
    await user.click(button(t('tour.done')));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('answers the arrow keys and Escape, and keeps Tab inside the card', async () => {
    const user = userEvent.setup();
    const { onClose } = setup();
    await heading('intro', { name: 'Jarvis' });
    await user.keyboard('{ArrowRight}');
    await heading('talk');
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    await heading('intro', { name: 'Jarvis' });
    const inside = () => document.activeElement?.closest('.nx-explore') !== null;
    expect(inside()).toBe(true);
    for (let i = 0; i < 14; i += 1) {
      await user.tab();
      expect(inside()).toBe(true);
    }
    await user.keyboard('{Escape}');
    await user.click(button(tx('explore.skip')));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('speaks a stop in the character voice, then moves on by itself; Pause holds it', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ autoPlay: true });
    await waitFor(() => expect(calls.played).toEqual([clipUrl('male_jarvis', 'intro')]));
    await user.click(button(tx('explore.pause')));
    expect(calls.paused).toBe(1);
    await user.click(button(tx('explore.play')));
    // The held line carries on: it is not started again.
    expect(calls.played).toHaveLength(1);
    calls.end();
    await heading('talk');
    await waitFor(() => expect(calls.played).toEqual([clipUrl('male_jarvis', 'intro'), clipUrl('male_jarvis', 'talk')]));
  });

  it('falls back to text when the line cannot be played, and says so', async () => {
    const { calls } = setup({ autoPlay: true });
    await waitFor(() => expect(calls.played).toHaveLength(1));
    calls.fail();
    expect(await screen.findByText(tx('explore.textOnly.failed'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: tx('explore.voiceOn') })).toBeNull();
  });

  it('stays silent for a character with no recorded lines, in Bangla, and during a conversation', async () => {
    const companion = setup({ characterId: 'female_soulmate', autoPlay: true });
    expect(await screen.findByText(tx('explore.textOnly.character'))).toBeTruthy();
    expect(companion.calls.played).toEqual([]);
    expect(voiceFor('male_jarvis', 'en', false)).toBe('ok');
    expect(voiceFor('male_jarvis', 'bn', false)).toBe('language');
    expect(voiceFor('male_jarvis', 'en', true)).toBe('live');
    expect(voiceFor('male_custom', 'en', false)).toBe('character');
    expect(voiceFor(null, 'en', false)).toBe('character');
  });

  it('the Voice switch silences the lines', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ autoPlay: true });
    await waitFor(() => expect(calls.played).toHaveLength(1));
    await user.click(button(tx('explore.voiceOn')));
    expect(button(tx('explore.voiceOff')).getAttribute('aria-pressed')).toBe('false');
    await user.click(button(t('tour.next')));
    await heading('talk');
    expect(calls.played).toHaveLength(1);
  });
});

describe('the Explore script', () => {
  it('has stops in every chapter, in chapter order, with selectors the page can run', () => {
    let lastChapter = 0;
    for (const step of EXPLORE_STEPS) {
      const n = CHAPTERS.indexOf(step.chapter);
      expect(n).toBeGreaterThanOrEqual(lastChapter);
      lastChapter = n;
      if (step.target) expect(() => document.querySelector(step.target!)).not.toThrow();
    }
    for (const chapter of CHAPTERS) expect(EXPLORE_STEPS.some((s) => s.chapter === chapter)).toBe(true);
    expect(new Set(EXPLORE_STEPS.map((s) => s.id)).size).toBe(EXPLORE_STEPS.length);
  });

  it('gives short stops time to be read and caps long ones', () => {
    expect(readingMs('Two words')).toBe(4000);
    expect(readingMs(Array(15).fill('word').join(' '))).toBe(6300);
    expect(readingMs(Array(80).fill('word').join(' '))).toBe(12000);
  });

  // Runs once the strings are in the tables: no stop may show a bare key, in either language.
  it.runIf('explore.button' in english)('has every string in English and Bangla', () => {
    const keys = [
      ...['button', 'buttonHint', 'label', 'chapters', 'chapterN', 'skip', 'pause', 'play', 'voiceOn', 'voiceOff', 's.intro.tNoName'],
      ...['character', 'language', 'live', 'failed'].map((r) => `textOnly.${r}`),
      ...CHAPTERS.map((c) => `ch.${c}`),
      ...EXPLORE_STEPS.flatMap((s) => [`s.${s.id}.t`, `s.${s.id}.b`]),
    ].map((k) => `explore.${k}`);
    for (const key of keys) {
      expect((english as Record<string, string>)[key], key).toBeTruthy();
      expect((bangla as Record<string, string>)[key], key).toBeTruthy();
    }
    setLanguage('en');
  });
});

describe('the Explore button', () => {
  it('opens the tour and is the control the replay stop points at', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<ExploreButton onOpen={onOpen} />);
    const control = document.querySelector('[data-tour="explore"]') as HTMLButtonElement;
    expect(control).toBeTruthy();
    await user.click(control);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(EXPLORE_STEPS.find((s) => s.id === 'explore')?.target).toBe('[data-tour="explore"]');
  });
});
