import { dismissKind, endQuiet, lastNudge, refreshProactive, startQuiet } from '../proactive';
import { brief, fail, ok, type ToolSpec } from './types';

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const WHY: Record<string, string> = {
  locked: 'Jarvis is locked, so nothing was changed.',
  unavailable: 'The quiet setting is not available right now.',
  not_saved: 'It could not be saved.',
};

/**
 * `quiet_mode` → proactive:* (ported from the owner's Zoya repo, zoya_quiet.py tools stay_quiet /
 * speak_again / quiet_status, and the dismissal signal of zoya_nudge_learning.py).
 */
export const quietMode: ToolSpec = {
  name: 'quiet_mode',
  description:
    'Jarvis keeping quiet on its own. action "start" when the user wants no suggestions, follow-up questions or alerts from you for a while ' +
    '("be quiet", "chup thako", "don\'t disturb me for 2 hours"): 6 hours unless they say how long (24 at most); it ends by itself, and you still answer when they talk to you. ' +
    'action "stop" when they want you back now ("you can talk again"). action "status" when they ask why you are silent or until when. ' +
    'action "not_helpful" when they turn down what you just brought up on your own ("stop suggesting that", "don\'t ask me that again"): ' +
    'three of those for the same kind within a week silence that kind for 14 days.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['start', 'stop', 'status', 'not_helpful'], description: 'What to do.' },
      hours: { type: 'number', minimum: 0.1, maximum: 24, description: 'For "start": how long, in hours (default 6).' },
      reason: { type: 'string', maxLength: 120, description: 'For "start": optional, in a few words ("meeting").' },
    },
    required: ['action'],
  },
  async run(args, { ipc }) {
    const action = String(args.action);
    if (action === 'start') {
      const hours = typeof args.hours === 'number' ? args.hours : undefined;
      const res = await startQuiet(ipc, { hours, reason: typeof args.reason === 'string' ? args.reason : '' });
      if (!res.ok) return fail(WHY[res.code] ?? 'Quiet could not be switched on.', 'Quiet not set');
      const until = res.quiet?.hush?.until;
      return ok(
        until
          ? `Quiet until ${hhmm(until)}: no suggestions, follow-up questions or normal alerts from you until then; urgent reminders still come through and you still answer when they talk to you. Tell them briefly, with the time.`
          : 'Quiet is on.',
        until ? `Quiet until ${hhmm(until)}` : 'Quiet on',
      );
    }
    if (action === 'stop') {
      const res = await endQuiet(ipc);
      if (!res.ok) return fail(WHY[res.code] ?? 'Quiet could not be ended.', 'Quiet not ended');
      return ok(res.quiet?.quiet ? `Your own quiet is over, but: ${res.quiet.text}` : 'Quiet is over; you may speak up on your own again.', 'Quiet ended');
    }
    if (action === 'status') {
      const state = await refreshProactive(ipc);
      if (!state?.quiet) return fail('The quiet state could not be read.', 'Quiet state unknown');
      return ok(state.quiet.text, brief(state.quiet.text));
    }
    if (action === 'not_helpful') {
      const last = lastNudge();
      if (!last) return fail('You have not brought anything up on your own in the last half hour, so there is nothing to turn down. Ask them what they mean.', 'Nothing to turn down');
      const res = await dismissKind(ipc, last.kind);
      if (!res.ok) return fail(WHY[res.code] ?? 'It could not be noted.', 'Not noted');
      return ok(
        res.opened && res.until
          ? `Noted. You will not bring this kind of thing up again until ${new Date(res.until).toLocaleDateString()} (they can allow it again in Settings → Notifications). Tell them briefly.`
          : 'Noted: they did not want that. Acknowledge it in a few words and move on.',
        res.opened ? 'Silenced for 14 days' : 'Noted: not helpful',
      );
    }
    return fail('Unknown action.', 'Unknown action');
  },
};
