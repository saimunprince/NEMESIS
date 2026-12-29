/* Jarvis Chrome control: the popup's words, English and Bangla. The popup cannot ask the app for its
   language, so the browser's own language decides (bn* is Bangla, anything else English). */
'use strict';

const POPUP = {
  en: {
    'status.checking': 'Checking…',
    'status.not_paired': 'Not paired with Jarvis yet.',
    'status.offline': 'Jarvis is not answering. Is it open, with Chrome control switched on?',
    'status.not_connected': 'Jarvis is not answering.',
    'status.other_extension': 'Jarvis is paired with another copy of this extension. Make a new pairing code in Jarvis.',
    'status.forbidden': 'Jarvis refused this extension. Make a new pairing code in Jarvis.',
    'status.locked': 'Jarvis is locked. Unlock it first.',
    'status.connected': 'Connected to Jarvis.',
    'pair.help': 'Paste the pairing code from Jarvis (Settings → Safety → Chrome control → Pair Chrome).',
    'pair.label': 'Pairing code',
    'pair.button': 'Pair',
    'pair.done': 'Paired.',
    'pair.failed': 'Pairing did not work.',
    'site.using': 'Jarvis is using this tab ({host}).',
    'site.this': 'This tab: {host}',
    'site.notHttps': 'This tab is not an https page Jarvis can use.',
    'tab.hand': 'Let Jarvis use this tab',
    'tab.release': 'Stop: take this tab back',
    'tab.note': 'Jarvis can then read this tab and click or type in it. It asks you in Jarvis before anything is sent, bought, posted, deleted or signed in to, and it never types passwords or card numbers. Only sites you allowed in Jarvis work.',
    'tab.onlyHttps': 'Only https pages can be used.',
    'tab.notGranted': 'Chrome access to this site was not given.',
    'tab.refused': 'Jarvis said no.',
    'stop.all': 'Stop all tabs',
    'stop.done': 'Stopped.',
    'unpair.button': 'Unpair',
    'unpair.done': 'Unpaired.',
  },
  bn: {
    'status.checking': 'দেখা হচ্ছে…',
    'status.not_paired': 'এখনো Jarvis-এর সঙ্গে জোড়া লাগানো হয়নি।',
    'status.offline': 'Jarvis সাড়া দিচ্ছে না। এটি কি খোলা আছে, আর Chrome কন্ট্রোল চালু আছে?',
    'status.not_connected': 'Jarvis সাড়া দিচ্ছে না।',
    'status.other_extension': 'Jarvis এই এক্সটেনশনের অন্য একটি কপির সঙ্গে জোড়া আছে। Jarvis-এ নতুন পেয়ারিং কোড তৈরি করুন।',
    'status.forbidden': 'Jarvis এই এক্সটেনশনকে ফিরিয়ে দিয়েছে। Jarvis-এ নতুন পেয়ারিং কোড তৈরি করুন।',
    'status.locked': 'Jarvis লক করা আছে। আগে আনলক করুন।',
    'status.connected': 'Jarvis-এর সঙ্গে যুক্ত।',
    'pair.help': 'Jarvis থেকে পেয়ারিং কোডটি এখানে পেস্ট করুন (সেটিংস → নিরাপত্তা → Chrome কন্ট্রোল → Chrome জোড়া লাগান)।',
    'pair.label': 'পেয়ারিং কোড',
    'pair.button': 'জোড়া লাগান',
    'pair.done': 'জোড়া লেগেছে।',
    'pair.failed': 'জোড়া লাগানো যায়নি।',
    'site.using': 'Jarvis এই ট্যাবটি ব্যবহার করছে ({host})।',
    'site.this': 'এই ট্যাব: {host}',
    'site.notHttps': 'এই ট্যাবটি এমন https পাতা নয় যা Jarvis ব্যবহার করতে পারে।',
    'tab.hand': 'Jarvis-কে এই ট্যাব ব্যবহার করতে দিন',
    'tab.release': 'থামান: ট্যাবটি ফিরিয়ে নিন',
    'tab.note': 'এরপর Jarvis এই ট্যাবটি পড়তে এবং এতে ক্লিক বা টাইপ করতে পারবে। কিছু পাঠানো, কেনা, পোস্ট করা, মোছা বা কোথাও সাইন ইন করার আগে এটি Jarvis-এ আপনাকে জিজ্ঞেস করে, আর কখনো পাসওয়ার্ড বা কার্ড নম্বর টাইপ করে না। শুধু Jarvis-এ আপনার অনুমতি দেওয়া সাইটগুলোই কাজ করে।',
    'tab.onlyHttps': 'শুধু https পাতা ব্যবহার করা যায়।',
    'tab.notGranted': 'এই সাইটে Chrome-এর অনুমতি দেওয়া হয়নি।',
    'tab.refused': 'Jarvis না বলেছে।',
    'stop.all': 'সব ট্যাব থামান',
    'stop.done': 'থামানো হয়েছে।',
    'unpair.button': 'জোড়া খুলুন',
    'unpair.done': 'জোড়া খোলা হয়েছে।',
  },
};

/** 'bn' when the browser's language is Bangla (bn, bn-BD, bn-IN), otherwise 'en'. */
function popupLanguage(nav) {
  const lang = nav && typeof nav.language === 'string' ? nav.language : '';
  return /^bn(-|$)/i.test(lang) ? 'bn' : 'en';
}

/** The words for `key` in `lang`, with `{name}` places filled; English when Bangla has no line. */
function popupText(lang, key, vars) {
  const table = lang === 'bn' ? POPUP.bn : POPUP.en;
  const text = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : POPUP.en[key];
  if (typeof text !== 'string') return String(key);
  return text.replace(/\{(\w+)\}/g, (whole, name) => (vars && Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole));
}

// The tests read this file with require(); in the popup the three names above are plain globals.
if (typeof module !== 'undefined' && module.exports) module.exports = { POPUP, popupLanguage, popupText };
