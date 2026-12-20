import { beforeEach, describe, expect, it, vi } from 'vitest';
import { again, blockedBy, find, line, look, notices, press, setValue } from './appControl';
import { operateApp } from './tools/operateApp';
import { createIpcClient } from './ipc';
import { fakeBridge } from '../test/fakes';
import { createElement, useState } from 'react';
import { act, render } from '@testing-library/react';
import { Select } from '../components/Select';

/** A screen shaped like the real one: top bar, Settings open on one section. */
const settings = (section: string, body: string) => `
  <div class="nx-app">
    <nav class="nx-topnav" aria-label="Pages">
      <button class="nx-topnav-item" data-page="notes">Notes</button>
    </nav>
    <div class="nx-composer"><textarea aria-label="Message"></textarea><button>Send</button></div>
  </div>
  <div class="nx-settings" role="dialog" aria-modal="true" aria-labelledby="st">
    <h2 id="st">Settings</h2>
    <nav class="nx-settings-nav" aria-label="Sections">
      <button class="nx-settings-tab" data-section="voice" ${section === 'voice' ? 'aria-current="page"' : ''}>Voice</button>
      <button class="nx-settings-tab" data-section="safety" ${section === 'safety' ? 'aria-current="page"' : ''}>Safety</button>
      <button class="nx-settings-tab" data-section="interface" ${section === 'interface' ? 'aria-current="page"' : ''}>Interface</button>
    </nav>
    ${body}
  </div>`;

const VOICE = `
  <div class="nx-set-group"><h4 class="nx-set-group-title">Speech</h4>
    <div class="nx-set-row"><label class="nx-switch"><input type="checkbox" id="sub"/><span>Show subtitles</span></label></div>
    <fieldset><legend>Speed</legend>
      <label><input type="radio" name="sp" value="slow" checked/><span>Slow</span></label>
      <label><input type="radio" name="sp" value="fast"/><span>Fast</span></label>
    </fieldset>
    <label>Voice <select id="voice"><option value="a">Amy</option><option value="b">Brian</option></select></label>
    <label>Volume <input type="range" id="vol" min="0" max="10" value="5"/></label>
    <label>Your name <input type="text" id="name" value=""/></label>
    <label>API key <input type="password" id="key"/></label>
    <button id="test">Play a sample</button>
    <button id="gone" hidden>Hidden one</button>
    <button id="off" disabled>Not now</button>
    <button id="del">Delete my voice</button>
    <p role="status" data-kind="saved">Saved</p>
  </div>`;

const mount = (html: string) => {
  document.body.innerHTML = html;
};

const ipcWith = (handlers: Record<string, (...args: unknown[]) => unknown>) => createIpcClient(fakeBridge(handlers as never).bridge);
const ctx = (ipc = ipcWith({})) => ({ ipc, fetchImpl: vi.fn() as never, now: () => 0 });

beforeEach(() => mount(''));

describe('look: what is on screen', () => {
  it('lists the controls of the top screen with their kind, value and heading', () => {
    mount(settings('voice', VOICE));
    const screen = look();
    expect(screen.title).toBe('Settings → Voice');
    const lines = screen.controls.map(line).map((l) => l.replace(/^\[\d+\] /, ''));
    expect(lines).toContain('switch "Show subtitles" = off · under "Speech"');
    expect(lines).toContain('choice "Fast" = not selected · under "Speed"');
    expect(lines).toContain('list "Voice" = Amy (choices: Amy | Brian) · under "Speech"');
    expect(lines).toContain('slider "Volume" = 5 (from 0 to 10) · under "Speech"');
    expect(lines).toContain('field "Your name" = empty · under "Speech"');
    expect(lines).toContain('tab "Voice" = open · under "Sections"');
    expect(lines).toContain('button "Not now" · under "Speech" · disabled');
  });

  it('leaves out what is hidden, what is behind the dialog and the chat box', () => {
    mount(settings('voice', VOICE));
    const labels = look().controls.map((c) => c.label);
    expect(labels).not.toContain('Hidden one');
    expect(labels).not.toContain('Notes');
    expect(labels).not.toContain('Send');
    expect(labels).not.toContain('Message');
  });

  it('never lists the approval banner, and says when the lock or sign-in covers the app', () => {
    mount(`<div class="nx-approve" role="alertdialog"><button>Approve</button><button>Deny</button></div><button>Mute</button>`);
    expect(look().controls.map((c) => c.label)).toEqual(['Mute']);
    expect(blockedBy()).toBe('');
    mount('<div class="nx-lock" role="dialog" aria-modal="true"><input type="password" aria-label="PIN"/></div>');
    expect(blockedBy()).toBe('locked');
    expect(look().controls).toEqual([]);
    mount('<div class="nx-signin"><button>Sign in</button></div>');
    expect(blockedBy()).toBe('setup');
  });
});

