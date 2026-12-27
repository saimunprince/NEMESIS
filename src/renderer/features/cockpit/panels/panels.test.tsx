import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setLanguage } from '../../../i18n';
import type { IpcClient } from '../../../services/ipc';
import { COCKPIT_BN, COCKPIT_EN, ck, percent, rate, size } from '../strings';
import { AccountsPanel, accountState } from './AccountsPanel';
import { AnswerPanel, answerStay } from './AnswerPanel';
import { ApprovalPanel } from './ApprovalPanel';
import { CoresPanel, coreBars, coreFloor } from './CoresPanel';
import { StepsPanel, stepsStay } from './StepsPanel';
import { NEARLY_FULL, StoragePanel } from './StoragePanel';
import { SystemPanel } from './SystemPanel';
import { VOICE_BARS, VoicePanel } from './VoicePanel';

const GB = 1024 ** 3;
const slot = { place: { x: 0, y: 0, width: 318, height: 240 }, still: true };

function fakeIpc(answers: Record<string, unknown>): IpcClient {
  return {
    available: true,
    invoke: (async (channel: string) => answers[channel] ?? { ok: false, code: 'no_bridge', message: '' }) as IpcClient['invoke'],
    on: (() => () => {}) as IpcClient['on'],
  } as IpcClient;
}

afterEach(() => {
  cleanup();
  setLanguage('en');
  vi.useRealTimers();
});

describe('cockpit words', () => {
  it('has a Bangla line for every English line, with the same blanks', () => {
    for (const key of Object.keys(COCKPIT_EN) as (keyof typeof COCKPIT_EN)[]) {
      expect(COCKPIT_BN[key], key).toBeTruthy();
      const blanks = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
      expect(blanks(COCKPIT_BN[key]), key).toBe(blanks(COCKPIT_EN[key]));
    }
  });

  it('formats sizes, rates and shares in three figures at most', () => {
    expect(size(0)).toBe('0 B');
    expect(size(4 * GB)).toBe('4 GB');
    expect(size(4.26 * GB)).toBe('4.3 GB');
    expect(size(118.4 * GB)).toBe('118 GB');
    expect(rate(2048)).toBe('2 KB/s');
    expect(percent(47.6)).toBe('48%');
  });

  it('uses Bangla digits in a Bangla interface', () => {
    setLanguage('bn');
    expect(percent(48)).toBe('৪৮%');
    expect(ck('connectedOf', { n: 2, m: 4 })).toBe('৪টির মধ্যে ২টি যুক্ত');
  });
});

describe('system panel', () => {
  it('shows each real reading and says "not reported" for what the PC does not tell', async () => {
    const ipc = fakeIpc({
      'system:readings': { ok: true, at: 1, cpu: { percent: 48, cores: [10, 20] }, memory: { totalBytes: 10 * GB, usedBytes: 7 * GB }, gpu: null, network: { online: true, downBytesPerSec: 2048, upBytesPerSec: null } },
    });
    render(<SystemPanel ipc={ipc} {...slot} />);
    expect(await screen.findByText('48%')).toBeTruthy();
    expect(screen.getByText('70%')).toBeTruthy();
    expect(screen.getByText('not reported')).toBeTruthy(); // graphics
    expect(screen.getByText('Down 2 KB/s')).toBeTruthy();
    expect(screen.getByText('Up not reported')).toBeTruthy();
    expect(screen.queryByText('Demo data')).toBeNull();
  });

  it('shows the system drive with its free space, amber when nearly full', async () => {
    const ipc = fakeIpc({
      'system:readings': { ok: true, at: 1, cpu: { percent: 10, cores: [10] }, memory: null, gpu: null, network: { online: false, downBytesPerSec: null, upBytesPerSec: null } },
      'system:drives': { ok: true, at: 1, drives: [{ name: 'C:', mount: 'C:\\', totalBytes: 100 * GB, freeBytes: 4 * GB }] },
    });
    render(<SystemPanel ipc={ipc} {...slot} />);
    expect(await screen.findByText('4 GB free')).toBeTruthy();
    expect(screen.getByText('Drive C').closest('.ck-row')?.getAttribute('data-tone')).toBe('amber');
    expect(screen.getByText('Offline')).toBeTruthy();
  });

  it('says so when the core is silent, and shows no numbers', async () => {
    render(<SystemPanel ipc={fakeIpc({})} {...slot} />);
    expect(await screen.findByText(COCKPIT_EN.coreSilent)).toBeTruthy();
    expect(screen.queryByRole('meter')).toBeNull();
  });

  it('carries the demo tag only when told the content is not real', async () => {
    render(<SystemPanel ipc={fakeIpc({})} demo="Demo data" {...slot} />);
    expect(screen.getByText('Demo data')).toBeTruthy();
  });
});

