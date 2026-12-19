import { dateFormat, t } from '../i18n';
import type { QuickCommand } from './quickCommands';

/** What Jarvis says after a quick command: what was done, or plainly why it was not. */
export function quickReply(command: QuickCommand, result: { ok: true; name?: string } | { ok: false; code: string }, now: Date = new Date()): string {
  if (command.kind === 'time') return t('quick.time', { time: dateFormat({ hour: 'numeric', minute: '2-digit' }).format(now) });
  if (command.kind === 'date') return t('quick.date', { date: dateFormat({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(now) });
  if (!result.ok) {
    if (result.code === 'locked') return t('quick.locked');
    if (result.code === 'no_keyboard') return t('quick.noKeyboard');
    if (command.kind === 'lock') return result.code === 'unsupported' ? t('quick.lockUnsupported') : t('quick.failedLock');
    return command.kind === 'key' ? t('quick.failedKey') : t('quick.failed', { name: command.name });
  }
  if (command.kind === 'key') return t(`quick.${command.id}`);
  // The lock was asked of the system; whether the screen is locked now is not seen from here.
  if (command.kind === 'lock') return t('quick.lock');
  // A site is handed to the browser: asked, not seen loaded (verified completion, remediation P1).
  if (command.kind === 'site') return t('quick.openingSite', { name: command.name });
  // The app really opened (on Linux the desktop's own one, "COSMIC Text Editor" for "Notepad").
  return t('quick.opened', { name: ('name' in result && result.name) || command.name });
}
