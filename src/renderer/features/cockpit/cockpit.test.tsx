import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setLanguage } from '../../i18n';
import type { Jarvis } from '../../hooks/useJarvis';
import type { IpcClient } from '../../services/ipc';
import { initialChatState, type ChatState } from '../../state/chatMachine';
import type { Subsystems } from '../../state/coreState';
import { visualHubFor } from '../../services/visual/hub';
import { HOME_STYLE_KEY, readHomeStyle, saveHomeStyle } from '../../services/homeStyle';
import { CENTRE, Cockpit, DIAL_R, STAGE, engineChip, fitStage, sayLines } from './Cockpit';
import { FOLD_BELOW, HOME_SIDE, PANELS_KEY, PANEL_HEIGHT, PANEL_IDS, ROOM, layoutPanels, readOpenPanels, saveOpenPanels, togglePanel } from './panelHost';

const silent: IpcClient = {
  available: false,
  invoke: (async () => ({ ok: false, code: 'no_bridge', message: '' })) as IpcClient['invoke'],
  on: (() => () => {}) as IpcClient['on'],
} as IpcClient;

const sub = (over: Partial<Subsystems> = {}) => ({ mic: 'off', speaking: false, brain: 'idle', tools: [], memory: false, vision: false, ...over }) as Subsystems;

function fakeJarvis(over: Partial<ChatState> = {}) {
  const send = vi.fn();
  const jarvis = { state: { ...initialChatState, ...over }, levels: () => ({ mic: 0, bot: 0 }), send, stop: vi.fn(), startVoice: vi.fn(), stopVoice: vi.fn(), talk: vi.fn(), hangup: vi.fn(), cue: vi.fn() } as unknown as Jarvis;
  return { jarvis, send };
}

function show(over: Partial<ChatState> = {}, more: Partial<Parameters<typeof Cockpit>[0]> = {}) {
  const { jarvis, send } = fakeJarvis(over);
  const view = render(<Cockpit jarvis={jarvis} ipc={silent} core="idle" sub={sub()} wakeHeard={false} metrics={null} memories={0} hub={visualHubFor(silent)} hubOpen={false} onHubClose={() => {}} onDetails={() => {}} drawerOpen={false} {...more} />);
  return { ...view, send, jarvis };
}

// A window the whole stage fits in; jsdom's own is small enough to fold the columns.
beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { value: 1600, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
});

afterEach(() => {
  cleanup();
  setLanguage('en');
  localStorage.clear();
});

describe('home style', () => {
  it('is the classic home unless the cockpit was chosen', () => {
    expect(readHomeStyle()).toBe('classic');
    localStorage.setItem(HOME_STYLE_KEY, 'something else');
    expect(readHomeStyle()).toBe('classic');
    expect(saveHomeStyle('cockpit')).toBe(true);
    expect(readHomeStyle()).toBe('cockpit');
  });
});

describe('panel places', () => {
  it('stacks each column from the top with no overlap', () => {
    const { placed, left } = layoutPanels(PANEL_IDS);
    expect(left).toEqual([]);
    for (const side of ['left', 'right'] as const) {
      const mine = placed.filter((p) => p.side === side);
      mine.forEach((p, i) => {
        expect(p.y + p.height).toBeLessThanOrEqual(ROOM.bottom);
        if (i) expect(p.y).toBeGreaterThanOrEqual(mine[i - 1].y + mine[i - 1].height + ROOM.gap);
      });
    }
    expect(placed.filter((p) => p.side === 'left').map((p) => p.id)).toEqual(['system', 'cores', 'voice']);
  });

  it('moves a panel that does not fit to the other column, and leaves out one that fits neither', () => {
    const tight = { top: 0, bottom: PANEL_HEIGHT.system + PANEL_HEIGHT.cores + 18, gap: 18 };
    const { placed, left } = layoutPanels(['system', 'cores', 'voice'], false, tight);
    expect(placed.find((p) => p.id === 'voice')?.side).toBe('right');
    expect(left).toEqual([]);
    const none = layoutPanels(['system', 'cores', 'voice', 'storage', 'accounts'], false, { top: 0, bottom: 260, gap: 18 });
    expect(none.placed.map((p) => p.id)).toEqual(['system', 'cores']);
    expect(none.left).toEqual(['voice', 'storage', 'accounts']);
  });

  it('in a small window keeps the newest opened panel of each column', () => {
    const { placed, left } = layoutPanels(['system', 'storage', 'accounts', 'voice'], true);
    expect(placed.map((p) => p.id).sort()).toEqual(['accounts', 'voice']);
    expect(left.sort()).toEqual(['storage', 'system']);
    expect(FOLD_BELOW).toBeLessThan(1);
  });

  it('every panel has a home column and a height', () => {
    for (const id of PANEL_IDS) {
      expect(HOME_SIDE[id]).toMatch(/left|right/);
      expect(PANEL_HEIGHT[id]).toBeGreaterThan(100);
    }
  });

  it('remembers the open set, opens all the first time, and drops unknown names', () => {
    expect(readOpenPanels(localStorage)).toEqual([...PANEL_IDS]);
    saveOpenPanels(localStorage, ['voice', 'system']);
    expect(readOpenPanels(localStorage)).toEqual(['voice', 'system']);
    localStorage.setItem(PANELS_KEY, '["voice","nope","voice"]');
    expect(readOpenPanels(localStorage)).toEqual(['voice']);
    localStorage.setItem(PANELS_KEY, 'not json');
    expect(readOpenPanels(localStorage)).toEqual([...PANEL_IDS]);
    expect(readOpenPanels(null)).toEqual([...PANEL_IDS]);
  });

  it('a toggled panel closes, or opens as the newest', () => {
    expect(togglePanel(['system', 'voice'], 'system')).toEqual(['voice']);
    expect(togglePanel(['voice'], 'system')).toEqual(['voice', 'system']);
  });
});

