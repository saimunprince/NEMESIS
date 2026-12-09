import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import {
  awarenessGapFactor,
  isQuietNow,
  isSilenced,
  lastNudge,
  listFollowUps,
  noteNudge,
  proactiveSnapshot,
  refreshProactive,
  resetProactive,
} from '../../services/proactive';
import { quietMode } from '../../services/tools/quiet';
import { followUp } from '../../services/tools/followUp';
import { ALL_TOOLS } from '../../services/tools/registry';
import type { ToolContext } from '../../services/tools/types';
import { QuietIndicator } from './QuietIndicator';
import { QuietGroups } from './QuietGroups';
import { FollowUpsGroup } from './FollowUpsGroup';
import { PRO_BN, PRO_EN, kindLabel } from './strings';
import { AwarenessBrain } from '../awareness/brain';
import { readThoughts, resetAwarenessForTests } from '../../services/awareness';
import { fakeAwarenessIpc, settle } from '../awareness/fakeIpc';
import { ThoughtsPage } from '../awareness/ThoughtsPage';
import { addThought } from '../../services/awareness';

const NOW = new Date(2026, 11, 9, 15, 0).getTime();
const HOUR = 3600_000;

function state(over: Record<string, unknown> = {}) {
  return {
    ok: true,
    quiet: { quiet: false, hush: null, quietHours: { on: false, start: '22:00', end: '07:00', now: false }, text: 'I am not keeping quiet right now.' },
    silenced: [],
    followUps: { enabled: true },
    factors: { awareness: 1 },
    ...over,
  };
}
const hushed = (until = Date.now() + 2 * HOUR) => state({ quiet: { quiet: true, hush: { until, reason: '', leftMs: until - Date.now() }, quietHours: { on: false, start: '22:00', end: '07:00', now: false }, text: 'You asked me to stay quiet until 17:00.' } });

const ctx = (answers: Record<string, unknown>): ToolContext & { invoke: ReturnType<typeof fakeBridge>['invoke'] } => {
  const fb = fakeBridge(answers);
  return { ipc: createIpcClient(fb.bridge), fetchImpl: vi.fn(), now: () => NOW, invoke: fb.invoke };
};

beforeEach(() => {
  resetProactive();
  resetAwarenessForTests();
});
afterEach(() => vi.restoreAllMocks());

describe('strings', () => {
  it('Bangla has every key, in Bengali script', () => {
    expect(Object.keys(PRO_BN).sort()).toEqual(Object.keys(PRO_EN).sort());
    for (const value of Object.values(PRO_BN)) expect(value).toMatch(/[ঀ-৿]/);
  });
  it('names silenced kinds plainly', () => {
    expect(kindLabel('awareness:break')).toBe('Awareness: take a break');
    expect(kindLabel('follow_up')).toMatch(/Follow-up/);
    expect(kindLabel('weird_kind')).toContain('weird_kind');
  });
});

describe('the shared state', () => {
  it('reads quiet, silenced kinds and the gap factor; unknown means "may speak"', async () => {
    expect(isQuietNow()).toBe(false);
    const { ipc } = ctx({ 'proactive:state': state({ silenced: [{ kind: 'awareness', until: Date.now() + HOUR, count: 3, expiresInDays: 1 }], factors: { awareness: 2.2 } }) });
    await refreshProactive(ipc);
    expect(isSilenced('awareness:break')).toBe(true);
    expect(isSilenced('follow_up')).toBe(false);
    expect(awarenessGapFactor()).toBe(2.2);
    const q = ctx({ 'proactive:state': hushed() });
    await refreshProactive(q.ipc);
    expect(isQuietNow()).toBe(true);
    expect(isQuietNow(Date.now() + 3 * HOUR)).toBe(false);
  });

  it('a failed read keeps the last good answer', async () => {
    await refreshProactive(ctx({ 'proactive:state': hushed() }).ipc);
    await refreshProactive(ctx({ 'proactive:state': undefined }).ipc);
    expect(proactiveSnapshot()?.quiet?.hush).not.toBeNull();
  });

  it('remembers what Jarvis last brought up, for half an hour', () => {
    noteNudge('awareness:break', 'Stretch?', NOW);
    expect(lastNudge(NOW + 10 * 60_000)?.kind).toBe('awareness:break');
    expect(lastNudge(NOW + 31 * 60_000)).toBeNull();
  });

  it('lists open follow-ups from memory, events marked', async () => {
    const { ipc } = ctx({ 'memory:intentions': { ok: true, items: [{ id: 3, what: 'interview', cue_type: 'event', cue_text: '2026-12-10T15:00', due_ts: NOW + HOUR, surfaced_count: 1 }, { id: 4, what: 'call mum', cue_type: 'time', due_ts: null }] } });
    const got = await listFollowUps(ipc);
    expect(got.ok && got.items).toEqual([
      { id: 3, what: 'interview', cue: 'event', dueTs: NOW + HOUR, eventAt: '2026-12-10T15:00', asked: true },
      { id: 4, what: 'call mum', cue: 'time', dueTs: null, eventAt: '', asked: false },
    ]);
  });
});

