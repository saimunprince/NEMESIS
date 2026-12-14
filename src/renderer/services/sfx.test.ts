import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALARM_VOLUME, TONES, installUiSounds, resetSfxForTests, setSfxEnabled, sfx, uiSoundFor, type SfxKind } from './sfx';

function page(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
}
afterEach(() => {
  document.body.innerHTML = '';
  localStorage.removeItem('jarvis-next:sfx');
  vi.unstubAllGlobals();
  resetSfxForTests();
});
const q = (root: HTMLElement, sel: string) => root.querySelector(sel) as HTMLElement;

describe('which sound an action makes', () => {
  it('a press on a button, link, tab or menu item is a click; on a switch it is a toggle', () => {
    const root = page(`
      <button id="b"><svg><path id="icon"/></svg> Save</button>
      <a id="a" href="#x">Docs</a>
      <div id="tab" role="tab">Chat</div>
      <div id="item" role="menuitem">Rename</div>
      <button id="sw" role="switch" aria-checked="false">Wake word</button>
      <p id="text">Just words</p>`);
    expect(uiSoundFor(q(root, '#b'), 'press')).toBe('click');
    // A press lands on the icon inside the button, not on the button itself.
    expect(uiSoundFor(q(root, '#icon'), 'press')).toBe('click');
    expect(uiSoundFor(q(root, '#a'), 'press')).toBe('click');
    expect(uiSoundFor(q(root, '#tab'), 'press')).toBe('click');
    expect(uiSoundFor(q(root, '#item'), 'press')).toBe('click');
    expect(uiSoundFor(q(root, '#sw'), 'press')).toBe('toggle');
    expect(uiSoundFor(q(root, '#text'), 'press')).toBeNull();
    expect(uiSoundFor(null, 'press')).toBeNull();
  });

  it('a control that is off makes no sound, nor does anything marked silent', () => {
    const root = page(`
      <button id="d" disabled>Send</button>
      <button id="ad" aria-disabled="true">Send</button>
      <div data-sfx="off"><button id="quiet">Key 7</button></div>
      <input id="c" type="checkbox" disabled />`);
    expect(uiSoundFor(q(root, '#d'), 'press')).toBeNull();
    expect(uiSoundFor(q(root, '#ad'), 'press')).toBeNull();
    expect(uiSoundFor(q(root, '#quiet'), 'press')).toBeNull();
    expect(uiSoundFor(q(root, '#c'), 'change')).toBeNull();
  });

  it('a checkbox or a choice sounds once, on its change, not also on the press', () => {
    const root = page(`
      <label id="l"><input id="c" type="checkbox" /> <span id="words">Start with Windows</span></label>
      <label><input id="r" type="radio" name="s" /> Cloud</label>
      <select id="s"><option>English</option></select>
      <input id="t" type="text" />`);
    expect(uiSoundFor(q(root, '#c'), 'press')).toBeNull();
    expect(uiSoundFor(q(root, '#words'), 'press')).toBeNull();
    expect(uiSoundFor(q(root, '#l'), 'press')).toBeNull();
    expect(uiSoundFor(q(root, '#c'), 'change')).toBe('toggle');
    expect(uiSoundFor(q(root, '#r'), 'change')).toBe('toggle');
    expect(uiSoundFor(q(root, '#s'), 'change')).toBe('toggle');
    // Typing in a field is not a sound.
    expect(uiSoundFor(q(root, '#t'), 'change')).toBeNull();
  });

  it('only top-bar and Settings entries tick under the pointer', () => {
    const root = page(`<button class="nx-topnav-item" id="n">Notes</button><button class="nx-settings-tab" id="s"><span id="in">Voice</span></button><button id="other">Save</button>`);
    expect(uiSoundFor(q(root, '#n'), 'hover')).toBe('hover');
    expect(uiSoundFor(q(root, '#in'), 'hover')).toBe('hover');
    expect(uiSoundFor(q(root, '#other'), 'hover')).toBeNull();
  });
});

