import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';
import type { CharacterEntry, Gender } from '../../services/persona';

/**
 * Words shown for the ready-made characters in the interface's language: their one-line taglines,
 * their tags, and the sample names in the Name field. The characters' stored data stays as it is
 * (English, shared with the classic interface); a character the user made keeps its own words.
 * The app's tables (i18n/*.ts) win as soon as they carry a key; until then the words come from
 * here (scratchpad design-left-i18n.tsv has the same rows).
 */
export const PRESET_EN = {
  'char.tagline.female_girlfriend': 'Flirty, teasing & romantic',
  'char.tagline.female_partner': 'Loyal, caring life partner',
  'char.tagline.female_bestie': 'Fun, honest & always hyping you',
  'char.tagline.female_assistant': 'Sharp chief-of-staff energy',
  'char.tagline.female_listener': 'Calm, caring, judgement-free',
  'char.tagline.male_jarvis': 'Composed AI butler with dry wit',
  'char.tagline.male_boyfriend': 'Protective, charming & romantic',
  'char.tagline.male_bro': 'Banter, roasts & straight talk',
  'char.tagline.male_mentor': 'Wise coach for business & life',
  'char.tagline.female_soulmate': 'Warm, curious and playful',
  'char.tag.Flirty': 'Flirty',
  'char.tag.Romantic': 'Romantic',
  'char.tag.Playful': 'Playful',
  'char.tag.Caring': 'Caring',
  'char.tag.Loyal': 'Loyal',
  'char.tag.Homely': 'Homely',
  'char.tag.Fun': 'Fun',
  'char.tag.Honest': 'Honest',
  'char.tag.Gossip': 'Gossip',
  'char.tag.Efficient': 'Efficient',
  'char.tag.Polished': 'Polished',
  'char.tag.Focused': 'Focused',
  'char.tag.Calm': 'Calm',
  'char.tag.Empathy': 'Empathy',
  'char.tag.Support': 'Support',
  'char.tag.Elegant': 'Elegant',
  'char.tag.Witty': 'Witty',
  'char.tag.Charming': 'Charming',
  'char.tag.Protective': 'Protective',
  'char.tag.Funny': 'Funny',
  'char.tag.Real': 'Real',
  'char.tag.Wise': 'Wise',
  'char.tag.Direct': 'Direct',
  'char.tag.Growth': 'Growth',
  'char.tag.Warm': 'Warm',
  'char.tag.Curious': 'Curious',
  'char.nameExampleFemale': 'e.g. Mira, Zara, Shanti',
  'char.nameExampleMale': 'e.g. Rayan, Arif, Kabir',
  'char.nameEmptyJarvis': 'Left empty, it answers to the name Jarvis.',
} as const;

export type PresetKey = keyof typeof PRESET_EN;

export const PRESET_BN: Record<PresetKey, string> = {
  'char.tagline.female_girlfriend': 'দুষ্টু-মিষ্টি, খুনসুটি আর রোমান্টিক',
  'char.tagline.female_partner': 'বিশ্বস্ত, যত্নশীল জীবনসঙ্গী',
  'char.tagline.female_bestie': 'মজার, সৎ, সবসময় উৎসাহ দেয়',
  'char.tagline.female_assistant': 'চৌকস, চিফ-অফ-স্টাফের মতো দক্ষ',
  'char.tagline.female_listener': 'শান্ত, যত্নশীল, কোনো বিচার নেই',
  'char.tagline.male_jarvis': 'স্থির-শান্ত এআই বাটলার, সূক্ষ্ম রসবোধে',
  'char.tagline.male_boyfriend': 'আগলে রাখে, মন কাড়ে, রোমান্টিক',
  'char.tagline.male_bro': 'আড্ডা, খোঁচা আর সোজাসাপ্টা কথা',
  'char.tagline.male_mentor': 'ব্যবসা ও জীবনের জ্ঞানী কোচ',
  'char.tagline.female_soulmate': 'উষ্ণ, কৌতূহলী আর হাসিখুশি',
  'char.tag.Flirty': 'দুষ্টু-মিষ্টি',
  'char.tag.Romantic': 'রোমান্টিক',
  'char.tag.Playful': 'হাসিখুশি',
  'char.tag.Caring': 'যত্নশীল',
  'char.tag.Loyal': 'বিশ্বস্ত',
  'char.tag.Homely': 'ঘরোয়া',
  'char.tag.Fun': 'মজার',
  'char.tag.Honest': 'সৎ',
  'char.tag.Gossip': 'গল্পবাজ',
  'char.tag.Efficient': 'দক্ষ',
  'char.tag.Polished': 'পরিপাটি',
  'char.tag.Focused': 'মনোযোগী',
  'char.tag.Calm': 'শান্ত',
  'char.tag.Empathy': 'সহমর্মী',
  'char.tag.Support': 'ভরসা',
  'char.tag.Elegant': 'রুচিশীল',
  'char.tag.Witty': 'রসিক',
  'char.tag.Charming': 'মন কাড়ে',
  'char.tag.Protective': 'আগলে রাখে',
  'char.tag.Funny': 'মজাদার',
  'char.tag.Real': 'খাঁটি',
  'char.tag.Wise': 'জ্ঞানী',
  'char.tag.Direct': 'সোজাসাপ্টা',
  'char.tag.Growth': 'উন্নতি',
  'char.tag.Warm': 'উষ্ণ',
  'char.tag.Curious': 'কৌতূহলী',
  'char.nameExampleFemale': 'যেমন: মীরা, জারা, শান্তি',
  'char.nameExampleMale': 'যেমন: রায়ান, আরিফ, কবির',
  'char.nameEmptyJarvis': 'খালি রাখলে সে নিজের নাম বলবে "জার্ভিস"।',
};

export function presetText(key: PresetKey): string {
  if (key in english) return t(key as unknown as MessageKey);
  return withName((language() === 'bn' ? PRESET_BN : PRESET_EN)[key] ?? PRESET_EN[key]);
}

/** The one line under a character: a ready-made one's tagline in the interface's language, else the stored words. */
export function taglineText(entry: Pick<CharacterEntry, 'id' | 'builtIn' | 'tagline'>): string {
  const key = `char.tagline.${entry.id}`;
  return entry.builtIn && key in PRESET_EN ? presetText(key as PresetKey) : entry.tagline;
}

/** A ready-made character's tag in the interface's language (an unknown tag stays as stored). */
export function tagText(entry: Pick<CharacterEntry, 'builtIn'>, tag: string): string {
  const key = `char.tag.${tag}`;
  return entry.builtIn && key in PRESET_EN ? presetText(key as PresetKey) : tag;
}

/** Sample names for the Name field, by voice. */
export function nameExample(gender: Gender): string {
  return presetText(gender === 'female' ? 'char.nameExampleFemale' : 'char.nameExampleMale');
}
