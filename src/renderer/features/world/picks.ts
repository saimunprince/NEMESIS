import { dayKey } from '../../services/world/brief';

/**
 * Daily picks: how often the brief may be written in a day. With Awareness on it is written once
 * a day without asking (when this page is open); by hand it can be refreshed a few times. The
 * numbers are the classic interface's own. Each run uses the user's brain quota, hence the limits.
 */

/** Automatic tries a day (the second is for a first try that failed). */
export const AUTO_RUNS_A_DAY = 2;
/** "Get fresh picks" by hand, a day. */
export const MANUAL_RUNS_A_DAY = 3;
/** After a failed run the next automatic try waits this long. */
export const RETRY_AFTER_MS = 30 * 60_000;

export interface PicksCount {
  day: string;
  auto: number;
  manual: number;
  failedAt?: number;
}

const KEY = 'jarvis-next:world-picks';

function safeLocal(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Today's count (a new day starts from nothing). */
export function loadPicks(now: Date, storage: Pick<Storage, 'getItem'> | null = safeLocal()): PicksCount {
  const fresh: PicksCount = { day: dayKey(now), auto: 0, manual: 0 };
  try {
    const data = JSON.parse(storage?.getItem(KEY) || 'null') as Partial<PicksCount> | null;
    if (!data || data.day !== fresh.day) return fresh;
    return { day: fresh.day, auto: Number(data.auto) || 0, manual: Number(data.manual) || 0, failedAt: typeof data.failedAt === 'number' ? data.failedAt : undefined };
  } catch {
    return fresh;
  }
}

export function savePicks(count: PicksCount, storage: Pick<Storage, 'setItem'> | null = safeLocal()): void {
  try {
    storage?.setItem(KEY, JSON.stringify(count));
  } catch {
    /* not kept */
  }
}

/** Refreshes by hand still open today. */
export function manualLeft(count: PicksCount): number {
  return Math.max(0, MANUAL_RUNS_A_DAY - count.manual);
}

/**
 * Should today's picks be written now, without the user asking? Only with Awareness on, when
 * there is no brief for today yet, Jarvis knows something about the user, the window is in view,
 * the day's automatic tries are not used up and a failed try is not too recent.
 */
export function autoDue(input: { awareness: boolean; hasBrief: boolean; knowsUser: boolean; visible: boolean; count: PicksCount; now: number }): boolean {
  const { awareness, hasBrief, knowsUser, visible, count, now } = input;
  if (!awareness || hasBrief || !knowsUser || !visible) return false;
  if (count.auto >= AUTO_RUNS_A_DAY) return false;
  return !(count.failedAt && now - count.failedAt < RETRY_AFTER_MS);
}
