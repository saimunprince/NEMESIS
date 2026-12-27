import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setLanguage } from '../../i18n';
import type { Jarvis } from '../../hooks/useJarvis';
import type { IpcClient } from '../../services/ipc';
import { initialChatState, type ChatState } from '../../state/chatMachine';
import type { Subsystems } from '../../state/coreState';
import { visualHubFor } from '../../services/visual/hub';
import { HOME_STYLE_KEY, readHomeStyle, saveHomeStyle } from '../../services/homeStyle';
import { ANSWER_FROM, CENTRE, Cockpit, DIAL_R, ORB_PART, STAGE, answerHeight, engineChip, fitStage, stepLine } from './Cockpit';
import { tinted, withHue } from '../home/orbFactory';
import { PALETTES, orbFraming } from '../home/orbScene';
import { controlsHeight } from './panels/ControlsPanel';
import { todayLayout, todayRows } from './panels/TodayPanel';
import { rimContours, dialScale } from './HudFrame';
import { dockWidth } from './Dock';
import { DOCK_PANELS, FOLD_BELOW, HOME_SIDE, PANELS_KEY, PANEL_HEIGHT, PANEL_IDS, PANEL_WIDTH, ROOM, SIDE_GAP, hudFront, layoutPanels, panelTurn, readingPlace, readOpenPanels, saveOpenPanels, togglePanel } from './panelHost';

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
    expect(PANEL_WIDTH).toEqual({ system: 360, cores: 360, voice: 360, today: 440, storage: 440, accounts: 440 });
    expect(PANEL_HEIGHT.system).toBe(262);
    expect(PANEL_HEIGHT.cores).toBe(306);
    expect(PANEL_HEIGHT.voice).toBe(168);
    expect(PANEL_HEIGHT.storage).toBe(236);
    const { placed } = layoutPanels(PANEL_IDS);
    expect(placed.map((p) => p.y)).toEqual([88, 376, 708, 88, 284, 546]);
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

describe('the centre moves aside for what is read (ITACHI\'s HudFront)', () => {
  it('rests in the middle, grows in deep focus, and stands beside a reading panel', () => {
    expect(hudFront(null, false, 1920, 1040)).toEqual({ x: 960, y: 1040 * 0.455, r: 122 });
    expect(hudFront(null, true, 1920, 1040)).toEqual({ x: 960, y: 1040 * 0.475, r: 178 });
    const answer = readingPlace(480, 300, 1920, 1040);
    expect(answer).toEqual({ x: 912, y: 1040 * 0.455 - 150 });
    const beside = hudFront(answer, false, 1920, 1040);
    expect(beside.x).toBe(663);
    expect(beside.r).toBeCloseTo(229 / 2.45, 5);
    // No room beside it: the centre goes small, low in the middle.
    expect(hudFront({ x: 600 }, false, 1920, 1040)).toEqual({ x: (434 + 1406) / 2, y: 800, r: 44 });
    // A tall panel stays between 136 and the dock.
    expect(readingPlace(480, 900, 1920, 1040).y).toBe(136);
  });

  it('the orb is the iris of the eye, and its frame follows the centre sideways', () => {
    expect(ORB_PART).toBe(0.6);
    expect(fitStage(1920, 1040).frame.shift).toBe(0);
    const aside = fitStage(1920, 1040, { x: 663, y: 1040 * 0.455, r: 93 });
    expect(aside.frame.shift).toBeCloseTo((663 - 960) / 1920, 3);
    expect(aside.frame.distance).toBeGreaterThan(fitStage(1920, 1040).frame.distance);
    expect(orbFraming(1920, 1040, { lift: 0, distance: 8, shift: -0.1 }).shift).toBe(-192);
    expect(orbFraming(1920, 1040, { lift: 0, distance: 8 })).toEqual({ lift: 0, distance: 8 });
  });

  it('the orb takes the hue of the cockpit in its calm states and keeps its warning colours', () => {
    expect(withHue(0x00d9ff, 0x2494ff)).not.toBe(0x00d9ff);
    const blue = tinted(PALETTES, 0x2494ff);
    expect(blue.error).toBe(PALETTES.error);
    expect(blue.approval).toBe(PALETTES.approval);
    expect(blue.idle[0]).toBe(withHue(PALETTES.idle[0], 0x2494ff));
    expect(tinted(PALETTES, undefined)).toBe(PALETTES);
  });

  it('sizes the Answer and Controls panels from what they hold', () => {
    expect(answerHeight('x'.repeat(104))).toBe(48 + 2 * 24 + 8 + 24);
    expect(answerHeight('x'.repeat(5000))).toBe(544);
    expect(controlsHeight([{ cols: 4, buttons: { length: 7 } }, { cols: 3, buttons: { length: 3 } }])).toBe(46 + 102 + 66 + 12);
  });
});

