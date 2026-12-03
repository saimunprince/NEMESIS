import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIpcClient } from '../ipc';
import { fakeBridge } from '../../test/fakes';
import { createToolRegistry } from '../tools/registry';
import { PAGE_CSP, extractHtml, guardHtml, pageTitle } from './html';
import { DESIGNER_SYSTEM, buildVisualPrompt } from './designer';
import { VisualHub, hubReducer, initialHubState, MAX_ITEMS } from './hub';

const PAGE = '<!DOCTYPE html><html lang="en"><head><title>Moon</title></head><body><h1>Moon</h1></body></html>';

describe('visual page text', () => {
  it('keeps only the document: fences and chatter around it go', () => {
    expect(extractHtml(PAGE)).toBe(PAGE);
    expect(extractHtml(`Here you go!\n\`\`\`html\n${PAGE}\n\`\`\`\nEnjoy.`)).toBe(PAGE);
    expect(extractHtml('```html\n<div>half a page')).toBe('<div>half a page');
    expect(extractHtml('no html at all')).toBe('');
    expect(pageTitle(PAGE)).toBe('Moon');
  });

  it('puts its own strict policy first in <head>, also when the page has no head', () => {
    const guarded = guardHtml(PAGE);
    expect(guarded.indexOf('Content-Security-Policy')).toBeLessThan(guarded.indexOf('<title>'));
    expect(guarded).toContain(PAGE_CSP);
    expect(PAGE_CSP).toContain("default-src 'none'");
    expect(PAGE_CSP).not.toMatch(/connect-src|https?:/);
    expect(guardHtml('<html><body>x</body></html>')).toMatch(/^<html><head><meta http-equiv="Content-Security-Policy"/);
    expect(guardHtml('<p>bare</p>')).toMatch(/^<!DOCTYPE html><html><head><meta /);
    expect(guardHtml('')).toBe('');
  });

  it('the designer instructions are our own, fit the engine limit and ask for a closed, dark, accessible page', () => {
    expect(DESIGNER_SYSTEM.length).toBeLessThan(20_000);
    expect(DESIGNER_SYSTEM).toMatch(/no network/i);
    expect(DESIGNER_SYSTEM).toMatch(/#02090e/);
    expect(DESIGNER_SYSTEM).toMatch(/Bangla/);
    expect(DESIGNER_SYSTEM).toMatch(/Accessibility/);
    expect(buildVisualPrompt({ brief: 'a chart', title: 'Sales' })).toBe('Title: Sales\nBrief:\na chart');
    expect(buildVisualPrompt({ brief: 'make it blue', current: PAGE })).toContain(`<current_page>\n${PAGE}\n</current_page>`);
  });
});

describe('visual hub state', () => {
  it('streams a page: request → started → deltas → done', () => {
    let s = hubReducer(initialHubState, { type: 'request', id: 'r1', title: 'Moon', brief: 'b', origin: 'brain', at: 1 });
    expect(s).toMatchObject({ shownId: 'r1', requests: 1, lastOrigin: 'brain' });
    expect(s.items[0].status).toBe('starting');
    s = hubReducer(s, { type: 'started', id: 'r1' });
    s = hubReducer(s, { type: 'delta', id: 'r1', text: '<!DOCTYPE html><html>' });
    s = hubReducer(s, { type: 'delta', id: 'r1', text: '<body>hi</body></html>' });
    expect(s.items[0]).toMatchObject({ status: 'drawing', raw: '<!DOCTYPE html><html><body>hi</body></html>' });
    s = hubReducer(s, { type: 'done', id: 'r1', status: 'done', at: 5 });
    expect(s.items[0]).toMatchObject({ status: 'done', endedAt: 5 });
    // Late text for a finished run changes nothing.
    expect(hubReducer(s, { type: 'delta', id: 'r1', text: 'more' })).toBe(s);
    expect(hubReducer(s, { type: 'delta', id: 'other', text: 'x' })).toBe(s);
  });

  it('a "done" with no page in it is a failure, said plainly', () => {
    let s = hubReducer(initialHubState, { type: 'request', id: 'r1', title: 't', brief: 'b', origin: 'user', at: 1 });
    s = hubReducer(s, { type: 'delta', id: 'r1', text: 'Sorry, I cannot.' });
    s = hubReducer(s, { type: 'done', id: 'r1', status: 'done', at: 2 });
    expect(s.items[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/nothing usable/) });
  });

  it('keeps the last few visuals of the session', () => {
    let s = initialHubState;
    for (let i = 0; i < MAX_ITEMS + 3; i += 1) s = hubReducer(s, { type: 'request', id: `r${i}`, title: `${i}`, brief: 'b', origin: 'user', at: i });
    expect(s.items).toHaveLength(MAX_ITEMS);
    expect(s.items[0].id).toBe(`r${MAX_ITEMS + 2}`);
    s = hubReducer(s, { type: 'show', id: 'r5' });
    expect(s.shownId).toBe('r5');
    s = hubReducer(s, { type: 'remove', id: 'r5' });
    expect(s.shownId).toBe(s.items[0].id);
  });
});

