import { describe, expect, it } from 'vitest';
import { displayText, sameReply } from './displayText';

describe('reply text on screen', () => {
  it('drops voice directions and sound tags', () => {
    expect(displayText('[warm, gentle] জি স্যার, মনে রাখলাম।')).toBe('জি স্যার, মনে রাখলাম।');
    expect(displayText('[smiling] মনে রেখেছি, স্যার। আর কিছু?')).toBe('মনে রেখেছি, স্যার। আর কিছু?');
    expect(displayText('Sir... [sigh] that is a shame. [steady] I am here.')).toBe('Sir... that is a shame. I am here.');
    expect(displayText('Okay <sigh> fine')).toBe('Okay fine');
    expect(displayText('[chuckle]')).toBe('');
  });

  it('hides a direction that is still streaming in', () => {
    expect(displayText('Right away. [smil')).toBe('Right away.');
  });

  it('keeps ordinary text, comparisons and line breaks', () => {
    expect(displayText('2 < 3 and 5 > 4')).toBe('2 < 3 and 5 > 4');
    expect(displayText('First line.\nSecond line.')).toBe('First line.\nSecond line.');
  });

  it('compares replies on what is shown', () => {
    expect(sameReply('[warm] Sure, I will  remember it.', 'sure, i will remember it.')).toBe(true);
    expect(sameReply('Sure.', 'Done.')).toBe(false);
    expect(sameReply('[sigh]', '[sigh]')).toBe(false);
  });
});
