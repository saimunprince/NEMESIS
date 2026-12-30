import { describe, expect, it } from 'vitest';
import { todayFollowsTasks } from '../../../cockpit/page/src/live/today-follow';
import { Tasks } from '../../../cockpit/page/src/live/tasks';

// R3-UI-2: in the cockpit, with Jarvis connected, "Add a task" → "Call the bank 5 pm" said "Added"
// and the Tasks window listed it, but the Today window beside it went on saying "Nothing planned
// for today" until the cockpit was closed and opened again.
describe('the cockpit Today window and the task list', () => {
  it('writes itself again when it shows the owner\'s own tasks and Jarvis is connected', () => {
    expect(todayFollowsTasks({ open: true, own: true, live: true, online: true })).toBe(true);
  });

  it('leaves a day that Jarvis answered with alone while Jarvis is connected', () => {
    expect(todayFollowsTasks({ open: true, own: false, live: true, online: true })).toBe(false);
  });

  it('follows the list without Jarvis (the demo, or the core not connected), as before', () => {
    expect(todayFollowsTasks({ open: true, own: true, live: false, online: false })).toBe(true);
    expect(todayFollowsTasks({ open: true, own: false, live: true, online: false })).toBe(true);
  });

  it('never opens a Today window that is not on the screen', () => {
    expect(todayFollowsTasks({ open: false, own: true, live: true, online: true })).toBe(false);
    expect(todayFollowsTasks({ open: false, own: true, live: false, online: false })).toBe(false);
  });

  it('a task from Jarvis\'s list that is due today is one of today\'s', () => {
    const tasks = new Tasks();
    const now = new Date(2026, 11, 30, 12, 9).getTime();
    const five = new Date(2026, 11, 30, 17, 0).getTime();
    let changed = 0;
    tasks.Changed = () => { changed += 1; };
    tasks.far([{ id: 'a', title: 'Call the bank', at: five }], () => {});
    expect(changed).toBe(1);
    expect(tasks.today(now).map((t) => t.title)).toEqual(['Call the bank']);
  });
});