function makeHub(answers: Record<string, unknown> = {}, timeoutMs?: number) {
  const fake = fakeBridge({ 'voice-beta:visual-run': { ok: true, run: 'x' }, 'voice-beta:visual-stop': { ok: true, stopped: true }, ...answers });
  const ipc = createIpcClient(fake.bridge);
  let n = 0;
  const hub = new VisualHub({ ipc, newId: () => `run-${++n}`, now: () => 100, timeoutMs });
  return { fake, ipc, hub };
}

describe('visual hub', () => {
  afterEach(() => vi.useRealTimers());

  it('asks the engine with our designer prompt and follows its events', async () => {
    const { fake, hub } = makeHub();
    const res = await hub.request({ brief: 'Moon phases', title: 'Moon', origin: 'user' });
    expect(res).toEqual({ ok: true, id: 'run-1', changed: false });
    expect(fake.invoke).toHaveBeenCalledWith('voice-beta:visual-run', { run: 'run-1', kind: 'page', system: DESIGNER_SYSTEM, prompt: 'Title: Moon\nBrief:\nMoon phases' });
    fake.emit('voice-beta:visual', { run: 'run-1', kind: 'started' });
    fake.emit('voice-beta:visual', { run: 'run-1', kind: 'delta', text: PAGE.slice(0, 30) });
    expect(hub.shown()).toMatchObject({ status: 'drawing', raw: PAGE.slice(0, 30) });
    fake.emit('voice-beta:visual', { run: 'run-1', kind: 'delta', text: PAGE.slice(30) });
    fake.emit('voice-beta:visual', { run: 'run-1', kind: 'done', status: 'done' });
    expect(hub.shown()).toMatchObject({ status: 'done', raw: PAGE, title: 'Moon' });
    hub.dispose();
  });

  it('a visual asked without a title takes the page title when done', async () => {
    const { fake, hub } = makeHub();
    await hub.request({ brief: 'Moon phases explained for kids, with a diagram of all eight phases', origin: 'brain' });
    expect(hub.shown()?.title).toMatch(/^Moon phases explained/);
    fake.emit('voice-beta:visual', { run: 'run-1', kind: 'delta', text: PAGE });
    fake.emit('voice-beta:visual', { run: 'run-1', kind: 'done', status: 'done' });
    expect(hub.shown()?.title).toBe('Moon');
    hub.dispose();
  });

  it('"change" sends the page on screen back to the brain', async () => {
    const { fake, hub } = makeHub();
    await hub.request({ brief: 'first', origin: 'user' });
    fake.emit('voice-beta:visual', { run: 'run-1', kind: 'delta', text: PAGE });
    fake.emit('voice-beta:visual', { run: 'run-1', kind: 'done', status: 'done' });
    const res = await hub.request({ brief: 'make it blue', change: true, origin: 'brain' });
    expect(res).toMatchObject({ ok: true, changed: true });
    const call = fake.invoke.mock.calls.filter(([c]) => c === 'voice-beta:visual-run')[1];
    expect((call[1] as { prompt: string }).prompt).toContain('<current_page>');
    hub.dispose();
  });

  it('a new request stops the one still drawing', async () => {
    const { fake, hub } = makeHub();
    await hub.request({ brief: 'one', origin: 'user' });
    await hub.request({ brief: 'two', origin: 'user' });
    expect(fake.invoke).toHaveBeenCalledWith('voice-beta:visual-stop', { run: 'run-1' });
    expect(hub.getState().items.map((i) => [i.id, i.status])).toEqual([
      ['run-2', 'starting'],
      ['run-1', 'stopped'],
    ]);
    hub.dispose();
  });

  it('a refusal and an engine failure are shown in plain words', async () => {
    const refused = makeHub({ 'voice-beta:visual-run': { ok: false, code: 'anthropic_key_missing' } });
    expect(await refused.hub.request({ brief: 'x', origin: 'user' })).toMatchObject({ ok: false, text: expect.stringMatching(/No Claude key/) });
    expect(refused.hub.shown()).toMatchObject({ status: 'failed', error: expect.stringMatching(/No Claude key/) });
    refused.hub.dispose();

    const { fake, hub } = makeHub();
    await hub.request({ brief: 'x', origin: 'user' });
    fake.emit('voice-beta:visual', { run: 'run-1', kind: 'done', status: 'failed', error: 'rate_limit' });
    expect(hub.shown()).toMatchObject({ status: 'failed', error: expect.stringMatching(/busy or over its limit/) });
    hub.dispose();
  });

  it('gives up on its own clock and stops the engine run', async () => {
    vi.useFakeTimers();
    const { fake, hub } = makeHub({}, 1000);
    await hub.request({ brief: 'x', origin: 'user' });
    await vi.advanceTimersByTimeAsync(1001);
    expect(hub.shown()).toMatchObject({ status: 'failed', error: expect.stringMatching(/too long/) });
    expect(fake.invoke).toHaveBeenCalledWith('voice-beta:visual-stop', { run: 'run-1' });
    hub.dispose();
  });
});

