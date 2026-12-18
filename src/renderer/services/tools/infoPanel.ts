import { brief, fail, messageOf, ok, type ToolSpec } from './types';

const PANEL_ID = /^[A-Za-z0-9_-]{1,60}$/;

/**
 * `open_info_panel` → the app's info panel: a separate small window (electron/main.js
 * `open-info-panel`) that shows a title and Markdown text, with pictures and video
 * (features/windows/markdown.tsx; pictures fetched by main, services/panel-media.js). The same id
 * updates the same window. Pictures and video: idea from adewaskar/jarvis (MIT, (c) 2026 Aditya
 * Dewaskar), bridge/panels.mjs.
 */
export const openInfoPanel: ToolSpec = {
  name: 'open_info_panel',
  description:
    'Open a small separate window with text for the user to read: a list, steps, a recipe, a summary, a table. "content" is Markdown. ' +
    'Use it when detail is easier to read than to hear. The same panel_id updates the window that is already open. ' +
    'Pictures and video: a line that is only ![caption](https://…) shows that picture (the app fetches it; use only image addresses a tool result gave you, never guess one), ' +
    'and a line that is only a YouTube or Vimeo link plays that video in the panel. When a search came back with pictures or a video, show them: ' +
    'a few pictures beside the headlines beat headlines alone. At most 8 pictures.',
  parameters: {
    type: 'object',
    properties: {
      panel_id: { type: 'string', description: 'A short id for the window, letters, digits, - or _ (e.g. "recipe").', maxLength: 60 },
      title: { type: 'string', description: 'The window title.', maxLength: 120 },
      content: { type: 'string', description: 'The text, as Markdown.', maxLength: 20000 },
    },
    required: ['panel_id', 'title', 'content'],
  },
  async run(args, { ipc }) {
    const panelId = String(args.panel_id);
    if (!PANEL_ID.test(panelId)) return fail('"panel_id" may only use letters, digits, - and _.');
    const title = String(args.title);
    const res = await ipc.invoke('open-info-panel', { panelId, title, content: String(args.content), theme: 'cyan' });
    if (!res || res.ok === false || res.success === false) return fail(`The info panel did not open: ${messageOf(res, 'no answer')}. Tell the user and say it instead.`, 'Info panel did not open');
    return ok(`The info panel "${title}" is open on the user's screen.`, `Info panel: ${brief(title, 60)}`);
  },
};
