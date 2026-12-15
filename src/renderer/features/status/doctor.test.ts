import { describe, expect, it } from 'vitest';
import { DOCTOR_IDS, doctorLine, doctorSummary, doctorTone, mergeChecks, micCheck } from './doctor';
import type { DoctorCheck } from '../../types/ipc';

const dev = (kind: string, deviceId: string) => ({ kind, deviceId, label: '', groupId: '' }) as MediaDeviceInfo;

describe('self-check (page side)', () => {
  it('counts real microphones, not the default aliases', async () => {
    const c = await micCheck(async () => [dev('audioinput', 'default'), dev('audioinput', 'communications'), dev('audioinput', 'abc'), dev('audiooutput', 'x')]);
    expect(c).toEqual({ id: 'microphone', status: 'ok', code: 'mic_found', data: { count: 1 } });
    expect((await micCheck(async () => [dev('audiooutput', 'x')])).status).toBe('fail');
    expect((await micCheck(async () => { throw new Error('no'); })).status).toBe('skip');
  });

  it('puts the ten checks in the fixed order, filling any missing one', () => {
    const main: DoctorCheck[] = [{ id: 'disk', status: 'ok', code: 'disk_ok', data: { gb: 40 } }, { id: 'key', status: 'fail', code: 'key_missing' }];
    const out = mergeChecks(main, { id: 'microphone', status: 'ok', code: 'mic_found', data: { count: 2 } });
    expect(out.map((c) => c.id)).toEqual([...DOCTOR_IDS]);
    expect(out[0].code).toBe('key_missing');
    expect(out.find((c) => c.id === 'clock')?.code).toBe('check_error');
  });

  it('turns codes into plain sentences, with an unknown code read as "could not check"', () => {
    expect(doctorLine({ id: 'disk', status: 'ok', code: 'disk_ok', data: { gb: 40 } })).toBe('40 GB free.');
    expect(doctorLine({ id: 'last_crash', status: 'warn', code: 'crash_recent', data: { kind: 'window', hours: 2 } })).toBe('The window stopped 2 h ago.');
    expect(doctorLine({ id: 'wake_word', status: 'fail', code: 'wake_gave_up', data: { reason: 'microphone' } })).toContain('the microphone could not be opened');
    expect(doctorLine({ id: 'clock', status: 'skip', code: 'nonsense' })).toBe('Could not check.');
  });

  it('summary and tones', () => {
    expect(doctorTone('fail')).toBe('bad');
    expect(doctorTone('skip')).toBe('dim');
    expect(doctorSummary([{ id: 'key', status: 'ok', code: 'key_present' }]).text).toBe('All checks passed.');
    expect(doctorSummary([{ id: 'key', status: 'fail', code: 'key_missing' }, { id: 'disk', status: 'warn', code: 'disk_low' }]).tone).toBe('bad');
  });
});
