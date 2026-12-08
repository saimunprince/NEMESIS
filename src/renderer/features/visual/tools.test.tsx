import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t, type MessageKey } from '../../i18n';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { VisualHub } from '../../services/visual/hub';
import { VisualHubView } from './VisualHub';
import { ZOOM_MAX, ZOOM_MIN, clampPan, explainCue, frameStyle, pageSections, panForZoom, stepZoom } from './tools';

const tx = (key: string) => t(key as MessageKey);

const PAGE = [
  '<!DOCTYPE html><html><head><title>Jet engine</title><style>h2{color:red}</style></head><body>',
  '<h1>How a jet engine works</h1><p>Air in, thrust out.</p>',
  '<section><h2>Compressor</h2><p>Blades squeeze the air.</p><h3>Stages</h3><p>Each stage adds pressure.</p></section>',
  '<section><h2>Turbine</h2><p>Hot gas spins it.</p><script>document.title="x"</script></section>',
  '</body></html>',
].join('');

describe('zoom and move', () => {
  it('steps through fixed zoom levels and stops at the ends', () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(ZOOM_MAX, 1)).toBe(ZOOM_MAX);
    expect(stepZoom(ZOOM_MIN, -1)).toBe(ZOOM_MIN);
    expect(stepZoom(1.3, 1)).toBe(1.5);
  });

  it('lets a magnified page be moved only until its edge meets the box', () => {
    const view = { width: 800, height: 600 };
    expect(clampPan({ x: 50, y: 50 }, 2, view)).toEqual({ x: 0, y: 0 });
    expect(clampPan({ x: -5000, y: -5000 }, 2, view)).toEqual({ x: -800, y: -600 });
    expect(clampPan({ x: -100, y: -100 }, 1, view)).toEqual({ x: 0, y: 0 });
    // Zooming in keeps the middle of the box in the middle.
    expect(panForZoom({ x: 0, y: 0 }, 1, 2, view)).toEqual({ x: -400, y: -300 });
    expect(panForZoom({ x: -400, y: -300 }, 2, 0.8, view)).toEqual({ x: 0, y: 0 });
  });

  it('sizes the frame from outside: wider and shrunk below 100%, magnified and moved above', () => {
    expect(frameStyle(1, { x: 0, y: 0 })).toEqual({ width: '100%', height: '100%' });
    expect(frameStyle(0.5, { x: 0, y: 0 })).toMatchObject({ width: '200%', height: '200%', transform: 'scale(0.5)' });
    expect(frameStyle(2, { x: -10, y: -20 })).toMatchObject({ width: '100%', transform: 'translate(-10px, -20px) scale(2)' });
  });
});

describe('the sections of a drawn page', () => {
  it('lists each heading with its own words, without script or style text', () => {
    const sections = pageSections(PAGE);
    expect(sections.map((s) => [s.level, s.heading])).toEqual([[1, 'How a jet engine works'], [2, 'Compressor'], [3, 'Stages'], [2, 'Turbine']]);
    expect(sections[1].text).toBe('Blades squeeze the air. Stages. Each stage adds pressure.');
    expect(sections[2].text).toBe('Each stage adds pressure.');
    expect(sections[3].text).toBe('Hot gas spins it.');
    expect(pageSections('thinking…')).toEqual([]);
  });

  it('builds the cue from the page itself', () => {
    const cue = explainCue('Jet engine', { level: 2, heading: 'Turbine', text: 'Hot gas spins it.' });
    expect(cue).toContain('"Turbine"');
    expect(cue).toContain('"Jet engine"');
    expect(cue).toContain('Section text: "Hot gas spins it."');
    expect(cue).toMatch(/Do not call any tool\.$/);
  });
});

async function drawn(answers: Record<string, unknown> = {}, onExplain?: (cue: string) => Promise<boolean>) {
  const fake = fakeBridge({ 'voice-beta:visual-run': { ok: true, run: 'x' }, ...answers });
  const ipc = createIpcClient(fake.bridge);
  const hub = new VisualHub({ ipc, newId: () => 'run-1' });
  render(<VisualHubView hub={hub} ipc={ipc} onExplain={onExplain} />);
  await act(async () => {
    await hub.request({ brief: 'jet engine', title: 'Jet engine', origin: 'user' });
  });
  act(() => fake.emit('voice-beta:visual', { run: 'run-1', kind: 'delta', text: PAGE }));
  act(() => fake.emit('voice-beta:visual', { run: 'run-1', kind: 'done', status: 'done' }));
  await waitFor(() => expect(document.querySelector('iframe')).toBeTruthy());
  return { fake, hub };
}

