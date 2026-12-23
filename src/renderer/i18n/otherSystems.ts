import type { UiLanguage } from './index';

/**
 * The words for a computer that is not Windows (Linux, macOS).
 *
 * The main tables (en.ts, bn.ts) were written for Windows and name it: "Start Jarvis with
 * Windows", "when Windows locks". On another system those lines are wrong, so the keys below
 * are looked up here first there (index.ts t()). Only lines that the other systems really show
 * are listed; a line about a Windows-only feature keeps its Windows wording.
 */
export const OTHER_SYSTEM: Record<UiLanguage, Record<string, string>> = {
  en: {
    'error.micDeniedDetail': "Allow the microphone for Jarvis in your system's privacy settings.",
    'settings.err.system': 'Your computer did not accept the change.',
    'settings.nav.startupNote': 'Start when you sign in',
    'startup.savedDev': 'Saved for this development copy (the system itself is not changed).',
    'startup.intro': 'Whether Jarvis is ready when you sign in to your computer.',
    'startup.label': 'Start Jarvis when I sign in',
    'startup.blocked': 'The system has switched this off. Switch it on here again.',
    'startup.readError': 'The system did not say whether Jarvis starts with it.',
    'explore.s.startup.b': 'Settings > Startup has me ready when you sign in to your computer. Notifications sets quiet hours and where alerts go.',
    'explore.s.facelock.b': 'Settings > Face Lock: I lock when your computer locks or sleeps, and open with your face or your PIN.',
    'ptt.err.register': 'The desktop did not accept this shortcut. Pick a different one.',
    'ptt.err.blocked': 'The desktop uses this shortcut. Pick a different one.',
    'facelock.intro': 'Locks Jarvis when your computer locks or sleeps, and when you ask. It opens with your face or your PIN.',
    'face.camDenied': "Camera access is blocked. Allow the camera for Jarvis in your system's privacy settings, then try again.",
    'enrol.factWhere':
      'The face prints and a scrambled form of your PIN are saved in one file on this PC (face_lock.json in the Jarvis data folder), encrypted with a key from your desktop keyring. Nothing is uploaded: the check runs on this PC.',
    'enrol.done': 'Face Lock is on. Jarvis will ask for your face the next time it opens or after your computer locks.',
    'blocked.hint': 'One phrase per line. Jarvis refuses any command that contains one, before asking you, on top of its own rules. Example: mkfs, shutdown, rm -rf ~/Work',
    'docs.err.open_failed': 'Your computer could not open it. Is a program for this kind of file installed?',
  },
  bn: {
    'error.micDeniedDetail': 'আপনার সিস্টেমের প্রাইভেসি সেটিংসে Jarvis-কে মাইক্রোফোনের অনুমতি দিন।',
    'settings.err.system': 'আপনার কম্পিউটার পরিবর্তনটা নেয়নি।',
    'settings.nav.startupNote': 'সাইন ইন করলে চালু',
    'startup.savedDev': 'এই ডেভেলপমেন্ট কপির জন্য সেভ হয়েছে (সিস্টেম নিজে বদলায়নি)।',
    'startup.intro': 'কম্পিউটারে সাইন ইন করলেই Jarvis তৈরি থাকবে কি না।',
    'startup.label': 'সাইন ইন করলেই Jarvis চালু করো',
    'startup.blocked': 'সিস্টেম এটা বন্ধ করে দিয়েছে। এখানে আবার চালু করুন।',
    'startup.readError': 'Jarvis সিস্টেমের সাথে চালু হয় কি না, সিস্টেম জানায়নি।',
    'explore.s.startup.b': 'সেটিংস > চালু হওয়া: কম্পিউটারে সাইন ইন করলেই আমি তৈরি। নোটিফিকেশন-এ নীরব সময় আর অ্যালার্ট কোথায় যাবে তা ঠিক হয়।',
    'explore.s.facelock.b': 'সেটিংস > Face Lock: কম্পিউটার লক হলে বা ঘুমালে আমি লক হই, আর আপনার মুখ বা PIN দিয়ে খুলি।',
    'ptt.err.register': 'ডেস্কটপ এই shortcut নেয়নি। অন্যটি বাছুন।',
    'ptt.err.blocked': 'ডেস্কটপ এই shortcut ব্যবহার করে। অন্যটি বাছুন।',
    'facelock.intro': 'কম্পিউটার লক বা স্লিপ হলে, আর আপনি চাইলে Jarvis লক হয়ে যায়। খোলে আপনার মুখ বা PIN দিয়ে।',
    'face.camDenied': 'ক্যামেরা ব্যবহারের অনুমতি বন্ধ। আপনার সিস্টেমের প্রাইভেসি সেটিংসে Jarvis-কে ক্যামেরার অনুমতি দিন, তারপর আবার চেষ্টা করুন।',
    'enrol.factWhere':
      'ফেস প্রিন্ট এবং আপনার PIN-এর একটি এলোমেলো করা রূপ এই পিসির একটি ফাইলে (Jarvis ডেটা ফোল্ডারে face_lock.json) রাখা হয়, আপনার ডেস্কটপ কিরিং-এর চাবি দিয়ে এনক্রিপ্ট করা। কিছুই আপলোড হয় না: যাচাই এই পিসিতেই হয়।',
    'enrol.done': 'ফেস লক চালু। পরের বার খোলার সময় বা কম্পিউটার লক হওয়ার পরে Jarvis আপনার মুখ চাইবে।',
    'blocked.hint': 'প্রতি লাইনে একটি শব্দগুচ্ছ। কোনো কমান্ডে এর একটি থাকলে জার্ভিস জিজ্ঞেস করার আগেই তা ফিরিয়ে দেয়, নিজের নিয়মের পাশাপাশি। উদাহরণ: mkfs, shutdown, rm -rf ~/Work',
    'docs.err.open_failed': 'আপনার কম্পিউটার এটি খুলতে পারেনি। এই ধরনের ফাইলের কোনো প্রোগ্রাম ইনস্টল করা আছে কি?',
  },
};