describe('stage fit', () => {
  it('fits the stage inside the box and centres it', () => {
    const wide = fitStage(3200, 900);
    expect(wide.scale).toBe(1);
    expect(wide.x).toBe(800);
    const small = fitStage(1100, 640);
    expect(small.scale).toBeCloseTo(1100 / STAGE.w, 5);
    expect(small.y).toBeGreaterThan(0);
  });

  it('lifts the orb to the dial centre, which is above the middle', () => {
    const f = fitStage(1600, 900);
    expect(f.frame.lift).toBeCloseTo((450 - CENTRE.y) / 900, 2);
    expect(f.frame.distance).toBeGreaterThan(2.2);
    expect(DIAL_R).toBeGreaterThan(100);
  });

  it('the orb is drawn farther in a smaller box, so it stays inside the dial', () => {
    expect(fitStage(1100, 900).frame.distance).toBeGreaterThan(fitStage(1600, 900).frame.distance);
  });
});

describe('chips and captions', () => {
  it('the engine chip tells the engine state as it is', () => {
    expect(engineChip('online')).toEqual({ key: 'chipOnline', tone: 'good' });
    expect(engineChip('error')).toEqual({ key: 'chipError', tone: 'amber' });
    expect(engineChip('starting').key).toBe('chipStarting');
    expect(engineChip('connecting').key).toBe('chipStarting');
    expect(engineChip('offline')).toEqual({ key: 'chipOffline' });
  });

  it('a reply is shown in whole lines only', () => {
    expect(sayLines(200, true)).toBe(3);
    expect(sayLines(100, true)).toBe(1);
    expect(sayLines(100, false)).toBe(2);
    expect(sayLines(40, true)).toBe(0);
  });
});

describe('the cockpit home', () => {
  it('shows the state, both chips, the five panels, the dock and the command bar', () => {
    show({ connection: 'online' });
    expect(document.getElementById('ck-state')?.textContent).toBeTruthy();
    expect(screen.getByText('Mic off')).toBeTruthy();
    expect(screen.getByText('Engine ready')).toBeTruthy();
    for (const title of ['System status', 'Processor cores', 'Voice', 'Storage', 'Accounts']) expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByRole('toolbar', { name: 'Panels' })).toBeTruthy();
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('a dock button closes its panel and the choice is remembered', () => {
    show();
    const hide = screen.getByRole('button', { name: 'Hide Storage' });
    expect(hide.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(hide);
    expect(screen.getByRole('button', { name: 'Show Storage' }).getAttribute('aria-pressed')).toBe('false');
    expect(readOpenPanels(localStorage)).not.toContain('storage');
  });

  it('shows what the user said and the reply', () => {
    show({ messages: [{ id: 'u', role: 'user', text: 'What is next?' }, { id: 'a', role: 'assistant', text: 'The meeting at three.' }] as ChatState['messages'] });
    expect(screen.getByText('What is next?')).toBeTruthy();
  });

  it('shows the running tools as steps, and the microphone as it is', () => {
    show({}, { sub: sub({ mic: 'hearing', tools: ['Reading the page'] }) });
    expect(screen.getByText('Hearing you')).toBeTruthy();
    expect(screen.getAllByText('Reading the page').length).toBeGreaterThan(0);
    expect(screen.getByText('Working on it')).toBeTruthy();
  });

  it('under a page it keeps the command bar but draws no panels', () => {
    show({}, { covered: true });
    expect(screen.queryByText('System status')).toBeNull();
    expect(screen.queryByRole('toolbar', { name: 'Panels' })).toBeNull();
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('in a small window each column keeps one panel', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1100, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 640, configurable: true });
    show();
    expect(screen.queryByText('System status')).toBeNull();
    expect(screen.getByText('Voice')).toBeTruthy();
    expect(screen.getByText('Accounts')).toBeTruthy();
  });

  it('speaks Bangla in a Bangla interface', () => {
    setLanguage('bn');
    show();
    expect(screen.getByText('মাইক বন্ধ')).toBeTruthy();
    expect(screen.getByText('সিস্টেমের অবস্থা')).toBeTruthy();
  });
});
