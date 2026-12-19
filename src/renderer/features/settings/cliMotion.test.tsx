// docs/ROAMIES_IDEAS_PLAN.md R13 (commands from a second start: the Settings group) and R17
// (reduced motion: the switch, following the system, and the orb that keeps moving).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import {
  GENTLE_FRAME_MS, GENTLE_PACE, GENTLE_SWING, MOTION_EVENT, followSystemMotion, motionPace, motionPreference, reducedMotion,
  setFollowSystemMotion, setMotionPreference,
} from '../../services/motion';
import { coreFrameGap, coreSteps, frameInterval } from '../../components/Core';
import { BUDGETS } from '../../services/quality';
import { CLI_MOTION_BN, CLI_MOTION_EN } from './cliMotionStrings';
import { CommandLineGroup } from './CommandLineGroup';
import { InterfaceSection } from './InterfaceSection';

const realMatchMedia = window.matchMedia;
function systemAsksLessMotion(on: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: on && query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.motion;
});
afterEach(() => {
  cleanup();
  window.matchMedia = realMatchMedia;
});

const COMMANDS = [
  { name: 'talk', flag: '--talk', available: true },
  { name: 'ask', flag: '--ask', available: false },
  { name: 'area', flag: '--area', available: false },
  { name: 'show', flag: '--show', available: true },
  { name: 'stop', flag: '--stop', available: true },
];

describe('R17 reduced motion', () => {
  it('is off by default; follows the system unless the user turns that off', () => {
    systemAsksLessMotion(false);
    expect(motionPreference()).toBe(false);
    expect(followSystemMotion()).toBe(true);
    expect(reducedMotion()).toBe(false);
    systemAsksLessMotion(true);
    expect(reducedMotion()).toBe(true);
    setFollowSystemMotion(false);
    expect(followSystemMotion()).toBe(false);
    expect(reducedMotion()).toBe(false);
    setMotionPreference(true);
    expect(reducedMotion()).toBe(true);
  });

  it('slows the orb but never stops it', () => {
    systemAsksLessMotion(false);
    expect(motionPace()).toBe(1);
    setMotionPreference(true);
    expect(motionPace()).toBe(GENTLE_PACE);
    expect(GENTLE_PACE).toBeGreaterThan(0);
    expect(GENTLE_PACE).toBeLessThan(1);
    expect(GENTLE_SWING).toBeGreaterThan(0);
    expect(GENTLE_SWING).toBeLessThan(1);
  });

  it('the 2D core keeps drawing under reduced motion, never faster than the gentle cap', () => {
    for (const state of ['idle', 'thinking', 'speaking', 'offline'] as const) {
      for (const focused of [true, false]) {
        const gap = coreFrameGap(state, focused, BUDGETS.balanced, true);
        expect(gap).toBeGreaterThanOrEqual(GENTLE_FRAME_MS);
        expect(gap).toBeLessThan(1000); // still an animation, not a still picture
        expect(coreFrameGap(state, focused, BUDGETS.balanced, false)).toBe(frameInterval(state, focused, BUDGETS.balanced));
      }
    }
  });

  it('the 2D core slows its movement, not how soon a new state or voice level shows', () => {
    for (const ms of [16, 33, 50, 100]) {
      const normal = coreSteps(ms, false);
      const gentle = coreSteps(ms, true);
      expect(gentle.follow).toBe(normal.follow);
      expect(normal.motion).toBe(normal.follow);
      expect(gentle.motion).toBeCloseTo(normal.follow * GENTLE_PACE, 10);
    }
    expect(coreSteps(5000, true).follow).toBe(0.1);
    expect(coreSteps(-3, false).follow).toBe(0);
    // Time for the state glide (k = step * 3) and the mic level (step * 12) to get half way, as
    // Core.draw() runs them: normal at 30 frames a second, reduced at its own frame gap.
    const toHalf = (frameMs: number, gentle: boolean, rate: number) => {
      let v = 0;
      let ms = 0;
      while (v < 0.5) {
        v += (1 - v) * Math.min(1, coreSteps(frameMs, gentle).follow * rate);
        ms += frameMs;
      }
      return ms;
    };
    for (const rate of [3, 12, 14]) {
      const normal = toHalf(1000 / 30, false, rate);
      const reduced = toHalf(GENTLE_FRAME_MS, true, rate);
      // At most one reduced frame later than normal (fewer frames, same speed).
      expect(reduced).toBeLessThanOrEqual(normal + GENTLE_FRAME_MS);
    }
  });

  it('the page flag carries only the user switch and changes announce themselves', () => {
    const heard = vi.fn();
    window.addEventListener(MOTION_EVENT, heard);
    systemAsksLessMotion(true);
    setFollowSystemMotion(true);
    expect(document.documentElement.dataset.motion).toBeUndefined();
    setMotionPreference(true);
    expect(document.documentElement.dataset.motion).toBe('reduced');
    setMotionPreference(false);
    expect(document.documentElement.dataset.motion).toBeUndefined();
    expect(heard).toHaveBeenCalledTimes(3);
    window.removeEventListener(MOTION_EVENT, heard);
  });

  it('Settings › Interface has both switches; reduce is off and usable even while the system asks', async () => {
    systemAsksLessMotion(true);
    const { bridge } = fakeBridge({});
    render(<InterfaceSection ipc={createIpcClient(bridge)} />);
    const reduce = screen.getByRole('checkbox', { name: 'Reduce motion' }) as HTMLInputElement;
    const follow = screen.getByRole('checkbox', { name: CLI_MOTION_EN['motion.follow'] }) as HTMLInputElement;
    expect(reduce.checked).toBe(false);
    expect(reduce.disabled).toBe(false);
    expect(follow.checked).toBe(true);
    expect(screen.getByText(CLI_MOTION_EN['motion.systemOn'])).toBeTruthy();
    expect(screen.getByText(CLI_MOTION_EN['motion.hint'])).toBeTruthy();
    await userEvent.click(follow);
    expect(follow.checked).toBe(false);
    expect(followSystemMotion()).toBe(false);
    expect(screen.queryByText(CLI_MOTION_EN['motion.systemOn'])).toBeNull();
    await userEvent.click(reduce);
    expect(motionPreference()).toBe(true);
  });

  it('never says the orb stops', () => {
    for (const text of [CLI_MOTION_EN['motion.hint'], CLI_MOTION_EN['motion.followHint']]) expect(text).not.toMatch(/holds? still|stands? still|stops? moving/i);
  });
});

