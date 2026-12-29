// Words for what a core brings along: its pages, its own actions, the voice and the status flags.
import { clone, registerStrings, type Widen } from '../i18n';
const EN = {
  pages: 'Pages', windows: 'Windows', actions: 'Actions', voice: 'Voice', all: 'Everything', find: 'Search', none: 'The core has not said what it can open.',
  opening: 'Opening…', stands: 'The page is shown here by the app itself.', offline: 'The core is offline. The page comes back with it.', failed: 'The page did not open.',
  flags: 'What is on now', mode: (s: string) => `Voice: ${s}`, hold: 'Hold to talk', far: (s: string) => `Kept by ${s}`, notLoaded: 'That chat could not be read',
};
type Words = Widen<typeof EN>;
const BN: Words = {
  pages: 'পাতা', windows: 'উইন্ডো', actions: 'কাজ', voice: 'কথা', all: 'সবকিছু', find: 'খুঁজুন', none: 'কোর এখনো বলেনি কী কী খুলতে পারে।',
  opening: 'খোলা হচ্ছে…', stands: 'পাতাটি অ্যাপ নিজে এখানে দেখায়।', offline: 'কোর অফলাইন। চালু হলে পাতাটি ফিরে আসবে।', failed: 'পাতাটি খোলেনি।',
  flags: 'এখন যা চালু আছে', mode: (s: string) => `কথা: ${s}`, hold: 'চেপে ধরে কথা বলুন', far: (s: string) => `${s}-এ রাখা`, notLoaded: 'চ্যাটটি পড়া গেল না',
};
export const BX = clone(EN) as Words; registerStrings(BX, EN as Words, BN);
