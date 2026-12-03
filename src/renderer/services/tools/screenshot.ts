import { fail, messageOf, type ToolSpec } from './types';

const MAX_BASE64 = 6_000_000; // engine bridge.MAX_IMAGE_BASE64_CHARS

/** `take_screenshot` → desktop-screenshot (a compressed JPEG of the main screen). */
export const takeScreenshot: ToolSpec = {
  name: 'take_screenshot',
  description: 'Look at the user\'s screen: takes one picture of the whole screen and shows it to you.',
  parameters: { type: 'object', properties: {} },
  async run(_args, { ipc }) {
    const result = await ipc.invoke('desktop-screenshot', {});
    if (!('success' in result) || !result.success || typeof result.data !== 'string' || !result.data) {
      return fail(messageOf(result, 'The screenshot could not be taken.'), 'Screenshot failed');
    }
    if (result.data.length > MAX_BASE64) return fail('The screenshot was too large to send.', 'Screenshot too large');
    const size = result.resolution ? ` (${result.resolution.width}×${result.resolution.height})` : '';
    return { ok: true, text: `This is the user's screen right now${size}.`, image: { data: result.data, mimeType: result.mimeType || 'image/jpeg' }, summary: 'Took a screenshot' };
  },
};
