import { parseQuickCommand, quickAction, quickCommandsOn } from '../quickCommands';
import { quickReply } from '../quickReply';
import type { ToolSpec } from './types';

/** What the tool answers when the line is not a quick command: the engine then gives it to the brain. */
export const NOT_QUICK = 'NOT_QUICK';

/**
 * `quick_command`: asked by the engine itself (not offered to the brain) for each short spoken
 * line. When the line is a quick command (services/quickCommands.ts) it is done here and the
 * answer comes back to be spoken, with no model call; otherwise the answer is NOT_QUICK. The same
 * matcher as for typed lines, so spoken and typed commands behave the same.
 */
export const quickCommand: ToolSpec = {
  name: 'quick_command',
  description: 'Asked by the engine: do this line at once if it is an everyday command.',
  parameters: { type: 'object', properties: { line: { type: 'string', maxLength: 120 } }, required: ['line'] },
  offered: false,
  async run(args, { ipc }) {
    const line = typeof args.line === 'string' ? args.line.slice(0, 120) : '';
    const quick = quickCommandsOn() ? parseQuickCommand(line) : null;
    if (!quick) return { ok: false, text: NOT_QUICK };
    const action = quickAction(quick);
    const done = action ? await ipc.invoke('quick:run', action) : { ok: true as const };
    const ok = Boolean(done && typeof done === 'object' && 'ok' in done && done.ok === true);
    return { ok: true, text: quickReply(quick, ok ? { ok: true } : { ok: false, code: (done as { code?: string })?.code || 'failed' }), summary: ok ? 'Quick command' : 'Quick command did not work' };
  },
};
