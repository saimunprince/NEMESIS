import { english, fillVars, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of "My documents" and "Lessons from failures" (Settings → Brain, privacy flag), English
 * and Bangla. The app's own tables (i18n/*.ts) win as soon as they carry a key; until then the
 * text comes from here (scratchpad port-more-i18n.tsv has the same rows).
 */
export const DOCS_EN = {
  'mydocs.title': 'My documents',
  'mydocs.intro':
    'Jarvis can search the folders you choose by meaning, so you can ask things like "what did the rent letter say?". It reads .txt, .md, .pdf and .docx files. The index stays on this PC, in Jarvis’s own data. Secret files (.env, keys) are always skipped.',
  'mydocs.enable': 'Search my documents',
  'mydocs.enableHint': 'Off: nothing is read. On: Jarvis indexes the folders below now, checks them again about every 12 hours while it is open, and can search them when you ask.',
  'mydocs.folders': 'Folders',
  'mydocs.noFolders': 'No folders yet.',
  'mydocs.addFolder': 'Add folder…',
  'mydocs.remove': 'Remove',
  'mydocs.removeHint': 'Stops searching this folder and deletes its part of the index. Your files are not touched.',
  'mydocs.folderCounts': '{files} files · {chunks} passages',
  'mydocs.maxFolders': 'Up to {max} folders.',
  'mydocs.meaningLocal': 'Meaning search: on this PC ({host}, model {model}).',
  'mydocs.meaningNone': 'Meaning search: not available. No embedding server is set up, so search uses plain words. Set an Ollama server under “Brain server” above to search by meaning.',
  'mydocs.remoteWarn':
    'Your embedding server {host} is another computer. To search by meaning, the text of your documents and your searches would be sent there. Until you allow it, search uses plain words and nothing leaves this PC.',
  'mydocs.allowRemote': 'Send document text to {host}',
  'mydocs.allowRemoteHint': 'Only to this address. If the address changes, Jarvis asks again.',
  'mydocs.remoteOn': 'Meaning search: the text of your documents is sent to {host} (another computer).',
  'mydocs.problem': 'The embedding server did not answer ({code}). Search uses plain words until it does.',
  'mydocs.status': 'Index',
  'mydocs.counts': '{files} files, {chunks} passages, {vectors} searchable by meaning',
  'mydocs.countsFailed': '{failed} files could not be read (empty, damaged, protected or too large).',
  'mydocs.lastRun': 'Last run: {when}: {added} new, {updated} changed, {removed} removed.',
  'mydocs.lastRunStopped': 'The last run stopped early ({why}).',
  'mydocs.neverRun': 'Not indexed yet.',
  'mydocs.running': 'Indexing… {done} of {total} files',
  'mydocs.runningShort': 'Indexing…',
  'mydocs.reindex': 'Re-index',
  'mydocs.reindexHint': 'Re-index reads new and changed files. Rebuild reads every file again.',
  'mydocs.rebuild': 'Rebuild',
  'mydocs.started': 'Indexing started.',
  'mydocs.modeWords': 'Searches now use plain words.',
  'mydocs.modeMeaning': 'Searches now use meaning.',
  'mydocs.flag': 'Reading documents',
  'mydocs.flagSending': 'Documents → {host}',
  'mydocs.flagHint': 'Jarvis is indexing the folders you chose in Settings → Brain → My documents.',
  'mydocs.flagSendingHint': 'Jarvis is indexing your documents and sending their text to your embedding server at {host} (another computer), as you allowed.',
  'mydocs.why.locked': 'Jarvis was locked',
  'mydocs.why.off': 'it was switched off',
  'mydocs.why.closed': 'Jarvis was closing',
  'mydocs.why.embed_failed': 'the embedding server stopped answering',
  'mydocs.why.no_folders': 'no folders',
  'mydocs.err.cancelled': 'No folder was chosen.',
  'mydocs.err.refused': 'That folder cannot be used: {text}',
  'mydocs.err.not_folder': 'That is not a folder.',
  'mydocs.err.drive_root': 'A whole drive cannot be added. Choose a folder on it.',
  'mydocs.err.already_covered': 'That folder is already inside one on the list.',
  'mydocs.err.too_many': 'The list is full. Remove a folder first.',
  'mydocs.err.locked': 'Unlock Jarvis to change this.',
  'mydocs.err.no_database': 'The index cannot open its database on this PC.',
  'mydocs.err.failed': 'It did not work. Try again.',
  'mydocs.err.not_allowed': 'Not available in this version of the app.',
  'mydocs.err.no_bridge': 'Not available here.',
  'mydocs.locked': 'Unlock Jarvis to see or change these settings.',
  'lessons.title': 'Lessons from failures',
  'lessons.enable': 'Learn from failed steps',
  'lessons.enableHint':
    'When a step fails (a file not found, a time-out, a place it may not use), Jarvis keeps a one-line lesson and reminds itself next time, so it does not repeat the mistake. A lesson holds only the tool’s name and the kind of failure, never your words. Kept on this PC; old ones fade out after 45 days.',
  'lessons.none': 'No lessons yet.',
  'lessons.ways.enable': 'Remember ways that worked',
  'lessons.ways.hint':
    'When a task of several steps works, Jarvis keeps the steps (tool names and short notes, never your words or file contents) and offers them to the brain for a similar task on this PC. They stay on this PC. Off by default.',
  'lessons.ways.count': 'Saved now: {count}. "Clear lessons" removes them too.',
  'lessons.ways.needsLessons': 'It needs "Learn from failed steps" to be on.',
  'lessons.ways.on': 'Jarvis now remembers ways that worked.',
  'lessons.ways.off': 'Jarvis no longer remembers ways that worked.',
  'lessons.count': '{count} times, last {when}',
  'lessons.once': 'once, {when}',
  'lessons.clear': 'Clear lessons',
  'lessons.cleared': 'Lessons cleared.',
  'lessons.failed': 'The lessons could not be read.',
  'lessons.kind.not_found': '{tool}: check the exact name or path before trying again.',
  'lessons.kind.refused': '{tool}: use only allowed places (your own folders, never secrets or app data).',
  'lessons.kind.too_large': '{tool}: ask for a smaller part instead of the whole thing.',
  'lessons.kind.timeout': '{tool}: ask for less at once; say so if it times out again.',
  'lessons.kind.bad_args': '{tool}: send only the documented fields.',
  'lessons.kind.unsupported': '{tool}: not available here; offer another way.',
  'lessons.kind.not_connected': '{tool}: needs an account that is not connected; say where to connect it.',
  'lessons.kind.network': '{tool}: a network problem; say so instead of retrying many times.',
  'lessons.kind.rate_limit': '{tool}: hit a usage limit; do not repeat it quickly.',
  'lessons.kind.key': '{tool}: a key or sign-in was rejected; point to Settings.',
} as const;

export type DocsKey = keyof typeof DOCS_EN;

export const DOCS_BN: Record<DocsKey, string> = {
  'mydocs.title': 'আমার ডকুমেন্ট',
  'mydocs.intro':
    'আপনার বেছে নেওয়া ফোল্ডারগুলোতে জার্ভিস অর্থ ধরে খুঁজতে পারে, তাই আপনি জিজ্ঞেস করতে পারেন যেমন "ভাড়ার চিঠিতে কী লেখা ছিল?"। এটি .txt, .md, .pdf আর .docx ফাইল পড়ে। সূচিটি এই পিসিতেই, জার্ভিসের নিজের ডেটায় থাকে। গোপন ফাইল (.env, কী) সবসময় বাদ যায়।',
  'mydocs.enable': 'আমার ডকুমেন্টে খুঁজুন',
  'mydocs.enableHint': 'বন্ধ: কিছুই পড়া হয় না। চালু: জার্ভিস নিচের ফোল্ডারগুলো এখনই সূচিভুক্ত করে, খোলা থাকলে প্রায় প্রতি ১২ ঘণ্টায় আবার দেখে, আর আপনি বললে সেগুলোতে খোঁজে।',
  'mydocs.folders': 'ফোল্ডার',
  'mydocs.noFolders': 'এখনো কোনো ফোল্ডার নেই।',
  'mydocs.addFolder': 'ফোল্ডার যোগ করুন…',
  'mydocs.remove': 'সরান',
  'mydocs.removeHint': 'এই ফোল্ডারে খোঁজা বন্ধ করে আর সূচি থেকে এর অংশ মুছে দেয়। আপনার ফাইলে হাত দেওয়া হয় না।',
  'mydocs.folderCounts': '{files}টি ফাইল · {chunks}টি অংশ',
  'mydocs.maxFolders': 'সর্বোচ্চ {max}টি ফোল্ডার।',
  'mydocs.meaningLocal': 'অর্থ ধরে খোঁজা: এই পিসিতে ({host}, মডেল {model})।',
  'mydocs.meaningNone': 'অর্থ ধরে খোঁজা: পাওয়া যাচ্ছে না। কোনো এমবেডিং সার্ভার সেট করা নেই, তাই খোঁজা হয় সাধারণ শব্দ মিলিয়ে। অর্থ ধরে খুঁজতে ওপরে “ব্রেইন সার্ভার”-এ একটি Ollama সার্ভার দিন।',
  'mydocs.remoteWarn':
    'আপনার এমবেডিং সার্ভার {host} অন্য একটি কম্পিউটার। অর্থ ধরে খুঁজতে আপনার ডকুমেন্টের লেখা আর আপনার খোঁজার কথা সেখানে পাঠাতে হবে। আপনি অনুমতি না দেওয়া পর্যন্ত খোঁজা হয় সাধারণ শব্দ মিলিয়ে, আর কিছুই এই পিসি থেকে বাইরে যায় না।',
  'mydocs.allowRemote': 'ডকুমেন্টের লেখা {host}-এ পাঠান',
  'mydocs.allowRemoteHint': 'শুধু এই ঠিকানায়। ঠিকানা বদলালে জার্ভিস আবার জিজ্ঞেস করবে।',
  'mydocs.remoteOn': 'অর্থ ধরে খোঁজা: আপনার ডকুমেন্টের লেখা {host}-এ (অন্য কম্পিউটারে) পাঠানো হয়।',
  'mydocs.problem': 'এমবেডিং সার্ভার সাড়া দেয়নি ({code})। সাড়া না দেওয়া পর্যন্ত খোঁজা হয় সাধারণ শব্দ মিলিয়ে।',
  'mydocs.status': 'সূচি',
  'mydocs.counts': '{files}টি ফাইল, {chunks}টি অংশ, এর মধ্যে {vectors}টি অর্থ ধরে খোঁজা যায়',
  'mydocs.countsFailed': '{failed}টি ফাইল পড়া যায়নি (খালি, নষ্ট, সুরক্ষিত বা খুব বড়)।',
  'mydocs.lastRun': 'শেষবার: {when}: {added}টি নতুন, {updated}টি বদলানো, {removed}টি সরানো।',
  'mydocs.lastRunStopped': 'শেষবারের কাজ আগেই থেমে গিয়েছিল ({why})।',
  'mydocs.neverRun': 'এখনো সূচিভুক্ত হয়নি।',
  'mydocs.running': 'সূচিভুক্ত হচ্ছে… {total}টির মধ্যে {done}টি ফাইল',
  'mydocs.runningShort': 'সূচিভুক্ত হচ্ছে…',
  'mydocs.reindex': 'আবার সূচিভুক্ত করুন',
  'mydocs.reindexHint': '“আবার সূচিভুক্ত করুন” নতুন ও বদলানো ফাইল পড়ে। “পুরোটা নতুন করে” সব ফাইল আবার পড়ে।',
  'mydocs.rebuild': 'পুরোটা নতুন করে',
  'mydocs.started': 'সূচিভুক্ত করা শুরু হয়েছে।',
  'mydocs.modeWords': 'এখন খোঁজা হয় সাধারণ শব্দ মিলিয়ে।',
  'mydocs.modeMeaning': 'এখন খোঁজা হয় অর্থ ধরে।',
  'mydocs.flag': 'ডকুমেন্ট পড়া হচ্ছে',
  'mydocs.flagSending': 'ডকুমেন্ট → {host}',
  'mydocs.flagHint': 'সেটিংস → ব্রেইন → আমার ডকুমেন্ট-এ আপনার বেছে নেওয়া ফোল্ডারগুলো জার্ভিস সূচিভুক্ত করছে।',
  'mydocs.flagSendingHint': 'জার্ভিস আপনার ডকুমেন্ট সূচিভুক্ত করছে আর আপনার অনুমতি অনুযায়ী সেগুলোর লেখা {host}-এ (অন্য কম্পিউটারে) আপনার এমবেডিং সার্ভারে পাঠাচ্ছে।',
  'mydocs.why.locked': 'জার্ভিস লক ছিল',
  'mydocs.why.off': 'এটি বন্ধ করা হয়েছিল',
  'mydocs.why.closed': 'জার্ভিস বন্ধ হচ্ছিল',
  'mydocs.why.embed_failed': 'এমবেডিং সার্ভার সাড়া দেওয়া বন্ধ করেছিল',
  'mydocs.why.no_folders': 'কোনো ফোল্ডার নেই',
  'mydocs.err.cancelled': 'কোনো ফোল্ডার বেছে নেওয়া হয়নি।',
  'mydocs.err.refused': 'এই ফোল্ডার ব্যবহার করা যাবে না: {text}',
  'mydocs.err.not_folder': 'এটি কোনো ফোল্ডার নয়।',
  'mydocs.err.drive_root': 'পুরো ড্রাইভ যোগ করা যায় না। এর ভেতরের একটি ফোল্ডার বেছে নিন।',
  'mydocs.err.already_covered': 'এই ফোল্ডারটি তালিকার একটি ফোল্ডারের ভেতরেই আছে।',
  'mydocs.err.too_many': 'তালিকা ভরে গেছে। আগে একটি ফোল্ডার সরান।',
  'mydocs.err.locked': 'এটি বদলাতে জার্ভিস আনলক করুন।',
  'mydocs.err.no_database': 'সূচিটি এই পিসিতে তার ডেটাবেস খুলতে পারছে না।',
  'mydocs.err.failed': 'কাজ হয়নি। আবার চেষ্টা করুন।',
  'mydocs.err.not_allowed': 'অ্যাপের এই সংস্করণে এটি নেই।',
  'mydocs.err.no_bridge': 'এখানে এটি পাওয়া যায় না।',
  'mydocs.locked': 'এই সেটিংস দেখতে বা বদলাতে জার্ভিস আনলক করুন।',
  'lessons.title': 'ভুল থেকে শেখা',
  'lessons.enable': 'ব্যর্থ ধাপ থেকে শিখুন',
  'lessons.enableHint':
    'কোনো ধাপ ব্যর্থ হলে (ফাইল পাওয়া যায়নি, সময় শেষ, অনুমতি নেই এমন জায়গা), জার্ভিস এক লাইনের একটি শিক্ষা রেখে দেয় আর পরের বার নিজেকে মনে করিয়ে দেয়, যাতে একই ভুল আবার না হয়। শিক্ষায় শুধু টুলের নাম আর ব্যর্থতার ধরন থাকে, আপনার কথা কখনো নয়। এই পিসিতেই থাকে; পুরোনোগুলো ৪৫ দিনে মুছে যায়।',
  'lessons.none': 'এখনো কোনো শিক্ষা নেই।',
  'lessons.ways.enable': 'যে উপায়ে কাজ হয়েছে তা মনে রাখুন',
  'lessons.ways.hint':
    'কয়েক ধাপের কোনো কাজ সফল হলে জার্ভিস ধাপগুলো রেখে দেয় (টুলের নাম ও ছোট নোট, কখনো আপনার কথা বা ফাইলের ভেতরের লেখা নয়) এবং এই পিসিতে একই রকম কাজে ব্রেইনকে সেগুলো দেখায়। এগুলো এই পিসিতেই থাকে। শুরুতে বন্ধ।',
  'lessons.ways.count': 'এখন রাখা আছে: {count}। "শিক্ষাগুলো মুছুন" এগুলোও মুছে দেয়।',
  'lessons.ways.needsLessons': 'এর জন্য "ব্যর্থ ধাপ থেকে শিখুন" চালু থাকতে হবে।',
  'lessons.ways.on': 'জার্ভিস এখন কাজ হওয়া উপায়গুলো মনে রাখে।',
  'lessons.ways.off': 'জার্ভিস আর কাজ হওয়া উপায়গুলো মনে রাখে না।',
  'lessons.count': '{count} বার, শেষবার {when}',
  'lessons.once': 'একবার, {when}',
  'lessons.clear': 'শিক্ষাগুলো মুছুন',
  'lessons.cleared': 'শিক্ষাগুলো মুছে ফেলা হয়েছে।',
  'lessons.failed': 'শিক্ষাগুলো পড়া যায়নি।',
  'lessons.kind.not_found': '{tool}: আবার চেষ্টার আগে সঠিক নাম বা পথ দেখে নিন।',
  'lessons.kind.refused': '{tool}: শুধু অনুমতি আছে এমন জায়গা ব্যবহার করুন (আপনার নিজের ফোল্ডার, গোপন বা অ্যাপের ডেটা কখনো নয়)।',
  'lessons.kind.too_large': '{tool}: পুরোটার বদলে ছোট একটি অংশ চান।',
  'lessons.kind.timeout': '{tool}: একবারে কম চান; আবার সময় শেষ হলে সেটা বলুন।',
  'lessons.kind.bad_args': '{tool}: শুধু নির্ধারিত তথ্যগুলো পাঠান।',
  'lessons.kind.unsupported': '{tool}: এখানে পাওয়া যায় না; অন্য উপায় দিন।',
  'lessons.kind.not_connected': '{tool}: এমন অ্যাকাউন্ট লাগে যা যুক্ত নেই; কোথায় যুক্ত করতে হয় বলুন।',
  'lessons.kind.network': '{tool}: নেটওয়ার্কের সমস্যা; বারবার চেষ্টা না করে সেটা বলুন।',
  'lessons.kind.rate_limit': '{tool}: ব্যবহারের সীমায় পৌঁছেছে; তাড়াতাড়ি আবার চালাবেন না।',
  'lessons.kind.key': '{tool}: কী বা সাইন-ইন গ্রহণ হয়নি; সেটিংস দেখতে বলুন।',
};

export function docsText(key: DocsKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? DOCS_BN : DOCS_EN)[key] ?? DOCS_EN[key]);
  if (!vars) return text;
  return fillVars(text, vars);
}

/** Same lookup, shorter name. */
export const dx = docsText;

/** The plain text for a failure code from main. */
export function docsError(res: { code?: string; message?: string } | null | undefined): string {
  const key = `mydocs.err.${res?.code ?? ''}`;
  if (key in DOCS_EN) return dx(key as DocsKey, { text: res?.message ?? '' });
  return res?.message || dx('mydocs.err.failed');
}
