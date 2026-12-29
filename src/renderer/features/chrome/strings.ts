import { english, fillVars, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * Words of Chrome control (Settings → Safety, privacy flag), English and Bangla. The app's own tables
 * (i18n/*.ts) win as soon as they carry a key; until then the text comes from here (scratchpad
 * b9-chrome-i18n.tsv has the same rows).
 */
export const CHROME_EN = {
  'chrome.title': 'Chrome control',
  'chrome.intro':
    'Jarvis can work in your own Chrome, where you are signed in (your shop, your bank), but only in a tab you hand it, only on the sites you list below, and it asks you here before anything is sent, bought, posted, deleted or signed in to. It never types passwords or card numbers.',
  'chrome.enable': 'Let Jarvis use tabs I hand it in my Chrome',
  'chrome.enableHint':
    'Off: Jarvis cannot reach Chrome at all. On: Jarvis opens a private connection on this PC (127.0.0.1) that only the paired Jarvis extension in your Chrome can use.',
  'chrome.sites': 'Allowed sites',
  'chrome.sitesHint': 'Only https sites. An entry also covers its subdomains (example.com covers www.example.com). Nothing outside this list can be read or touched.',
  'chrome.noSites': 'No sites yet. Jarvis cannot use any tab until you add one.',
  'chrome.addPlaceholder': 'example.com',
  'chrome.add': 'Add site',
  'chrome.remove': 'Remove',
  'chrome.removeHint': 'Jarvis lets go of any tab on this site at once.',
  'chrome.maxSites': 'Up to {max} sites.',
  'chrome.setup': 'Set up the extension (once)',
  'chrome.step1': 'In Chrome, open chrome://extensions and switch on “Developer mode” (top right).',
  'chrome.step2': 'Click “Load unpacked” and choose the extension folder (the button below opens it).',
  'chrome.step3': 'Click “Pair Chrome” below, copy the code, then click the Jarvis button in Chrome’s toolbar and paste it there.',
  'chrome.step4': 'To use a tab: open the page, click the Jarvis button in Chrome and choose “Let Jarvis use this tab”. Chrome asks once per site.',
  'chrome.openFolder': 'Open extension folder',
  'chrome.pair': 'Pair Chrome',
  'chrome.repair': 'New pairing code',
  'chrome.pairHint': 'A new code ends the old pairing. The code is shown once: keep it to yourself.',
  'chrome.code': 'Pairing code: {code}',
  'chrome.copy': 'Copy',
  'chrome.copied': 'Copied.',
  'chrome.unpair': 'Unpair',
  'chrome.state.off': 'Off.',
  'chrome.state.notPaired': 'Not paired with Chrome yet.',
  'chrome.state.waiting': 'Paired. Waiting for Chrome (open Chrome; the extension checks in every 30 seconds).',
  'chrome.state.connected': 'Chrome is connected (extension {version}).',
  'chrome.tabs': 'Tabs Jarvis is using now',
  'chrome.noTabs': 'None.',
  'chrome.stop': 'Stop',
  'chrome.stopAll': 'Stop all',
  'chrome.problem.port_busy': 'The connection port is in use by another program. Click “New pairing code” to pick another one.',
  'chrome.problem.listen_failed': 'Jarvis could not open its local connection for Chrome.',
  'chrome.problem.secure_storage_unavailable': 'This PC cannot store the pairing code safely, so Chrome control cannot be paired.',
  'chrome.problem.not_saved': 'The pairing code could not be saved.',
  'chrome.flag': 'Controlling Chrome: {site}',
  'chrome.flagMore': 'Controlling Chrome: {site} +{more}',
  'chrome.flagHint': 'Jarvis is using a tab you handed it in your own Chrome. It asks before anything is sent, bought or deleted. Stop gives the tab back.',
  'chrome.err.bad_site': 'That is not a website name. Type it like example.com.',
  'chrome.err.exists': 'That site is already on the list.',
  'chrome.err.unknown_site': 'That site is not on the list any more.',
  'chrome.err.too_many': 'The list is full. Remove a site first.',
  'chrome.err.locked': 'Unlock Jarvis to change this.',
  'chrome.err.off': 'Switch Chrome control on first.',
  'chrome.err.missing': 'The extension folder is not part of this installation.',
  'chrome.err.failed': 'It did not work. Try again.',
  'chrome.err.no_bridge': 'Not available here.',
  'chrome.err.not_allowed': 'Not available in this version of the app.',
  'chrome.locked': 'Unlock Jarvis to see or change Chrome control.',
} as const;

export type ChromeKey = keyof typeof CHROME_EN;

export const CHROME_BN: Record<ChromeKey, string> = {
  'chrome.title': 'ক্রোম নিয়ন্ত্রণ',
  'chrome.intro':
    'জার্ভিস আপনার নিজের ক্রোমে কাজ করতে পারে, যেখানে আপনি সাইন ইন করা আছেন (আপনার দোকান, আপনার ব্যাংক), তবে শুধু আপনার দেওয়া ট্যাবে, শুধু নিচের তালিকার সাইটগুলোতে, আর কিছু পাঠানো, কেনা, পোস্ট করা, মুছে ফেলা বা সাইন ইন করার আগে এখানে আপনাকে জিজ্ঞেস করে। এটি কখনো পাসওয়ার্ড বা কার্ড নম্বর টাইপ করে না।',
  'chrome.enable': 'আমার ক্রোমে আমার দেওয়া ট্যাব জার্ভিসকে ব্যবহার করতে দিন',
  'chrome.enableHint':
    'বন্ধ: জার্ভিস ক্রোমে একেবারেই পৌঁছাতে পারে না। চালু: জার্ভিস এই পিসিতে একটি ব্যক্তিগত সংযোগ (127.0.0.1) খোলে, যা শুধু আপনার ক্রোমের জোড়া লাগানো জার্ভিস এক্সটেনশন ব্যবহার করতে পারে।',
  'chrome.sites': 'অনুমোদিত সাইট',
  'chrome.sitesHint': 'শুধু https সাইট। একটি এন্ট্রি তার সাবডোমেনগুলোও ধরে (example.com মানে www.example.com-ও)। এই তালিকার বাইরের কিছুই পড়া বা ছোঁয়া যায় না।',
  'chrome.noSites': 'এখনো কোনো সাইট নেই। একটি যোগ না করা পর্যন্ত জার্ভিস কোনো ট্যাব ব্যবহার করতে পারবে না।',
  'chrome.addPlaceholder': 'example.com',
  'chrome.add': 'সাইট যোগ করুন',
  'chrome.remove': 'সরান',
  'chrome.removeHint': 'এই সাইটের যেকোনো ট্যাব জার্ভিস সঙ্গে সঙ্গে ছেড়ে দেয়।',
  'chrome.maxSites': 'সর্বোচ্চ {max}টি সাইট।',
  'chrome.setup': 'এক্সটেনশন সেট আপ করুন (একবার)',
  'chrome.step1': 'ক্রোমে chrome://extensions খুলুন আর “Developer mode” চালু করুন (ওপরে ডানে)।',
  'chrome.step2': '“Load unpacked” চাপুন আর এক্সটেনশনের ফোল্ডারটি বেছে নিন (নিচের বোতামটি সেটি খোলে)।',
  'chrome.step3': 'নিচে “ক্রোম জোড়া লাগান” চাপুন, কোডটি কপি করুন, তারপর ক্রোমের টুলবারে জার্ভিস বোতাম চেপে সেখানে পেস্ট করুন।',
  'chrome.step4': 'একটি ট্যাব ব্যবহার করতে: পাতাটি খুলুন, ক্রোমে জার্ভিস বোতাম চাপুন আর “Let Jarvis use this tab” বেছে নিন। প্রতিটি সাইটের জন্য ক্রোম একবার জিজ্ঞেস করে।',
  'chrome.openFolder': 'এক্সটেনশনের ফোল্ডার খুলুন',
  'chrome.pair': 'ক্রোম জোড়া লাগান',
  'chrome.repair': 'নতুন জোড়া লাগানোর কোড',
  'chrome.pairHint': 'নতুন কোড পুরোনো জোড়া বাতিল করে। কোডটি একবারই দেখানো হয়: কাউকে দেবেন না।',
  'chrome.code': 'জোড়া লাগানোর কোড: {code}',
  'chrome.copy': 'কপি',
  'chrome.copied': 'কপি হয়েছে।',
  'chrome.unpair': 'জোড়া খুলুন',
  'chrome.state.off': 'বন্ধ।',
  'chrome.state.notPaired': 'এখনো ক্রোমের সঙ্গে জোড়া লাগানো হয়নি।',
  'chrome.state.waiting': 'জোড়া লাগানো হয়েছে। ক্রোমের অপেক্ষায় (ক্রোম খুলুন; এক্সটেনশন প্রতি ৩০ সেকেন্ডে যোগাযোগ করে)।',
  'chrome.state.connected': 'ক্রোম সংযুক্ত (এক্সটেনশন {version})।',
  'chrome.tabs': 'জার্ভিস এখন যে ট্যাবগুলো ব্যবহার করছে',
  'chrome.noTabs': 'কোনোটি নয়।',
  'chrome.stop': 'থামান',
  'chrome.stopAll': 'সব থামান',
  'chrome.problem.port_busy': 'সংযোগের পোর্টটি অন্য একটি প্রোগ্রাম ব্যবহার করছে। অন্য একটি বেছে নিতে “নতুন জোড়া লাগানোর কোড” চাপুন।',
  'chrome.problem.listen_failed': 'জার্ভিস ক্রোমের জন্য তার স্থানীয় সংযোগ খুলতে পারেনি।',
  'chrome.problem.secure_storage_unavailable': 'এই পিসি জোড়া লাগানোর কোড নিরাপদে রাখতে পারে না, তাই ক্রোম নিয়ন্ত্রণ জোড়া লাগানো যাবে না।',
  'chrome.problem.not_saved': 'জোড়া লাগানোর কোড সংরক্ষণ করা যায়নি।',
  'chrome.flag': 'ক্রোম নিয়ন্ত্রণে: {site}',
  'chrome.flagMore': 'ক্রোম নিয়ন্ত্রণে: {site} +{more}',
  'chrome.flagHint': 'আপনার নিজের ক্রোমে আপনার দেওয়া একটি ট্যাব জার্ভিস ব্যবহার করছে। কিছু পাঠানো, কেনা বা মুছে ফেলার আগে এটি জিজ্ঞেস করে। থামালে ট্যাবটি আপনার কাছে ফিরে যায়।',
  'chrome.err.bad_site': 'এটি কোনো ওয়েবসাইটের নাম নয়। example.com-এর মতো করে লিখুন।',
  'chrome.err.exists': 'সাইটটি আগে থেকেই তালিকায় আছে।',
  'chrome.err.unknown_site': 'সাইটটি আর তালিকায় নেই।',
  'chrome.err.too_many': 'তালিকা ভরা। আগে একটি সাইট সরান।',
  'chrome.err.locked': 'এটি বদলাতে জার্ভিস আনলক করুন।',
  'chrome.err.off': 'আগে ক্রোম নিয়ন্ত্রণ চালু করুন।',
  'chrome.err.missing': 'এক্সটেনশনের ফোল্ডারটি এই ইনস্টলেশনে নেই।',
  'chrome.err.failed': 'কাজ হয়নি। আবার চেষ্টা করুন।',
  'chrome.err.no_bridge': 'এখানে পাওয়া যায় না।',
  'chrome.err.not_allowed': 'অ্যাপের এই সংস্করণে পাওয়া যায় না।',
  'chrome.locked': 'ক্রোম নিয়ন্ত্রণ দেখতে বা বদলাতে জার্ভিস আনলক করুন।',
};

export function cx(key: ChromeKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? CHROME_BN : CHROME_EN)[key] ?? CHROME_EN[key]);
  if (!vars) return text;
  return fillVars(text, vars);
}

/** An error code from main as a sentence. */
export function chromeError(f: { code: string; message?: string }): string {
  const key = `chrome.err.${f.code}` as ChromeKey;
  if (key in CHROME_EN) return cx(key);
  const problem = `chrome.problem.${f.code}` as ChromeKey;
  if (problem in CHROME_EN) return cx(problem);
  return cx('chrome.err.failed');
}
