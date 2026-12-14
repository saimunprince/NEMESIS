import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../../i18n';
import { hhmm, quietSentence } from './strings';

const HOUR = 3600 * 1000;
const hours = (on: boolean, now = false) => ({ on, start: '22:00', end: '07:00', now });

describe('the sentence about quiet, in the interface language', () => {
  afterEach(() => setLanguage('en'));

  it('says the same thing in English as the main process does', () => {
    expect(quietSentence({ hush: null, quietHours: hours(false) })).toBe('I am not keeping quiet right now.');
    expect(quietSentence({ hush: null, quietHours: hours(true) })).toBe('I am not keeping quiet right now. Your quiet hours are 22:00 to 07:00.');
    expect(quietSentence({ hush: null, quietHours: hours(true, true) })).toContain('inside your quiet hours (22:00 to 07:00)');
    const until = Date.now() + 2 * HOUR;
    expect(quietSentence({ hush: { until, reason: '', leftMs: 2 * HOUR }, quietHours: hours(false) })).toContain(`until ${hhmm(until)} (about 2 h left)`);
    expect(quietSentence({ hush: { until, reason: 'meeting', leftMs: 20 * 60000 }, quietHours: hours(false) })).toContain('stay quiet (meeting), so');
    expect(quietSentence({ hush: { until, reason: 'meeting', leftMs: 20 * 60000 }, quietHours: hours(false) })).toContain('(about 20 min left)');
  });

  it('timed quiet wins over quiet hours, and a nearly finished one still says one minute', () => {
    const until = Date.now() + 1000;
    const text = quietSentence({ hush: { until, reason: '', leftMs: 1000 }, quietHours: hours(true, true) });
    expect(text).toContain('You asked me to stay quiet');
    expect(text).toContain('about 1 min left');
  });

  it('is Bangla in a Bangla interface, with the same times', () => {
    setLanguage('bn');
    const off = quietSentence({ hush: null, quietHours: hours(true) });
    expect(off).not.toMatch(/[A-Za-z]{3}/);
    expect(off).toContain('22:00');
    expect(off).toContain('07:00');
    const until = Date.now() + 3 * HOUR;
    const hush = quietSentence({ hush: { until, reason: 'meeting', leftMs: 3 * HOUR }, quietHours: hours(false) });
    expect(hush).toContain(hhmm(until));
    expect(hush).toContain('(meeting)');
    expect(hush.replace('meeting', '')).not.toMatch(/[A-Za-z]{3}/);
  });
});
