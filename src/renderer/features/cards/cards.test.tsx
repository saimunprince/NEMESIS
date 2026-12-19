import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setLanguage } from '../../i18n';
import { createToolRegistry } from '../../services/tools/registry';
import { readRoute } from '../windows/route';
import { validateCard } from './schema';
import { barGeometry, CardBody } from './CardBody';
import { CardWindow } from './CardWindow';
import { AnswerCardsGroup } from './AnswerCardsGroup';
import type { Card } from './types';

/**
 * Plan R5: answer cards in the renderer. The schema here and main's (electron/services/
 * answer-cards-schema.js) give the same verdict on the same cases; the `show_card` tool sends only
 * cleaned data and falls back to words; the card window draws data as text, never as HTML.
 */

const HERE = fileURLToPath(import.meta.url).replace(/\\/g, '/');
const DIR = HERE.slice(0, HERE.lastIndexOf('/'));
const CASES = JSON.parse(readFileSync(`${DIR}/cardCases.json`, 'utf8')) as { accept: { name: string; input: unknown; card: Card }[]; reject: { name: string; input: unknown }[] };
// Main's CommonJS module, loaded with Node's own require (the renderer's types have no node:module).
type NodeRequire = (id: string) => unknown;
const nodeModule = (globalThis as unknown as { process: { getBuiltinModule: (id: string) => { createRequire: (from: string) => NodeRequire } } }).process.getBuiltinModule('node:module');
const mainSchema = nodeModule.createRequire(HERE)(`${HERE.slice(0, HERE.lastIndexOf('/src/renderer/'))}/electron/services/answer-cards-schema.js`) as { validateCard: (raw: unknown) => { ok: boolean; card?: unknown; error?: string } };

afterEach(() => setLanguage('en'));

describe('card schema', () => {
  it('accepts the good cases with exactly the cleaned card', () => {
    for (const c of CASES.accept) {
      const out = validateCard(c.input);
      expect(out.ok, c.name).toBe(true);
      if (out.ok) expect(out.card, c.name).toEqual(c.card);
    }
  });

  it('refuses every bad case', () => {
    for (const c of CASES.reject) expect(validateCard(c.input).ok, c.name).toBe(false);
  });

  it('gives the same verdict and the same card as the main process, case by case', () => {
    for (const c of [...CASES.accept, ...CASES.reject]) {
      const here = validateCard(c.input);
      const there = mainSchema.validateCard(c.input);
      expect(here.ok, c.name).toBe(there.ok);
      if (here.ok) expect(here.card, c.name).toEqual(there.card);
      else expect((here as { error: string }).error, c.name).toBe(there.error);
    }
  });
});

const goodData = JSON.stringify({ columns: ['Phone', 'Price'], rows: [['Pixel 10', 699]] });

describe('show_card tool', () => {
  const setup = (show: unknown = { ok: true, id: 'c1', anchor: 'orb' }) => {
    const fake = fakeBridge({ 'cards:show': show });
    const registry = createToolRegistry({ ipc: createIpcClient(fake.bridge) });
    return { fake, registry };
  };

  it('is offered with flat, capped arguments (data is JSON text)', () => {
    const def = setup().registry.definitions().find((d) => d.name === 'show_card');
    expect(def).toBeTruthy();
    expect(def!.parameters.required).toEqual(['kind', 'title', 'data']);
    expect(def!.parameters.properties.kind.enum).toEqual(['table', 'bar', 'timeline', 'flow', 'quiz']);
    expect(def!.parameters.properties.data.maxLength).toBe(6000);
    expect(def!.description).toMatch(/never HTML/);
  });

  it('sends the cleaned card to main and tells the brain where it is', async () => {
    const { fake, registry } = setup();
    const res = await registry.run('show_card', { kind: 'table', title: '  Phones ', data: goodData, note: 'From the shops' });
    expect(res.ok).toBe(true);
    expect(res.text).toMatch(/beside the floating/);
    expect(fake.invoke).toHaveBeenCalledWith('cards:show', { kind: 'table', title: 'Phones', note: 'From the shops', data: { columns: ['Phone', 'Price'], rows: [['Pixel 10', 699]] } });
  });

  it('bad JSON or bad data: nothing is asked of main, and the brain is told to answer in words', async () => {
    const { fake, registry } = setup();
    for (const data of ['<table><tr><td>x</td></tr></table>', '{"columns":["a"],"rows":[["1","2"]]}', '{"columns":["a"],"rows":[["x"]],"style":"color:red"}']) {
      const res = await registry.run('show_card', { kind: 'table', title: 'x', data });
      expect(res.ok).toBe(false);
      expect(res.text).toMatch(/Answer the user in plain words instead/);
    }
    expect(fake.invoke).not.toHaveBeenCalledWith('cards:show', expect.anything());
    expect((await registry.run('show_card', { kind: 'html', title: 'x', data: goodData })).ok).toBe(false);
  });

  it('cards off, locked or refused by main: plain words', async () => {
    for (const answer of [{ ok: false, code: 'off' }, { ok: false, code: 'locked' }, { ok: false, code: 'invalid', message: 'data.rows bad' }, { ok: false, code: 'not_allowed' }]) {
      const res = await setup(answer).registry.run('show_card', { kind: 'table', title: 'x', data: goodData });
      expect(res.ok).toBe(false);
      expect(res.text).toMatch(/plain words/);
    }
  });
});

