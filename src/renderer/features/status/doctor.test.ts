import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DOCTOR_GROUPS, DOCTOR_IDS, doctorLine, doctorSummary, doctorTone, groupChecks, mergeChecks, micCheck } from './doctor';
import type { DoctorCheck } from '../../types/ipc';
import { enScreens } from '../../i18n/en-screens';
import { bnScreens } from '../../i18n/bn-screens';
import { setLanguage } from '../../i18n';
import { setAssistantName } from '../../i18n/name';

const here = fileURLToPath(import.meta.url).replace(/\\/g, '/');
/** electron/services/doctor.js, read as text: the ids and codes main can send. */
const mainSource = readFileSync(`${here.slice(0, here.lastIndexOf('/src/renderer/'))}/electron/services/doctor.js`, 'utf8');

afterEach(() => {
  setLanguage('en');
  setAssistantName('Jarvis');
});

const dev = (kind: string, deviceId: string) => ({ kind, deviceId, label: '', groupId: '' }) as MediaDeviceInfo;

describe('self-check (page side)', () => {
  it('counts real microphones, not the default aliases', async () => {
    const c = await micCheck(async () => [dev('audioinput', 'default'), dev('audioinput', 'communications'), dev('audioinput', 'abc'), dev('audiooutput', 'x')]);
    expect(c).toEqual({ id: 'microphone', status: 'ok', code: 'mic_found', data: { count: 1 } });
    expect((await micCheck(async () => [dev('audiooutput', 'x')])).status).toBe('fail');
    expect((await micCheck(async () => { throw new Error('no'); })).status).toBe('skip');
  });

  it('puts every check in the fixed order, filling any missing one', () => {
    const main: DoctorCheck[] = [{ id: 'disk', status: 'ok', code: 'disk_ok', data: { gb: 40 } }, { id: 'key', status: 'fail', code: 'key_missing' }];
    const out = mergeChecks(main, { id: 'microphone', status: 'ok', code: 'mic_found', data: { count: 2 } });
    expect(out.map((c) => c.id)).toEqual([...DOCTOR_IDS]);
    expect(out[0].code).toBe('key_missing');
    expect(out.find((c) => c.id === 'clock')?.code).toBe('check_error');
  });

  it('turns codes into plain sentences, with an unknown code read as "could not check"', () => {
    expect(doctorLine({ id: 'disk', status: 'ok', code: 'disk_ok', data: { gb: 40 } })).toBe('40 GB free.');
    expect(doctorLine({ id: 'last_crash', status: 'warn', code: 'crash_recent', data: { kind: 'window', hours: 2 } })).toBe('The window stopped 2 h ago.');
    expect(doctorLine({ id: 'last_crash', status: 'warn', code: 'crash_recent', data: { kind: 'app', hours: 0 } })).toBe('The app stopped less than an hour ago.');
    expect(doctorLine({ id: 'licenses', status: 'ok', code: 'licenses_ok', data: { n: 1 } })).toBe('1 notice shipped.');
    expect(doctorLine({ id: 'licenses', status: 'ok', code: 'licenses_ok', data: { n: 3 } })).toBe('3 notices shipped.');
    expect(doctorLine({ id: 'wake_word', status: 'fail', code: 'wake_gave_up', data: { reason: 'microphone' } })).toContain('the microphone could not be opened');
    expect(doctorLine({ id: 'clock', status: 'skip', code: 'nonsense' })).toBe('Could not check.');
  });

  it('summary and tones', () => {
    expect(doctorTone('fail')).toBe('bad');
    expect(doctorTone('skip')).toBe('dim');
    expect(doctorSummary([{ id: 'key', status: 'ok', code: 'key_present' }]).text).toBe('All checks passed.');
    expect(doctorSummary([{ id: 'key', status: 'fail', code: 'key_missing' }, { id: 'disk', status: 'warn', code: 'disk_low' }]).tone).toBe('bad');
  });

  it('has the same 33 checks as main, in the same groups and order, the first twelve unchanged', () => {
    expect(DOCTOR_IDS.slice(0, 12)).toEqual(['key', 'microphone', 'wake_word', 'engine', 'database', 'disk', 'skills', 'tools', 'network', 'phone_cert', 'clock', 'last_crash']);
    expect(DOCTOR_IDS).toHaveLength(33);
    expect(new Set(DOCTOR_IDS).size).toBe(DOCTOR_IDS.length);
    for (const g of DOCTOR_GROUPS) {
      const line = new RegExp(`\\b${g.id}: \\[([^\\]]*)\\]`).exec(mainSource);
      const ids = g.id === 'basics' ? /const BASIC_IDS = \[([^\]]*)\]/.exec(mainSource) : line;
      expect(ids, g.id).not.toBeNull();
      expect((ids as RegExpExecArray)[1].match(/'([a-z_]+)'/g)?.map((x) => x.slice(1, -1))).toEqual([...g.ids]);
    }
  });

  it('every check, group, code and filled-in word has a plain sentence in English and Bangla', () => {
    const codes = new Set([...mainSource.matchAll(/result\('[a-z_]+', '(?:ok|warn|fail|skip)', '([a-z_]+)'/g)].map((m) => m[1]));
    for (const m of mainSource.matchAll(/'(?:ok|warn|fail|skip)' : '(?:ok|warn|fail|skip)', '([a-z_]+)'|\? '([a-z_]+)' : '([a-z_]+)'/g)) for (const c of m.slice(1)) if (c && !['ok', 'warn', 'fail', 'skip'].includes(c)) codes.add(c);
    expect(codes.size).toBeGreaterThan(60);
    const keys = [
      ...DOCTOR_IDS.map((id) => `doctor.id.${id}`),
      ...DOCTOR_GROUPS.map((g) => `doctor.group.${g.id}`),
      ...[...codes].map((c) => `doctor.${c}`),
      ...['anthropic', 'gemini', 'groq', 'openrouter', 'ollama', 'cloud', 'unknown'].map((b) => `doctor.brain.${b}`),
      ...['voice', 'python', 'computer', 'wake', 'ears', 'voice_en', 'voice_bn', 'wake_model'].map((p) => `doctor.part.${p}`),
    ];
    const en = enScreens as Record<string, string>;
    const bn = bnScreens as Record<string, string>;
    for (const k of keys) {
      expect(en[k], k).toBeTruthy();
      expect(bn[k], k).toBeTruthy();
      expect(en[k], k).not.toMatch(/[a-z]+_[a-z]+|\.json|\bnull\b|\bundefined\b/);
    }
  });

  it('cuts the list into its groups, in order', () => {
    const merged = mergeChecks([{ id: 'brain', status: 'ok', code: 'brain_key', data: { brain: 'gemini' } }], { id: 'microphone', status: 'ok', code: 'mic_found', data: { count: 1 } });
    const groups = groupChecks(merged);
    expect(groups.map((g) => g.id)).toEqual(['basics', 'voice', 'brain', 'data', 'safety', 'system']);
    expect(groups.flatMap((g) => g.checks.map((c) => c.id))).toEqual([...DOCTOR_IDS]);
    expect(groupChecks([{ id: 'logs', status: 'ok', code: 'logs_ok', data: { mb: 2 } }]).map((g) => g.id)).toEqual(['system']);
  });

  it('fills in the brain and the missing part by name, in both languages', () => {
    expect(doctorLine({ id: 'brain', status: 'ok', code: 'brain_key', data: { brain: 'anthropic' } })).toBe('Claude: its key is saved.');
    expect(doctorLine({ id: 'brain_fallback', status: 'warn', code: 'fallback_some', data: { ready: 1, total: 2, brain: 'gemini' } })).toContain('Gemini is not');
    expect(doctorLine({ id: 'runtimes', status: 'fail', code: 'runtimes_missing', data: { part: 'python', n: 1 } })).toContain('the built-in Python');
    expect(doctorLine({ id: 'speech_models', status: 'warn', code: 'models_missing_cloud', data: { part: 'voice_bn', n: 1 } })).toContain('the offline Bangla voice');
    expect(doctorLine({ id: 'logs', status: 'ok', code: 'logs_ok', data: { mb: 12.5 } })).toBe('12.5 MB.');
    setLanguage('bn');
    expect(doctorLine({ id: 'problems', status: 'warn', code: 'problems_some', data: { n: 3 } })).toContain('৩টি'); // Bangla digits in a Bangla interface
    expect(doctorLine({ id: 'brain', status: 'ok', code: 'brain_key', data: { brain: 'gemini' } })).toContain('Gemini');
  });

  it('the assistant name in the new sentences follows the chosen name', () => {
    setAssistantName('Nova');
    expect(doctorLine({ id: 'runtimes', status: 'fail', code: 'runtimes_missing', data: { part: 'voice', n: 1 } })).toContain('Reinstall Nova');
    expect(doctorLine({ id: 'engine_answers', status: 'fail', code: 'answers_no' })).not.toContain('Jarvis');
  });
});

describe('wake word paused (production readiness 5A)', () => {
  it('says paused and why, in words', () => {
    expect(doctorLine({ id: 'wake_word', status: 'warn', code: 'wake_paused', data: { reason: 'no_pack' } })).toBe('Paused: the offline speech pack is not installed (Settings > Voice).');
    expect(doctorLine({ id: 'wake_word', status: 'warn', code: 'wake_paused', data: { reason: 'local_only' } })).toContain('Local-only');
  });
});
