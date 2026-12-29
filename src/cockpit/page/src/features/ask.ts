// Questions about what the owner keeps here, answered from the records themselves: "how much did I spend this week", "what's on tomorrow",
// "when is Rahim's birthday", "what did I note about the bank", in English, Bangla, and Bangla in Latin letters. Null for any other question.
import { digits, getLang } from '../i18n';
import { S } from '../strings';
import { called } from './capture';
import { birthday, entries, iso, shift } from './desk';
import type { Rec } from './pages';
import { NX } from './strings';

export interface Kept { tasks: Parameters<typeof entries>[2]; shelf: Record<string, { list: Rec[] }>; focus: { at: number; min: number }[] }
const str = (v: unknown) => v == null ? '' : String(v), W = (words: string, flags = 'iu') => new RegExp(`(?<![\\p{L}\\p{M}])(?:${words})(?![\\p{L}\\p{M}])`, flags);
type Span = 'today' | 'yesterday' | 'week' | 'last' | 'month' | 'year';
const Spans: [Span, RegExp][] = [['yesterday', W('yesterday|gotokal|গতকাল')], ['today', W('today|aj|ajke|আজ|আজকে')], ['last', W('last month|goto mash?e?|গত মাসে?')], ['week', W('(?:this |last |the )?week|(?:last |past )?(?:7|seven) days|(?:ei |goto )?(?:soptaho?|soptahe|shoptahe?)|(?:এই |গত )?(?:সপ্তাহে?)')], ['year', W('(?:this )?year|(?:ei )?bochh?ore?|(?:এই )?বছরে?')], ['month', W('(?:this )?month|(?:ei )?mash?e?|(?:এই |এ )?মাসে?')]];
const Days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const Plain = W("how|much|money|did|do|does|have|has|had|i|i've|on|for|in|the|my|so|far|total|a|of|was|is|taka|tk|koto|kato|koro|korlam|korechi|korsi|hoyeche|hoise|holo|ache|amar|ami|e|te|er|কত|টাকা|আমার|আমি|করলাম|করেছি|হলো|হয়েছে|হয়েছে|হল", 'giu');

