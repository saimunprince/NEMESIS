import { fail, type ToolSpec } from './types';

/**
 * Tools that need a part of the screen this interface does not have yet. They are not offered to
 * the brain (so its instructions do not lean on them), but if it calls one anyway it gets an honest
 * answer straight away instead of waiting for a time-out.
 */
function notHere(name: string, what: string): ToolSpec {
  return {
    name,
    description: `${what} (not available in this interface yet).`,
    parameters: { type: 'object', properties: {} },
    offered: false,
    async run() {
      return fail(`${name} is not available in this interface yet: ${what.toLowerCase()} needs the classic interface. Tell the user plainly and answer in words instead.`, `${what}: not available here yet`);
    },
  };
}

export const showVisual = notHere('show_visual', 'The Visual Hub');
export const openInfoPanel = notHere('open_info_panel', 'The info panel');
