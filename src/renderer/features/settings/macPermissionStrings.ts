import { fillVars, language } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * Settings → Safety → macOS permissions (electron/platform/permissions.js, `platform:permissions`).
 * Shown on a Mac only. English and Bangla, like the local-only group's (localOnlyStrings.ts).
 * System Settings lists the app by its own name, which does not change with the assistant's name,
 * so these words say "this app" where they point into System Settings.
 */
export const MAC_PERMISSIONS_EN = {
  title: 'macOS permissions',
  intro:
    'macOS asks once for each permission, for this app itself. Nothing here asks by itself: press Ask, or open System Settings. After you allow Screen Recording or Accessibility, restart the app.',
  failed: 'The macOS permissions could not be read.',
  ask: 'Ask',
  open: 'Open System Settings',
  asking: 'Asking macOS…',
  nowGranted: '{name}: allowed.',
  stillDenied: '{name} is still not allowed. If macOS did not ask, open System Settings and allow this app there.',
  cannotAsk: 'macOS gives apps no way to ask for {name}. Open System Settings and allow this app there.',
  openFailed: 'System Settings could not be opened.',
  'name.microphone': 'Microphone',
  'name.screen': 'Screen Recording',
  'name.accessibility': 'Accessibility',
  'name.camera': 'Camera',
  'name.automation': 'Automation',
  'name.inputMonitoring': 'Input Monitoring',
  'for.microphone': 'Talking to Jarvis, the wake word and meeting notes.',
  'for.screen': '“Look at my screen”, Awareness pictures and screen control. Without it a screen picture is refused, never sent as an empty desktop.',
  'for.accessibility': 'Mouse and keyboard control, quick keys and gesture control. Without it they are refused instead of doing nothing.',
  'for.camera': 'Camera tools, gesture control and Face Lock.',
  'for.automation': 'Asking System Events which window is in front.',
  'for.inputMonitoring': 'A stop key that listens to the keyboard (planned, not built).',
  'state.granted': 'Allowed',
  'state.denied': 'Not allowed',
  'state.not-granted': 'Not allowed',
  'state.not-determined': 'Not asked yet',
  'state.restricted': 'Blocked by a device profile or Screen Time',
  'state.unknown': 'Could not be read',
  'state.cannot-check': 'macOS does not let apps read this',
} as const;

export type MacPermissionKey = keyof typeof MAC_PERMISSIONS_EN;

export const MAC_PERMISSIONS_BN: Record<MacPermissionKey, string> = {
  title: 'macOS অনুমতি',
  intro:
    'প্রতিটি অনুমতির জন্য macOS একবারই জিজ্ঞেস করে, এই অ্যাপের জন্যই। এখান থেকে নিজে থেকে কিছু জিজ্ঞেস করা হয় না: Ask চাপুন, অথবা System Settings খুলুন। Screen Recording বা Accessibility-র অনুমতি দেওয়ার পর অ্যাপটি আবার চালু করুন।',
  failed: 'macOS অনুমতিগুলো পড়া যায়নি।',
  ask: 'Ask',
  open: 'System Settings খুলুন',
  asking: 'macOS-কে জিজ্ঞেস করা হচ্ছে…',
  nowGranted: '{name}: অনুমতি দেওয়া হয়েছে।',
  stillDenied: '{name}-এর অনুমতি এখনও নেই। macOS জিজ্ঞেস না করলে System Settings খুলে সেখানে এই অ্যাপকে অনুমতি দিন।',
  cannotAsk: '{name}-এর জন্য অ্যাপকে জিজ্ঞেস করার কোনো উপায় macOS দেয় না। System Settings খুলে সেখানে এই অ্যাপকে অনুমতি দিন।',
  openFailed: 'System Settings খোলা যায়নি।',
  'name.microphone': 'Microphone',
  'name.screen': 'Screen Recording',
  'name.accessibility': 'Accessibility',
  'name.camera': 'Camera',
  'name.automation': 'Automation',
  'name.inputMonitoring': 'Input Monitoring',
  'for.microphone': 'জার্ভিসের সঙ্গে কথা বলা, ওয়েক ওয়ার্ড আর মিটিং নোট।',
  'for.screen': '“আমার স্ক্রিন দেখো”, Awareness-এর ছবি আর স্ক্রিন নিয়ন্ত্রণ। এটি ছাড়া স্ক্রিনের ছবি নেওয়া বাতিল হয়, কখনও খালি ডেস্কটপ পাঠানো হয় না।',
  'for.accessibility': 'মাউস ও কিবোর্ড নিয়ন্ত্রণ, কুইক কী আর জেসচার নিয়ন্ত্রণ। এটি ছাড়া এগুলো কিছু না করে চুপ থাকে না, সরাসরি বাতিল হয়।',
  'for.camera': 'ক্যামেরার টুল, জেসচার নিয়ন্ত্রণ আর Face Lock।',
  'for.automation': 'সামনে কোন উইন্ডো আছে তা System Events-কে জিজ্ঞেস করা।',
  'for.inputMonitoring': 'কিবোর্ড শুনে থামানোর একটি কী (পরিকল্পনায় আছে, এখনও তৈরি হয়নি)।',
  'state.granted': 'অনুমতি আছে',
  'state.denied': 'অনুমতি নেই',
  'state.not-granted': 'অনুমতি নেই',
  'state.not-determined': 'এখনও জিজ্ঞেস করা হয়নি',
  'state.restricted': 'ডিভাইস প্রোফাইল বা Screen Time আটকে রেখেছে',
  'state.unknown': 'পড়া যায়নি',
  'state.cannot-check': 'macOS অ্যাপকে এটি পড়তে দেয় না',
};

export function mpt(key: MacPermissionKey, vars?: Record<string, string | number>): string {
  const text = withName((language() === 'bn' ? MAC_PERMISSIONS_BN : MAC_PERMISSIONS_EN)[key] ?? MAC_PERMISSIONS_EN[key]);
  return vars ? fillVars(text, vars) : text;
}