describe('cores panel', () => {
  it('draws one bar per core and sample, oldest first so the newest is in front', () => {
    const bars = coreBars([[10, 20, 30], [40, 50, 60]]);
    expect(bars).toHaveLength(6);
    expect(bars[0].key).toBe('0:0');
    expect(bars[0].near).toBe(0);
    expect(bars[5].near).toBe(1);
  });

  it('a core above 90% is amber, and the floor is drawn under any field', () => {
    const [cool, hot] = coreBars([[20, 95]]);
    expect(cool.hot).toBe(false);
    expect(hot.hot).toBe(true);
    expect(coreFloor(15)).toContain('M');
    expect(coreFloor(0)).toBe('');
  });

  it('skips a core that gave no reading and draws nothing from nothing', () => {
    expect(coreBars([[10, null, 30]])).toHaveLength(2);
    expect(coreBars([])).toEqual([]);
    expect(coreBars([[]])).toEqual([]);
  });

  it('a heavier core stands taller', () => {
    const top = (b: { front: string }) => Number(b.front.split(' ')[2].split(',')[1]);
    const [low, high] = coreBars([[10, 90]]);
    expect(top(high)).toBeLessThan(top(low));
  });

  it('names the thread count', async () => {
    const ipc = fakeIpc({ 'system:readings': { ok: true, at: 1, cpu: { percent: 5, cores: [1, 2, 3, 4] }, memory: null, gpu: null, network: { online: true, downBytesPerSec: null, upBytesPerSec: null } } });
    render(<CoresPanel ipc={ipc} {...slot} />);
    expect(await screen.findByText('4 threads')).toBeTruthy();
  });
});

describe('storage panel', () => {
  it('fills each column to the used share and marks a nearly full drive amber', async () => {
    const ipc = fakeIpc({
      'system:drives': { ok: true, at: 1, drives: [{ name: 'C:', mount: 'C:\\', totalBytes: 100 * GB, freeBytes: 4 * GB }, { name: 'D:', mount: 'D:\\', totalBytes: 100 * GB, freeBytes: 50 * GB }, { name: 'X:', mount: 'X:\\', totalBytes: 0, freeBytes: 0 }] },
    });
    render(<StoragePanel ipc={ipc} {...slot} />);
    const c = await screen.findByRole('meter', { name: 'C:' });
    expect(c.getAttribute('aria-valuenow')).toBe('96');
    expect(c.closest('li')?.getAttribute('data-tone')).toBe('amber');
    expect(screen.getByRole('meter', { name: 'D:' }).closest('li')?.getAttribute('data-tone')).toBeNull();
    expect(screen.queryByRole('meter', { name: 'X:' })).toBeNull(); // a drive with no size is not drawn
    expect(screen.getByText('54 GB free')).toBeTruthy();
    expect(NEARLY_FULL).toBeGreaterThan(0.9);
  });

  it('shows at most eight drives', async () => {
    const drives = Array.from({ length: 11 }, (_, i) => ({ name: `d${i}`, mount: `/m${i}`, totalBytes: 10 * GB, freeBytes: 5 * GB }));
    render(<StoragePanel ipc={fakeIpc({ 'system:drives': { ok: true, at: 1, drives } })} {...slot} />);
    await screen.findByRole('meter', { name: 'd0' });
    expect(screen.getAllByRole('meter')).toHaveLength(8);
  });

  it('says when no drive was reported', async () => {
    render(<StoragePanel ipc={fakeIpc({ 'system:drives': { ok: true, at: 1, drives: [] } })} {...slot} />);
    expect(await screen.findByText(COCKPIT_EN.noDrives)).toBeTruthy();
  });
});

describe('accounts panel', () => {
  const connector = (name: string, state: string, enabled = true) => ({ id: name, name, kind: 'remote', remote: true, policy: 'ask', enabled, tools: [], addedAt: 0, status: { state } });

  it('is lit only for a connection the last real request proved', () => {
    expect(accountState({ enabled: true, status: { state: 'connected', toolCount: 1, at: 0 } })).toBe('ok');
    expect(accountState({ enabled: true, status: { state: 'untested' } })).toBe('untested');
    expect(accountState({ enabled: true, status: { state: 'error', error: 'x', at: 0 } })).toBe('error');
    expect(accountState({ enabled: false, status: { state: 'connected', toolCount: 1, at: 0 } })).toBe('off');
  });

  it('counts only the proven ones', async () => {
    const ipc = fakeIpc({ 'connectors:list': { ok: true, max: 12, secureStorage: true, connectors: [connector('Mail', 'connected'), connector('Notes', 'error'), connector('Files', 'untested'), connector('Old', 'connected', false)] } });
    render(<AccountsPanel ipc={ipc} {...slot} />);
    expect(await screen.findByText('1 of 4 connected')).toBeTruthy();
    expect(screen.getByText('Notes').closest('li')?.getAttribute('data-state')).toBe('error');
    expect(screen.getByText('not working')).toBeTruthy();
  });

  it('says when nothing is connected', async () => {
    render(<AccountsPanel ipc={fakeIpc({ 'connectors:list': { ok: true, max: 12, secureStorage: true, connectors: [] } })} {...slot} />);
    expect(await screen.findByText(COCKPIT_EN.noAccounts)).toBeTruthy();
  });
});

