/**
 * A character switch asked for in the conversation ("switch to Jarvis", "gf role e jao").
 *
 * The `switch_character` tool calls `requestRecast` (the orb folds into a point of light,
 * features/character/CharacterSwitchFx.tsx), waits RECAST_FOLD_MS, puts the new character in use
 * (persona.ts `activate`: the orb is rebuilt in the new character's look while it is folded) and
 * calls `recastDone`. The orb then opens out in the new look with one ring. On `recastDone`,
 * hooks/useJarvis.ts lets the current reply finish, ends the call and opens it again, so the new
 * character answers with its own personality and voice, and has it greet the user. Works for every
 * character, ready-made or the user's own.
 * A switch from the Character page does not fire this: there the change waits for the next conversation.
 */

export const RECAST_EVENT = 'jarvis:character-recast';

/** Sent when the switch is done (the new character is in use). */
export const RECAST_DONE_EVENT = 'jarvis:character-recast-done';

/** The orb folding in, before the new character is put in use. */
export const RECAST_FOLD_MS = 900;
/** The orb opening out in the new look. */
export const RECAST_OPEN_MS = 1300;
/** The whole switch on screen. */
export const RECAST_FX_MS = RECAST_FOLD_MS + RECAST_OPEN_MS + 150;

export interface RecastDetail {
  fromName: string;
  fromGender: 'male' | 'female';
  toId: string;
  toName: string;
  toGender: 'male' | 'female';
}

/**
 * While a switch is under way the old character is still the one talking (its "Okay." after the tool):
 * its replies keep its name until the call is opened again (useJarvis calls releaseSpeaker).
 */
let heldSpeaker: string | null = null;
export function speakingAs(): string | null {
  return heldSpeaker;
}
export function releaseSpeaker(): void {
  heldSpeaker = null;
}

export function requestRecast(detail: RecastDetail): void {
  heldSpeaker = detail.fromName || null;
  try {
    window.dispatchEvent(new CustomEvent<RecastDetail>(RECAST_EVENT, { detail }));
  } catch {
    /* no window (tests of pure parts) */
  }
}

export function recastDone(detail: RecastDetail): void {
  try {
    window.dispatchEvent(new CustomEvent<RecastDetail>(RECAST_DONE_EVENT, { detail }));
  } catch {
    /* no window */
  }
}

function listen(name: string, fn: (detail: RecastDetail) => void): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<RecastDetail>).detail;
    if (detail && typeof detail.toId === 'string') fn(detail);
  };
  window.addEventListener(name, listener);
  return () => window.removeEventListener(name, listener);
}

/** The switch begins (the orb folds in). */
export const onRecast = (fn: (detail: RecastDetail) => void) => listen(RECAST_EVENT, fn);
/** The new character is in use (the call may open again). */
export const onRecastDone = (fn: (detail: RecastDetail) => void) => listen(RECAST_DONE_EVENT, fn);

/** The line the new character gets once the call is open again: it says hello in its own way. */
export function greetCue(toName: string): string {
  const name = toName.trim() || 'the new character';
  return (
    `The user just switched the character to you, ${name}. You are now ${name}, with your own personality and voice. ` +
    'Greet them in one short line, fully in character, in the language they were using. Do not talk about tools, settings or switching. ' +
    'All the characters share what they know: lines marked "[Name said:]" were said by that character, and you know them too. ' +
    'Do not bring those up by habit; only now and then, when something there is really interesting or useful right now, or when they ask.'
  );
}