describe('which controls wait for the user', () => {
  it('password and key fields are the user\'s alone; deleting and private things ask first', () => {
    mount(settings('voice', `${VOICE}<label class="nx-switch"><input type="checkbox"/><span>Read my notifications</span></label><button class="nx-btn-danger">Start over</button>`));
    const by = (label: string) => look().controls.find((c) => c.label === label)!;
    expect(by('API key').guard).toBe('never');
    expect(by('API key').state).toBe('empty');
    expect(by('Delete my voice').guard).toBe('ask');
    expect(by('Start over').guard).toBe('ask');
    expect(by('Read my notifications').guard).toBe('ask');
    expect(by('Show subtitles').guard).toBe('open');
    expect(by('Play a sample').guard).toBe('open');
    expect(by('Safety').guard).toBe('open'); // going to a section changes nothing
  });

  it('changes that give Jarvis more power ask first: skill permissions, its own personality, routines, startup commands, boards', () => {
    mount(`<div class="nx-settings nx-page" role="dialog" aria-modal="true" aria-labelledby="sk" data-page="nx-skills"><h2 id="sk">Skills</h2>
      <label><input type="checkbox"/>Run commands on this PC</label><label><input type="checkbox"/>Let me install skills from the internet</label>
      <button>New skill</button><button>Close</button></div>`);
    const guards = Object.fromEntries(look().controls.map((c) => [c.label, c.guard]));
    expect(guards).toEqual({ 'Run commands on this PC': 'ask', 'Let me install skills from the internet': 'ask', 'New skill': 'ask', Close: 'open' });
    mount(`<div class="nx-settings nx-page" role="dialog" aria-modal="true" aria-labelledby="ch" data-page="nx-character"><h2 id="ch">Character</h2><label>Personality prompt <textarea></textarea></label></div>`);
    expect(look().controls[0].guard).toBe('ask');
    for (const section of ['startup', 'devices', 'teach', 'brain']) {
      mount(settings(section, '<label class="nx-switch"><input type="checkbox"/><span>Accept commands from a second start</span></label>').replace('data-section="voice"', `data-section="${section}" aria-current="page"`).replace('data-section="voice" aria-current="page"', `data-section="${section}" aria-current="page"`));
      expect(look().controls.find((c) => c.label === 'Accept commands from a second start')!.guard, section).toBe('ask');
    }
  });

  it('the Memory page asks first too: approving its own drafts, pausing, file text', () => {
    mount(`<div class="nx-settings nx-page" role="dialog" aria-modal="true" aria-labelledby="mp" data-page="nx-memory"><h2 id="mp">Memory</h2>
      <button>Approve</button><label><input type="checkbox" checked/>Pause memory</label><label>File text <textarea></textarea></label><button>Close</button></div>`);
    expect(Object.fromEntries(look().controls.map((c) => [c.label, c.guard]))).toEqual({ Approve: 'ask', 'Pause memory': 'ask', 'File text': 'ask', Close: 'open' });
  });

  it('after Approve, a control whose label changed meanwhile is not pressed', async () => {
    mount(settings('voice', VOICE));
    const del = document.getElementById('del')!;
    const clicked = vi.fn();
    del.addEventListener('click', clicked);
    const ask = vi.fn(() => {
      del.textContent = 'Delete everything';
      return { ok: true, approved: true };
    });
    const res = await operateApp.run({ action: 'press', label: 'Delete my voice' }, ctx(ipcWith({ 'app-control:ask': ask })));
    expect(res.ok).toBe(false);
    expect(res.text).toMatch(/screen changed/);
    expect(clicked).not.toHaveBeenCalled();
  });

  it('everything in Safety asks first, in Bangla too', () => {
    mount(settings('safety', '<label class="nx-switch"><input type="checkbox" checked/><span>Ask before risky actions</span></label>'));
    expect(look().controls.find((c) => c.label === 'Ask before risky actions')!.guard).toBe('ask');
    mount('<button>সব মুছে ফেলুন</button><button>সংরক্ষণ</button>');
    expect(look().controls.map((c) => c.guard)).toEqual(['ask', 'open']);
  });
});