/** jsdom lays nothing out: give the page's box a size, as the window would. */
function sizeTheBox() {
  const box = document.querySelector('.nx-vt-view') as HTMLElement;
  box.getBoundingClientRect = () => ({ left: 40, top: 120, width: 800, height: 600, right: 840, bottom: 720, x: 40, y: 120, toJSON: () => ({}) });
}

describe('the Visual Hub tools on a drawn page', () => {
  afterEach(() => vi.restoreAllMocks());

  it('has no tools while nothing is drawn', () => {
    const fake = fakeBridge({});
    const ipc = createIpcClient(fake.bridge);
    render(<VisualHubView hub={new VisualHub({ ipc, newId: () => 'r' })} ipc={ipc} />);
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('zooms with the buttons and with + / − / 0, and never types zoom into the text box', async () => {
    const user = userEvent.setup();
    const { hub } = await drawn();
    const frame = () => document.querySelector('iframe') as HTMLIFrameElement;
    const bar = screen.getByRole('toolbar');
    expect(within(bar).getByText('100%')).toBeTruthy();
    expect(frame().getAttribute('sandbox')).toBe('allow-scripts');

    await user.click(within(bar).getByRole('button', { name: tx('vtools.zoomIn') }));
    expect(within(bar).getByText('110%')).toBeTruthy();
    expect(frame().style.transform).toContain('scale(1.1)');

    await user.click(within(bar).getByRole('button', { name: tx('vtools.reset') }));
    expect(within(bar).getByText('100%')).toBeTruthy();
    expect(frame().style.transform).toBe('');

    // Keyboard: focus on a hub button, not in a field.
    within(bar).getByRole('button', { name: tx('vtools.saveView') }).focus();
    await user.keyboard('-');
    expect(within(bar).getByText('90%')).toBeTruthy();
    expect(frame().style.width).toMatch(/^111\.1\d*%$/);
    await user.keyboard('-');
    expect(within(bar).getByText('80%')).toBeTruthy();
    await user.keyboard('0');
    expect(within(bar).getByText('100%')).toBeTruthy();
    await user.keyboard('+');
    expect(within(bar).getByText('110%')).toBeTruthy();

    // In the text box the same keys are text.
    const input = screen.getByLabelText('Describe a page to draw') as HTMLInputElement;
    await user.type(input, '0-+');
    expect(input.value).toBe('0-+');
    expect(within(bar).getByText('110%')).toBeTruthy();
    hub.dispose();
  });

  it('moves a magnified page by dragging or with the arrow keys, inside its limits', async () => {
    const user = userEvent.setup();
    const { hub } = await drawn();
    sizeTheBox();
    const bar = screen.getByRole('toolbar');
    const move = within(bar).getByRole('button', { name: tx('vtools.move') }) as HTMLButtonElement;
    expect(move.disabled).toBe(true);
    const zoomIn = within(bar).getByRole('button', { name: tx('vtools.zoomIn') });
    for (let i = 0; i < 5; i += 1) await user.click(zoomIn);
    expect(within(bar).getByText('200%')).toBeTruthy();
    const frame = document.querySelector('iframe') as HTMLIFrameElement;
    expect(frame.style.transform).toBe('translate(-400px, -300px) scale(2)');

    await user.click(move);
    const grab = screen.getByLabelText(tx('vtools.grabLabel'));
    fireEvent.pointerDown(grab, { clientX: 300, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(grab, { clientX: 400, clientY: 350, pointerId: 1 });
    fireEvent.pointerUp(grab, { pointerId: 1 });
    expect(frame.style.transform).toBe('translate(-300px, -250px) scale(2)');
    fireEvent.pointerMove(grab, { clientX: 900, clientY: 900, pointerId: 1 });
    expect(frame.style.transform).toBe('translate(-300px, -250px) scale(2)');

    grab.focus();
    await user.keyboard('{ArrowRight}');
    expect(frame.style.transform).toBe('translate(-360px, -250px) scale(2)');
    fireEvent.pointerDown(grab, { clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(grab, { clientX: 5000, clientY: 5000, pointerId: 1 });
    // (jsdom writes a zero move as one value.)
    expect(frame.style.transform).toMatch(/^translate\(0px(, 0px)?\) scale\(2\)$/);
    hub.dispose();
  });

  it('saves what is on screen and says where the file went', async () => {
    const user = userEvent.setup();
    const { fake, hub } = await drawn({ 'visual-hub-capture': { success: true, path: 'D:\\Downloads\\jarvis_visual_1.png' } });
    sizeTheBox();
    await user.click(screen.getByRole('button', { name: tx('vtools.saveView') }));
    expect(fake.invoke).toHaveBeenCalledWith('visual-hub-capture', { x: 40, y: 120, width: 800, height: 600 });
    const status = await screen.findByText('D:\\Downloads\\jarvis_visual_1.png');
    expect(status.closest('[role="status"]')?.textContent).toContain(tx('vtools.saved'));
    hub.dispose();
  });

  it('saves the full page with its strict policy, and shows the real reason when it fails', async () => {
    const user = userEvent.setup();
    let answer: unknown = { success: true, path: 'D:\\Downloads\\jarvis_visual_jet-engine_2.png', width: 800, height: 2400 };
    const { fake, hub } = await drawn({ 'visual-hub-capture-page': () => answer });
    sizeTheBox();
    await user.click(screen.getByRole('button', { name: tx('vtools.savePage') }));
    const call = fake.invoke.mock.calls.find(([c]) => c === 'visual-hub-capture-page')!;
    const sent = call[1] as { html: string; width: number; height: number; title: string };
    expect(sent).toMatchObject({ width: 800, height: 600, title: 'Jet engine' });
    expect(sent.html).toContain('http-equiv="Content-Security-Policy"');
    expect(sent.html).toContain('<h2>Turbine</h2>');
    expect(await screen.findByText('D:\\Downloads\\jarvis_visual_jet-engine_2.png')).toBeTruthy();

    answer = { success: false, error: 'EACCES: permission denied' };
    await user.click(screen.getByRole('button', { name: tx('vtools.savePage') }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(tx('vtools.saveFailed'));
    expect(alert.textContent).toContain('EACCES: permission denied');
    expect(screen.queryByText('D:\\Downloads\\jarvis_visual_jet-engine_2.png')).toBeNull();
    hub.dispose();
  });

  it('does not claim a save when the main process gave no file', async () => {
    const user = userEvent.setup();
    const { hub } = await drawn({ 'visual-hub-capture': { success: true } });
    sizeTheBox();
    await user.click(screen.getByRole('button', { name: tx('vtools.saveView') }));
    expect((await screen.findByRole('alert')).textContent).toContain(tx('vtools.saveFailed'));
    hub.dispose();
  });

  it('hands Jarvis a cue about the section the user picked, and says so honestly', async () => {
    const user = userEvent.setup();
    let taken = true;
    const onExplain = vi.fn(async (_cue: string) => taken);
    const { hub } = await drawn({}, onExplain);
    await user.click(screen.getByRole('button', { name: new RegExp(tx('vtools.explain').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }));
    await user.click(screen.getByRole('button', { name: `${tx('vtools.explainThis')}: Turbine` }));
    expect(onExplain).toHaveBeenCalledTimes(1);
    expect(onExplain.mock.calls[0][0]).toContain('The user picked the section "Turbine" of the visual "Jet engine"');
    expect(onExplain.mock.calls[0][0]).toContain('Hot gas spins it.');
    expect(await screen.findByText(tx('vtools.explainSent'))).toBeTruthy();

    taken = false;
    await user.click(screen.getByRole('button', { name: new RegExp(tx('vtools.explain').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }));
    await user.click(screen.getByRole('button', { name: `${tx('vtools.explainThis')}: Compressor` }));
    expect((await screen.findByRole('alert')).textContent).toContain(tx('vtools.explainFailed'));
    hub.dispose();
  });

  it('shows no Explain without a way to reach Jarvis', async () => {
    const { hub } = await drawn();
    expect(screen.queryByText(tx('vtools.explain'))).toBeNull();
    hub.dispose();
  });
});