describe('the Today panel', () => {
  const now = new Date(2026, 11, 27, 12, 0);
  const item = (id: string, title: string, due: Date | null, allDay = false) => ({ id, title, dueAt: due ? due.toISOString() : null, allDay, done: false, focus: false, completedAt: null });

  it('keeps what is due today or overdue, the overdue and the earliest first', () => {
    const rows = todayRows(
      [item('a', 'Later today', new Date(2026, 11, 27, 18, 0)), item('b', 'Missed', new Date(2026, 11, 26, 9, 0)), item('c', 'Next week', new Date(2027, 0, 3, 9, 0)), item('d', 'No date', null), item('e', 'Soon', new Date(2026, 11, 27, 14, 30))],
      now,
    );
    expect(rows.map((r) => r.id)).toEqual(['b', 'e', 'a']);
    expect(rows[0]).toMatchObject({ late: true, when: 'Overdue' });
    expect(rows[1].when).toMatch(/2:30/);
  });

  it('lays the rows out from 60 down and is never under 170 high', () => {
    expect(todayLayout([]).height).toBe(170);
    const two = todayLayout([
      { id: 'a', title: 'One', when: '3:00 PM', late: false },
      { id: 'b', title: 'Two', when: '', late: false },
    ]);
    expect(two.rows[0].y).toBe(60);
    expect(two.rows[1].y).toBe(60 + 29 + 4 + 23 + 30);
  });
});

describe('the cockpit home', () => {
  it('shows the state, both chips, the six panels and the dock; no bar at rest, as in ITACHI', () => {
    show({ connection: 'online' });
    expect(document.getElementById('nx-stage-state')?.textContent).toBeTruthy();
    expect(screen.getByText('Microphone closed')).toBeTruthy();
    expect(screen.getByText('Core connected')).toBeTruthy();
    for (const title of ['System status', 'Processor cores', 'Voice assistant']) expect(screen.getByText(title)).toBeTruthy();
    // Storage and Accounts are also names on the dock.
    expect(screen.getAllByText('Storage').length).toBe(2);
    expect(screen.getAllByText('Accounts').length).toBe(2);
    expect(screen.getAllByText('Today').length).toBe(2);
    expect(screen.getByRole('toolbar', { name: 'Panels' })).toBeTruthy();
    // ITACHI's nine cells, in its order.
    expect([...document.querySelectorAll('.ck-dock-name')].map((n) => n.textContent)).toEqual(['Talk', 'Type', 'Today', 'System', 'Storage', 'Accounts', 'Deep focus', 'Controls', 'Close']);
    expect(screen.queryByRole('textbox')).toBeNull();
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
    expect(lit).toHaveLength(1 + DOCK_PANELS.length); // Talk and the open panels that have a cell
    fireEvent.click(lit[0]);
    expect(jarvis.stopVoice).toHaveBeenCalledTimes(1);
  });

  const talk = (reply: string) => [{ id: 'u', role: 'user', text: 'What is next?' }, { id: 'a', role: 'assistant', text: reply }] as ChatState['messages'];

  it('shows a short reply as a caption during the turn, and nothing under the dial at rest', () => {
    show({ messages: talk('The meeting at three.'), botSpeaking: true });
    expect(screen.getByText('The meeting at three.')).toBeTruthy();
    cleanup();
    show({ messages: talk('The meeting at three.') });
    expect(screen.queryByText('The meeting at three.')).toBeNull();
    expect(screen.queryByText('What is next?')).toBeNull();
  });

  it('reads a long reply in the Answer panel, which closes by its mark; an old reply is not opened again', () => {
    const long = 'The meeting at three comes first. '.repeat(5);
    expect(long.length).toBeGreaterThanOrEqual(ANSWER_FROM);
    // A reply that was already there when the cockpit opened stays closed.
    show({ messages: talk(long) });
    expect(screen.queryByText('Answer')).toBeNull();
    cleanup();
    const { jarvis, rerender } = show({ messages: talk('Short.'), botSpeaking: true });
    const next = { ...jarvis, state: { ...jarvis.state, messages: talk(long) } } as Jarvis;
    rerender(<Cockpit jarvis={next} ipc={silent} core="idle" sub={sub()} wakeHeard={false} metrics={null} memories={0} hub={visualHubFor(silent)} hubOpen={false} onHubClose={() => {}} onDetails={() => {}} drawerOpen={false} />);
    expect(screen.getByText('Answer')).toBeTruthy();
    expect(document.querySelector('.ck-answer')?.textContent).toBe(long.trim());
    fireEvent.click(screen.getByRole('button', { name: 'Close Answer' }));
  });

  it('Controls opens from the dock, shows a button per panel, and Close all closes them', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Controls of the cockpit' }));
    expect(screen.getByText('Show a window')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close all' }));
    expect(JSON.parse(localStorage.getItem(PANELS_KEY) ?? 'null')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Cores' }));
    expect(JSON.parse(localStorage.getItem(PANELS_KEY) ?? 'null')).toEqual(['cores']);
  });

  it('Deep focus turns the cockpit gold and is lit while on', () => {
    show();
    const home = document.querySelector<HTMLElement>('.ck-home')!;
    expect(home.style.getPropertyValue('--nx-deep')).toBe('0');
    const cell = screen.getByRole('button', { name: /^Deep focus:/ });
    fireEvent.click(cell);
    expect(home.style.getPropertyValue('--nx-deep')).toBe('1');
    expect(cell.getAttribute('aria-pressed')).toBe('true');
  });

  it("ITACHI's two keys: Ctrl+Alt+V talks, Ctrl+Alt+Space opens the type bar", () => {
    const { jarvis } = show();
    fireEvent.keyDown(window, { code: 'KeyV', ctrlKey: true, altKey: true });
    expect(jarvis.startVoice).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { code: 'KeyV', ctrlKey: true });
    expect(jarvis.startVoice).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { code: 'Space', ctrlKey: true, altKey: true });
    expect(screen.getByRole('textbox')).toBeTruthy();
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
