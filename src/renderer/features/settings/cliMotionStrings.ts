import { language } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * Words for two Settings groups from docs/ROAMIES_IDEAS_PLAN.md, English and Bangla:
 *   R13  Settings → Startup → Commands from the command line (electron/services/cli-commands.js)
 *   R17  Settings → Interface → Motion (services/motion.ts)
 * The command name `jarvis` is the program's file name on Linux (the .deb and Arch packages put it
 * on the PATH), written in lower case on purpose: it does not change with the assistant's name.
 * Linux builds are tar.gz and deb (and Arch): there is no AppImage (electron-builder.yml).
 */
export const CLI_MOTION_EN = {
  // R17
  'motion.hint': 'Off by default. Slows and softens the animations: panels stop sliding, and the orb keeps moving, slowly and gently. Works right away.',
  'motion.follow': 'Follow the system setting',
  'motion.followHint': 'When your system asks apps for less animation, Jarvis moves less too, even with the switch above off.',
  'motion.systemOn': 'Your system is asking for less animation right now, so motion is reduced.',
  // R13
  'cli.title': 'Commands from the command line',
  'cli.label': 'Accept commands from a second start',
  'cli.hint': 'Off by default. For desktops that do not let apps use global shortcuts (Linux on Wayland): bind a key in your desktop\'s own shortcut settings to one of the commands below. Each command does only what its button or shortcut does. While this is off, a second start only brings Jarvis forward; --stop always works.',
  'cli.talk': 'Start or end a voice conversation (the floating window\'s microphone)',
  'cli.ask': 'Open the question box beside the mouse (when it is switched on)',
  'cli.area': 'Ask about an area of the screen (when it is switched on)',
  'cli.show': 'Bring the main window forward',
  'cli.stop': 'Stop everything Jarvis is doing (the emergency stop)',
  'cli.notHere': 'Not in this version yet.',
  'cli.linuxTitle': 'How to bind them on Linux',
  'cli.linuxGnome': 'GNOME: Settings › Keyboard › View and Customise Shortcuts › Custom Shortcuts › Add, then type the command.',
  'cli.linuxKde': 'KDE Plasma: System Settings › Shortcuts › Add New › Command or Script.',
  'cli.linuxOther': 'Other desktops (Sway, Hyprland, COSMIC): add a key binding that runs the command, in the desktop\'s own config or settings.',
  'cli.linuxPath': 'Installed from the .deb or the Arch package, the command is "jarvis" (for example jarvis --talk). Unpacked from the .tar.gz, use the full path of the jarvis file in that folder.',
  'cli.program': '<the program\'s full path>',
  'cli.otherTitle': 'How to use them',
  'cli.otherBody': 'Run the program again with one of the commands, from a terminal or a desktop shortcut. Jarvis must already be running.',
  'cli.failed': 'This setting could not be read.',
} as const;

type Key = keyof typeof CLI_MOTION_EN;

export const CLI_MOTION_BN: Record<Key, string> = {
  'motion.hint': 'শুরুতে বন্ধ থাকে। অ্যানিমেশন ধীর আর নরম করে: প্যানেল আর সরে না, আর অর্ব চলতেই থাকে, ধীরে আর আলতোভাবে। সাথে সাথে কাজ করে।',
  'motion.follow': 'সিস্টেমের সেটিং মেনে চলো',
  'motion.followHint': 'আপনার সিস্টেম অ্যাপগুলোকে কম অ্যানিমেশন চাইলে, উপরের সুইচ বন্ধ থাকলেও জার্ভিস কম নড়বে।',
  'motion.systemOn': 'আপনার সিস্টেম এখন কম অ্যানিমেশন চাইছে, তাই নড়াচড়া কমানো আছে।',
  'cli.title': 'কমান্ড লাইন থেকে কমান্ড',
  'cli.label': 'দ্বিতীয়বার চালু করলে কমান্ড নাও',
  'cli.hint': 'শুরুতে বন্ধ থাকে। যেসব ডেস্কটপ অ্যাপকে গ্লোবাল শর্টকাট দেয় না (Wayland-এ Linux), সেখানে ডেস্কটপের নিজের শর্টকাট সেটিংসে নিচের কোনো কমান্ডে একটা কী বসান। প্রতিটি কমান্ড শুধু তার বোতাম বা শর্টকাট যা করে তাই করে। এটা বন্ধ থাকলে দ্বিতীয়বার চালু করলে শুধু জার্ভিস সামনে আসে; --stop সবসময় কাজ করে।',
  'cli.talk': 'ভয়েস কথোপকথন শুরু বা শেষ করো (ভাসমান উইন্ডোর মাইক্রোফোন)',
  'cli.ask': 'মাউসের পাশে প্রশ্নের বাক্স খোলো (চালু থাকলে)',
  'cli.area': 'স্ক্রিনের একটা জায়গা নিয়ে জিজ্ঞেস করো (চালু থাকলে)',
  'cli.show': 'মূল উইন্ডো সামনে আনো',
  'cli.stop': 'জার্ভিস যা করছে সব থামাও (জরুরি থামা)',
  'cli.notHere': 'এই সংস্করণে এখনো নেই।',
  'cli.linuxTitle': 'Linux-এ কীভাবে বসাবেন',
  'cli.linuxGnome': 'GNOME: Settings › Keyboard › View and Customise Shortcuts › Custom Shortcuts › Add, তারপর কমান্ডটা লিখুন।',
  'cli.linuxKde': 'KDE Plasma: System Settings › Shortcuts › Add New › Command or Script।',
  'cli.linuxOther': 'অন্য ডেস্কটপ (Sway, Hyprland, COSMIC): ডেস্কটপের নিজের কনফিগ বা সেটিংসে কমান্ডটা চালানোর একটা কী বাইন্ডিং যোগ করুন।',
  'cli.linuxPath': '.deb বা Arch প্যাকেজ থেকে ইনস্টল করলে কমান্ড হলো "jarvis" (যেমন jarvis --talk)। .tar.gz খুলে চালালে সেই ফোল্ডারের jarvis ফাইলের পুরো পাথ দিন।',
  'cli.program': '<প্রোগ্রামের পুরো পাথ>',
  'cli.otherTitle': 'কীভাবে ব্যবহার করবেন',
  'cli.otherBody': 'কোনো একটা কমান্ড দিয়ে প্রোগ্রামটা আবার চালান, টার্মিনাল বা ডেস্কটপ শর্টকাট থেকে। জার্ভিস আগে থেকেই চালু থাকতে হবে।',
  'cli.failed': 'এই সেটিং পড়া যায়নি।',
};

export function cmt(key: Key): string {
  return withName((language() === 'bn' ? CLI_MOTION_BN : CLI_MOTION_EN)[key] ?? CLI_MOTION_EN[key]);
}