/**
 * macOS only, looked up before OTHER_SYSTEM there (UI-01, UI-09, UI-11): the Mac's key names
 * (⌘ for the launcher and the gesture stop key, which accept Command; Control + Option + Esc for the
 * emergency stop, a Control key binding), Finder and the Trash, the System Settings panes, and the
 * Login Items approval macOS asks for before Jarvis starts at sign-in (platform/adapters/macos/login-item.js).
 */
export const MAC_SYSTEM: Record<UiLanguage, Record<string, string>> = {
  en: {
    'error.micDeniedDetail': 'Allow the microphone for Jarvis in System Settings > Privacy & Security > Microphone.',
    'face.camDenied': 'Camera access is blocked. Allow the camera for Jarvis in System Settings > Privacy & Security > Camera, then try again.',
    'startup.blocked': 'macOS is waiting for your approval: open System Settings > General > Login Items and switch Jarvis on there.',
    'startup.readError': 'macOS did not say whether Jarvis starts when you sign in.',
    'skills.folderHint': 'Open the skills folder in Finder',
    'skills.deleted': 'Deleted {name}. It is in the Trash if you need it back.',
    'skills.deleteQ': 'Delete {name}? It goes to the Trash.',
    'launch.button': 'Command launcher (⌘ + K)',
    'tour.launcherBody': '⌘ + K opens a list of every page and action. Type a few letters and press Return.',
    'explore.s.launcher.b': '⌘ + K opens a list of every page and action. Type a few letters and press Return.',
    'diag.hint': 'Live, this call only. ⌘ + Shift + D or Esc closes it.',
    'gesture.safety': 'The camera stays on while this is on. ⌘ + Option + G turns it off from anywhere. It never starts by itself, and it stops when Jarvis locks or the Mac sleeps.',
    'privacy.camGestureHint': 'The camera is on for gesture control. Switch it off on the Visual Hub, in Settings > Gesture control, or with ⌘ + Option + G.',
    'doctor.estop_idle': 'Control + Option + Esc is taken only while Jarvis works the screen; the Stop buttons always work.',
    'doctor.estop_ready': 'Control + Option + Esc is ready.',
    'doctor.estop_conflict': 'Control + Option + Esc could not be taken; another app may be using it. The Stop buttons still work.',
    // EL-07, UI-08: no system sound route on macOS yet (electron/platform/system-sound.js).
    'meet.micOnly': "On macOS Jarvis cannot record the computer's sound yet (that needs a ScreenCaptureKit helper or a virtual audio device), so only your microphone is in the notes.",
  },
  bn: {
    'error.micDeniedDetail': 'System Settings > Privacy & Security > Microphone-এ Jarvis-কে মাইক্রোফোনের অনুমতি দিন।',
    'face.camDenied': 'ক্যামেরা ব্যবহারের অনুমতি বন্ধ। System Settings > Privacy & Security > Camera-তে Jarvis-কে ক্যামেরার অনুমতি দিন, তারপর আবার চেষ্টা করুন।',
    'startup.blocked': 'macOS আপনার অনুমতির অপেক্ষায়: System Settings > General > Login Items খুলে সেখানে Jarvis চালু করুন।',
    'startup.readError': 'সাইন ইন করলে Jarvis চালু হয় কি না, macOS জানায়নি।',
    'skills.folderHint': 'Finder-এ স্কিলের ফোল্ডার খুলুন',
    'skills.deleted': '{name} মোছা হয়েছে। দরকার হলে Trash-এ পাবেন।',
    'skills.deleteQ': '{name} মুছবেন? এটা Trash-এ যাবে।',
    'launch.button': 'কমান্ড লঞ্চার (⌘ + K)',
    'tour.launcherBody': '⌘ + K সব পেজ আর কাজের তালিকা খোলে। কয়েকটা অক্ষর লিখে Return চাপুন।',
    'explore.s.launcher.b': '⌘ + K সব পেজ আর কাজের তালিকা খোলে। কয়েকটা অক্ষর লিখে Return চাপুন।',
    'diag.hint': 'সরাসরি, শুধু এই কল। ⌘ + Shift + D বা Esc চাপলে বন্ধ হয়।',
    'gesture.safety': 'এটা চালু থাকলে ক্যামেরা চালু থাকে। ⌘ + Option + G যেকোনো জায়গা থেকে বন্ধ করে। এটা নিজে থেকে চালু হয় না, আর জার্ভিস লক হলে বা ম্যাক ঘুমালে বন্ধ হয়।',
    'privacy.camGestureHint': 'জেসচার কন্ট্রোলের জন্য ক্যামেরা চালু। Visual Hub, সেটিংস > জেসচার কন্ট্রোল, অথবা ⌘ + Option + G দিয়ে বন্ধ করুন।',
    'doctor.estop_idle': 'Jarvis যখন স্ক্রিনে কাজ করে শুধু তখনই Control + Option + Esc নেওয়া হয়; Stop বোতাম সবসময় কাজ করে।',
    'doctor.estop_ready': 'Control + Option + Esc তৈরি।',
    'doctor.estop_conflict': 'Control + Option + Esc নেওয়া যায়নি; হয়তো অন্য কোনো অ্যাপ এটি ব্যবহার করছে। Stop বোতাম তবুও কাজ করে।',
    'meet.micOnly': 'macOS-এ Jarvis এখনো কম্পিউটারের শব্দ রেকর্ড করতে পারে না (এর জন্য ScreenCaptureKit helper বা একটি virtual audio device লাগে), তাই নোটে শুধু আপনার মাইক্রোফোন আছে।',
  },
};

/** Linux only (UI-11): the lines that name Explorer and the Recycle Bin. */
export const LINUX_SYSTEM: Record<UiLanguage, Record<string, string>> = {
  en: {
    'skills.folderHint': 'Open the skills folder in the file manager',
    'skills.deleted': 'Deleted {name}. It is in the Trash if you need it back.',
    'skills.deleteQ': 'Delete {name}? It goes to the Trash.',
  },
  bn: {
    'skills.folderHint': 'ফাইল ম্যানেজারে স্কিলের ফোল্ডার খুলুন',
    'skills.deleted': '{name} মোছা হয়েছে। দরকার হলে Trash-এ পাবেন।',
    'skills.deleteQ': '{name} মুছবেন? এটা Trash-এ যাবে।',
  },
};

/** Is this page running on Windows? (The page has no other way to know than the browser's own words.) */
export function onWindows(userAgent: string | undefined = typeof navigator !== 'undefined' ? navigator.userAgent : undefined): boolean {
  // No browser, or the test browser (jsdom): the main tables' wording.
  return userAgent === undefined || /Windows|jsdom/i.test(userAgent);
}
