import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { english, setLanguage, t } from '../../i18n';
import { bangla } from '../../i18n/bangla';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { Explore, tx } from './Explore';
import { ExploreButton } from './ExploreButton';
import { CHAPTERS, EXPLORE_STEPS, chapterStart, readingMs } from './script';

function setup(options: { characterId?: string; autoPlay?: boolean } = {}) {
  const fake = fakeBridge({ 'voice-beta:get-config': { ok: true, characterId: options.characterId ?? 'male_jarvis' } });
  const onClose = vi.fn();
  render(<Explore ipc={createIpcClient(fake.bridge)} onClose={onClose} autoPlay={options.autoPlay ?? false} />);
  return { onClose };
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

  it('is read as text: no recording is played, it moves on by itself after reading time, and Pause holds it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const played = vi.spyOn(globalThis.HTMLMediaElement.prototype, 'play');
      setup({ autoPlay: true });
      await heading('intro', { name: 'Jarvis' });
      expect(document.querySelector('audio')).toBeNull();
      expect(screen.queryByRole('button', { name: tx('explore.voiceOn') })).toBeNull();
      await vi.advanceTimersByTimeAsync(12_500);
      await heading('talk');
      fireEvent.click(button(tx('explore.pause')));
      await vi.advanceTimersByTimeAsync(13_000);
      expect(screen.getByRole('heading', { name: tx('explore.s.talk.t') })).toBeTruthy();
      expect(played).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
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
      ...['button', 'buttonHint', 'label', 'chapters', 'chapterN', 'skip', 'pause', 'play', 's.intro.tNoName'],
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
