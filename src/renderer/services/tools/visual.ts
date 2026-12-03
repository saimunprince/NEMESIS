import { brief as short, fail, ok, type ToolSpec } from './types';
import { visualHubFor } from '../visual/hub';
import { MAX_BRIEF_CHARS } from '../visual/designer';

/**
 * `show_visual` → the Visual Hub. Answers as soon as the drawing has started (it takes up to a
 * minute); the page appears in the hub as it is written.
 */
export const showVisual: ToolSpec = {
  name: 'show_visual',
  description:
    'Draw a page on the Visual Hub, in the middle of the screen: an explainer, diagram, chart, comparison, timeline, plan or dashboard. ' +
    'Use it when seeing helps more than hearing, or when the user asks to see something. Put every fact the page needs into "brief" ' +
    '(numbers, names, steps, the look they asked for), in the user\'s language. Drawing takes up to a minute: say it is coming and keep talking. ' +
    'Set "change" to true to change the page on screen; then "brief" says only what to change.',
  parameters: {
    type: 'object',
    properties: {
      brief: { type: 'string', description: 'What the page shows, with all facts it needs.', maxLength: MAX_BRIEF_CHARS },
      title: { type: 'string', description: 'Optional short title.', maxLength: 120 },
      change: { type: 'boolean', description: 'true = change the page already on screen.' },
    },
    required: ['brief'],
  },
  async run(args, { ipc }) {
    const hub = visualHubFor(ipc);
    const res = await hub.request({ brief: String(args.brief), title: args.title ? String(args.title) : undefined, change: args.change === true, origin: 'brain' });
    if (!res.ok) return fail(`The visual could not be drawn: ${res.text} Tell the user plainly and answer in words instead; do not retry now.`, `Visual Hub: ${short(res.text, 60)}`);
    const what = res.changed ? 'The change to the page on screen is being drawn' : 'The page is being drawn';
    return ok(
      `${what} on the Visual Hub now; it appears there as it is written and takes up to a minute. Tell the user it is on its way. Do not call show_visual again for the same thing.`,
      res.changed ? 'Changing the visual' : `Drawing: ${short(String(args.title || args.brief), 60)}`,
    );
  },
};
