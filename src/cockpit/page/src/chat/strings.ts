// The chat window's words, in English and Bangla.
import { clone, registerStrings, type Widen } from '../i18n';
const EN = {
  title: 'Chat', placeholder: 'Write a message. Enter sends, Shift+Enter makes a new line.', send: 'Send', stop: 'Stop', attach: 'Add files', chats: 'Past chats', fresh: 'New chat', close: 'Close chat', untitled: 'New chat',
  empty: 'What can I help with?', emptyNote: 'Drop files here, or write something.', offlineNote: 'No backend is connected yet, so there is nobody to answer. These already work here:', show: (n: string) => `Open ${n}`, addTask: 'Add a task', says: ['spent 200 on lunch', 'what is on tomorrow', 'note: ', 'run diagnostics'], asks: ['What is on my schedule today?', 'How is this PC doing?', 'What did I miss?'],
  drop: 'Drop the files here', remove: (n: string) => `Remove ${n}`, copy: 'Copy', copied: 'Copied', retry: 'Try again', latest: 'Latest', you: 'You', thinking: 'Thinking', stopped: 'Stopped', failed: 'The reply was cut off', unsent: 'Not sent: no backend is connected',
  search: 'Search past chats', none: 'No past chats', del: 'Delete this chat', sure: 'Delete?', keep: 'Keep chats on this computer', ready: (s: string) => `Reply: ${s}`,
  tooBig: (n: string) => `${n} is too large to send with the message`, tooMany: 'Ten files at most in one message', opened: (s: string) => `Opened ${s}.`, today: 'Today', earlier: 'Earlier',
};
const BN: Widen<typeof EN> = {
  title: 'চ্যাট', placeholder: 'লিখুন। Enter দিলে যাবে, Shift+Enter দিলে নতুন লাইন।', send: 'পাঠান', stop: 'থামান', attach: 'ফাইল যোগ', chats: 'আগের চ্যাট', fresh: 'নতুন চ্যাট', close: 'চ্যাট বন্ধ', untitled: 'নতুন চ্যাট',
  empty: 'কী সাহায্য করতে পারি?', emptyNote: 'এখানে ফাইল ছাড়ুন, অথবা কিছু লিখুন।', offlineNote: 'এখনো কোনো ব্যাকএন্ড যুক্ত নেই, তাই উত্তর দেওয়ার কেউ নেই। তবে এগুলো এখনই চলে:', show: (n: string) => `${n} খুলুন`, addTask: 'কাজ যোগ', says: ['লাঞ্চে ২০০ টাকা খরচ', 'কাল কী আছে', 'নোট: ', 'ডায়াগনস্টিক চালাও'], asks: ['আজ আমার কী কী কাজ আছে?', 'এই পিসির অবস্থা কেমন?', 'আমি কী কী মিস করেছি?'],
  drop: 'ফাইল এখানে ছাড়ুন', remove: (n: string) => `${n} বাদ দিন`, copy: 'কপি', copied: 'কপি হয়েছে', retry: 'আবার চেষ্টা', latest: 'সবশেষ', you: 'আপনি', thinking: 'ভাবছি', stopped: 'থামানো হয়েছে', failed: 'উত্তর মাঝপথে থেমে গেছে', unsent: 'যায়নি: কোনো ব্যাকএন্ড যুক্ত নেই',
  search: 'আগের চ্যাট খুঁজুন', none: 'আগের কোনো চ্যাট নেই', del: 'এই চ্যাট মুছুন', sure: 'মুছবেন?', keep: 'চ্যাট এই কম্পিউটারে রাখুন', ready: (s: string) => `উত্তর: ${s}`,
  tooBig: (n: string) => `${n} এত বড় যে মেসেজের সঙ্গে পাঠানো যাবে না`, tooMany: 'এক মেসেজে সর্বোচ্চ দশটি ফাইল', opened: (s: string) => `${s} খোলা হয়েছে।`, today: 'আজ', earlier: 'আগের',
};
export const CX = clone(EN) as Widen<typeof EN>; registerStrings(CX, EN as Widen<typeof EN>, BN);
