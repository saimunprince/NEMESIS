/**
 * The living wallpaper's small decisions, kept apart from the page so they can be tested:
 * how often it draws, how heavy the scene is, where the screens are, and what the clock says.
 */
import type { CoreState } from '../../state/coreState';
import type { Quality } from '../../services/quality';
import { GENTLE_FRAME_MS } from '../../services/motion';
import type { UiLanguage } from '../../i18n';
import type { WallpaperDisplay } from './protocol';

/** States in which something is happening; the rest are rest. */
const BUSY: readonly CoreState[] = ['starting', 'listening', 'transcribing', 'thinking', 'memory', 'vision', 'tool', 'speaking'];

/** Frames per second. A wallpaper is on all day: it never runs at the display's full rate. */
export const WALLPAPER_FPS = { calm: 24, busy: 30, batteryCalm: 10, batteryBusy: 20 } as const;
/** Audio levels older than this are silence (the main window stopped sending them). */
export const LEVEL_STALE_MS = 500;

/** How much of the audio level reaches the orb: a wallpaper brightens a little when Jarvis talks, it does not flash. */
export const LEVEL_GAIN = 0.45;

/**
 * The least time between two frames, in ms. Reduced motion (plan R17) keeps the orb moving, slowly
 * (the scene's clock runs slower), and draws it at most 1000 / GENTLE_FRAME_MS times a second.
 */
export function frameGap(core: CoreState, battery: boolean, reduced: boolean): number {
  const busy = BUSY.includes(core);
  const fps = battery ? (busy ? WALLPAPER_FPS.batteryBusy : WALLPAPER_FPS.batteryCalm) : busy ? WALLPAPER_FPS.busy : WALLPAPER_FPS.calm;
  return reduced ? Math.max(GENTLE_FRAME_MS, 1000 / fps) : 1000 / fps;
}

/** The scene's weight: the lightest one on battery, and never the heaviest. */
export function sceneQuality(battery: boolean, chosen: Quality): Quality {
  return battery || chosen === 'lightweight' ? 'lightweight' : 'balanced';
}

/** The pixel-ratio cap: the canvas is most of a screen, so it is drawn a little under full sharpness. */
export function sceneDpr(battery: boolean): number {
  return battery ? 1 : 1.25;
}

export interface Screens {
  /** The screen Jarvis's world is drawn on (the primary one), or null: use the whole window. */
  stage: WallpaperDisplay | null;
  others: WallpaperDisplay[];
}

const isDisplay = (d: unknown): d is WallpaperDisplay => {
  const x = d as WallpaperDisplay | null;
  return Boolean(x) && [x!.x, x!.y, x!.width, x!.height].every((n) => Number.isFinite(n)) && x!.width > 0 && x!.height > 0;
};

export function screensOf(displays: unknown): Screens {
  const list = Array.isArray(displays) ? displays.filter(isDisplay) : [];
  const stage = list.find((d) => d.primary) ?? list[0] ?? null;
  return { stage, others: list.filter((d) => d !== stage) };
}

const pct = (v: number) => `${Math.round(v * 10000) / 100}%`;

/** A screen's place in the window, as CSS. */
export function placeOf(d: WallpaperDisplay): { left: string; top: string; width: string; height: string } {
  return { left: pct(d.x), top: pct(d.y), width: pct(d.width), height: pct(d.height) };
}

export interface Clock {
  /** Hours and minutes as this PC writes them. */
  time: string;
  /** AM / PM where the PC uses a 12-hour clock, else empty. */
  period: string;
  day: string;
  iso: string;
}

export function clockOf(date: Date, lang: UiLanguage): Clock {
  const locale = lang === 'bn' ? 'bn-BD' : undefined;
  const parts = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).formatToParts(date);
  return {
    time: parts
      .filter((p) => p.type !== 'dayPeriod')
      .map((p) => p.value)
      .join('')
      .trim(),
    period: parts.find((p) => p.type === 'dayPeriod')?.value ?? '',
    day: new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }).format(date),
    iso: date.toISOString(),
  };
}

/** Until the minute turns over (and a little, so the new minute is surely there). */
export function msToNextMinute(date: Date): number {
  return 60_000 - (date.getSeconds() * 1000 + date.getMilliseconds()) + 40;
}
