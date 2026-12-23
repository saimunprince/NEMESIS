import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';
import type { CharacterEntry, Gender } from '../../services/persona';

/**
 * Words shown for the ready-made characters in the interface's language: their one-line taglines,
 * their tags, and the sample names in the Name field. The characters' stored data stays as it is
 * (English); a character the user made keeps its own words.
 * The app's tables (i18n/*.ts) win as soon as they carry a key; until then the words come from
 * here (scratchpad design-left-i18n.tsv has the same rows).
 */
export const PRESET_EN = {
  'char.tagline.female_girlfriend': 'Sweet on you, quick to tease',
  'char.tagline.female_partner': 'Shares your days, keeps you well',
  'char.tagline.female_bestie': 'Loud laughs, honest opinions',
  'char.tagline.female_assistant': 'Keeps your day running on time',
  'char.tagline.female_listener': 'A quiet place to put things down',
  'char.tagline.male_jarvis': 'Unruffled butler, bone-dry humour',
  'char.tagline.male_boyfriend': 'Easy charm, always in your corner',
  'char.tagline.male_bro': 'Jokes first, real talk always',
  'char.tagline.male_mentor': 'Clear thinking for work and life',
  'char.tagline.female_soulmate': 'Warm, curious and playful',
  'char.tag.Playful': 'Playful',
  'char.tag.Affectionate': 'Affectionate',
  'char.tag.Teasing': 'Teasing',
  'char.tag.Bright': 'Bright',
  'char.tag.Devoted': 'Devoted',
  'char.tag.Nurturing': 'Nurturing',
  'char.tag.Steady': 'Steady',
  'char.tag.Lively': 'Lively',
  'char.tag.Candid': 'Candid',
  'char.tag.Chatty': 'Chatty',
  'char.tag.Organised': 'Organised',
  'char.tag.Precise': 'Precise',
  'char.tag.Proactive': 'Proactive',
  'char.tag.Gentle': 'Gentle',
  'char.tag.Patient': 'Patient',
  'char.tag.Present': 'Present',
  'char.tag.Poised': 'Poised',
  'char.tag.Deadpan': 'Deadpan',
  'char.tag.Attentive': 'Attentive',
  'char.tag.Smooth': 'Smooth',
  'char.tag.Doting': 'Doting',
  'char.tag.Cheeky': 'Cheeky',
  'char.tag.Blunt': 'Blunt',
  'char.tag.Reliable': 'Reliable',
  'char.tag.Seasoned': 'Seasoned',
  'char.tag.Frank': 'Frank',
  'char.tag.Ambitious': 'Ambitious',
  'char.tag.Warm': 'Warm',
  'char.tag.Curious': 'Curious',
  'char.nameExampleFemale': 'e.g. Mira, Zara, Shanti',
  'char.nameExampleMale': 'e.g. Rayan, Arif, Kabir',
  'char.nameEmptyJarvis': 'Left empty, it answers to the name Jarvis.',
} as const;

export type PresetKey = keyof typeof PRESET_EN;

export const PRESET_BN: Record<PresetKey, string> = {
  'char.tagline.female_girlfriend': 'মিষ্টি ভালোবাসা, একটু খুনসুটি',
  'char.tagline.female_partner': 'প্রতিদিনের সঙ্গী, খেয়াল রাখে',
  'char.tagline.female_bestie': 'জোরে হাসি, সোজা মতামত',
  'char.tagline.female_assistant': 'আপনার দিন সময়মতো চালায়',
  'char.tagline.female_listener': 'মনের বোঝা নামানোর শান্ত জায়গা',
  'char.tagline.male_jarvis': 'অবিচল বাটলার, শুকনো রসিকতা',
  'char.tagline.male_boyfriend': 'সহজ আকর্ষণ, সবসময় আপনার পাশে',
  'char.tagline.male_bro': 'আগে মজা, তারপর খাঁটি কথা',
  'char.tagline.male_mentor': 'কাজ ও জীবনের জন্য পরিষ্কার ভাবনা',
  'char.tagline.female_soulmate': 'উষ্ণ, কৌতূহলী আর হাসিখুশি',
  'char.tag.Playful': 'হাসিখুশি',
  'char.tag.Affectionate': 'স্নেহময়',
  'char.tag.Teasing': 'খুনসুটি',
  'char.tag.Bright': 'প্রাণবন্ত',
  'char.tag.Devoted': 'নিবেদিত',
  'char.tag.Nurturing': 'যত্ন নেয়',
  'char.tag.Steady': 'অবিচল',
  'char.tag.Lively': 'চনমনে',
  'char.tag.Candid': 'খোলামেলা',
  'char.tag.Chatty': 'গল্পপ্রিয়',
  'char.tag.Organised': 'গোছানো',
  'char.tag.Precise': 'নিখুঁত',
  'char.tag.Proactive': 'আগাম ভাবে',
  'char.tag.Gentle': 'কোমল',
  'char.tag.Patient': 'ধৈর্যশীল',
  'char.tag.Present': 'পাশে থাকে',
  'char.tag.Poised': 'সংযত',
  'char.tag.Deadpan': 'নির্বিকার রসিক',
  'char.tag.Attentive': 'মনোযোগী',
  'char.tag.Smooth': 'সাবলীল',
  'char.tag.Doting': 'আদুরে',
  'char.tag.Cheeky': 'দুষ্টু',
  'char.tag.Blunt': 'স্পষ্টভাষী',
  'char.tag.Reliable': 'নির্ভরযোগ্য',
  'char.tag.Seasoned': 'অভিজ্ঞ',
  'char.tag.Frank': 'অকপট',
  'char.tag.Ambitious': 'উচ্চাকাঙ্ক্ষী',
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
