import type { DoctorCheck } from '../../types/ipc';
import { t, type MessageKey } from '../../i18n';
import type { Tone } from './logic';

/** The checks in groups, in the order they are shown (electron/services/doctor.js GROUPS). */
export const DOCTOR_GROUPS: readonly { id: 'basics' | 'voice' | 'brain' | 'data' | 'safety' | 'system'; ids: readonly DoctorCheck['id'][] }[] = [
  { id: 'basics', ids: ['key', 'microphone', 'wake_word', 'engine', 'database', 'disk', 'skills', 'tools', 'network', 'phone_cert', 'clock', 'last_crash'] },
  { id: 'voice', ids: ['engine_answers', 'runtimes', 'speech_models'] },
  { id: 'brain', ids: ['brain', 'brain_fallback'] },
  { id: 'data', ids: ['settings_files', 'secret_store', 'people', 'routines', 'reminders', 'connectors'] },
  { id: 'safety', ids: ['emergency_stop', 'sign_in', 'face_lock', 'local_only', 'update_key'] },
  { id: 'system', ids: ['startup', 'notifications', 'logs', 'problems', 'licenses'] },
];

/** Every check, in order (electron/services/doctor.js IDS). */
export const DOCTOR_IDS: readonly DoctorCheck['id'][] = DOCTOR_GROUPS.flatMap((g) => g.ids);

/** The microphone check: only the page can see audio devices. Labels are not read. */
export async function micCheck(devices: () => Promise<MediaDeviceInfo[]>): Promise<DoctorCheck> {
  try {
    const count = (await devices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications').length;
    return count > 0 ? { id: 'microphone', status: 'ok', code: 'mic_found', data: { count } } : { id: 'microphone', status: 'fail', code: 'mic_none' };
  } catch {
    return { id: 'microphone', status: 'skip', code: 'check_error' };
  }
}

/** Main's checks plus the microphone, in the fixed order. */
export function mergeChecks(main: DoctorCheck[], mic: DoctorCheck): DoctorCheck[] {
  const by = new Map([...main, mic].map((c) => [c.id, c]));
  return DOCTOR_IDS.map((id) => by.get(id) || { id, status: 'skip', code: 'check_error' });
}

/** The merged checks cut into their groups (a group with no check left is dropped). */
export function groupChecks(checks: DoctorCheck[]): { id: (typeof DOCTOR_GROUPS)[number]['id']; checks: DoctorCheck[] }[] {
  const by = new Map(checks.map((c) => [c.id, c]));
  return DOCTOR_GROUPS.map((g) => ({ id: g.id, checks: g.ids.map((id) => by.get(id)).filter((c): c is DoctorCheck => Boolean(c)) })).filter((g) => g.checks.length > 0);
}

export function doctorTone(status: DoctorCheck['status']): Tone {
  return status === 'ok' ? 'good' : status === 'warn' ? 'warn' : status === 'fail' ? 'bad' : 'dim';
}

/** The plain sentence for one check, in the interface language. */
export function doctorLine(c: DoctorCheck): string {
  const data: Record<string, string | number> = { ...(c.data || {}) };
  if (typeof data.kind === 'string') data.kind = t(`doctor.kind.${data.kind}` as MessageKey);
  if (typeof data.reason === 'string') data.reason = t(`doctor.reason.${data.reason}` as MessageKey);
  if (typeof data.brain === 'string') data.brain = t(`doctor.brain.${data.brain}` as MessageKey);
  if (typeof data.part === 'string') data.part = t(`doctor.part.${data.part}` as MessageKey);
  // "0 h ago" reads like a glitch: under an hour says so in words.
  const code = (c.code === 'crash_recent' || c.code === 'crash_old') && data.hours === 0 ? 'crash_justNow' : c.code;
  const key = `doctor.${code}`;
  // A count of one reads "1 notice", not "1 notices", where a singular line exists.
  if (data.n === 1) {
    const one = t(`${key}One` as MessageKey, data);
    if (one !== `${key}One`) return one;
  }
  const line = t(key as MessageKey, data);
  return line === key ? t('doctor.check_error') : line;
}

export function doctorSummary(checks: DoctorCheck[]): { tone: Tone; text: string } {
  const fail = checks.filter((c) => c.status === 'fail').length;
  const warn = checks.filter((c) => c.status === 'warn').length;
  if (fail) return { tone: 'bad', text: t('doctor.summary.fail', { n: fail }) };
  if (warn) return { tone: 'warn', text: t('doctor.summary.warn', { n: warn }) };
  return { tone: 'good', text: t('doctor.summary.ok') };
}
