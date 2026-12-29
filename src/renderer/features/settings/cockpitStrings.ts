import { language } from '../../i18n';
import { withName } from '../../i18n/name';

/** Settings → Interface → Cockpit link, in English and Bangla (kept beside the group, like liveStrings.ts). */
export const COCKPIT_EN = {
  style: 'Interface style',
  use: 'Use the cockpit',
  useHint: 'A second interface that floats over your screen: the orb, live windows, chat and voice. This one stays as it is and keeps running; “Classic interface” in the cockpit brings you back here.',
  notBuilt: 'The cockpit is not part of this build.',
  stopped: 'The cockpit stopped, so this interface came back.',
  restartNeeded: 'Your choice is saved. On this desktop (Wayland) the cockpit opens after the app has been restarted.',
  restartNow: 'Restart now',
  cosmicKeys: 'On COSMIC the cockpit adds its Ctrl+Alt keys to COSMIC’s custom shortcuts (COSMIC Settings, Keyboard) the first time it opens, and keeps a copy of your list as it was. You can remove them there at any time.',
  title: 'Cockpit link',
  label: 'Let the cockpit on this PC connect to Jarvis',
  hint: 'Off by default. The cockpit is a separate interface that can chat, start and stop talking, and show your tasks, calendar and mail. It works on this PC only and needs the link you copy here. It can say No to an approval, never Yes: that stays in this window.',
  notRunning: 'The link could not start. Another program may be using its ports.',
  waiting: 'Ready. No cockpit is connected.',
  connected: 'A cockpit is connected.',
  copy: 'Copy the link',
  copied: 'Copied for one minute. Paste it in the cockpit, under Controls, Connection.',
  renew: 'Make a new link',
  renewed: 'The old link no longer works. Copy the new one.',
  failed: 'That did not work. Try again.',
  locked: 'Jarvis is locked. Unlock it first.',
};
type Key = keyof typeof COCKPIT_EN;
export const COCKPIT_BN: Record<Key, string> = {
  style: 'ইন্টারফেসের ধরন',
  use: 'ককপিট ব্যবহার করুন',
  useHint: 'দ্বিতীয় একটা ইন্টারফেস, স্ক্রিনের ওপর ভাসে: অর্ব, লাইভ উইন্ডো, চ্যাট আর ভয়েস। এই ইন্টারফেস যেমন আছে তেমনই থাকে আর চলতে থাকে; ককপিটের “ক্লাসিক ইন্টারফেস” চাপলে এখানে ফিরে আসবেন।',
  notBuilt: 'এই বিল্ডে ককপিট নেই।',
  stopped: 'ককপিট থেমে গেছে, তাই এই ইন্টারফেস ফিরে এসেছে।',
  restartNeeded: 'আপনার পছন্দ সেভ হয়েছে। এই ডেস্কটপে (Wayland) অ্যাপ আবার চালু করার পর ককপিট খুলবে।',
  restartNow: 'এখনই আবার চালু করুন',
  cosmicKeys: 'COSMIC-এ ককপিট প্রথমবার খোলার সময় তার Ctrl+Alt কি-গুলো COSMIC-এর কাস্টম শর্টকাটে (COSMIC Settings, Keyboard) যোগ করে, আর আপনার আগের তালিকার একটা কপি রেখে দেয়। ওখান থেকে যেকোনো সময় এগুলো মুছে ফেলতে পারবেন।',
  title: 'ককপিট লিংক',
  label: 'এই পিসির ককপিটকে Jarvis-এর সঙ্গে যুক্ত হতে দিন',
  hint: 'শুরুতে বন্ধ থাকে। ককপিট আলাদা একটা ইন্টারফেস: চ্যাট করা, কথা শুরু ও বন্ধ করা, আর আপনার কাজ, ক্যালেন্ডার ও মেইল দেখানো যায়। এটা শুধু এই পিসিতে চলে, আর এখান থেকে কপি করা লিংক লাগে। কোনো অনুমতিতে "না" বলতে পারে, "হ্যাঁ" কখনো নয়: সেটা এই উইন্ডোতেই থাকে।',
  notRunning: 'লিংক চালু হয়নি। অন্য কোনো প্রোগ্রাম হয়তো পোর্টটা ব্যবহার করছে।',
  waiting: 'তৈরি আছে। কোনো ককপিট যুক্ত নেই।',
  connected: 'একটা ককপিট যুক্ত আছে।',
  copy: 'লিংক কপি করুন',
  copied: 'এক মিনিটের জন্য কপি হয়েছে। ককপিটের Controls, Connection-এ পেস্ট করুন।',
  renew: 'নতুন লিংক বানান',
  renewed: 'আগের লিংক আর কাজ করবে না। নতুনটা কপি করুন।',
  failed: 'কাজটা হয়নি। আবার চেষ্টা করুন।',
  locked: 'Jarvis লক করা আছে। আগে আনলক করুন।',
};

export function cockpit(key: Key): string {
  return withName((language() === 'bn' ? COCKPIT_BN : COCKPIT_EN)[key]);
}
