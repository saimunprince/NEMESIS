import { ACCENT_DEFAULT_MINUTES, ACCENT_MAX_MINUTES, THEMES, clearAccent, setAccent, setTheme, shownAccent, shownTheme, type ThemeId } from '../theme';
import { reducedMotion } from '../motion';
import { fail, ok, type ToolSpec } from './types';

const EFFECTS = ['glitch', 'pulse', 'scan', 'shake', 'flash'] as const;
const EFFECT_MS = 900;
let effectTimer: ReturnType<typeof setTimeout> | undefined;

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const hex = (rgb: readonly number[]) => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
const THEME_IDS = THEMES.map((t) => t.id);

/**
 * `change_look`: Jarvis changing how his own interface looks (services/theme.ts).
 *
 * Idea from adewaskar/jarvis (MIT, (c) 2026 Aditya Dewaskar), bridge/ui.mjs: the assistant's
 * `ui_theme` / `ui_reset` tools, and the point that the description is what teaches the model WHEN
 * a change is worth making. Written for this app's four themes and its accent layer; the clone's
 * reactor, orbit and layout tools have no counterpart here.
 */
export const changeLook: ToolSpec = {
  name: 'change_look',
  description:
    "Change how Jarvis's own interface looks. " +
    'action "accent": lay one colour over the whole interface (the orb, borders, labels), e.g. "red", "#ff2d2d", "teal". ' +
    'Do it when they ask ("make it red", "lal kore dao") or, rarely, when the colour means something: red because a check came back bad, ' +
    'deep blue late at night. It ends by itself after `minutes` (default 120); end it sooner with "reset" when the moment is over. ' +
    'action "theme": switch to one of the saved colour themes (default, hacker = green, cyberpunk = pink and cyan, danger = red); it stays until changed. ' +
    'action "effect": one short screen effect (glitch, pulse, scan, shake, flash), under a second, for a moment that earns it ("glitch it", an alarm, a reveal); never twice in a row for no reason. ' +
    'action "reset": back to the theme without an accent. action "status": what is shown now. ' +
    'Do not redecorate for no reason, and do not announce a change at length: they can see the screen.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['accent', 'theme', 'effect', 'reset', 'status'], description: 'What to do.' },
      color: { type: 'string', maxLength: 40, description: 'For "accent": a colour name, #rrggbb, rgb(…) or hsl(…).' },
      theme: { type: 'string', enum: THEME_IDS, description: 'For "theme": which theme.' },
      effect: { type: 'string', enum: [...EFFECTS], description: 'For "effect": which one.' },
      minutes: { type: 'number', minimum: 1, maximum: ACCENT_MAX_MINUTES, description: `For "accent": how long it stays (default ${ACCENT_DEFAULT_MINUTES}).` },
    },
    required: ['action'],
  },
  async run(args, { now }) {
    const action = String(args.action);
    if (action === 'accent') {
      const minutes = typeof args.minutes === 'number' ? args.minutes : ACCENT_DEFAULT_MINUTES;
      const shown = setAccent(args.color, minutes, now());
      if (!shown) return fail(`"${String(args.color ?? '')}" is not a colour I can show. Use a colour name (red, teal, purple …) or #rrggbb.`, 'Colour not understood');
      return ok(`The interface is ${hex(shown.rgb)} now, until ${hhmm(shown.until)}. Say it in a few words at most.`, `Accent ${hex(shown.rgb)}`);
    }
    if (action === 'theme') {
      const id = String(args.theme ?? '') as ThemeId;
      if (!THEME_IDS.includes(id)) return fail(`Pick one of: ${THEME_IDS.join(', ')}.`, 'Unknown theme');
      setTheme(id);
      return ok(`The ${id} theme is on (saved; it stays until changed).`, `Theme: ${id}`);
    }
    if (action === 'effect') {
      const fx = String(args.effect ?? '');
      if (!(EFFECTS as readonly string[]).includes(fx)) return fail(`Pick one of: ${EFFECTS.join(', ')}.`, 'Unknown effect');
      if (reducedMotion()) return ok('Effects are off because reduced motion is on; nothing was shown.', 'Effect skipped');
      const root = document.documentElement;
      clearTimeout(effectTimer);
      delete root.dataset.fx;
      void root.offsetWidth; // restart the animation when the same effect comes twice
      root.dataset.fx = fx;
      effectTimer = setTimeout(() => delete root.dataset.fx, EFFECT_MS);
      return ok(`The ${fx} effect played. Do not describe it.`, `Effect: ${fx}`);
    }
    if (action === 'reset') {
      const had = shownAccent();
      clearAccent();
      return ok(had ? `The accent is gone; the ${shownTheme()} theme's own colours are back.` : `There was no accent; the ${shownTheme()} theme is on.`, 'Look reset');
    }
    if (action === 'status') {
      const accent = shownAccent();
      return ok(`Theme: ${shownTheme()}. ${accent ? `Accent: ${hex(accent)}.` : 'No accent.'}`, 'Look');
    }
    return fail('Unknown action.', 'Unknown action');
  },
};
