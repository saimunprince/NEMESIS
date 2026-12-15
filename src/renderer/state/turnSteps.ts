/**
 * The steps of the running turn, as the engine reported them (`jarvis-activity` working /
 * step_done). The chat keeps one line per tool; this keeps every call, so the stage can show
 * what the screen hands and the browser are doing, step by step.
 */
export interface TurnStep {
  id: string;
  tool: string;
  /** The engine's own line for the step ("Clicking", "Reading the web page"). */
  label: string;
  /** Where the step acts, read from the call's arguments. Empty when the call names no place. */
  target: string;
  live: boolean;
  ok?: boolean;
  ms?: number;
  /** The step works the screen through the computer tools (the engine's `mcp__computer__*`, its "screen work"). */
  screen?: boolean;
}

export const MAX_STEPS = 80;

/** The engine's screen tools (jarvis-voice safety.py SCREEN_PREFIX): the full name, before it is shortened. */
export const isScreenTool = (name: unknown): boolean => typeof name === 'string' && name.startsWith('mcp__computer__');

/** Tools that work the mouse, the keyboard, the screen or the built-in browser. */
const CONTROL = /^(screenshot|zoom|left_click|double_click|right_click|triple_click|mouse_move|left_click_drag|scroll|type|key|wait|take_screenshot|browse_[a-z]+)$/;
export const isControlStep = (tool: string): boolean => CONTROL.test(tool);

const clip = (text: string, max = 64): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const place = (value: unknown): string => {
  if (typeof value === 'string') return clip(value);
  if (Array.isArray(value) && value.length >= 2 && value.every((n) => typeof n === 'number')) return value.map((n) => Math.round(n as number)).join(', ');
  return '';
};

const hostOf = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  try {
    return new URL(value).host;
  } catch {
    return '';
  }
};

/**
 * One short line for where a step acts. Typed text is never shown, only its length: it can be a
 * password. A web address is cut to its host for the same reason.
 */
export function stepTarget(tool: string, args: unknown): string {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
  const a = args as Record<string, unknown>;
  if (tool === 'type' || tool === 'browse_type') {
    const where = place(a.target ?? a.selector ?? a.field);
    const typed = typeof a.text === 'string' ? `${[...a.text].length} characters` : '';
    return [where, typed].filter(Boolean).join(' · ');
  }
  if (tool === 'key' || tool === 'browse_press') {
    const keys = typeof a.text === 'string' ? a.text : typeof a.key === 'string' ? a.key : '';
    const repeat = typeof a.repeat === 'number' && a.repeat > 1 ? ` × ${a.repeat}` : '';
    return keys ? clip(keys, 40) + repeat : '';
  }
  if (tool === 'scroll' || tool === 'browse_scroll') {
    const dir = typeof a.scroll_direction === 'string' ? a.scroll_direction : typeof a.direction === 'string' ? a.direction : '';
    const amount = typeof a.scroll_amount === 'number' ? ` ${a.scroll_amount}` : '';
    return [`${dir}${amount}`.trim(), place(a.target)].filter(Boolean).join(' · ');
  }
  if (tool === 'left_click_drag') return [place(a.start_target), place(a.target)].filter(Boolean).join(' → ');
  if (tool === 'zoom' && Array.isArray(a.region) && a.region.length === 4) return `${place(a.region.slice(0, 2))} – ${place(a.region.slice(2))}`;
  if (tool === 'wait' && typeof a.duration === 'number') return `${a.duration} s`;
  return hostOf(a.url) || place(a.target ?? a.selector ?? a.element);
}

export function startStep(steps: readonly TurnStep[], step: Omit<TurnStep, 'live'>): TurnStep[] {
  const next: TurnStep = { ...step, live: true };
  const at = steps.findIndex((s) => s.id === step.id);
  if (at >= 0) return steps.map((s, i) => (i === at ? { ...s, ...next, target: next.target || s.target } : s));
  return [...steps, next].slice(-MAX_STEPS);
}

export function endStep(steps: readonly TurnStep[], id: string, ok: boolean, ms?: number): TurnStep[] {
  return steps.map((s) => (s.id === id ? { ...s, live: false, ok, ...(typeof ms === 'number' && ms >= 0 ? { ms } : null) } : s));
}

/** Steps still marked running when the turn ends did not finish. */
export function closeSteps(steps: readonly TurnStep[]): TurnStep[] {
  return steps.some((s) => s.live) ? steps.map((s) => (s.live ? { ...s, live: false, ok: false } : s)) : (steps as TurnStep[]);
}