describe('show_visual and open_info_panel tools', () => {
  it('show_visual starts a page and answers at once', async () => {
    const fake = fakeBridge({ 'voice-beta:visual-run': { ok: true, run: 'x' } });
    const registry = createToolRegistry({ ipc: createIpcClient(fake.bridge) });
    const res = await registry.run('show_visual', { brief: 'Solar system sizes', title: 'Planets' });
    expect(res).toMatchObject({ ok: true, text: expect.stringContaining('being drawn on the Visual Hub'), summary: 'Drawing: Planets' });
    expect(fake.invoke).toHaveBeenCalledWith('voice-beta:visual-run', expect.objectContaining({ kind: 'page', prompt: 'Title: Planets\nBrief:\nSolar system sizes' }));
  });

  it('show_visual reports a refusal to the brain', async () => {
    const fake = fakeBridge({ 'voice-beta:visual-run': { ok: false, code: 'brain_not_claude' } });
    const registry = createToolRegistry({ ipc: createIpcClient(fake.bridge) });
    expect(await registry.run('show_visual', { brief: 'x' })).toMatchObject({ ok: false, text: expect.stringContaining('could not be drawn') });
  });

  it('open_info_panel opens the info window with Markdown and checks the id', async () => {
    const fake = fakeBridge({ 'open-info-panel': { success: true } });
    const registry = createToolRegistry({ ipc: createIpcClient(fake.bridge) });
    const res = await registry.run('open_info_panel', { panel_id: 'recipe', title: 'Dal', content: '# Dal\n- lentils' });
    expect(res).toMatchObject({ ok: true, summary: 'Info panel: Dal' });
    expect(fake.invoke).toHaveBeenCalledWith('open-info-panel', { panelId: 'recipe', title: 'Dal', content: '# Dal\n- lentils', theme: 'cyan' });
    expect(await registry.run('open_info_panel', { panel_id: '../x', title: 't', content: 'c' })).toMatchObject({ ok: false });
    const broken = createToolRegistry({ ipc: createIpcClient(fakeBridge({ 'open-info-panel': () => Promise.reject(new Error('panelId is required')) }).bridge) });
    expect(await broken.run('open_info_panel', { panel_id: 'a', title: 't', content: 'c' })).toMatchObject({ ok: false, text: expect.stringContaining('did not open') });
  });
});
