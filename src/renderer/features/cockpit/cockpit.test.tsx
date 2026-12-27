import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setLanguage } from '../../i18n';
import type { Jarvis } from '../../hooks/useJarvis';
import type { IpcClient } from '../../services/ipc';
import { initialChatState, type ChatState } from '../../state/chatMachine';
import type { Subsystems } from '../../state/coreState';
import { visualHubFor } from '../../services/visual/hub';
import { HOME_STYLE_KEY, readHomeStyle, saveHomeStyle } from '../../services/homeStyle';
import { CENTRE, Cockpit, DIAL_R, STAGE, engineChip, fitStage, stepLine } from './Cockpit';
import { rimContours, dialScale } from './HudFrame';
import { dockWidth } from './Dock';
import { FOLD_BELOW, HOME_SIDE, PANELS_KEY, PANEL_HEIGHT, PANEL_IDS, PANEL_WIDTH, ROOM, SIDE_GAP, layoutPanels, panelTurn, readOpenPanels, saveOpenPanels, togglePanel } from './panelHost';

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
  Object.defineProperty(window, 'innerWidth', { value: 1920, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 1040, configurable: true });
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
    const none = layoutPanels(['system', 'cores', 'voice', 'storage', 'accounts'], false, { top: 0, bottom: 270, gap: 18 });
    expect(none.placed.map((p) => `${p.id}:${p.side}`)).toEqual(['system:left', 'voice:right']);
    expect(none.left).toEqual(['cores', 'storage', 'accounts']);
  });

  it('in a small window keeps the newest opened panel of each column', () => {
    const { placed, left } = layoutPanels(['system', 'storage', 'accounts', 'voice'], true);
    expect(placed.map((p) => p.id).sort()).toEqual(['accounts', 'voice']);
    expect(left.sort()).toEqual(['storage', 'system']);
    expect(FOLD_BELOW).toBeLessThan(1);
  });

  it('uses ITACHI\'s measures: 54 from the side, from 88 down, 26 apart, 360 and 440 wide', () => {
    expect(SIDE_GAP).toBe(54);
    expect(ROOM).toEqual({ top: 88, bottom: 1010, gap: 26 });
    expect(PANEL_WIDTH).toEqual({ system: 360, cores: 360, voice: 360, storage: 440, accounts: 440 });
    expect(PANEL_HEIGHT.system).toBe(262);
    expect(PANEL_HEIGHT.cores).toBe(306);
    expect(PANEL_HEIGHT.voice).toBe(168);
    expect(PANEL_HEIGHT.storage).toBe(236);
    const { placed } = layoutPanels(PANEL_IDS);
    expect(placed.map((p) => p.y)).toEqual([88, 376, 708, 88, 350]);
  });

  it('turns a panel toward the viewer from where it stands, never more than 0.32', () => {
    const left = panelTurn(54, 88, 360, 262, 1920, 1040);
    expect(left.yaw).toBeCloseTo(-0.3025, 3);
    expect(left.pitch).toBeLessThan(0);
    expect(panelTurn(0, 900, 100, 100, 1920, 1040).yaw).toBe(-0.32);
    expect(panelTurn(1426, 800, 440, 200, 1920, 1040).yaw).toBeGreaterThan(0);
    expect(panelTurn(1426, 800, 440, 200, 1920, 1040).pitch).toBeGreaterThan(0);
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
    const wide = fitStage(3200, 1040);
    expect(fitStage(1920, 1040).scale).toBe(1);
    expect(wide.x).toBeGreaterThan(0);
    const small = fitStage(1100, 640);
    expect(small.scale).toBeCloseTo(1100 / STAGE.w, 5);
    expect(small.y).toBeGreaterThan(0);
  });

  it('lifts the orb to the dial centre, which is above the middle', () => {
    const f = fitStage(1920, 1040);
    expect(CENTRE).toEqual({ x: 960, y: 1040 * 0.455 });
    expect(DIAL_R).toBe(122);
    expect(f.frame.lift).toBeCloseTo((520 - CENTRE.y) / 1040, 2);
    expect(f.frame.distance).toBeGreaterThan(2.2);
    expect(DIAL_R).toBeGreaterThan(100);
  });

  it('the orb is drawn farther in a smaller box, so it stays inside the dial', () => {
    expect(fitStage(1100, 1040).frame.distance).toBeGreaterThan(fitStage(1920, 1040).frame.distance);
  });
});