describe('the quiet_mode tool', () => {
  it('is offered to the brain', () => {
    expect(ALL_TOOLS.map((x) => x.name)).toContain('quiet_mode');
  });

  it('starts quiet (6 h unless told), says until when, and ends it', async () => {
    const until = new Date(2026, 11, 9, 21, 0).getTime();
    const c = ctx({ 'proactive:quiet': (a: Record<string, unknown>) => (a.off ? { ok: true, quiet: state().quiet } : { ok: true, quiet: { ...hushed(until).quiet } }) });
    const start = await quietMode.run({ action: 'start' }, c);
    expect(start.ok).toBe(true);
    expect(start.text).toContain('21:00');
    expect(c.invoke).toHaveBeenCalledWith('proactive:quiet', {});
    await quietMode.run({ action: 'start', hours: 2, reason: 'meeting' }, c);
    expect(c.invoke).toHaveBeenLastCalledWith('proactive:quiet', { hours: 2, reason: 'meeting' });
    const stop = await quietMode.run({ action: 'stop' }, c);
    expect(stop.ok).toBe(true);
    expect(c.invoke).toHaveBeenLastCalledWith('proactive:quiet', { off: true });
  });

  it('explains why it is silent', async () => {
    const res = await quietMode.run({ action: 'status' }, ctx({ 'proactive:state': hushed() }));
    expect(res.text).toMatch(/stay quiet until/);
  });

  it('"stop suggesting that" turns down what was last brought up; nothing to turn down is said plainly', async () => {
    const none = await quietMode.run({ action: 'not_helpful' }, ctx({}));
    expect(none.ok).toBe(false);
    noteNudge('awareness:break', 'Stretch?');
    const c = ctx({ 'proactive:dismiss': { ok: true, suppressed: true, opened: true, until: NOW + 14 * 24 * HOUR } });
    const res = await quietMode.run({ action: 'not_helpful' }, c);
    expect(res.ok).toBe(true);
    expect(c.invoke).toHaveBeenCalledWith('proactive:dismiss', { kind: 'awareness:break' });
    expect(res.summary).toBe('Silenced for 14 days');
  });

  it('a refusal while locked is said plainly', async () => {
    const res = await quietMode.run({ action: 'start' }, ctx({ 'proactive:quiet': { ok: false, code: 'locked' } }));
    expect(res.ok).toBe(false);
    expect(res.text).toMatch(/locked/);
  });
});

describe('the follow_up tool', () => {
  it('passes event:true for an event, never with done', async () => {
    const c = ctx({ 'memory:follow-up': { ok: true, message: 'Saved.' } });
    await followUp.run({ what: 'exam', when: 'tomorrow 10:00', event: true }, c);
    expect(c.invoke).toHaveBeenLastCalledWith('memory:follow-up', { what: 'exam', source: 'voice', when: 'tomorrow 10:00', event: true });
    await followUp.run({ what: 'exam', done: true, event: true }, c);
    expect(c.invoke).toHaveBeenLastCalledWith('memory:follow-up', { what: 'exam', source: 'voice', done: true });
  });
});

describe('Quiet until … in the top bar', () => {
  it('shows only while quiet is on, and End now ends it', async () => {
    const until = new Date(2026, 11, 9, 21, 30).getTime();
    let on = true;
    const fb = fakeBridge({
      'proactive:state': () => (on ? hushed(Math.max(until, Date.now() + HOUR)) : state()),
      'proactive:quiet': () => {
        on = false;
        return { ok: true, quiet: state().quiet };
      },
    });
    render(<QuietIndicator ipc={createIpcClient(fb.bridge)} />);
    const end = await screen.findByRole('button', { name: 'End now' });
    expect(screen.getByRole('status').textContent).toMatch(/Quiet until \d\d:\d\d/);
    await userEvent.click(end);
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(fb.invoke).toHaveBeenCalledWith('proactive:quiet', { off: true });
  });

  it('shows nothing when not quiet', async () => {
    const fb = fakeBridge({ 'proactive:state': state() });
    const { container } = render(<QuietIndicator ipc={createIpcClient(fb.bridge)} />);
    await act(async () => settle());
    expect(container.textContent).toBe('');
  });
});

