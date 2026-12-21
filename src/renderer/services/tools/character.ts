import { activate, activeCharacter, listCharacters, shownName, touchFor, type CharacterEntry, type Store } from '../persona';
import { RECAST_FOLD_MS, recastDone, releaseSpeaker, requestRecast } from '../recast';
import { brief, fail, ok, type ToolSpec } from './types';

/** Short words people use for the ready-made roles. */
const ALIASES: Record<string, string> = {
  gf: 'female_girlfriend',
  girlfriend: 'female_girlfriend',
  bf: 'male_boyfriend',
  boyfriend: 'male_boyfriend',
  bestie: 'female_bestie',
  'best friend': 'female_bestie',
  bro: 'male_bro',
  butler: 'male_jarvis',
  mentor: 'male_mentor',
  coach: 'male_mentor',
  partner: 'female_partner',
  assistant: 'female_assistant',
  listener: 'female_listener',
};

const fold = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function namesOf(entry: CharacterEntry, storage?: Store | null): string[] {
  const touch = touchFor(entry.id, storage);
  return [entry.id, entry.name, shownName(entry, touch), touch.name ?? ''].map(fold).filter(Boolean);
}

/** One character for what the user said, or why not. */
export function findByWords(words: string, storage?: Store | null): { entry: CharacterEntry } | { problem: 'none' | 'several'; matches: CharacterEntry[] } {
  const all = listCharacters(storage);
  const want = fold(words);
  if (!want) return { problem: 'none', matches: [] };
  const exact = all.filter((c) => namesOf(c, storage).includes(want));
  // A name the user gave (their own character, or a role they renamed) comes before a role's alias.
  if (exact.length === 1) return { entry: exact[0] };
  if (exact.length > 1) return { problem: 'several', matches: exact };
  const alias = ALIASES[want];
  const byAlias = alias ? all.find((c) => c.id === alias) : undefined;
  if (byAlias) return { entry: byAlias };
  const partial = all.filter((c) => namesOf(c, storage).some((n) => n.includes(want) || (want.length >= 4 && want.includes(n) && n.length >= 3)));
  if (partial.length === 1) return { entry: partial[0] };
  return { problem: partial.length > 1 ? 'several' : 'none', matches: partial };
}

function listLine(entry: CharacterEntry, activeId: string, storage?: Store | null): string {
  const name = shownName(entry, touchFor(entry.id, storage));
  const role = entry.builtIn && fold(name) !== fold(entry.name) ? ` (${entry.name})` : '';
  return `${name}${role}: ${entry.gender}, ${entry.tagline || 'own character'}${entry.id === activeId ? ' [in use now]' : ''}`;
}

/**
 * `switch_character`: put another of the user's characters in charge, in the middle of the conversation.
 * The call is opened again with the new character's personality and voice, with a short switch on screen
 * (services/recast.ts). Only characters that already exist; making or editing one stays on the Character page.
 */
export const switchCharacter: ToolSpec = {
  name: 'switch_character',
  description:
    'Switch who Jarvis is in this conversation to another of the user\'s saved characters (personality and voice). ' +
    'Use it when the user asks to change character or role: "switch to Jarvis", "be my girlfriend again", "gf role e jao", "bro mode", "character change koro". ' +
    'action "switch" with `who` = the character\'s name or role as they said it (Jarvis, Girlfriend, Bro, Mentor, Best Friend, a name they gave). ' +
    'action "list" when they ask which characters there are, or when you are not sure who they mean. ' +
    'After a switch answer with one or two words only: the conversation restarts in a moment and the new character greets them in its own voice. ' +
    'It does not create or edit characters (that is the Character page).',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['switch', 'list'], description: 'switch to a character, or list them.' },
      who: { type: 'string', maxLength: 60, description: 'For "switch": the character\'s name or role, as the user said it.' },
    },
    required: ['action'],
  },
  async run(args, { ipc }) {
    const current = activeCharacter();
    if (args.action === 'list') {
      const lines = listCharacters().map((c) => listLine(c, current.id));
      return ok(`The user's characters:\n${lines.join('\n')}`, `${lines.length} characters`);
    }
    if (args.action !== 'switch') return fail('Unknown action.', 'Unknown action');
    const who = typeof args.who === 'string' ? args.who : '';
    const found = findByWords(who);
    if ('problem' in found) {
      const choices = (found.matches.length ? found.matches : listCharacters()).map((c) => listLine(c, current.id)).join('\n');
      return fail(
        found.problem === 'several'
          ? `"${brief(who)}" fits more than one character. Ask which one they mean:\n${choices}`
          : `There is no character called "${brief(who)}". These are theirs:\n${choices}\nAsk which one they mean; a new one is made on the Character page.`,
        found.problem === 'several' ? 'Which character?' : 'No such character',
      );
    }
    const next = found.entry;
    const nextName = shownName(next, touchFor(next.id));
    if (next.id === current.id) return ok(`${nextName} is already in use: nothing changed. Tell them in a few words, in character.`, `Already ${nextName}`);
    const detail = {
      fromName: shownName(current, touchFor(current.id)),
      fromGender: current.gender,
      toId: next.id,
      toName: nextName,
      toGender: next.gender,
    };
    // The orb folds in first; the new look is put in while it is folded (services/recast.ts).
    requestRecast(detail);
    await new Promise((resolve) => setTimeout(resolve, RECAST_FOLD_MS));
    const res = await activate(ipc, next);
    if (!res.ok) {
      releaseSpeaker();
      const why = res.code === 'locked' ? 'Jarvis is locked or signed out' : res.message || 'it could not be saved';
      return fail(`The character was not switched: ${why}. Tell them briefly.`, 'Not switched');
    }
    recastDone(detail);
    return ok(
      `Switched to ${nextName}. Answer with one or two words only, in their language ("Okay.", "Thik ache."), nothing else: ` +
        `the conversation restarts in a moment and ${nextName} greets them in their own voice.`,
      `Switched to ${nextName}`,
    );
  },
};
