'use strict';
/**
 * Words for what Jarvis can do, in the cockpit's Abilities window, and the page where each is set up or used.
 * WHICH abilities there are is never decided here: the main window tells the tools it really has (services/tools/registry.ts) and the
 * main process which of them can't work now (services/tool-availability.js). A tool without words here still shows, by its own name.
 */
const ABOUT = Object.freeze({
  remember: ['Remember what you tell it', 'যা বলেন মনে রাখে', 'memory'],
  recall: ['Recall what it knows about you', 'আপনার সম্পর্কে যা জানে খুঁজে আনে', 'memory'],
  past_conversations: ['Look back at past chats', 'আগের চ্যাট খুঁজে দেখে', 'desk.work'],
  forget: ['Forget a memory', 'কোনো স্মৃতি ভুলে যায়', 'memory'],
  correct_memory: ['Correct a memory', 'ভুল স্মৃতি ঠিক করে', 'settings.memory'],
  follow_up: ['Follow up on something later', 'পরে আবার খোঁজ নেয়', 'routines'],
  manage_notes: ['Write and edit notes', 'নোট লেখে ও বদলায়', 'notes'],
  manage_tasks: ['Manage your to-dos', 'করণীয় সামলায়', 'todos'],
  web_search: ['Search the web', 'ওয়েবে খোঁজে', 'visual.research'],
  take_screenshot: ['Take a screenshot', 'স্ক্রিনশট নেয়', 'visual.visual'],
  look_at_camera: ['See through the camera', 'ক্যামেরায় দেখে', 'menu.aware'],
  clipboard_read: ['Read the clipboard', 'ক্লিপবোর্ড পড়ে', 'settings.safety'],
  clipboard_write: ['Put text on the clipboard', 'ক্লিপবোর্ডে লেখা রাখে', 'settings.safety'],
  send_notification: ['Send a notification', 'নোটিফিকেশন পাঠায়', 'settings.notify'],
  play_media: ['Play music and video', 'গান ও ভিডিও চালায়', 'visual.browser'],
  media_control: ['Control what is playing', 'যা চলছে তা নিয়ন্ত্রণ করে', 'visual.browser'],
  show_visual: ['Show charts and pictures', 'চার্ট ও ছবি দেখায়', 'visual'],
  show_card: ['Show answer cards', 'উত্তরের কার্ড দেখায়', 'settings.interface'],
  open_info_panel: ['Open an info panel', 'তথ্যের প্যানেল খোলে', 'visual'],
  show_screen: ['Open its own pages', 'নিজের পাতা খোলে', 'settings.interface'],
  operate_app: ['Work in the programs on this PC', 'এই পিসির প্রোগ্রামে কাজ করে', 'settings.safety'],
  manage_routines: ['Run routines on a schedule', 'সময়মতো রুটিন চালায়', 'routines'],
  watch_page: ['Watch a web page for changes', 'ওয়েব পাতার বদল নজরে রাখে', 'routines'],
  save_skill: ['Learn a new skill', 'নতুন দক্ষতা শেখে', 'skills'],
  context_reminder: ['Remind you at the right moment', 'ঠিক সময়ে মনে করায়', 'routines'],
  interpreter_mode: ['Interpret between languages', 'দুই ভাষার মধ্যে দোভাষী হয়', 'settings.voice'],
  search_mail: ['Search your mail', 'মেইল খোঁজে', 'settings.mail'],
  read_mail: ['Read a mail', 'মেইল পড়ে', 'settings.mail'],
  draft_mail: ['Draft a mail', 'মেইলের খসড়া লেখে', 'settings.mail'],
  send_mail: ['Send a mail, after you approve', 'অনুমতি নিয়ে মেইল পাঠায়', 'settings.mail'],
  read_calendar: ['Read your calendar', 'ক্যালেন্ডার দেখে', 'settings.mail'],
  add_calendar_event: ['Add a calendar event', 'ক্যালেন্ডারে যোগ করে', 'settings.mail'],
  find_free_time: ['Find free time', 'ফাঁকা সময় খোঁজে', 'settings.mail'],
  meeting_prep: ['Prepare you for a meeting', 'মিটিংয়ের প্রস্তুতি দেয়', 'settings.mail'],
  track_reply: ['Watch for a reply', 'উত্তর এল কি না দেখে', 'settings.mail'],
  snooze_mail: ['Snooze a mail', 'মেইল পরে দেখায়', 'settings.mail'],
  mail_reminders: ['Remind you about mail', 'মেইলের কথা মনে করায়', 'settings.mail'],
  quiet_mode: ['Stay quiet for a while', 'কিছুক্ষণ চুপ থাকে', 'settings.notify'],
  change_look: ['Change its look', 'নিজের চেহারা বদলায়', 'settings.interface'],
  switch_character: ['Change its character', 'চরিত্র বদলায়', 'character'],
  search_my_documents: ['Search your documents', 'আপনার ডকুমেন্টে খোঁজে', 'settings.memory'],
  home_state: ['See your smart home', 'স্মার্ট হোমের অবস্থা দেখে', 'settings.home'],
  home_action: ['Control your smart home', 'স্মার্ট হোম চালায়', 'settings.home'],
  what_did_i_miss: ['Tell you what you missed', 'কী কী মিস করেছেন বলে', 'settings.notify'],
});
const about = (tool, bn = false) => {
  const a = Object.prototype.hasOwnProperty.call(ABOUT, tool) ? ABOUT[tool] : null;
  const plain = String(tool).replace(/_/g, ' ');
  return { title: a ? a[bn ? 1 : 0] : plain.charAt(0).toUpperCase() + plain.slice(1), page: a ? a[2] : '' };
};

module.exports = { ABOUT, about };