describe('find', () => {
  it('finds by number, by label, and tells apart two with the same label by heading', () => {
    mount(`<fieldset><legend>Morning</legend><label><input type="checkbox"/>Enabled</label></fieldset><fieldset><legend>Evening</legend><label><input type="checkbox"/>Enabled</label></fieldset>`);
    const first = look().controls[0];
    const byRef = find({ ref: first.ref });
    expect(byRef.ok && byRef.control.group).toBe('Morning');
    const many = find({ label: 'enabled' });
    expect(many.ok).toBe(false);
    expect(!many.ok && many.why).toBe('many');
    const one = find({ label: 'Enabled', group: 'evening' });
    expect(one.ok && one.control.group).toBe('Evening');
    expect(find({ label: 'nothing like it' })).toMatchObject({ ok: false, why: 'none' });
  });

  it('a number from an old screen is gone', () => {
    mount('<button>One</button>');
    const ref = look().controls[0].ref;
    mount('<button>Two</button>');
    expect(find({ ref })).toMatchObject({ ok: false, why: 'gone' });
  });
});

describe('press and set', () => {
  it('a switch goes on and off, and "already on" changes nothing', () => {
    mount(settings('voice', VOICE));
    const sub = () => find({ label: 'Show subtitles' });
    const a = sub();
    expect(a.ok && setValue(a.control, 'on')).toEqual({ ok: true, changed: true });
    expect((document.getElementById('sub') as HTMLInputElement).checked).toBe(true);
    const b = sub();
    expect(b.ok && setValue(b.control, 'on')).toEqual({ ok: true, changed: false });
    expect(b.ok && setValue(b.control, 'maybe')).toMatchObject({ ok: false, why: 'bad_value' });
  });

  it('a list takes a choice by its text, a slider a number in range, a field its text', () => {
    mount(settings('voice', VOICE));
    const input = vi.fn();
    document.getElementById('name')!.addEventListener('input', input);
    const get = (label: string) => {
      const f = find({ label, group: label === 'Fast' ? 'Speed' : 'Speech' });
      if (!f.ok) throw new Error(label);
      return f.control;
    };
    expect(setValue(get('Voice'), 'brian')).toEqual({ ok: true, changed: true });
    expect((document.getElementById('voice') as HTMLSelectElement).value).toBe('b');
    expect(setValue(get('Voice'), 'Carl')).toMatchObject({ ok: false, why: 'bad_value' });
    expect(setValue(get('Volume'), '8')).toEqual({ ok: true, changed: true });
    expect(setValue(get('Volume'), '40')).toMatchObject({ ok: false, why: 'bad_value' });
    expect(setValue(get('Your name'), 'Prince')).toEqual({ ok: true, changed: true });
    expect((document.getElementById('name') as HTMLInputElement).value).toBe('Prince');
    expect(input).toHaveBeenCalled();
    expect(setValue(get('Fast'), '')).toEqual({ ok: true, changed: true });
    expect(again(get('Fast'))?.state).toBe('selected');
    expect(setValue(get('Play a sample'), 'on')).toMatchObject({ ok: false, why: 'not_settable' });
  });

  it('a disabled control is not pressed', () => {
    mount(settings('voice', VOICE));
    const clicked = vi.fn();
    document.getElementById('off')!.addEventListener('click', clicked);
    const f = find({ label: 'Not now' });
    expect(f.ok && press(f.control)).toEqual({ ok: false, why: 'disabled' });
    expect(clicked).not.toHaveBeenCalled();
  });

  it('reads what the app says', () => {
    mount(settings('voice', VOICE));
    expect(notices()).toEqual(['Saved']);
  });
});

