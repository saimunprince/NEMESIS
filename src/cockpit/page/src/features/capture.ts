// "Spent 200 on lunch", "note: call the bank", "walk done", "read books +5": what is said in one sentence goes where it belongs.
// English, Bangla, and Bangla in Latin letters. When in doubt the answer is null and the sentence goes on its way.
export type Caught =
  | { to: 'notes'; text: string }
  | { to: 'journal'; text: string }
  | { to: 'money'; what: string; amount: number; earned: boolean; back: number }
  | { to: 'done'; name: string }
  | { to: 'count'; name: string; by: number };

const Out = /(?<![\p{L}\p{M}])(spent|spend|paid|pay|khoroch|khoros|খরচ|দিলাম|dilam)(?![\p{L}\p{M}])/iu, In = /(?<![\p{L}\p{M}])(earned|received|got paid|income|pelam|peyechi|আয়|আয়|পেলাম|পেয়েছি)(?![\p{L}\p{M}])/iu;
const Asks = /\?|(?<![\p{L}\p{M}])(how|what|when|why|which|koto|koy|keno|ki|kobe|কত|কেন|কী|কি|কবে|show|open|dekhao|দেখাও|will|should|can)(?![\p{L}\p{M}])/iu;
const Small = /(?<![\p{L}\p{M}])(i|on|for|from|in|at|to|the|a|of|my|have|ajke|aj|today|আজ|আজকে|yesterday|gotokal|গতকাল|taka|tk|টাকা|bdt|usd|dollars?|e|te|er|theke|jonno|korlam|korechi|korsi|holo|hoyeche|করলাম|করেছি|হলো|হয়েছে|থেকে|জন্য)(?![\p{L}\p{M}])/giu;

export function capture(text: string): Caught | null {
  const s = text.replace(/[০-৯]/g, d => String(d.charCodeAt(0) - 0x9e6)).replace(/^\s*(?:hey |ok )?(?:jarvis|cockpit|nemesis|জার্ভিস)[\s,:]+/i, '').replace(/\s+/g, ' ').trim(); if (!s || s.length > 2000) return null; let m;
  if ((m = /^(?:note|নোট)\s*[:\-–]\s*(.+)$/iu.exec(s) ?? /^(?:note that|take a note|make a note|write down|remember that|note koro|likhe rakho|mone rakho|লিখে রাখো|লিখে রাখুন|মনে রাখো|মনে রাখুন)\s*[:,]?\s+(.+)$/iu.exec(s))) return { to: 'notes', text: m[1] };
  if ((m = /^(?:dear diary|(?:journal|diary|জার্নাল|ডায়েরি|ডায়েরি)\s*[:\-–])\s*,?\s*(.+)$/iu.exec(s))) return { to: 'journal', text: m[1] };
  if (s.length > 120 || Asks.test(s)) return null;
  const nums = s.match(/(?<![\d.])\d[\d,]*(?:\.\d+)?(?![\d.:])/g) ?? [], out = Out.test(s), got = In.test(s);
  if (out !== got && nums.length === 1) {
    const amount = Number(nums[0].replace(/,/g, '')), what = s.replace(nums[0], ' ').replace(Out, ' ').replace(In, ' ').replace(Small, ' ').replace(/[৳$€£.,!]/g, ' ').replace(/\s+/g, ' ').trim();
    return amount > 0 && amount < 1e12 ? { to: 'money', what: what.slice(0, 80), amount, earned: got, back: /yesterday|gotokal|গতকাল/i.test(s) ? 1 : 0 } : null;
  }
  if ((m = /^(.{2,80}?)\s*\+\s*(\d{1,9}(?:\.\d+)?)$/.exec(s)) && /\p{L}/u.test(m[1])) return { to: 'count', name: m[1].trim(), by: Number(m[2]) };
  if ((m = /^(?:i )?(?:did|finished|done with|completed)\s+(?:my |the )?(.{2,80})$/i.exec(s) ?? /^(.{2,80}?)\s+(?:is )?(?:done|finished|complete|shesh|hoyeche|hoise|korechi|korsi|শেষ|হয়েছে|হয়ে গেছে|করেছি)[.!]?$/iu.exec(s))) return { to: 'done', name: m[1].trim() };
  return null;
}
/** The one thing of that name: the same name, else the only one that starts with it or holds all its words. */
export function called<T>(list: T[], name: (x: T) => string, said: string): T | null {
  const flat = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{M}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim(), q = flat(said); if (q.length < 2) return null; const words = q.split(' ');
  for (const fits of [(n: string) => n === q, (n: string) => n.startsWith(q + ' '), (n: string) => words.every(x => n.split(' ').includes(x))]) { const l = list.filter(x => fits(flat(name(x)))); if (l.length) return l.length === 1 ? l[0] : null; } return null;
}
