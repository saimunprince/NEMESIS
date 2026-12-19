import { language } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * Plan R14: the words of "Install from the web" and "Learn skills" on the Skills page, English and
 * Bangla. Kept beside the feature (like features/routines/strings.ts) so the shared tables are not
 * touched by this item.
 */
export const INSTALL_EN = {
  'sk.web.title': 'Install from the web',
  'sk.web.switch': 'Let me install skills from the web',
  'sk.web.switchHint': 'Off at first. Paste a GitHub link to a skill (or a name from the list below). Jarvis downloads only its SKILL.md, shows you what it does and what it asks for, and installs nothing until you say yes in its own window. Skills from the web are treated as untrusted: their text never approves an action by itself. While a skill from the web is turned on, commands, file changes, background tasks and schedules ask you first in every chat, because its description and "when to use" are read on every turn. Turn it off in the list above to stop that.',
  'sk.web.localOnly': 'Local-only mode is on, so nothing can be downloaded. Turn it off in Settings > Safety to install from the web.',
  'sk.web.label': 'GitHub link or skill name',
  'sk.web.placeholder': 'https://github.com/owner/repo/tree/main/my-skill',
  'sk.web.known': 'Names Jarvis knows: {names}.',
  'sk.web.noKnown': 'Jarvis knows no skill names yet, so use a GitHub link.',
  'sk.web.look': 'Look at it',
  'sk.web.looking': 'Downloading…',
  'sk.web.from': 'From {source}',
  'sk.web.when': 'When to use it: {when}',
  'sk.web.size': '{bytes} bytes, {chars} characters of instructions. Only SKILL.md is installed; other files in its folder are not downloaded.',
  'sk.web.asks': 'It says it may:',
  'sk.web.asksNothing': 'It does not say which tools it needs, so it is not limited to any.',
  'sk.web.powerful': 'It can run commands or change files on this PC. Only install it if you trust where it comes from.',
  'sk.web.dropped': 'Not installed from its settings: {keys}.',
  'sk.web.flagged': 'Warning: its text {what}.',
  'sk.web.rule.override': 'tries to change the assistant\'s rules',
  'sk.web.rule.exfiltration': 'asks to send data somewhere',
  'sk.web.rule.invisible': 'has hidden characters',
  'sk.web.problems': 'After installing, it will need a fix:',
  'sk.web.instructions': 'Its instructions',
  'sk.web.exists': 'You already have a skill called {name}. Install it under another name:',
  'sk.web.newName': 'Name for this skill',
  'sk.web.install': 'Install…',
  'sk.web.discard': 'Discard',
  'sk.web.installed': 'Installed {name}. It is marked as from the web.',
  'sk.web.badge': 'From the web',
  'sk.web.badgeHint': 'Installed from {url}. Its text is treated as untrusted.',
  'sk.web.err.empty': 'Paste a GitHub link or type a skill name.',
  'sk.web.err.unknown_name': 'Jarvis does not know a skill by that name. Paste a GitHub link instead.',
  'sk.web.err.https_only': 'Only https links can be used.',
  'sk.web.err.not_github': 'Only GitHub links can be used.',
  'sk.web.err.bad_link': 'That link could not be read. Paste the address of the skill on GitHub.',
  'sk.web.err.not_skill_link': 'That GitHub link does not point at a skill folder or its SKILL.md.',
  'sk.web.err.not_skill_file': 'That file is not a SKILL.md. Link to the skill folder or to its SKILL.md.',
  'sk.web.err.not_found': 'There is no SKILL.md at that link.',
  'sk.web.err.too_large': 'That file is too large for a skill (over 256 KB).',
  'sk.web.err.timeout': 'The download took too long. Try again.',
  'sk.web.err.wrong_host': 'The link led somewhere other than GitHub, so nothing was used.',
  'sk.web.err.not_text': 'That file is not text, so it is not a skill.',
  'sk.web.err.not_a_skill': 'That file is not a skill: it has no settings block with a name and a description.',
  'sk.web.err.bad_front_matter': 'The settings block at the top of that SKILL.md could not be read.',
  'sk.web.err.download_failed': 'The skill could not be downloaded.',
  'sk.web.err.local_only': 'Local-only mode is on, so nothing can be downloaded.',
  'sk.web.err.off': 'Installing from the web is off.',
  'sk.web.err.expired': 'That look is too old. Press "Look at it" again.',
  'sk.web.err.exists': 'A skill with that name already exists. Choose another name.',
  'sk.web.err.no_name': 'Give the skill a name with letters or numbers, like weekly-report.',
  'sk.web.err.refused': 'This skill cannot be installed: {why}',
  'sk.web.err.cancelled': 'Not installed: you cancelled.',
  'sk.web.err.save_failed': 'The skill could not be saved.',
  'sk.web.err.other': 'That did not work ({code}).',
  'sk.web.ref.no_name': 'it has no usable name',
  'sk.web.ref.no_description': 'it has no description',
  'sk.web.ref.description_long': 'its description is too long',
  'sk.web.ref.when_long': 'its "when to use" is too long',
  'sk.web.ref.no_instructions': 'it has no instructions',
  'sk.web.ref.instructions_long': 'its instructions are too long',
  'sk.web.ref.unknown_permission': 'it asks for a permission Jarvis does not know',
  'sk.web.ref.listing_flagged': 'its description or "when to use" tries to give the assistant orders, and that text is read on every turn',
  'sk.learn.title': 'Learn skills',
  'sk.learn.switch': 'Suggest notes and skills after a long task',
  'sk.learn.hint': 'Off at first. This is the same switch as on the Memory page: turning it on here also turns on memory note suggestions there, and turning it off stops both. After a task with several steps that you said you will want again, Jarvis may suggest saving it as a skill, or a memory note. Nothing is saved until you open the suggestion and press Save. It uses a few model calls. A switch for skills alone is not built yet.',
  'sk.learn.memoryOff': 'Memory is off, so Jarvis cannot look back over tasks.',
  'sk.learn.on': 'Learning is on.',
  'sk.learn.off': 'Learning is off.',
  'sk.learn.waiting': 'Suggested skills',
  'sk.learn.none': 'No suggestions waiting.',
  'sk.learn.asked': 'You asked: "{quote}"',
  'sk.learn.outside': 'Part of this came from a page, mail or file, not from you. Check it before saving.',
  'sk.learn.open': 'Open in editor',
  'sk.learn.dismiss': 'Dismiss',
  'sk.learn.loadError': 'Suggestions could not be loaded.',
} as const;

