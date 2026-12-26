import { brief, fail, messageOf, ok, type ToolSpec } from './types';

interface Playing {
  title?: string;
  channel?: string;
  platform?: string;
}

const describe = (p: Playing | undefined) => (p?.title ? `"${p.title}"${p.channel ? ` by ${p.channel}` : ''}${p.platform ? ` on ${p.platform}` : ''}` : 'it');

/** Tool `play_media`: asks the main process (IPC media:play) to look the clip up and open it in the default browser. */
export const playMedia: ToolSpec = {
  name: 'play_media',
  description:
    'Opens music or a video for the user in their own browser. Pass "query" with a song, artist or subject to look for, or "url" with a direct video link. ' +
    'Set mode to "latest" for the most recent uploads of a creator or subject, and set platform only when they want TikTok or Instagram.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Song, artist or subject to look for.', maxLength: 200 },
      url: { type: 'string', description: 'Direct video link, used in place of a search.', maxLength: 500 },
      mode: { type: 'string', description: 'Either play (the default) or latest.', enum: ['play', 'latest'] },
      platform: { type: 'string', description: 'Site to search; YouTube unless they say otherwise.', enum: ['youtube', 'tiktok', 'instagram'] },
    },
  },
  async run(args, { ipc }) {
    if (!args.query && !args.url) return fail('Give a "query" (what to play) or a "url".');
    const result = await ipc.invoke('media:play', {
      ...(args.query ? { query: String(args.query) } : null),
      ...(args.url ? { url: String(args.url) } : null),
      ...(args.mode ? { mode: String(args.mode) } : null),
      ...(args.platform ? { platform: String(args.platform) } : null),
    });
    if (!result.ok) return fail(messageOf(result, 'Nothing could be played.'), 'Could not play it');
    const playing = result.playing as Playing | undefined;
    const list = Array.isArray(result.list) && result.list.length
      ? `\nNewest:\n${(result.list as Array<Playing & { n: number }>).map((it) => `${it.n}. ${it.title ?? ''}`).join('\n')}`
      : '';
    const notice = typeof result.notice === 'string' && result.notice ? `\n${result.notice}` : '';
    // media:play hands the link to the browser (shell.openExternal) and cannot see the page play:
    // `checked: false` makes the engine say a claim of it as asked, not done (verify_done.py).
    return {
      ...ok(`Handed ${describe(playing)} to their browser to open.${notice}${list}`, `Playing: ${brief(playing?.title || String(args.query || 'video'), 60)}`),
      checked: false,
    };
  },
};

/** Tool `media_control`: IPC media:control, steering the browser player or choosing an entry from the newest list. */
export const mediaControl: ToolSpec = {
  name: 'media_control',
  description: 'Steers the browser playback: pause it, resume it, skip to next or back to previous, or choose an entry by its number from the most recent video list.',
  parameters: {
    type: 'object',
    required: ['action'],
    properties: {
      action: { type: 'string', description: 'The playback step to take.', enum: ['pause', 'resume', 'next', 'previous', 'pick'] },
      number: { type: 'integer', description: 'For pick: the position in that list.', minimum: 1, maximum: 50 },
    },
  },
  async run(args, { ipc }) {
    if (args.action === 'pick' && args.number === undefined) return fail('"number" is required for pick.');
    const result = await ipc.invoke('media:control', { action: String(args.action), ...(args.number !== undefined ? { number: Number(args.number) } : null) });
    if (!result.ok) return fail(messageOf(result, 'The browser did not take the command.'), 'Media control failed');
    const text = typeof result.result === 'string' ? result.result : 'Done.';
    return ok(text, brief(text, 60));
  },
};
