import { brief, fail, messageOf, ok, type ToolSpec } from './types';

interface Playing {
  title?: string;
  channel?: string;
  platform?: string;
}

const describe = (p: Playing | undefined) => (p?.title ? `"${p.title}"${p.channel ? ` by ${p.channel}` : ''}${p.platform ? ` on ${p.platform}` : ''}` : 'it');

/** `play_media` → media:play (finds the video and opens it in the user's browser). */
export const playMedia: ToolSpec = {
  name: 'play_media',
  description:
    'Play a song or video in the user\'s browser. Give what to play as "query" (a song, an artist, a topic) or a video link as "url". ' +
    'mode "latest" opens a person\'s or topic\'s newest videos; platform picks TikTok or Instagram when they ask for those.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What to play.', maxLength: 200 },
      url: { type: 'string', description: 'A video link to open instead.', maxLength: 500 },
      mode: { type: 'string', enum: ['play', 'latest'], description: 'play (default) or latest.' },
      platform: { type: 'string', enum: ['youtube', 'tiktok', 'instagram'], description: 'Where to look (default YouTube).' },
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

/** `media_control` → media:control (pause / resume / next / previous, or pick a number from the last list). */
export const mediaControl: ToolSpec = {
  name: 'media_control',
  description: 'Control what is playing in the browser: pause, resume, next, previous, or pick a number from the last list of videos.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['pause', 'resume', 'next', 'previous', 'pick'], description: 'What to do.' },
      number: { type: 'integer', description: 'Which item of the last list (pick).', minimum: 1, maximum: 50 },
    },
    required: ['action'],
  },
  async run(args, { ipc }) {
    if (args.action === 'pick' && args.number === undefined) return fail('"number" is required for pick.');
    const result = await ipc.invoke('media:control', { action: String(args.action), ...(args.number !== undefined ? { number: Number(args.number) } : null) });
    if (!result.ok) return fail(messageOf(result, 'The browser did not take the command.'), 'Media control failed');
    const text = typeof result.result === 'string' ? result.result : 'Done.';
    return ok(text, brief(text, 60));
  },
};
