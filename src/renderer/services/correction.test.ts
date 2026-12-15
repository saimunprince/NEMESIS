import { describe, expect, it } from 'vitest';
import { withoutCorrection } from './correction';
import { parseUiCommand } from './uiCommands';
import { parseQuickCommand } from './quickCommands';

// Plan D14: a correction said or typed right after a turn runs the corrected command, the same
// way every time, with no AI.
describe('a correction right after a turn', () => {
  it.each([
    ['no, I meant open skills', 'open skills'],
    ['No I meant open skills.', 'open skills.'],
    ['not that, open skills', 'open skills'],
    ['no, not that one, open skills', 'open skills'],
    ['I meant open skills', 'open skills'],
    ['sorry, I said open skills', 'open skills'],
    ['no, open skills', 'open skills'],
    ['no no open skills', 'open skills'],
    ['no, no, I meant open skills', 'open skills'],
    ['na, mane skills kholo', 'skills kholo'],
    ['eta na, skills kholo', 'skills kholo'],
    ['না, স্কিল খোলো', 'স্কিল খোলো'],
    ['ওটা না, স্কিল খোলো', 'স্কিল খোলো'],
  ])('"%s" is read as "%s"', (said, meant) => {
    expect(withoutCorrection(said)).toBe(meant);
  });

  it.each(['no music', 'not that', 'no', 'no, no', 'I meant', 'nothing to open', 'notes', 'undo that', 'nope'])('"%s" is left as it is', (line) => {
    expect(withoutCorrection(line)).toBe(line);
  });

  it('opens the screen they meant', () => {
    expect(parseUiCommand('no, I meant open skills')).toEqual({ screen: 'skills' });
    expect(parseUiCommand('not that, show my notes')).toEqual({ screen: 'notes' });
    expect(parseUiCommand('না, স্কিল খোলো')).toEqual({ screen: 'skills' });
    expect(parseUiCommand('no, go back')).toEqual({ screen: 'home' });
  });

  it('does the quick command they meant', () => {
    expect(parseQuickCommand('no, I meant volume down')).toEqual({ kind: 'key', id: 'volume_down', amount: 'few' });
    expect(parseQuickCommand('not that, open Gmail')).toEqual({ kind: 'site', id: 'gmail', name: 'Gmail' });
    expect(parseQuickCommand('না, আওয়াজ কমাও')).toEqual({ kind: 'key', id: 'volume_down', amount: 'few' });
  });

  it('leaves to the brain what is not a whole command, and every "undo"', () => {
    expect(parseUiCommand('no, I meant the memory of my trip to Sylhet')).toBeNull();
    expect(parseQuickCommand('not that')).toBeNull();
    expect(parseQuickCommand('undo that')).toBeNull();
    expect(parseQuickCommand('no, undo that')).toBeNull();
    expect(parseUiCommand('no music')).toBeNull();
  });
});