describe('the operate_app tool', () => {
  it('look gives the list; press presses and reports the control afterwards', async () => {
    mount(settings('voice', VOICE));
    const clicked = vi.fn();
    document.getElementById('test')!.addEventListener('click', clicked);
    const seen = await operateApp.run({ action: 'look', filter: 'sample' }, ctx());
    expect(seen.ok).toBe(true);
    expect(seen.text).toMatch(/On screen now: Settings → Voice\. 1 control matching "sample"/);
    const ref = Number(/\[(\d+)\] button "Play a sample"/.exec(seen.text)![1]);
    const res = await operateApp.run({ action: 'press', ref }, ctx());
    expect(res.ok).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(res.text).toMatch(/Pressed "Play a sample"/);
    expect(res.text).toMatch(/The app says: Saved/);
  });

  it('set turns a switch on and says what it shows now', async () => {
    mount(settings('voice', VOICE));
    const res = await operateApp.run({ action: 'set', label: 'Show subtitles', value: 'on' }, ctx());
    expect(res.ok).toBe(true);
    expect(res.text).toMatch(/It now shows: \[\d+\] switch "Show subtitles" = on/);
  });

  it('a switch the app turns back is reported as not changed', async () => {
    mount(settings('voice', VOICE));
    const box = document.getElementById('sub') as HTMLInputElement;
    box.addEventListener('click', () => setTimeout(() => (box.checked = false), 0));
    const res = await operateApp.run({ action: 'set', label: 'Show subtitles', value: 'on' }, ctx());
    expect(res.ok).toBe(false);
    expect(res.text).toMatch(/still shows off/);
  });

  it('a delete button waits for Approve: denied = nothing pressed, approved = pressed', async () => {
    mount(settings('voice', VOICE));
    const clicked = vi.fn();
    document.getElementById('del')!.addEventListener('click', clicked);
    const ask = vi.fn(() => ({ ok: true, approved: false }));
    const denied = await operateApp.run({ action: 'press', label: 'Delete my voice' }, ctx(ipcWith({ 'app-control:ask': ask })));
    expect(denied.ok).toBe(false);
    expect(denied.text).toMatch(/did not approve/);
    expect(clicked).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledWith({ action: 'press', label: 'Delete my voice', where: 'Settings → Voice → Speech', value: '' });
    const approved = await operateApp.run({ action: 'press', label: 'Delete my voice' }, ctx(ipcWith({ 'app-control:ask': () => ({ ok: true, approved: true }) })));
    expect(approved.ok).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('a guarded switch that already shows the value asks nobody', async () => {
    mount(settings('safety', '<label class="nx-switch"><input type="checkbox"/><span>Ask before risky actions</span></label>'));
    const ask = vi.fn(() => ({ ok: true, approved: true }));
    const res = await operateApp.run({ action: 'set', label: 'Ask before risky actions', value: 'off' }, ctx(ipcWith({ 'app-control:ask': ask })));
    expect(res.ok).toBe(true);
    expect(res.text).toMatch(/already shows off/);
    expect(ask).not.toHaveBeenCalled();
    await operateApp.run({ action: 'set', label: 'Ask before risky actions', value: 'on' }, ctx(ipcWith({ 'app-control:ask': ask })));
    expect(ask).toHaveBeenCalledWith({ action: 'set', label: 'Ask before risky actions', where: 'Settings → Safety', value: 'on' });
  });

  it('no answer from the main process counts as not approved', async () => {
    mount(settings('voice', VOICE));
    const clicked = vi.fn();
    document.getElementById('del')!.addEventListener('click', clicked);
    const res = await operateApp.run({ action: 'press', label: 'Delete my voice' }, ctx());
    expect(res.ok).toBe(false);
    expect(clicked).not.toHaveBeenCalled();
  });

  it('refuses a key field, a disabled control, an unknown label and a locked app', async () => {
    mount(settings('voice', VOICE));
    expect((await operateApp.run({ action: 'set', label: 'API key', value: 'sk-123' }, ctx())).text).toMatch(/Only the user types those/);
    expect((document.getElementById('key') as HTMLInputElement).value).toBe('');
    expect((await operateApp.run({ action: 'press', label: 'Not now' }, ctx())).text).toMatch(/disabled/);
    expect((await operateApp.run({ action: 'press', label: 'Launch rocket' }, ctx())).text).toMatch(/Nothing on this screen matches/);
    expect((await operateApp.run({ action: 'press' }, ctx())).text).toMatch(/Say which control/);
    mount('<div class="nx-lock"></div><button>Mute</button>');
    expect((await operateApp.run({ action: 'look' }, ctx())).text).toMatch(/locked/);
  });
});

describe("the app's own drop-down", () => {
  const VOICES = [
    { value: 'a', label: 'Amy' },
    { value: 'b', label: 'Brian' },
    { value: 'c', label: 'Carl', disabled: true },
  ];
  const draw = (opts: { disabled?: boolean; wrapped?: boolean } = {}) => {
    const onChange = vi.fn();
    function Host() {
      const [value, setValue] = useState('a');
      const list = createElement(Select, {
        id: 'voice',
        value,
        disabled: opts.disabled,
        options: VOICES,
        onChange: (v: string) => {
          onChange(v);
          setValue(v);
        },
      });
      return createElement(
        'div',
        { className: 'nx-set-group' },
        createElement('h4', { className: 'nx-set-group-title' }, 'Speech'),
        opts.wrapped ? createElement('label', null, 'Voice ', list) : createElement('label', { htmlFor: 'voice' }, 'Voice'),
        opts.wrapped ? null : list,
      );
    }
    render(createElement(Host));
    return onChange;
  };
  const voice = () => {
    const f = find({ label: 'Voice' });
    if (!f.ok) throw new Error('Voice');
    return f.control;
  };

  it('is read as a list: its label, what it shows and its choices, without opening it', () => {
    draw();
    expect(line(voice()).replace(/^\[\d+\] /, '')).toBe('list "Voice" = Amy (choices: Amy | Brian | Carl) · under "Speech"');
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });

  it('a label that wraps it names it without the value it shows', () => {
    draw({ wrapped: true });
    expect(voice().label).toBe('Voice');
    expect(voice().kind).toBe('list');
  });

  it('is set by the text or the value of a choice, and tells the page once', () => {
    const onChange = draw();
    act(() => {
      expect(setValue(voice(), 'brian')).toEqual({ ok: true, changed: true });
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('b');
    expect(voice().state).toBe('Brian');
    expect((document.getElementById('voice') as HTMLButtonElement).value).toBe('b');
    expect(setValue(voice(), 'Brian')).toEqual({ ok: true, changed: false });
    act(() => {
      expect(setValue(voice(), 'a')).toEqual({ ok: true, changed: true });
    });
    expect(voice().state).toBe('Amy');
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('refuses a choice that is disabled or not there, and a disabled list', () => {
    const onChange = draw();
    expect(setValue(voice(), 'Carl')).toMatchObject({ ok: false, why: 'bad_value', hint: 'Choices: Amy | Brian | Carl' });
    expect(setValue(voice(), 'Zed')).toMatchObject({ ok: false, why: 'bad_value' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a disabled list is not set', () => {
    const onChange = draw({ disabled: true });
    expect(line(voice())).toMatch(/· disabled$/);
    expect(setValue(voice(), 'Brian')).toEqual({ ok: false, why: 'disabled' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('the operate_app tool sets it and reports what it shows now', async () => {
    const onChange = draw();
    const res = await operateApp.run({ action: 'set', label: 'Voice', value: 'Brian' }, ctx());
    expect(res.ok).toBe(true);
    expect(res.text).toMatch(/It now shows: \[\d+\] list "Voice" = Brian/);
    expect(onChange).toHaveBeenCalledWith('b');
  });
});
