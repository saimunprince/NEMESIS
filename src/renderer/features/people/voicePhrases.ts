/**
 * The sentences a person reads aloud while their voice is recorded (VoiceEnrolDialog).
 *
 * They are not interface text: a Bangla sentence is read in Bangla and an English one in English,
 * whatever language the app is in, so one enrolment hears the person in both. Each is an everyday
 * sentence of four to six seconds, with no name in it (the assistant's own name included) and
 * nothing private.
 */
export const PHRASES_EN: readonly string[] = [
  'Please remind me to call my mother tomorrow morning at nine.',
  'What is the weather going to be like this weekend?',
  'Open my notes and read the last thing that I wrote.',
  'The quick brown fox jumps over the lazy dog near the river.',
  'Turn the music down a little, I am trying to think.',
  'How long will it take to drive to the airport from here?',
  'Set a timer for fifteen minutes and tell me when it ends.',
  'I would like a cup of hot tea with ginger and honey.',
  'Read me the news headlines, starting with science and technology.',
  'Winter is my favourite season, because the mornings are cool and quiet.',
  'Send a message to my brother and say that I will be late.',
  'Play something calm while I finish the work on my desk.',
  'Every evening we walk by the lake and watch the birds fly home.',
  'Search for a good recipe for chicken curry with fresh vegetables.',
  'Which meetings do I have on Thursday afternoon this week?',
  'The children are playing football in the yard behind the school.',
  'Save this page so that I can read it again tonight.',
  'Six yellow buses were waiting in a row outside the station.',
  'Tell me a short joke, and then switch off the lights.',
  'Thank you, that is everything that I needed for today.',
  'Show me the photographs we took at the beach last summer.',
  'Wake me up at half past six with some gentle music.',
];

export const PHRASES_BN: readonly string[] = [
  'আগামীকাল সকাল নয়টায় মাকে ফোন করার কথা আমাকে মনে করিয়ে দিও।',
  'এই সপ্তাহের শেষে আবহাওয়া কেমন থাকবে, একটু বলো তো।',
  'আমার নোটগুলো খুলে সবশেষে যা লিখেছিলাম সেটা পড়ে শোনাও।',
  'গানের আওয়াজটা একটু কমিয়ে দাও, আমি একটা জরুরি কাজ করছি।',
  'এখান থেকে বিমানবন্দরে গাড়িতে যেতে কত সময় লাগবে?',
  'পনেরো মিনিটের একটা টাইমার চালু করো এবং শেষ হলে আমাকে জানিও।',
  'আদা আর মধু দিয়ে এক কাপ গরম চা খেতে খুব ভালো লাগে।',
  'আজকের খবরের শিরোনামগুলো পড়ে শোনাও, বিজ্ঞান আর প্রযুক্তি দিয়ে শুরু করো।',
  'শীতকাল আমার সবচেয়ে প্রিয় ঋতু, কারণ সকালগুলো ঠান্ডা আর শান্ত থাকে।',
  'আমার ভাইকে একটা বার্তা পাঠাও, বলো আমার পৌঁছাতে একটু দেরি হবে।',
  'প্রতিদিন বিকেলে আমরা নদীর ধারে হাঁটি আর পাখিদের ঘরে ফেরা দেখি।',
  'টাটকা সবজি দিয়ে মুরগির ঝোল রান্নার একটা ভালো রেসিপি খুঁজে দাও।',
  'এই সপ্তাহের বৃহস্পতিবার বিকেলে আমার কী কী মিটিং আছে?',
  'ছেলেমেয়েরা স্কুল ছুটির পর পেছনের বড় মাঠে ফুটবল খেলছে।',
  'এই পাতাটা সেভ করে রাখো, আজ রাতে আমি আবার পড়ব।',
  'স্টেশনের বাইরে ছয়টা হলুদ বাস সারি বেঁধে দাঁড়িয়ে ছিল।',
  'একটা ছোট্ট মজার গল্প বলো, তারপর ঘরের আলোটা নিভিয়ে দাও।',
  'ধন্যবাদ, আজকের জন্য আমার যা দরকার ছিল সব হয়ে গেছে।',
  'গত গ্রীষ্মে সমুদ্রের ধারে তোলা ছবিগুলো আমাকে দেখাও।',
  'ভোর সাড়ে ছয়টায় হালকা কোনো গান বাজিয়ে আমাকে ঘুম থেকে জাগিয়ে দিও।',
  'বৃষ্টির দিনে জানালার পাশে বসে বই পড়তে আমার খুব ভালো লাগে।',
  'বাজার থেকে চাল, ডাল, পেঁয়াজ আর কিছু তাজা ফল কিনে আনতে হবে।',
];

export type PhraseLanguage = 'en' | 'bn';

/** One step of an enrolment: a sentence to read, or free speech. */
export type VoiceStep = { kind: 'read'; lang: PhraseLanguage; text: string } | { kind: 'free' };

/** Where "say anything" comes: third, so it is among the fewest recordings an enrolment takes. */
export const FREE_AT = 2;

function shuffled<T>(list: readonly T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.min(i, Math.floor(random() * (i + 1)));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * The steps of one enrolment: every sentence once in a random order, the two languages taking
 * turns (`first` leads), and one step of free speech. Nobody records this many; a person who
 * skips to the end of it starts it again.
 */
export function voicePlan(first: PhraseLanguage, random: () => number = Math.random): VoiceStep[] {
  const second: PhraseLanguage = first === 'en' ? 'bn' : 'en';
  const lists: Record<PhraseLanguage, string[]> = { en: shuffled(PHRASES_EN, random), bn: shuffled(PHRASES_BN, random) };
  const steps: VoiceStep[] = [];
  for (let i = 0; i < Math.max(lists.en.length, lists.bn.length); i += 1) {
    for (const lang of [first, second]) {
      const text = lists[lang][i];
      if (text) steps.push({ kind: 'read', lang, text });
    }
  }
  steps.splice(FREE_AT, 0, { kind: 'free' });
  return steps;
}
