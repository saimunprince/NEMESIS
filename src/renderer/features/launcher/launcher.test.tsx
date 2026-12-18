import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Launcher, filterCommands, type LauncherCommand } from './Launcher';
import { TONES, setSfxEnabled, sfx, sfxEnabled, sfxForState } from '../../services/sfx';

const make = (run = vi.fn()): LauncherCommand[] => [
  { id: 'memory', label: 'Open Memory', group: 'Page', run },
  { id: 'notes', label: 'Open Notes', group: 'Page', run: vi.fn() },
  { id: 'stop', label: 'Stop all', group: 'Safety', run: vi.fn() },
];

describe('the command launcher', () => {
  it('filters by every word typed, in any order', () => {
    expect(filterCommands(make(), 'mem open').map((c) => c.id)).toEqual(['memory']);
    expect(filterCommands(make(), 'page').map((c) => c.id)).toEqual(['memory', 'notes']);
    expect(filterCommands(make(), 'zzz')).toEqual([]);
    expect(filterCommands(make(), '  ')).toHaveLength(3);
  });

  it('runs the chosen command with the keyboard and closes', () => {
    const commands = make();
    const onClose = vi.fn();
    render(<Launcher commands={commands} onClose={onClose} />);
    const input = screen.getByRole('combobox', { name: 'Command' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: /Open Notes/ }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(commands[1].run).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('says so when nothing matches, and Escape closes without running', () => {
    const run = vi.fn();
    const onClose = vi.fn();
    render(<Launcher commands={make(run)} onClose={onClose} />);
    const input = screen.getByRole('combobox', { name: 'Command' });
    fireEvent.change(input, { target: { value: 'nothing like this' } });
    expect(screen.getByText('No matching command')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(run).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('interface sounds', () => {
  it('are on until switched off, the choice is kept, and off means silent', () => {
    localStorage.removeItem('jarvis-next:sfx');
    expect(sfxEnabled()).toBe(true);
    setSfxEnabled(false);
    expect(sfxEnabled()).toBe(false);
    expect(localStorage.getItem('jarvis-next:sfx')).toBe('0');
    expect(sfx('done')).toBe(false);
    setSfxEnabled(true);
    expect(sfxEnabled()).toBe(true);
    localStorage.removeItem('jarvis-next:sfx');
  });

  it('have a tone for real events only', () => {
    expect(sfxForState('completed', 'speaking')).toBe('done');
    expect(sfxForState('approval', 'tool')).toBe('approval');
    expect(sfxForState('error', 'thinking')).toBe('warn');
    expect(sfxForState('listening', 'idle')).toBe('listen');
    expect(sfxForState('listening', 'transcribing')).toBeNull();
    expect(sfxForState('idle', 'completed')).toBeNull();
    expect(sfxForState('thinking', 'thinking')).toBeNull();
    expect(Object.keys(TONES).sort()).toEqual(['alarm', 'approval', 'boot', 'click', 'done', 'hover', 'listen', 'send', 'toggle', 'tool', 'warn']);
  });
});
