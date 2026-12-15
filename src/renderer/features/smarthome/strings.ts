import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of Smart home (Settings section, privacy flag), English and Bangla. The app's own
 * tables (i18n/*.ts) win as soon as they carry a key; until then the text comes from here
 * (scratchpad b4-home-i18n.tsv has the same rows).
 */
export const HOME_EN = {
  'shome.nav': 'Smart home',
  'shome.navNote': 'Home Assistant on your network',
  'shome.title': 'Smart home',
  'shome.intro':
    'Connect your own Home Assistant, and Jarvis can see and switch the devices you allow below, when you ask. Locks, alarms, garage doors and other covers, heating and cooling, and scenes change only after you press Approve, every time. What Jarvis sees of your devices is passed to the AI brain you chose, so it can answer you. Nothing is read until you connect.',
  'shome.insecure': 'Secure storage is not available on this PC, so the access token cannot be saved here.',
  'shome.locked': 'Unlock Jarvis to change these settings.',
  'shome.connection': 'Connection',
  'shome.status': 'Status',
  'shome.notConnected': 'Not connected',
  'shome.connectedTo': 'Saved: {url}',
  'shome.url': 'Home Assistant address',
  'shome.urlPlaceholder': 'http://192.168.1.20:8123',
  'shome.token': 'Long-lived access token',
  'shome.tokenSaved': 'Saved (type a new one to replace it)',
  'shome.save': 'Save',
  'shome.test': 'Test',
  'shome.forget': 'Forget',
  'shome.saved': 'Saved. Press Test to check it.',
  'shome.forgotten': 'Forgotten. The address, the token and the list below were deleted from this PC.',
  'shome.warnPlain':
    'This address is not https and not on your home network: the access token and your devices’ state would cross the internet unencrypted. Use an https address (or your Home Assistant’s address at home).',
  'shome.httpLocal': 'Plain http on your home network: fine for most homes. Anyone on the same network could read the traffic.',
  'shome.testing': 'Asking Home Assistant…',
  'shome.testOk': 'Home Assistant {version} answered: {total} entities, {visible} of them Jarvis may see.',
  'shome.testOkNoVersion': 'Home Assistant answered: {total} entities, {visible} of them Jarvis may see.',
  'shome.how': 'How to make an access token (one time)',
  'shome.step1': 'In Home Assistant, open your profile (your name at the bottom left).',
  'shome.step2': 'Open the Security tab, scroll to "Long-lived access tokens" and press Create token.',
  'shome.step3': 'Name it "Jarvis", copy the token (it is shown only once) and paste it here with your Home Assistant address, then press Save and Test.',
  'shome.allowTitle': 'What Jarvis may see and control',
  'shome.allowHint': 'Only these devices are shown to Jarvis or changed. Anything not listed here (automations, scripts, cameras, people) is never touched.',
  'shome.mode.off': 'Off',
  'shome.mode.read': 'See only',
  'shome.mode.control': 'See and control',
  'shome.mode.approve': 'See; changes need my Approve',
  'shome.approveNote': 'Changes always wait for your Approve on screen, every time.',
  'shome.d.light': 'Lights',
  'shome.d.switch': 'Switches and plugs',
  'shome.d.media_player': 'TVs and speakers',
  'shome.d.fan': 'Fans',
  'shome.d.climate': 'Heating and cooling',
  'shome.d.lock': 'Locks',
  'shome.d.alarm_control_panel': 'Alarm',
  'shome.d.cover': 'Garage doors, gates, blinds',
  'shome.d.scene': 'Scenes',
  'shome.d.sensor': 'Sensors (temperature, power…)',
  'shome.d.binary_sensor': 'Door / window / motion sensors',
  'shome.areas': 'Areas',
  'shome.areasHint': 'None ticked = every area.',
  'shome.areasUnavailable': 'Unavailable: Home Assistant did not name its areas. With an area ticked, Jarvis sees nothing until it does.',
  'shome.areasTestFirst': 'Press Test to list your areas.',
  'shome.devices': 'Only these devices',
  'shome.devicesHint': 'None ticked = every device of the kinds and areas above.',
  'shome.devicesFilter': 'Filter devices',
  'shome.devicesTestFirst': 'Press Test to list your devices.',
  'shome.devicesMore': '{count} more not shown: use the filter.',
  'shome.flag': 'Smart home',
  'shome.flagHint': 'Jarvis is talking to your Home Assistant right now (reading or switching a device), because you asked.',
  'shome.err.locked': 'Unlock Jarvis first.',
  'shome.err.not_configured': 'Enter the address and the token, and press Save first.',
  'shome.err.url_invalid': 'That address does not look right. It should look like http://192.168.1.20:8123.',
  'shome.err.token_invalid': 'That token does not look right. Copy it again from Home Assistant.',
  'shome.err.token_needed': 'The address changed: paste the access token again.',
  'shome.err.unauthorized': 'Home Assistant did not accept the token. Make a new one and paste it here.',
  'shome.err.forbidden': 'Home Assistant refused this. The token’s user may need to be an administrator.',
  'shome.err.network': 'Could not reach Home Assistant at that address. Is it on, and is this PC on the same network?',
  'shome.err.timeout': 'Home Assistant did not answer in time.',
  'shome.err.redirect': 'Home Assistant answered with a redirect. Enter the address it redirects to.',
  'shome.err.not_found': 'That address answered, but it does not look like Home Assistant.',
  'shome.err.server_error': 'Home Assistant had a problem. Try again later.',
  'shome.err.too_large': 'Home Assistant’s answer was too large.',
  'shome.err.secure_storage_unavailable': 'Secure storage is not available on this PC, so nothing was saved.',
  'shome.err.key_file_unreadable': 'The saved Home Assistant file could not be read, so it was left as it is.',
  'shome.err.not_allowed': 'Smart home is not available in this version of the app.',
  'shome.err.failed': 'It did not work. Try again.',
} as const;

export type HomeKey = keyof typeof HOME_EN;

export const HOME_BN: Record<HomeKey, string> = {
  'shome.nav': 'স্মার্ট হোম',
  'shome.navNote': 'আপনার নেটওয়ার্কের হোম অ্যাসিস্ট্যান্ট',
  'shome.title': 'স্মার্ট হোম',
  'shome.intro':
    'আপনার নিজের হোম অ্যাসিস্ট্যান্ট যুক্ত করুন: আপনি বললে জার্ভিস নিচে অনুমতি দেওয়া ডিভাইসগুলো দেখতে ও চালু-বন্ধ করতে পারবে। তালা, অ্যালার্ম, গ্যারেজের দরজা ও অন্যান্য কভার, হিটিং ও কুলিং, আর সিন বদলায় শুধু আপনি প্রতিবার অনুমোদন চাপলে। জার্ভিস আপনার ডিভাইসের যা দেখে তা আপনার বেছে নেওয়া এআই ব্রেইনের কাছে যায়, যাতে সে উত্তর দিতে পারে। যুক্ত না করা পর্যন্ত কিছুই পড়া হয় না।',
  'shome.insecure': 'এই পিসিতে নিরাপদ সংরক্ষণ নেই, তাই এখানে অ্যাক্সেস টোকেন রাখা যাবে না।',
  'shome.locked': 'এই সেটিংস বদলাতে জার্ভিস আনলক করুন।',
  'shome.connection': 'সংযোগ',
  'shome.status': 'অবস্থা',
  'shome.notConnected': 'যুক্ত নয়',
  'shome.connectedTo': 'সংরক্ষিত: {url}',
  'shome.url': 'হোম অ্যাসিস্ট্যান্টের ঠিকানা',
  'shome.urlPlaceholder': 'http://192.168.1.20:8123',
  'shome.token': 'দীর্ঘমেয়াদি অ্যাক্সেস টোকেন',
  'shome.tokenSaved': 'রাখা আছে (বদলাতে নতুনটি লিখুন)',
  'shome.save': 'সংরক্ষণ',
  'shome.test': 'পরীক্ষা',
  'shome.forget': 'মুছে ফেলুন',
  'shome.saved': 'সংরক্ষিত হয়েছে। যাচাই করতে পরীক্ষা চাপুন।',
  'shome.forgotten': 'মুছে ফেলা হয়েছে। ঠিকানা, টোকেন আর নিচের তালিকা এই পিসি থেকে মুছে গেছে।',
  'shome.warnPlain':
    'এই ঠিকানা https নয় এবং আপনার বাড়ির নেটওয়ার্কেও নয়: অ্যাক্সেস টোকেন আর আপনার ডিভাইসের অবস্থা এনক্রিপশন ছাড়াই ইন্টারনেট দিয়ে যাবে। একটি https ঠিকানা (বা বাড়িতে আপনার হোম অ্যাসিস্ট্যান্টের ঠিকানা) ব্যবহার করুন।',
  'shome.httpLocal': 'বাড়ির নেটওয়ার্কে সাধারণ http: বেশিরভাগ বাড়ির জন্য ঠিক আছে। একই নেটওয়ার্কের যে কেউ এই আদান-প্রদান পড়তে পারে।',
  'shome.testing': 'হোম অ্যাসিস্ট্যান্টকে জিজ্ঞেস করা হচ্ছে…',
  'shome.testOk': 'হোম অ্যাসিস্ট্যান্ট {version} উত্তর দিয়েছে: {total}টি এন্টিটি, এর মধ্যে {visible}টি জার্ভিস দেখতে পারে।',
  'shome.testOkNoVersion': 'হোম অ্যাসিস্ট্যান্ট উত্তর দিয়েছে: {total}টি এন্টিটি, এর মধ্যে {visible}টি জার্ভিস দেখতে পারে।',
  'shome.how': 'অ্যাক্সেস টোকেন যেভাবে বানাবেন (একবারই)',
  'shome.step1': 'হোম অ্যাসিস্ট্যান্টে আপনার প্রোফাইল খুলুন (নিচে বাঁ দিকে আপনার নাম)।',
  'shome.step2': 'Security ট্যাব খুলুন, "Long-lived access tokens" পর্যন্ত নামুন আর Create token চাপুন।',
  'shome.step3': 'নাম দিন "Jarvis", টোকেনটি কপি করুন (এটি একবারই দেখানো হয়) আর আপনার হোম অ্যাসিস্ট্যান্টের ঠিকানাসহ এখানে বসান, তারপর সংরক্ষণ ও পরীক্ষা চাপুন।',
  'shome.allowTitle': 'জার্ভিস কী দেখতে ও চালাতে পারবে',
  'shome.allowHint': 'শুধু এই ডিভাইসগুলোই জার্ভিসকে দেখানো হয় বা বদলানো হয়। এখানে নেই এমন কিছু (অটোমেশন, স্ক্রিপ্ট, ক্যামেরা, মানুষ) কখনো ছোঁয়া হয় না।',
  'shome.mode.off': 'বন্ধ',
  'shome.mode.read': 'শুধু দেখবে',
  'shome.mode.control': 'দেখবে ও চালাবে',
  'shome.mode.approve': 'দেখবে; বদলাতে আমার অনুমোদন লাগবে',
  'shome.approveNote': 'বদলানোর আগে প্রতিবার স্ক্রিনে আপনার অনুমোদনের অপেক্ষা করা হয়।',
  'shome.d.light': 'বাতি',
  'shome.d.switch': 'সুইচ ও প্লাগ',
  'shome.d.media_player': 'টিভি ও স্পিকার',
  'shome.d.fan': 'ফ্যান',
  'shome.d.climate': 'হিটিং ও কুলিং',
  'shome.d.lock': 'তালা',
  'shome.d.alarm_control_panel': 'অ্যালার্ম',
  'shome.d.cover': 'গ্যারেজের দরজা, গেট, পর্দা',
  'shome.d.scene': 'সিন',
  'shome.d.sensor': 'সেন্সর (তাপমাত্রা, বিদ্যুৎ…)',
  'shome.d.binary_sensor': 'দরজা / জানালা / নড়াচড়ার সেন্সর',
  'shome.areas': 'এলাকা',
  'shome.areasHint': 'কোনোটি টিক না দিলে = সব এলাকা।',
  'shome.areasUnavailable': 'পাওয়া যায়নি: হোম অ্যাসিস্ট্যান্ট তার এলাকাগুলোর নাম দেয়নি। কোনো এলাকা টিক দেওয়া থাকলে, তা না দেওয়া পর্যন্ত জার্ভিস কিছুই দেখবে না।',
  'shome.areasTestFirst': 'আপনার এলাকাগুলোর তালিকা পেতে পরীক্ষা চাপুন।',
  'shome.devices': 'শুধু এই ডিভাইসগুলো',
  'shome.devicesHint': 'কোনোটি টিক না দিলে = উপরের ধরন ও এলাকার সব ডিভাইস।',
  'shome.devicesFilter': 'ডিভাইস খুঁজুন',
  'shome.devicesTestFirst': 'আপনার ডিভাইসগুলোর তালিকা পেতে পরীক্ষা চাপুন।',
  'shome.devicesMore': 'আরও {count}টি দেখানো হয়নি: খোঁজার ঘর ব্যবহার করুন।',
  'shome.flag': 'স্মার্ট হোম',
  'shome.flagHint': 'আপনি বলেছেন বলে জার্ভিস এখন আপনার হোম অ্যাসিস্ট্যান্টের সাথে কথা বলছে (কোনো ডিভাইস পড়ছে বা চালু-বন্ধ করছে)।',
  'shome.err.locked': 'আগে জার্ভিস আনলক করুন।',
  'shome.err.not_configured': 'আগে ঠিকানা ও টোকেন লিখে সংরক্ষণ চাপুন।',
  'shome.err.url_invalid': 'ঠিকানাটি ঠিক মনে হচ্ছে না। এটি দেখতে http://192.168.1.20:8123 এর মতো হওয়া উচিত।',
  'shome.err.token_invalid': 'টোকেনটি ঠিক মনে হচ্ছে না। হোম অ্যাসিস্ট্যান্ট থেকে আবার কপি করুন।',
  'shome.err.token_needed': 'ঠিকানা বদলেছে: অ্যাক্সেস টোকেনটি আবার বসান।',
  'shome.err.unauthorized': 'হোম অ্যাসিস্ট্যান্ট টোকেনটি গ্রহণ করেনি। নতুন একটি বানিয়ে এখানে বসান।',
  'shome.err.forbidden': 'হোম অ্যাসিস্ট্যান্ট এটি প্রত্যাখ্যান করেছে। টোকেনের ব্যবহারকারীকে হয়তো অ্যাডমিনিস্ট্রেটর হতে হবে।',
  'shome.err.network': 'ওই ঠিকানায় হোম অ্যাসিস্ট্যান্টের সাথে যোগাযোগ করা যায়নি। এটি কি চালু আছে, আর এই পিসি কি একই নেটওয়ার্কে আছে?',
  'shome.err.timeout': 'হোম অ্যাসিস্ট্যান্ট সময়মতো উত্তর দেয়নি।',
  'shome.err.redirect': 'হোম অ্যাসিস্ট্যান্ট অন্য ঠিকানায় পাঠিয়ে দিচ্ছে। যে ঠিকানায় পাঠাচ্ছে সেটি লিখুন।',
  'shome.err.not_found': 'ওই ঠিকানা উত্তর দিয়েছে, কিন্তু এটি হোম অ্যাসিস্ট্যান্ট বলে মনে হচ্ছে না।',
  'shome.err.server_error': 'হোম অ্যাসিস্ট্যান্টে সমস্যা হয়েছে। পরে আবার চেষ্টা করুন।',
  'shome.err.too_large': 'হোম অ্যাসিস্ট্যান্টের উত্তর খুব বড় ছিল।',
  'shome.err.secure_storage_unavailable': 'এই পিসিতে নিরাপদ সংরক্ষণ নেই, তাই কিছুই সংরক্ষণ হয়নি।',
  'shome.err.key_file_unreadable': 'সংরক্ষিত হোম অ্যাসিস্ট্যান্ট ফাইলটি পড়া যায়নি, তাই সেটি যেমন ছিল তেমনই রাখা হয়েছে।',
  'shome.err.not_allowed': 'অ্যাপের এই সংস্করণে স্মার্ট হোম নেই।',
  'shome.err.failed': 'কাজ হয়নি। আবার চেষ্টা করুন।',
};

export function homeText(key: HomeKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? HOME_BN : HOME_EN)[key] ?? HOME_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** Same lookup, shorter name. */
export const hx = homeText;

/** The plain text for a failure code from main (falls back to its own message, then "It did not work"). */
export function homeError(res: { code?: string; message?: string } | null | undefined): string {
  const key = `shome.err.${res?.code ?? ''}`;
  if (key in HOME_EN) return hx(key as HomeKey);
  return res?.message || hx('shome.err.failed');
}
