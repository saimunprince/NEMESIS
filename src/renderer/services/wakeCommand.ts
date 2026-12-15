/**
 * Plan S5: "Jarvis, open my mail" in one breath. When the wake listener hears words after the
 * name (its online recogniser reports them as `command`), they go to the brain as the first line
 * of the conversation, so the person does not wait for the window and say it again.
 *
 * Off by default (a switch under Settings > Voice > Wake word). The offline listener hears only
 * the name, so there it changes nothing. A wake with no words after the name sends nothing to the
 * brain: a false wake never starts a paid model call by itself.
 */
const KEY = 'jarvis-next:wake-command';

export function wakeCommandEnabled(): boolean {
  try {
    return window.localStorage.getItem(KEY) === 'on';
  } catch {
    return false;
  }
}

export function setWakeCommandEnabled(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(KEY, 'on');
    else window.localStorage.removeItem(KEY);
  } catch {
    /* private storage: not kept */
  }
}

/** The words said after the name, cleaned; '' when there are none worth sending. */
export function wakeCommandOf(message: unknown): string {
  const raw = message && typeof message === 'object' ? (message as { command?: unknown }).command : '';
  const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
  // One stray word ("uh", "hi") is not a command.
  return text.split(' ').filter(Boolean).length >= 2 ? text : '';
}