export function reply(text: string, k: Kept, now = Date.now(), own = false): string | null {
  const s = text.replace(/[০-৯]/g, d => String(d.charCodeAt(0) - 0x9e6)).replace(/^\s*(?:hey |ok )?(?:jarvis|cockpit|nemesis|জার্ভিস)[\s,:]+/i, '').replace(/[?।!.,]+/g, ' ').replace(/[’]/g, "'").replace(/\s+/g, ' ').trim(), today = iso(now), F = NX.f; if (!s || s.length > 120) return null; let m;
  if (!own && /^(?:what(?:'s| is) the time(?: now)?|what time is it(?: now)?|(?:ekhon )?koyta baje|(?:এখন )?(?:কয়টা|কয়টা|কটা) বাজে)$/iu.test(s)) return digits(S.clock(new Date(now)));
  if (!own && /^(?:what(?:'s| is) (?:the date|today's date|the date today)|what day is (?:it|today)|ajke? (?:ki bar|koto tarikh)|(?:আজ|আজকে) (?:কী বার|কি বার|কত তারিখ))$/iu.test(s)) return digits(new Date(now).toLocaleDateString(getLang() === 'bn' ? 'bn-BD' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
  const within = (sp: Span) => { const from = sp === 'week' ? shift(today, -6) : sp === 'yesterday' ? shift(today, -1) : today, last = shift(today.slice(0, 7) + '-01', -1).slice(0, 7); return (d: string) => sp === 'month' ? d.startsWith(today.slice(0, 7)) : sp === 'last' ? d.startsWith(last) : sp === 'year' ? d.startsWith(today.slice(0, 4)) : sp === 'yesterday' ? d === from : d >= from && d <= today; };
  const span = (or: Span): [Span, string] => { const hit = Spans.find(([, r]) => r.test(s)); return hit ? [hit[0], s.replace(hit[1], ' ')] : [or, s]; }, much = W('how much|how long|koto|কত').test(s);
  const Spent = W('spen[dt]|spending|paid|khoroch|khoros|খরচ'), Got = W('earn(?:ed)?|income|receive[d]?|আয়|আয়|income');
  if (much && Spent.test(s) !== Got.test(s)) {
    const got = Got.test(s), [sp, rest] = span('month'), on = rest.replace(got ? Got : Spent, ' ').replace(Plain, ' ').replace(/\s+/g, ' ').trim(), low = on.toLowerCase(), fits = within(sp), l = k.shelf.money.list.filter(r => r.v.kind === (got ? 'nx.earned' : 'nx.spent') && fits(str(r.v.date)) && (!low || `${str(r.v.what)} ${str(r.v.group)}`.toLowerCase().includes(low)));
    return digits(`${got ? F.earned : F.spent}${on ? ` (${on})` : ''}, ${F.spans[sp]}: ${l.reduce((a, r) => a + (Number(r.v.amount) || 0), 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
  }
  if (much && W('focus(?:ed)?|ফোকাস').test(s)) { const [sp] = span('today'), fits = within(sp); return `${F.focus}, ${F.spans[sp]}: ${F.min(k.focus.filter(x => fits(iso(x.at))).reduce((a, x) => a + x.min, 0))}`; }
  if (own) return null;   // days, notes and people are the core's
  if ((m = /^(?:what'?s|what is|what do i have|what have i got|anything)(?: my plan| planned| up| on)?(?: for| on)? (today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/i.exec(s) ?? /^(ajke|aj|agamikal|kalke|আজকে|আজ|আগামীকাল|কালকে|কাল) (?:amar |আমার )?(?:ki ki|ki|কী কী|কী|কি কি|কি) (?:kaj |কাজ )?(?:ache|korte hobe|আছে|করতে হবে)$/iu.exec(s))) {
    const w = m[1].toLowerCase(), named = Days.indexOf(w), day = named >= 0 ? shift(today, (named - new Date(now).getDay() + 7) % 7) : /^(today|aj|ajke|আজ|আজকে)$/.test(w) ? today : shift(today, 1), l = entries(day, today, k.tasks, k.shelf).filter(e => !e.id.startsWith('j.'));
    return `${digits(S.day(new Date(day + 'T12:00')))}: ${l.length ? digits(l.slice(0, 4).map(e => { const t = e.at && S.clock(new Date(`2000-01-01T${e.at}`)); return t ? `${t} ${e.title}` : e.title; }).join(', ') + (l.length > 4 ? ` +${l.length - 4}` : '')) : F.freeDay}`;
  }
  if ((m = /^when(?:'s| is) (.+?)(?:'s?)? birthday$/i.exec(s) ?? /^(.+?) (?:birthday|jonmodin|জন্মদিন) (?:kobe|কবে)$/iu.exec(s))) {
    const names = [m[1], m[1].replace(/(?:'?s| ?er|r|য়ের|য়ের|ের|র)$/iu, '')], who = names.map(n => called(k.shelf.people.list, r => str(r.v.name), n) ?? called(k.shelf.people.list, r => str(r.v.nickname), n)).find(Boolean); if (!who) return null; if (!who.v.birthday) return `${str(who.v.name)}: ${F.notTold}`;
    for (let n = 0; n < 367; n++) { const d = shift(today, n); if (birthday(who.v.birthday, d)) return `${str(who.v.name)}: ${n ? `${digits(S.day(new Date(d + 'T12:00')))}, ${F.away(n)}` : F.day}`; } return null;
  }
  if ((m = /^what (?:did i (?:write|note|say)(?: down)?|do you (?:know|remember)) about (?:the |my )?(.+)$/i.exec(s) ?? /^(.+?) (?:niye|nie|নিয়ে|নিয়ে) (?:ki|কী|কি) (?:likhechi|likhsi|likhechilam|লিখেছি|লিখেছিলাম|মনে আছে|mone ache)$/iu.exec(s))) {
    const words = m[1].toLowerCase().split(' '), of = (r: Rec) => [str(r.v.title), str(r.v.text)].filter(Boolean).join(': ').replace(/\s+/g, ' '), l = [...k.shelf.notes.list, ...k.shelf.journal.list].filter(r => { const t = of(r).toLowerCase(); return words.every(w => t.includes(w)); }).sort((a, b) => b.at - a.at);
    return l.length ? of(l[0]).slice(0, 400) + (l.length > 1 ? `  (${F.moreLike(l.length - 1)})` : '') : F.nothingOn(m[1]);
  }
  return null;
}

/** The small talk a house keeps, with what is really known here: a greeting with the open tasks, good night with tomorrow, a coin, a die, a number. Null for anything else. */
export function chat(text: string, k: Kept, who = '', now = Date.now(), luck = Math.random): string | null {
  const s = text.toLowerCase().replace(/[০-৯]/g, d => String(d.charCodeAt(0) - 0x9e6)).replace(/[?।!.,]+/g, ' ').replace(/(?:^|\s)(?:jarvis|cockpit|nemesis|জার্ভিস)(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim(), F = NX.f, h = new Date(now).getHours(); let m;
  if (/^(?:hi|hello|hey|good (?:morning|afternoon|evening)|(?:as)?salamu? ?(?:alaikum|alaykum)?|assalamu alaikum|হ্যালো|হাই|সুপ্রভাত|শুভ (?:সকাল|সন্ধ্যা|অপরাহ্ন)|(?:আস)?সালাম(?:ু আলাইকুম)?)$/u.test(s)) { const n = k.tasks.filter(t => !t.done).length; return digits(`${F.hello(h, who)}. ${n ? F.open(n) : F.nothing}`); }
  if (/^(?:good ?night|shubho ratri|শুভ ?রাত্রি)$/u.test(s)) return `${F.goodNight}${who ? `, ${who}` : ''}. ${reply(h < 5 ? "what's on today" : "what's on tomorrow", { ...k, tasks: k.tasks.filter(t => t.at == null || t.at > now) }, now) ?? ''}`.trim();
  if (/^(?:thanks|thank you|thank you very much|dhonn?obad|ধন্যবাদ)$/u.test(s)) return F.anytimeYou;
  if (/^(?:who are you|what are you|tumi ke|tomar nam ki|what(?:'s| is) your name|তুমি কে|আপনি কে|তোমার নাম (?:কী|কি))$/u.test(s)) return F.whoAmI;
  if (/^(?:flip|toss) (?:a |the )?coin$|^(?:coin )?toss(?: koro)?$|^টস(?: করো)?$/u.test(s)) return luck() < .5 ? F.heads : F.tails;
  if ((m = /^(?:roll|throw) (?:a |the |(\d) )?(?:die|dice)$|^(?:dice|chokka) (?:maro|felo)$|^ছক্কা (?:মারো|ফেলো)$/u.exec(s))) { const l = Array.from({ length: Math.max(1, Number(m[1]) || 1) }, () => 1 + Math.floor(luck() * 6)); return digits(l.length > 1 ? `${l.join(' + ')} = ${l.reduce((a, b) => a + b, 0)}` : String(l[0])); }
  if ((m = /^(?:(?:pick|give me|choose) )?(?:a )?(?:random )?number (?:between|from) (\d{1,9}) (?:and|to) (\d{1,9})$|^(\d{1,9}) (?:theke|থেকে) (\d{1,9}) (?:er|এর) (?:moddhe|majhe|মধ্যে|মাঝে) (?:ekta |একটা )?(?:number|songkha|সংখ্যা|নম্বর)(?: dao| bolo| দাও| বলো)?$/u.exec(s))) { const a = Number(m[1] ?? m[3]), b = Number(m[2] ?? m[4]), lo = Math.min(a, b); return digits(String(lo + Math.floor(luck() * (Math.abs(a - b) + 1)))); }
  return null;
}
