import { describe, expect, it, vi } from 'vitest';
import { takeScreenshot } from './screenshot';
import type { ToolContext } from './types';

function ctx(answer: unknown) {
  const invoke = vi.fn(async () => answer);
  return { invoke, context: { ipc: { invoke } as never, fetchImpl: (() => Promise.reject(new Error('no'))) as never, now: () => 0 } as ToolContext };
}

describe('take_screenshot over every screen', () => {
  it('says which screens the picture holds', async () => {
    const { invoke, context } = ctx({
      success: true, data: 'AAAA', mimeType: 'image/jpeg', resolution: { width: 1280, height: 376 },
      note: 'It shows all 2 screens in one picture, side by side as they stand: screen 1 (main, 1920x1080) and screen 2 (1920x1080, left of screen 1).',
    });
    const out = await takeScreenshot.run({}, context);
    expect(invoke).toHaveBeenCalledWith('desktop-screenshot', {});
    expect(out).toMatchObject({ ok: true, image: { data: 'AAAA', mimeType: 'image/jpeg' } });
    expect(out.text).toBe("This is the user's screen right now (1280×376). It shows all 2 screens in one picture, side by side as they stand: screen 1 (main, 1920x1080) and screen 2 (1920x1080, left of screen 1).");
  });

  it('asks for one screen by number', async () => {
    const { invoke, context } = ctx({ success: true, data: 'AAAA', note: 'It shows only screen 2 (1920x1080, left of screen 1), one of 2 screens.' });
    const out = await takeScreenshot.run({ screen: 2 }, context);
    expect(invoke).toHaveBeenCalledWith('desktop-screenshot', { screen: 2 });
    expect(out.text).toContain('only screen 2');
  });

  it('a one-screen PC keeps the old words', async () => {
    const { context } = ctx({ success: true, data: 'AAAA', resolution: { width: 1280, height: 720 }, note: '' });
    expect((await takeScreenshot.run({}, context)).text).toBe("This is the user's screen right now (1280×720).");
  });

  it('a refusal (private window, lock, no such screen) reaches the brain in plain words', async () => {
    const { context } = ctx({ success: false, code: 'PRIVATE_WINDOW', error: 'A private window (private browsing or a password manager) is open on a screen, so no picture was taken.' });
    expect(await takeScreenshot.run({}, context)).toMatchObject({ ok: false, text: expect.stringContaining('private window') });
  });

  it('offers the screen number to the brain', () => {
    expect(takeScreenshot.parameters.properties.screen).toMatchObject({ type: 'integer', minimum: 1 });
    expect(takeScreenshot.description).toContain('every screen');
  });
});