describe('voice panel', () => {
  it('shows the microphone open only when told it is', () => {
    const { rerender } = render(<VoicePanel state="Idle" micOpen={false} live={false} {...slot} />);
    expect(screen.getByRole('img', { name: 'Microphone closed' })).toBeTruthy();
    rerender(<VoicePanel state="Listening" micOpen live={false} {...slot} />);
    expect(screen.getByRole('img', { name: 'Microphone open' }).getAttribute('data-open')).toBe('true');
    expect(screen.getByText('Listening')).toBeTruthy();
  });

  it('samples the level only while something sounds, and rests after', () => {
    vi.useFakeTimers();
    const level = vi.fn(() => 0.5);
    const { rerender, container } = render(<VoicePanel state="Idle" micOpen={false} live={false} level={level} {...slot} />);
    act(() => void vi.advanceTimersByTime(500));
    expect(level).not.toHaveBeenCalled();
    rerender(<VoicePanel state="Listening" micOpen live level={level} {...slot} />);
    act(() => void vi.advanceTimersByTime(1000));
    expect(level).toHaveBeenCalled();
    const bars = () => [...container.querySelectorAll<HTMLElement>('.ck-voice-bars i')];
    expect(bars()).toHaveLength(VOICE_BARS);
    // The newest sound is in the middle of the line.
    expect(bars()[VOICE_BARS / 2].style.height).toBe('52%');
    rerender(<VoicePanel state="Idle" micOpen={false} live={false} level={level} {...slot} />);
    expect(bars().every((b) => b.style.height === '4%')).toBe(true);
  });

  it('names the engine and why it is the fallback', () => {
    render(<VoicePanel state="Idle" micOpen={false} live={false} engine="Local" fallback="no connection" {...slot} />);
    expect(screen.getByText('Engine: Local (no connection)')).toBeTruthy();
  });
});

describe('answer, approval and steps', () => {
  it('an answer stays at least 14 seconds, longer for longer text', () => {
    expect(answerStay('')).toBe(14);
    expect(answerStay('x'.repeat(140))).toBe(24);
    expect(answerStay('', 30)).toBe(30);
  });

  it('an answer names its source', () => {
    render(<AnswerPanel title="Answer" body="Thursday at 3." source="your calendar" {...slot} />);
    expect(screen.getByText('Thursday at 3.')).toBeTruthy();
    expect(screen.getByText('Source: your calendar')).toBeTruthy();
  });

  it('an approval has no close mark and answers only through its two buttons', () => {
    const onApprove = vi.fn();
    const onDecline = vi.fn();
    render(<ApprovalPanel question="Delete 14 files?" detail="To the Recycle Bin." onApprove={onApprove} onDecline={onDecline} {...slot} />);
    expect(screen.getAllByRole('button')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    expect(onDecline).toHaveBeenCalledTimes(1);
    expect(onApprove).not.toHaveBeenCalled();
    expect(screen.getByText(COCKPIT_EN.approvalHow)).toBeTruthy();
  });

  it('approval buttons are dead while the question is still being shown', () => {
    const onApprove = vi.fn();
    render(<ApprovalPanel question="Send it?" waiting onApprove={onApprove} onDecline={() => {}} {...slot} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(onApprove).not.toHaveBeenCalled();
  });

  it('steps carry their state in words for a screen reader', () => {
    render(<StepsPanel status="halted" steps={[{ text: 'Open the folder', state: 'done' }, { text: 'File is locked', state: 'halt' }]} {...slot} />);
    expect(screen.getByText('Stopped at a problem')).toBeTruthy();
    expect(screen.getByText('File is locked').closest('li')?.getAttribute('data-state')).toBe('halt');
    expect(screen.getByText('(stopped here)', { exact: false })).toBeTruthy();
  });

  it('a finished task leaves after 6 seconds, a failed one after 14, a running one stays', () => {
    expect(stepsStay('done')).toBe(6);
    expect(stepsStay('halted')).toBe(14);
    expect(stepsStay('stopped')).toBe(14);
    expect(stepsStay('working')).toBeNull();
  });

  it('speaks Bangla in a Bangla interface', async () => {
    setLanguage('bn');
    render(<ApprovalPanel question="পাঠাব?" onApprove={() => {}} onDecline={() => {}} {...slot} />);
    expect(screen.getByRole('button', { name: 'অনুমোদন দাও' })).toBeTruthy();
    await waitFor(() => expect(screen.getByText('অনুমোদন')).toBeTruthy());
  });
});
