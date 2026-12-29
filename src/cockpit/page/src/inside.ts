// The cockpit as a window of the core itself (its preload then says where the core is). What the core has of its own is left to it: its
// settings and records are the real ones, so the cockpit's stand-ins, its samples and the PC actions the core keeps for itself aren't offered.
export const Inside = typeof window !== 'undefined' && !!window.cockpit?.link;
/** The pages that are the cockpit's own, also beside a real core. */
const Own = new Set(['say', 'protocols', 'briefing', 'week', 'scan', 'guards', 'focus', 'clock', 'trends', 'letters', 'blackbox', 'vault', 'calendar', 'missions', 'goals', 'habits', 'money', 'journal', 'snippets', 'sketch', 'problems']);
export const pageHere = (id: string) => !Inside || Own.has(id);
const Kept = new Set(['files', 'media', 'clipboard', 'windows', 'programs', 'link']);
/** Whether a window of this PC is offered. */
export const windowHere = (id: string) => !Inside || !Kept.has(id) || id !== 'link' && !!window.cockpit?.pc;
/** Samples show what a window looks like where there is no core yet. */
export const Samples = new Set(['show.knowledge', 'show.steps', 'show.research', 'show.system', 'show.screen', 'show.guide', 'show.answer', 'show.ask', 'show.warn', 'listen', 'speak', 'work', 'open.knowledge', 'open.research', 'open.steps', 'open.system', 'open.answer', 'open.approval', 'open.guide',
  // the language is the core's setting; it draws its own orb, and closing this window doesn't quit it
  'eye.original', 'eye.deepLook', 'holo', 'exit', 'lang.toggle']);