describe('chips and captions', () => {
  it('the core tag tells the engine state as it is, amber when it does not answer', () => {
    expect(engineChip('online')).toEqual({ key: 'chipOnline' });
    expect(engineChip('error')).toEqual({ key: 'chipError', tone: 'amber' });
    expect(engineChip('starting').key).toBe('chipStarting');
    expect(engineChip('connecting').key).toBe('chipStarting');
    expect(engineChip('offline')).toEqual({ key: 'chipOffline', tone: 'amber' });
  });

  it('under the dial: the reply, else the step, and nothing at rest', () => {
    expect(stepLine('Hello.', '', 'Ready', 'idle', false)).toBe('Hello.');
    expect(stepLine('', '', 'Reading the page', 'tool', false)).toBe('Reading the page');
    expect(stepLine('', '', 'Type or start voice', 'idle', false)).toBe('');
    expect(stepLine('', '', 'Something failed', 'idle', true)).toBe('Something failed');
    expect(stepLine('', 'Desk: 1 job', 'x', 'idle', false)).toBe('Desk: 1 job');
  });

  it('the frame and the dial keep ITACHI\'s numbers', () => {
    const { inner, outer } = rimContours(1920, 1040);
    expect(inner[2]).toEqual([82, 21]);
    expect(inner[3]).toEqual([20, 83]);
    expect(inner[7]).toEqual([122, 1008]);
    expect(outer).toHaveLength(inner.length);
    expect(dialScale(122)).toBeCloseTo(1.0167, 3);
    expect(dialScale(400)).toBe(1.34);
    expect(dockWidth(9)).toBe(792);
  });
});

describe('the cockpit home', () => {
  it('shows the state, both chips, the five panels, the dock and the command bar', () => {
    show({ connection: 'online' });
    expect(document.getElementById('nx-stage-state')?.textContent).toBeTruthy();
    expect(screen.getByText('Microphone closed')).toBeTruthy();
    expect(screen.getByText('Core connected')).toBeTruthy();
    for (const title of ['System status', 'Processor cores', 'Voice assistant']) expect(screen.getByText(title)).toBeTruthy();
    // Storage and Accounts are also names on the dock.
    expect(screen.getAllByText('Storage').length).toBe(2);
    expect(screen.getAllByText('Accounts').length).toBe(2);
    expect(screen.getByRole('toolbar', { name: 'Panels' })).toBeTruthy();
    // The bar stands while the core is connected (hang up is on it).
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('at rest there is no bar; Type on the dock opens it with the caret in it, and Esc closes it', () => {
    show();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Type a message' }));
    const boxEl = screen.getByRole('textbox');
    expect(document.activeElement).toBe(boxEl);
    expect(screen.getByRole('button', { name: 'Type a message' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(boxEl, { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('Close on the dock goes back to the classic home', () => {
    saveHomeStyle('cockpit');
    show();
    fireEvent.click(screen.getByRole('button', { name: /classic home/ }));
    expect(readHomeStyle()).toBe('classic');
  });

  it('a dock button closes its panel and the choice is remembered', () => {
    show();
    const hide = screen.getByRole('button', { name: 'Hide Storage' });
    expect(hide.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(hide);
    expect(screen.getByRole('button', { name: 'Show Storage' }).getAttribute('aria-pressed')).toBe('false');
    expect(readOpenPanels(localStorage)).not.toContain('storage');
  });

  it('Talk on the dock starts the voice', () => {
    const { jarvis } = show();
    fireEvent.click(screen.getByText('Talk').closest('button')!);
    expect(jarvis.startVoice).toHaveBeenCalledTimes(1);
  });

  it('Talk is lit exactly while the voice is on', () => {
    const { jarvis } = show({ voice: 'on' });
    const lit = [...document.querySelectorAll('.ck-dock-cell[aria-pressed="true"]')];
    expect(lit).toHaveLength(6); // Talk and the five open panels
    fireEvent.click(lit[0]);
    expect(jarvis.stopVoice).toHaveBeenCalledTimes(1);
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

  it('under a page it draws no panels and no dock', () => {
    show({}, { covered: true });
    expect(screen.queryByText('System status')).toBeNull();
    expect(screen.queryByRole('toolbar', { name: 'Panels' })).toBeNull();
  });

  it('in a small window each column keeps one panel', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1100, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 640, configurable: true });
    show();
    expect(screen.queryByText('System status')).toBeNull();
    expect(screen.getByText('Voice assistant')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close Accounts' })).toBeTruthy();
  });

  it('speaks Bangla in a Bangla interface', () => {
    setLanguage('bn');
    show();
    expect(screen.getByText('মাইক্রোফোন বন্ধ')).toBeTruthy();
    expect(screen.getByText('সিস্টেমের অবস্থা')).toBeTruthy();
  });
});
