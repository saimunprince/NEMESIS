import type { LauncherCommand } from '../launcher/Launcher';
import { ALL_TOOLS } from '../../services/tools/registry';
import { useEffect, useRef } from 'react';
import type { IpcClient } from '../../services/ipc';
import { readLane, saveLane } from '../../services/lane';
import { currentQuality } from '../../services/quality';
import { addTodo, deleteTodo, listTodoItems, setTodoDone, type TodoItem } from '../../services/personalData';
import type { CockpitHome, CockpitTodoAct } from './protocol';

const SETTLE_MS = 150;
const SLOW_MS = 60_000;
const MAX_TODOS = 100;

const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

/**
 * What the home screen says now, read from the home screen itself: the cockpit then shows the very same words, so the two
 * interfaces can never say different things (the state under the orb, the lane, the gauges, the privacy strip, the colour).
 */
export function readHome(doc: Document = document): Omit<CockpitHome, 'todos'> {
  const one = (s: string) => words(doc.querySelector(s));
  const keys = [...doc.querySelectorAll('.nx-hud-key')];
  const values = [...doc.querySelectorAll('.nx-hud-val')];
  return {
    state: one('.nx-stage-state'),
    eye: one('.nx-eye'),
    note: one('.nx-stage-activity-text'),
    you: one('.nx-you') && `${(doc.querySelector('.nx-you')?.getAttribute('data-you') ?? '').toUpperCase()} › ${one('.nx-you')}`,
    say: one('.nx-say'),
    working: (doc.querySelector('.nx-hud')?.getAttribute('data-tools') ?? '').split('\n').filter(Boolean),
    lane: readLane(),
    gauges: keys.map((k, i) => ({ label: words(k), value: words(values[i]), none: values[i]?.getAttribute('data-none') === 'true', fill: Number(values[i]?.getAttribute('data-fill')) || 0, left: values[i]?.getAttribute('text-anchor') === 'end' })).filter((g) => g.label),
    flags: [...doc.querySelectorAll('.nx-privacy .nx-flag')].map((f) => ({
      label: words(f.querySelector('.nx-flag-text')),
      note: (f.getAttribute('title') ?? '').replace(/^[^:]*: /, ''),
      on: f.getAttribute('data-on') === 'true',
      tone: f.getAttribute('data-tone') ?? '',
    })).filter((f) => f.label),
    // While a page of this window stands in the cockpit it wears the cockpit's colour, not its own.
    colour: doc.documentElement.dataset.cockpit ? '' : getComputedStyle(doc.documentElement).getPropertyValue('--nx-accent').trim(),
    quality: currentQuality(),
  };
}

const NONE = (): readonly LauncherCommand[] => [];
const TOOLS = ALL_TOOLS.filter((x) => x.offered !== false).map((x) => x.name);
const forCockpit = (t: TodoItem) => ({ id: t.id, title: t.title, at: t.dueAt ? Date.parse(t.dueAt) || null : null, allDay: t.allDay, focus: t.focus });

/** Tells the cockpit (electron/services/cockpit-link) what this home screen shows, and does its to-dos and lane here. Quiet while no cockpit is open. */
export function useCockpitHome(ipc: IpcClient, locked: boolean, onTodos: () => void, self = false, commands: () => readonly LauncherCommand[] = NONE): void {
  const live = useRef({ locked, onTodos, self, commands });
  live.current = { locked, onTodos, self, commands };

  useEffect(() => {
    let watching = false;
    let ended = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let slow: ReturnType<typeof setInterval> | null = null;
    let last = '';
    let gauges: CockpitHome['gauges'] = [];
    let colour = '';
    let todos: CockpitHome['todos'] = [];
    const observer = new MutationObserver(() => soon());

    const send = () => {
      if (!watching || ended || live.current.locked) return;
      const home = readHome();
      // Both are away while a page covers the home screen: the last ones still hold.
      if (home.gauges.length) gauges = home.gauges;
      if (home.colour) colour = home.colour;
      const next: CockpitHome = { ...home, gauges, colour, todos, self: live.current.self, tools: TOOLS, actions: live.current.commands().map(({ id, label, group }) => ({ id, label, group })) };
      const text = JSON.stringify(next);
      if (text === last) return;
      last = text;
      void ipc.invoke('cockpit-ui:home', next);
    };
    const soon = () => { if (!timer) timer = setTimeout(() => { timer = null; send(); }, SETTLE_MS); };
    const refresh = async () => {
      if (live.current.locked) return;
      const res = await listTodoItems(ipc, 'open');
      if (res.ok) todos = res.value.slice(0, MAX_TODOS).map(forCockpit);
      soon();
    };
    const watch = (on: boolean) => {
      if (on === watching || ended) return;
      watching = on;
      // While the cockpit is in use this window wears its design too (styles/cockpit-skin.css); the classic interface takes it off again.
      if (on) document.documentElement.dataset.look = 'cockpit';
      else delete document.documentElement.dataset.look;
      last = '';
      observer.disconnect();
      if (slow) clearInterval(slow);
      slow = null;
      if (!on) return;
      observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-on', 'data-theme', 'data-accent', 'data-quality', 'data-cockpit', 'data-fill', 'data-tools', 'title'] });
      slow = setInterval(() => void refresh(), SLOW_MS);
      void refresh();
    };
    const act = async (a: CockpitTodoAct) => {
      if (live.current.locked) return;
      if (a.what === 'lane' || a.what === 'refresh') {
        if (a.what === 'lane') saveLane(readLane() === 'classic' ? 'new' : 'classic');
        await refresh();
        return;
      }
      const res = 'title' in a ? await addTodo(ipc, { title: a.title, dueAt: a.at ? new Date(a.at).toISOString() : null, allDay: a.allDay === true })
        : 'id' in a ? await (a.what === 'drop' ? deleteTodo(ipc, a.id) : setTodoDone(ipc, a.id, true)) : { ok: true as const };
      if (!res.ok) void ipc.invoke('cockpit-ui:said', { text: res.error });
      await refresh();
      live.current.onTodos();
    };
    const offs = [ipc.on('cockpit:watch', ({ on }) => watch(on)), ipc.on('cockpit:todo', (a) => void act(a)), ipc.on('cockpit:action', ({ id }) => {
      if (live.current.locked) return;
      live.current.commands().find((c) => c.id === id)?.run();
      soon();
    })];
    void ipc.invoke('cockpit-ui:home', null).then((r) => { if (r && 'watch' in r) watch(r.watch === true); }, () => undefined);
    return () => {
      ended = true;
      delete document.documentElement.dataset.look;
      for (const off of offs) off();
      observer.disconnect();
      if (timer) clearTimeout(timer);
      if (slow) clearInterval(slow);
    };
  }, [ipc]);
}
