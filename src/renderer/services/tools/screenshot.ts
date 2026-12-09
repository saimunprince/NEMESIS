import { fail, messageOf, type ToolSpec } from './types';

const MAX_BASE64 = 6_000_000; // engine bridge.MAX_IMAGE_BASE64_CHARS

/** Extra words the main process sends with the picture: which screens it holds (electron/services/screen-shots.js). */
function noteOf(result: unknown): string {
  const note = result && typeof result === 'object' ? (result as { note?: unknown }).note : undefined;
  return typeof note === 'string' ? note.trim() : '';
}

/**
 * `take_screenshot` → desktop-screenshot: a compressed JPEG of every screen in one picture (as they
 * are arranged), or of one screen when `screen` is given. The text says which screens it holds.
 */
export const takeScreenshot: ToolSpec = {
  name: 'take_screenshot',
  description:
    "Look at the user's screen: takes one picture and shows it to you. With more than one monitor it shows every screen side by side, "
    + 'as they are arranged; give `screen` (1 is the main screen) for a sharper picture of one screen alone.',
  parameters: {
    type: 'object',
    properties: {
      screen: { type: 'integer', minimum: 1, maximum: 16, description: 'Leave out for every screen. A screen number for that screen alone.' },
    },
  },
  async run(args, { ipc }) {
    const screen = Number.isInteger(args.screen) ? (args.screen as number) : undefined;
    const result = await ipc.invoke('desktop-screenshot', screen === undefined ? {} : { screen });
    if (!('success' in result) || !result.success || typeof result.data !== 'string' || !result.data) {
      return fail(messageOf(result, 'The screenshot could not be taken.'), 'Screenshot failed');
    }
    if (result.data.length > MAX_BASE64) return fail('The screenshot was too large to send.', 'Screenshot too large');
    const size = result.resolution ? ` (${result.resolution.width}×${result.resolution.height})` : '';
    const note = noteOf(result);
    return {
      ok: true,
      text: `This is the user's screen right now${size}.${note ? ` ${note}` : ''}`,
      image: { data: result.data, mimeType: result.mimeType || 'image/jpeg' },
      summary: 'Took a screenshot',
    };
  },
};
