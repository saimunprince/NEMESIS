import type { DoctorCheck } from '../../types/ipc';
import { t, type MessageKey } from '../../i18n';
import type { Tone } from './logic';

/** The order the eleven checks are shown in (electron/services/doctor.js IDS). */
export const DOCTOR_IDS: readonly DoctorCheck['id'][] = ['key', 'microphone', 'wake_word', 'engine', 'database', 'disk', 'skills', 'network', 'phone_cert', 'clock', 'last_crash'];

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

export function doctorTone(status: DoctorCheck['status']): Tone {
  return status === 'ok' ? 'good' : status === 'warn' ? 'warn' : status === 'fail' ? 'bad' : 'dim';
}

/** The plain sentence for one check, in the interface language. */
export function doctorLine(c: DoctorCheck): string {
  const data: Record<string, string | number> = { ...(c.data || {}) };
  if (typeof data.kind === 'string') data.kind = t(`doctor.kind.${data.kind}` as MessageKey);
  if (typeof data.reason === 'string') data.reason = t(`doctor.reason.${data.reason}` as MessageKey);
  const key = `doctor.${c.code}`;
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