describe('Settings → Notifications', () => {
  it('says what quiet is doing, starts it for 1 h, and lets a silenced kind speak again', async () => {
    const until = Date.now() + 5 * 24 * HOUR;
    let silenced = [{ kind: 'follow_up', until, count: 3, expiresInDays: 5 }];
    const fb = fakeBridge({
      'proactive:state': () => state({ silenced }),
      'proactive:quiet': { ok: true, quiet: hushed().quiet },
      'proactive:allow': () => {
        silenced = [];
        return { ok: true, cleared: true };
      },
    });
    render(<QuietGroups ipc={createIpcClient(fb.bridge)} />);
    expect(await screen.findByText('I am not keeping quiet right now.')).toBeTruthy();
    expect(screen.getByText(/Follow-up questions/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Quiet for 1 hour' }));
    expect(fb.invoke).toHaveBeenCalledWith('proactive:quiet', { hours: 1 });
    await userEvent.click(screen.getByRole('button', { name: 'Allow again' }));
    expect(fb.invoke).toHaveBeenCalledWith('proactive:allow', { kind: 'follow_up' });
    expect(await screen.findByText('Nothing is silenced.')).toBeTruthy();
  });
});

describe('Settings → Voice → Follow-ups', () => {
  it('lists open follow-ups, deletes one, and switches automatic follow-ups off', async () => {
    let enabled = true;
    const fb = fakeBridge({
      'proactive:state': () => state({ followUps: { enabled } }),
      'proactive:follow-ups': (a: { enabled: boolean }) => {
        enabled = a.enabled;
        return { ok: true, settings: { enabled } };
      },
      'memory:intentions': { ok: true, items: [{ id: 7, what: 'interview at the bank', cue_type: 'event', cue_text: '2026-12-10T15:00', due_ts: NOW, surfaced_count: 0 }] },
      'memory:intention-resolve': { ok: true },
    });
    render(<FollowUpsGroup ipc={createIpcClient(fb.bridge)} />);
    expect(await screen.findByText('interview at the bank')).toBeTruthy();
    expect(screen.getByText(/Asks how it went after/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Delete this follow-up/ }));
    expect(fb.invoke).toHaveBeenCalledWith('memory:intention-resolve', { id: 7, status: 'dismissed' });
    await waitFor(() => expect(screen.queryByText('interview at the bank')).toBeNull());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Ask how things went' }));
    expect(fb.invoke).toHaveBeenCalledWith('proactive:follow-ups', { enabled: false });
    expect(await screen.findByText(/nothing new is picked up/)).toBeTruthy();
  });
});

describe('Awareness keeps quiet and learns from "Not helpful"', () => {
  const persona = async () => ({ id: 'male_jarvis', name: 'Jarvis', prompt: 'Calm.' });
  const tick = { type: 'tick' as const, idleSeconds: 2, away: false, locked: false, micInCallBy: null };

  function brainWith(replies: string[], deps: { quiet?: () => boolean; silenced?: (k: string) => boolean }) {
    const bridge = fakeAwarenessIpc({ replies });
    const cue = vi.fn(async () => true);
    const brain = new AwarenessBrain({ ipc: bridge.ipc, locked: () => false, busy: () => false, cue, persona, wait: async () => {}, refreshGates: async () => null, gapFactor: () => 1, ...deps });
    return { ...bridge, brain, cue };
  }

  it('does not speak while quiet, and tells its brain why', async () => {
    const { brain, emit, cue, calls } = brainWith(['{"action":"speak","say":"Tea?","topic":"break","note":"long stretch"}'], { quiet: () => true });
    await brain.start({ fresh: true });
    emit('awareness:event', tick);
    await settle(12);
    expect(String(calls('voice-beta:soul-think')[0].prompt)).toContain('they asked you to keep quiet');
    expect(cue).not.toHaveBeenCalled();
    expect(readThoughts('male_jarvis')).toMatchObject([{ kind: 'held', say: 'Tea?', topic: 'break' }]);
  });

  it('holds a turned-down topic, names it to its brain, and still speaks about others', async () => {
    const silenced = (k: string) => k === 'awareness:break';
    const a = brainWith(['{"action":"speak","say":"Stretch?","topic":"break"}'], { quiet: () => false, silenced });
    await a.brain.start({ fresh: true });
    a.emit('awareness:event', tick);
    await settle(12);
    expect(String(a.calls('voice-beta:soul-think')[0].prompt)).toContain('do not speak about them for now: taking a break');
    expect(a.cue).not.toHaveBeenCalled();
    resetAwarenessForTests();
    const b = brainWith(['{"action":"speak","say":"Need a hand?","topic":"work"}'], { quiet: () => false, silenced });
    await b.brain.start({ fresh: true });
    b.emit('awareness:event', tick);
    await settle(12);
    expect(b.cue).toHaveBeenCalledTimes(1);
    expect(lastNudge()?.kind).toBe('awareness:work');
  });

  it('"Not helpful" on the Thoughts page counts toward silencing that topic', async () => {
    addThought('male_jarvis', { t: NOW, kind: 'said', text: 'long stretch', say: 'Stretch?', topic: 'break' });
    const fb = fakeBridge({
      'voice-beta:get-config': { ok: true, characterId: null },
      'proactive:dismiss': { ok: true, suppressed: true, opened: true, until: NOW + 14 * 24 * HOUR },
    });
    render(<ThoughtsPage ipc={createIpcClient(fb.bridge)} onClose={() => {}} fallbackName="Jarvis" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Not helpful' }));
    expect(fb.invoke).toHaveBeenCalledWith('proactive:dismiss', { kind: 'awareness:break' });
    expect(await screen.findByText(/will not bring this kind up again/)).toBeTruthy();
    expect(readThoughts('male_jarvis')[0].outcome).toBe('dismissed');
    expect(screen.queryByRole('button', { name: 'Not helpful' })).toBeNull();
  });
});