const tableCard: Card = { kind: 'table', title: 'Phones', note: 'From the shops', data: { columns: ['Phone', '<b>Price</b>'], rows: [['<img src=x onerror=alert(1)>', 699]] } };
const state = (card: Card, extra: Record<string, unknown> = {}) => ({ ok: true, id: 'c1', card, pinned: false, large: false, csv: true, pinFull: false, ...extra });

describe('card window', () => {
  it('draws the card from main as text: markup in the data stays text', async () => {
    const fake = fakeBridge({ 'cards:get': state(tableCard) });
    const { container } = render(<CardWindow ipc={createIpcClient(fake.bridge)} id="c1" />);
    await screen.findByRole('heading', { name: 'Phones' });
    expect(fake.invoke).toHaveBeenCalledWith('cards:get', { id: 'c1' });
    expect(screen.getByText('<b>Price</b>')).toBeTruthy();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(container.querySelector('img, b, script, iframe')).toBeNull();
    expect(screen.getByText('699')).toBeTruthy();
    expect(screen.getByText('From the shops')).toBeTruthy();
  });

  it('a card main sends that fails the check here is not drawn', async () => {
    const bad = { kind: 'table', title: 'x', data: { columns: ['a'], rows: [['1', '2']] } };
    const fake = fakeBridge({ 'cards:get': { ok: true, id: 'c1', card: bad } });
    render(<CardWindow ipc={createIpcClient(fake.bridge)} id="c1" />);
    await screen.findByText('This card could not be shown.');
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('pin, enlarge, copy and close go to main as actions; Copied shows', async () => {
    const fake = fakeBridge({
      'cards:get': state(tableCard),
      'cards:action': (args: { action: string }) => (args.action === 'close' ? { ok: true, id: 'c1', closed: true } : state(tableCard, { pinned: args.action === 'pin', large: args.action === 'enlarge' })),
    });
    render(<CardWindow ipc={createIpcClient(fake.bridge)} id="c1" />);
    await screen.findByRole('heading', { name: 'Phones' });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Pin' })));
    expect(fake.invoke).toHaveBeenCalledWith('cards:action', { id: 'c1', action: 'pin' });
    expect(screen.getByRole('button', { name: 'Unpin' }).getAttribute('aria-pressed')).toBe('true');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Enlarge' })));
    expect(screen.getByRole('button', { name: 'Make smaller' })).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy as CSV' })));
    expect(fake.invoke).toHaveBeenCalledWith('cards:action', { id: 'c1', action: 'copy-csv' });
    expect(screen.getByText('Copied')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy as text' })));
    expect(fake.invoke).toHaveBeenCalledWith('cards:action', { id: 'c1', action: 'copy-text' });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Close' })));
    expect(fake.invoke).toHaveBeenCalledWith('cards:action', { id: 'c1', action: 'close' });
  });

  it('Pin is off when three cards are pinned already; no CSV button for a flowchart', async () => {
    const flow: Card = { kind: 'flow', title: 'Tea', data: { steps: [{ label: 'Boil' }, { label: 'Pour' }] } };
    const fake = fakeBridge({ 'cards:get': state(flow, { csv: false, pinFull: true }) });
    render(<CardWindow ipc={createIpcClient(fake.bridge)} id="c1" />);
    await screen.findByRole('heading', { name: 'Tea' });
    expect((screen.getByRole('button', { name: 'Pin' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Copy as CSV' })).toBeNull();
  });

  it('the pointer: enter and leave always go to main; moves and clicks inside send hover again, at most every few seconds', async () => {
    const fake = fakeBridge({ 'cards:get': state(tableCard), 'cards:action': () => state(tableCard) });
    render(<CardWindow ipc={createIpcClient(fake.bridge)} id="c1" />);
    const card = (await screen.findByRole('heading', { name: 'Phones' })).closest('section') as HTMLElement;
    const sent = () => fake.invoke.mock.calls.filter((c: unknown[]) => c[0] === 'cards:action').map((c: unknown[]) => (c[1] as { action: string }).action);
    fireEvent.mouseEnter(card);
    fireEvent.mouseMove(card);
    fireEvent.pointerDown(card);
    expect(sent(), 'moves right after the enter are not sent again').toEqual(['hover']);
    fireEvent.mouseLeave(card);
    expect(sent()).toEqual(['hover', 'leave']);
    fireEvent.mouseEnter(card);
    expect(sent(), 'a new enter is never swallowed').toEqual(['hover', 'leave', 'hover']);
    fireEvent.mouseLeave(card);
    fireEvent.mouseMove(card);
    expect(sent(), 'after a leave, the first move inside counts as being in the card again').toEqual(['hover', 'leave', 'hover', 'leave', 'hover']);
  });

  it('Bangla strings', async () => {
    setLanguage('bn');
    const fake = fakeBridge({ 'cards:get': state(tableCard) });
    render(<CardWindow ipc={createIpcClient(fake.bridge)} id="c1" />);
    await screen.findByRole('heading', { name: 'Phones' });
    expect(screen.getByRole('button', { name: 'পিন করুন' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'বন্ধ করুন' })).toBeTruthy();
  });
});

describe('card drawings', () => {
  it('bars: zero inside the range, negative bars to its left', () => {
    expect(barGeometry([10, 5])).toEqual({ zero: 0, bars: [{ left: 0, width: 100 }, { left: 0, width: 50 }] });
    const g = barGeometry([30, -10]);
    expect(g.zero).toBe(25);
    expect(g.bars[0]).toEqual({ left: 25, width: 75 });
    expect(g.bars[1]).toEqual({ left: 0, width: 25 });
    expect(barGeometry([0]).bars[0].width).toBe(0);
  });

  it('bar chart: each bar names its label and value in text', () => {
    render(<CardBody card={{ kind: 'bar', title: 't', data: { unit: 'kg', bars: [{ label: 'Rice', value: 12.5 }, { label: 'Dal', value: -3 }] } }} />);
    expect(screen.getByText('Rice')).toBeTruthy();
    expect(screen.getByText('12.5 kg')).toBeTruthy();
    expect(screen.getByText('-3 kg')).toBeTruthy();
  });

  it('timeline and flowchart keep their order', () => {
    const { container, unmount } = render(<CardBody card={{ kind: 'timeline', title: 't', data: { events: [{ when: 'Jan', label: 'Start' }, { when: 'Mar', label: 'Ship', detail: 'v1' }] } }} />);
    expect([...container.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['JanStart', 'MarShipv1']);
    unmount();
    const flow = render(<CardBody card={{ kind: 'flow', title: 't', data: { steps: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] } }} />);
    expect([...flow.container.querySelectorAll('li')].map((li) => li.getAttribute('aria-label'))).toEqual(['Step 1', 'Step 2', 'Step 3']);
  });

  it('quiz: pick, see right or wrong, then the score', async () => {
    render(
      <CardBody
        card={{
          kind: 'quiz',
          title: 't',
          data: {
            questions: [
              { question: 'Capital of Japan?', choices: ['Osaka', 'Tokyo'], answer: 1, explain: 'Since 1868.' },
              { question: '2 + 2?', choices: ['4', '5'], answer: 0 },
            ],
          },
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Osaka' }));
    expect(screen.getByText('Not quite. The answer is: Tokyo')).toBeTruthy();
    expect(screen.getByText('Since 1868.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
    fireEvent.click(screen.getByRole('button', { name: '4' }));
    expect(screen.getByText('Right')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
    expect(screen.getByText('You got 1 of 2.')).toBeTruthy();
  });
});

describe('settings switch and route', () => {
  it('hidden until main answers; off by default; turning it on goes to main', async () => {
    const fake = fakeBridge({ 'cards:get-settings': { ok: true, enabled: false }, 'cards:set-settings': (a: { enabled: boolean }) => ({ ok: true, enabled: a.enabled }) });
    render(<AnswerCardsGroup ipc={createIpcClient(fake.bridge)} />);
    const box = (await screen.findByRole('checkbox', { name: 'Show answers as cards on the desktop' })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    await act(async () => fireEvent.click(box));
    expect(fake.invoke).toHaveBeenCalledWith('cards:set-settings', { enabled: true });
    await waitFor(() => expect(box.checked).toBe(true));
  });

  it('a failed save puts the switch back and says so', async () => {
    const fake = fakeBridge({ 'cards:get-settings': { ok: true, enabled: false }, 'cards:set-settings': { ok: false, code: 'save_failed' } });
    render(<AnswerCardsGroup ipc={createIpcClient(fake.bridge)} />);
    const box = (await screen.findByRole('checkbox')) as HTMLInputElement;
    await act(async () => fireEvent.click(box));
    await waitFor(() => expect(box.checked).toBe(false));
    expect(screen.getByText('The setting could not be saved.')).toBeTruthy();
  });

  it('no main process: no switch', async () => {
    const { container } = render(<AnswerCardsGroup ipc={createIpcClient(undefined)} />);
    await act(async () => {});
    expect(container.textContent).toBe('');
  });

  it('the card window route takes only a card id', () => {
    expect(readRoute({ search: '?mode=card&id=c12', hash: '' })).toEqual({ kind: 'card', id: 'c12' });
    expect(readRoute({ search: '?mode=card&id=../x', hash: '' })).toEqual({ kind: 'main' });
    expect(readRoute({ search: '?mode=card', hash: '' })).toEqual({ kind: 'main' });
  });
});