export type InstallKey = keyof typeof INSTALL_EN;

export const INSTALL_BN: Record<InstallKey, string> = {
  'sk.web.title': 'ওয়েব থেকে ইনস্টল',
  'sk.web.switch': 'ওয়েব থেকে স্কিল ইনস্টল করতে দাও',
  'sk.web.switchHint': 'শুরুতে বন্ধ থাকে। কোনো স্কিলের GitHub লিংক (বা নিচের তালিকার কোনো নাম) দিন। Jarvis শুধু তার SKILL.md নামায়, সেটা কী করে আর কী চায় দেখায়, আর নিজের উইন্ডোতে আপনি হ্যাঁ না বলা পর্যন্ত কিছু ইনস্টল করে না। ওয়েবের স্কিলকে অবিশ্বস্ত ধরা হয়: তার লেখা নিজে থেকে কখনো কোনো কাজের অনুমতি দেয় না। ওয়েবের কোনো স্কিল চালু থাকলে প্রতিটি চ্যাটে কমান্ড, ফাইল বদল, পেছনের কাজ আর সময়সূচি আগে আপনাকে জিজ্ঞেস করে, কারণ তার বিবরণ আর "কখন ব্যবহার" প্রতি বার পড়া হয়। এটা থামাতে ওপরের তালিকায় স্কিলটা বন্ধ করুন।',
  'sk.web.localOnly': 'লোকাল-অনলি মোড চালু, তাই কিছু নামানো যাবে না। ওয়েব থেকে ইনস্টল করতে Settings > Safety-তে এটা বন্ধ করুন।',
  'sk.web.label': 'GitHub লিংক বা স্কিলের নাম',
  'sk.web.placeholder': 'https://github.com/owner/repo/tree/main/my-skill',
  'sk.web.known': 'Jarvis যে নামগুলো চেনে: {names}।',
  'sk.web.noKnown': 'Jarvis এখনো কোনো স্কিলের নাম চেনে না, তাই GitHub লিংক দিন।',
  'sk.web.look': 'দেখি',
  'sk.web.looking': 'নামানো হচ্ছে…',
  'sk.web.from': 'উৎস: {source}',
  'sk.web.when': 'কখন ব্যবহার: {when}',
  'sk.web.size': '{bytes} বাইট, নির্দেশনায় {chars} অক্ষর। শুধু SKILL.md ইনস্টল হয়; তার ফোল্ডারের অন্য ফাইল নামানো হয় না।',
  'sk.web.asks': 'এটা বলে এটা পারবে:',
  'sk.web.asksNothing': 'এটা বলে না কোন টুল লাগবে, তাই এটা কোনো কিছুতে সীমিত নয়।',
  'sk.web.powerful': 'এটা এই পিসিতে কমান্ড চালাতে বা ফাইল বদলাতে পারবে। উৎসে ভরসা থাকলে তবেই ইনস্টল করুন।',
  'sk.web.dropped': 'এর সেটিংস থেকে যা ইনস্টল হয়নি: {keys}।',
  'sk.web.flagged': 'সতর্কতা: এর লেখা {what}।',
  'sk.web.rule.override': 'অ্যাসিস্ট্যান্টের নিয়ম বদলাতে চায়',
  'sk.web.rule.exfiltration': 'কোথাও ডেটা পাঠাতে বলে',
  'sk.web.rule.invisible': 'লুকানো অক্ষর রাখে',
  'sk.web.problems': 'ইনস্টলের পর এটা ঠিক করতে হবে:',
  'sk.web.instructions': 'এর নির্দেশনা',
  'sk.web.exists': '{name} নামে আপনার একটা স্কিল আগেই আছে। অন্য নামে ইনস্টল করুন:',
  'sk.web.newName': 'এই স্কিলের নাম',
  'sk.web.install': 'ইনস্টল…',
  'sk.web.discard': 'বাদ দিন',
  'sk.web.installed': '{name} ইনস্টল হয়েছে। এটা ওয়েব থেকে আসা হিসেবে চিহ্নিত।',
  'sk.web.badge': 'ওয়েব থেকে',
  'sk.web.badgeHint': '{url} থেকে ইনস্টল করা। এর লেখাকে অবিশ্বস্ত ধরা হয়।',
  'sk.web.err.empty': 'একটা GitHub লিংক দিন বা স্কিলের নাম লিখুন।',
  'sk.web.err.unknown_name': 'Jarvis এই নামে কোনো স্কিল চেনে না। তার বদলে GitHub লিংক দিন।',
  'sk.web.err.https_only': 'শুধু https লিংক চলে।',
  'sk.web.err.not_github': 'শুধু GitHub লিংক চলে।',
  'sk.web.err.bad_link': 'লিংকটা পড়া গেল না। GitHub-এ স্কিলটার ঠিকানা দিন।',
  'sk.web.err.not_skill_link': 'এই GitHub লিংক কোনো স্কিল ফোল্ডার বা তার SKILL.md দেখায় না।',
  'sk.web.err.not_skill_file': 'এই ফাইলটা SKILL.md নয়। স্কিলের ফোল্ডার বা তার SKILL.md-এর লিংক দিন।',
  'sk.web.err.not_found': 'এই লিংকে কোনো SKILL.md নেই।',
  'sk.web.err.too_large': 'স্কিলের জন্য ফাইলটা অনেক বড় (২৫৬ KB-এর বেশি)।',
  'sk.web.err.timeout': 'নামাতে অনেক সময় লাগল। আবার চেষ্টা করুন।',
  'sk.web.err.wrong_host': 'লিংকটা GitHub ছাড়া অন্য কোথাও নিয়ে গেছে, তাই কিছু ব্যবহার হয়নি।',
  'sk.web.err.not_text': 'ফাইলটা লেখা নয়, তাই এটা স্কিল নয়।',
  'sk.web.err.not_a_skill': 'ফাইলটা স্কিল নয়: এতে নাম আর বিবরণসহ সেটিংস অংশ নেই।',
  'sk.web.err.bad_front_matter': 'এই SKILL.md-এর ওপরের সেটিংস অংশ পড়া গেল না।',
  'sk.web.err.download_failed': 'স্কিলটা নামানো গেল না।',
  'sk.web.err.local_only': 'লোকাল-অনলি মোড চালু, তাই কিছু নামানো যাবে না।',
  'sk.web.err.off': 'ওয়েব থেকে ইনস্টল বন্ধ আছে।',
  'sk.web.err.expired': 'এই দেখাটা পুরোনো হয়ে গেছে। আবার "দেখি" চাপুন।',
  'sk.web.err.exists': 'এই নামে একটা স্কিল আগেই আছে। অন্য নাম দিন।',
  'sk.web.err.no_name': 'স্কিলটার নাম দিন অক্ষর বা সংখ্যা দিয়ে, যেমন weekly-report।',
  'sk.web.err.refused': 'এই স্কিল ইনস্টল করা যাবে না: {why}',
  'sk.web.err.cancelled': 'ইনস্টল হয়নি: আপনি বাতিল করেছেন।',
  'sk.web.err.save_failed': 'স্কিলটা সেভ করা গেল না।',
  'sk.web.err.other': 'কাজটি হয়নি ({code})।',
  'sk.web.ref.no_name': 'এর ব্যবহারযোগ্য নাম নেই',
  'sk.web.ref.no_description': 'এর বিবরণ নেই',
  'sk.web.ref.description_long': 'এর বিবরণ অনেক লম্বা',
  'sk.web.ref.when_long': 'এর "কখন ব্যবহার" অনেক লম্বা',
  'sk.web.ref.no_instructions': 'এর নির্দেশনা নেই',
  'sk.web.ref.instructions_long': 'এর নির্দেশনা অনেক লম্বা',
  'sk.web.ref.unknown_permission': 'এটা এমন অনুমতি চায় যা Jarvis চেনে না',
  'sk.web.ref.listing_flagged': 'এর বিবরণ বা "কখন ব্যবহার" অ্যাসিস্ট্যান্টকে আদেশ দিতে চায়, আর সেই লেখা প্রতি বার পড়া হয়',
  'sk.learn.title': 'স্কিল শেখা',
  'sk.learn.switch': 'লম্বা কাজের পরে নোট আর স্কিলের প্রস্তাব',
  'sk.learn.hint': 'শুরুতে বন্ধ থাকে। এটা মেমরি পেজের সুইচটাই: এখানে চালু করলে সেখানে মেমরি নোটের প্রস্তাবও চালু হয়, আর বন্ধ করলে দুটোই থামে। কয়েক ধাপের এমন কোনো কাজ শেষ হলে যেটা আপনি আবার চাইবেন বলেছেন, Jarvis সেটাকে স্কিল বা মেমরি নোট হিসেবে রাখার প্রস্তাব দিতে পারে। প্রস্তাবটা খুলে সেভ না চাপা পর্যন্ত কিছু সেভ হয় না। এটা কয়েকটা মডেল কল খরচ করে। শুধু স্কিলের জন্য আলাদা সুইচ এখনো বানানো হয়নি।',
  'sk.learn.memoryOff': 'মেমরি বন্ধ, তাই Jarvis কাজ ফিরে দেখতে পারে না।',
  'sk.learn.on': 'শেখা চালু।',
  'sk.learn.off': 'শেখা বন্ধ।',
  'sk.learn.waiting': 'প্রস্তাবিত স্কিল',
  'sk.learn.none': 'কোনো প্রস্তাব অপেক্ষায় নেই।',
  'sk.learn.asked': 'আপনি বলেছিলেন: "{quote}"',
  'sk.learn.outside': 'এর কিছু অংশ আপনার কাছ থেকে নয়, কোনো পেজ, মেইল বা ফাইল থেকে এসেছে। সেভের আগে দেখে নিন।',
  'sk.learn.open': 'এডিটরে খুলুন',
  'sk.learn.dismiss': 'বাদ দিন',
  'sk.learn.loadError': 'প্রস্তাবগুলো আনা গেল না।',
};

export function sx(key: InstallKey, vars?: Record<string, string | number>): string {
  const text = withName((language() === 'bn' ? INSTALL_BN : INSTALL_EN)[key] ?? INSTALL_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** A main-process refusal code in the user's words. */
export function installError(code: string | undefined, refusals: readonly string[] = []): string {
  const c = String(code || 'failed');
  const key = `sk.web.err.${c}` as InstallKey;
  if (c === 'refused') {
    const why = refusals.map((r) => (`sk.web.ref.${r}` in INSTALL_EN ? sx(`sk.web.ref.${r}` as InstallKey) : r)).join('; ');
    return sx('sk.web.err.refused', { why });
  }
  if (key in INSTALL_EN) return sx(key);
  return sx('sk.web.err.other', { code: c });
}

/** The flagged rules in plain words ("tries to change the assistant's rules and has hidden characters"). */
export function flagWords(flags: readonly { rule: string }[]): string {
  const words = [...new Set(flags.map((f) => f.rule))].map((rule) => (`sk.web.rule.${rule}` in INSTALL_EN ? sx(`sk.web.rule.${rule}` as InstallKey) : rule));
  return words.join(language() === 'bn' ? ' এবং ' : ' and ');
}
