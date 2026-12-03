import { brief, fail, messageOf, ok, type ToolSpec } from './types';

/** `send_notification` → send-notification (a Windows notification from Jarvis). */
export const sendNotification: ToolSpec = {
  name: 'send_notification',
  description: 'Show a Windows notification to the user, for something they should see even when Jarvis is not in front.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'A short title.', maxLength: 80 },
      body: { type: 'string', description: 'The message.', maxLength: 300 },
    },
    required: ['title'],
  },
  async run(args, { ipc }) {
    const title = String(args.title);
    const result = await ipc.invoke('send-notification', { title, body: String(args.body ?? '') });
    if ('success' in result && result.success) return ok('The notification was shown.', `Notified: ${brief(title, 60)}`);
    return fail(messageOf(result, 'The notification could not be shown.'), 'Notification failed');
  },
};
