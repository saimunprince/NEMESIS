import { fail, messageOf, ok, type ToolSpec } from './types';

const MAX_READ = 20_000;

/** `clipboard_read` → clipboard-read (text only; the engine wraps it as untrusted data). */
export const clipboardRead: ToolSpec = {
  name: 'clipboard_read',
  description: 'Read the text the user has copied, when they refer to "this", "what I copied" or ask you to work on copied text.',
  parameters: { type: 'object', properties: {} },
  async run(_args, { ipc }) {
    const result = await ipc.invoke('clipboard-read');
    if ('error' in result && result.error) return fail(`The clipboard could not be read: ${result.error}`, 'Clipboard not read');
    const text = typeof (result as { text?: unknown }).text === 'string' ? (result as { text: string }).text : '';
    if (!text.trim()) return ok('The clipboard has no text in it.', 'Clipboard is empty');
    const cut = text.length > MAX_READ ? `${text.slice(0, MAX_READ)}\n(cut: ${text.length - MAX_READ} more characters)` : text;
    return ok(cut, `Read ${text.length} characters from the clipboard`);
  },
};

/** `clipboard_write` → clipboard-write (text only). */
export const clipboardWrite: ToolSpec = {
  name: 'clipboard_write',
  description: 'Copy text to the user\'s clipboard so they can paste it somewhere.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'The exact text to copy.', maxLength: 50000 },
    },
    required: ['text'],
  },
  async run(args, { ipc }) {
    const text = String(args.text);
    const result = await ipc.invoke('clipboard-write', { text });
    if ('success' in result && result.success) return ok('Copied to the clipboard.', `Copied ${text.length} characters`);
    return fail(messageOf(result, 'The text could not be copied.'), 'Copy failed');
  },
};