describe('R13 commands from a second start: Settings', () => {
  it('shows the switch off, the five commands, and Linux steps on Linux', async () => {
    let enabled = false;
    const { bridge, invoke } = fakeBridge({
      'cli-commands:get-state': () => ({ enabled, program: '/opt/Jarvis/jarvis', commands: COMMANDS }),
      'cli-commands:set-enabled': (on: unknown) => {
        enabled = on === true;
        return { ok: true, state: { enabled, program: '/opt/Jarvis/jarvis', commands: COMMANDS } };
      },
      'platform:capabilities': { ok: true, os: 'linux', capabilities: {} },
    });
    render(<CommandLineGroup ipc={createIpcClient(bridge)} />);
    const toggle = (await screen.findByRole('checkbox', { name: CLI_MOTION_EN['cli.label'] })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    for (const c of COMMANDS) expect(screen.getByText(`/opt/Jarvis/jarvis ${c.flag}`)).toBeTruthy();
    expect(await screen.findByText(CLI_MOTION_EN['cli.linuxGnome'])).toBeTruthy();
    // The packages that are really built: deb and Arch put "jarvis" on the PATH, tar.gz does not. No AppImage.
    expect(screen.getByText(CLI_MOTION_EN['cli.linuxPath'])).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/AppImage/i);
    expect(screen.getByText(CLI_MOTION_EN['cli.linuxKde'])).toBeTruthy();
    // Not yet built here: said plainly, not pretended.
    expect(document.querySelector('[data-command="ask"]')?.textContent).toContain(CLI_MOTION_EN['cli.notHere']);
    expect(document.querySelector('[data-command="talk"]')?.textContent).not.toContain(CLI_MOTION_EN['cli.notHere']);
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(invoke).toHaveBeenCalledWith('cli-commands:set-enabled', true);
  });

  it('elsewhere shows one plain line instead of the Linux steps, with the real program path', async () => {
    const exe = 'C:\\Users\\A B\\AppData\\Local\\Programs\\Jarvis\\Jarvis.exe';
    const { bridge } = fakeBridge({
      'cli-commands:get-state': { enabled: false, program: exe, commands: COMMANDS },
      'platform:capabilities': { ok: true, os: 'windows', capabilities: {} },
    });
    render(<CommandLineGroup ipc={createIpcClient(bridge)} />);
    expect(await screen.findByText(CLI_MOTION_EN['cli.otherBody'])).toBeTruthy();
    expect(screen.queryByText(CLI_MOTION_EN['cli.linuxGnome'])).toBeNull();
    // A path with a space is quoted, as it must be typed; no bare "jarvis" that is not on the PATH.
    expect(screen.getByText(`"${exe}" --talk`)).toBeTruthy();
    expect(screen.queryByText('jarvis --talk')).toBeNull();
  });

  it('without an installed program (development) shows a placeholder, not a command that would not run', async () => {
    for (const os of ['linux', 'windows']) {
      const { bridge } = fakeBridge({
        'cli-commands:get-state': { enabled: false, program: null, commands: COMMANDS },
        'platform:capabilities': { ok: true, os, capabilities: {} },
      });
      render(<CommandLineGroup ipc={createIpcClient(bridge)} />);
      expect(await screen.findByText(`${CLI_MOTION_EN['cli.program']} --stop`)).toBeTruthy();
      expect(screen.queryByText('jarvis --stop')).toBeNull();
      cleanup();
    }
  });

  it('a refused save leaves the switch where it was and says so', async () => {
    const { bridge } = fakeBridge({
      'cli-commands:get-state': { enabled: false, commands: COMMANDS },
      'cli-commands:set-enabled': { ok: false, code: 'not_saved', state: { enabled: false, commands: COMMANDS } },
    });
    render(<CommandLineGroup ipc={createIpcClient(bridge)} />);
    const toggle = (await screen.findByRole('checkbox', { name: CLI_MOTION_EN['cli.label'] })) as HTMLInputElement;
    await userEvent.click(toggle);
    await waitFor(() => expect(screen.getByText(CLI_MOTION_EN['cli.failed'])).toBeTruthy());
    expect(toggle.checked).toBe(false);
  });

  it('a failed read shows an error instead of a wrong state', async () => {
    const { bridge } = fakeBridge({ 'cli-commands:get-state': { ok: false, code: 'no_bridge' } });
    render(<CommandLineGroup ipc={createIpcClient(bridge)} />);
    expect(await screen.findByText(CLI_MOTION_EN['cli.failed'])).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('has every string in Bangla too', () => {
    expect(Object.keys(CLI_MOTION_BN).sort()).toEqual(Object.keys(CLI_MOTION_EN).sort());
    for (const text of Object.values(CLI_MOTION_BN)) expect(text.length).toBeGreaterThan(0);
  });
});