describe('the page listeners', () => {
  function listen() {
    const played: SfxKind[] = [];
    const off = installUiSounds(document, (kind) => played.push(kind));
    return { played, off };
  }

  it('play for a press, a change, hovering and sending', () => {
    const root = page(`
      <button id="b">Save</button>
      <label><input id="c" type="checkbox" /> On</label>
      <button class="nx-settings-tab" id="tab"><span id="in">Voice</span></button>
      <textarea id="nx-input"></textarea>`);
    const { played, off } = listen();
    q(root, '#b').click();
    q(root, '#c').click(); // one press, one change: one sound
    expect(played).toEqual(['click', 'toggle']);

    // Coming onto an entry ticks once, however much the pointer moves inside it.
    q(root, '#tab').dispatchEvent(new Event('pointerover', { bubbles: true }));
    q(root, '#in').dispatchEvent(new Event('pointerover', { bubbles: true }));
    q(root, '#b').dispatchEvent(new Event('pointerover', { bubbles: true }));
    q(root, '#in').dispatchEvent(new Event('pointerover', { bubbles: true }));
    expect(played.slice(2)).toEqual(['hover', 'hover']);

    const box = q(root, '#nx-input') as HTMLTextAreaElement;
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); // empty: nothing is sent
    box.value = 'hello';
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })); // a new line
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(played.slice(4)).toEqual(['send']);

    off();
    q(root, '#b').click();
    expect(played).toHaveLength(5);
  });
});

describe('the tones', () => {
  it('are short and quiet enough to sit under a voice', () => {
    for (const [kind, notes] of Object.entries(TONES)) {
      if (kind === 'alarm') continue; // the alarm is meant to be long and loud
      for (const [freq, at, length, glideTo, level] of notes) {
        expect(freq, kind).toBeGreaterThan(100);
        expect(at + length, kind).toBeLessThanOrEqual(0.5);
        if (glideTo !== undefined) expect(glideTo, kind).toBeGreaterThan(100);
        if (level !== undefined) expect(level, kind).toBeLessThanOrEqual(1);
      }
    }
    // What the user does all day is shorter and softer than what Jarvis reports.
    const longest = (kind: SfxKind) => Math.max(...TONES[kind].map(([, at, length]) => at + length));
    expect(longest('click')).toBeLessThan(longest('done'));
    expect(longest('hover')).toBeLessThan(longest('click'));
    expect(TONES.hover[0][4]).toBeLessThan(TONES.click[0][4] ?? 1);
  });

  it('the alarm is longer and louder than anything else, and sounds even with interface sounds off', () => {
    const end = (kind: SfxKind) => Math.max(...TONES[kind].map(([, at, length]) => at + length));
    expect(end('alarm')).toBeGreaterThan(1);
    expect(ALARM_VOLUME).toBeGreaterThan(0.15);
    const started: number[] = [];
    const node = () => ({ connect: (next: unknown) => next, gain: { value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } });
    class FakeContext {
      state = 'running';
      currentTime = 0;
      destination = {};
      createGain = node;
      createOscillator = () => ({ ...node(), type: 'sine', frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, start: (t: number) => started.push(t), stop: vi.fn() });
    }
    vi.stubGlobal('AudioContext', FakeContext);
    setSfxEnabled(false);
    expect(sfx('click')).toBe(false);
    expect(sfx('alarm')).toBe(true);
    expect(started).toHaveLength(TONES.alarm.length);
  });

  it('make a real oscillator when sounds are on, and none when they are off', () => {
    const started: number[] = [];
    const node = () => ({ connect: (next: unknown) => next, gain: { value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } });
    class FakeContext {
      state = 'running';
      currentTime = 0;
      destination = {};
      createGain = node;
      createOscillator = () => ({ ...node(), type: 'sine', frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, start: (t: number) => started.push(t), stop: vi.fn() });
    }
    vi.stubGlobal('AudioContext', FakeContext);
    expect(sfx('send')).toBe(true);
    expect(started).toHaveLength(TONES.send.length);
    setSfxEnabled(false);
    expect(sfx('click')).toBe(false);
    expect(started).toHaveLength(TONES.send.length);
  });
});
