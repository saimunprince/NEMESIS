// Questions and short orders about this computer: "how hot is the pc", "র‍্যাম কত খালি", "volume 40", "next song". Answered from a fresh
// reading, never from memory; the orders go through the owner's own permission for sound and media (electron/pc.ts).
import { digits } from '../i18n';
import { IX } from '../interact/strings';
import { Served } from '../live/hub';
import { LX } from '../live/strings';
import { S } from '../strings';
import { GB, Readings, type ReadingsSample } from '../cockpit/readings';
import { NX } from './strings';

type Ask = 'heat' | 'cpu' | 'ram' | 'disk' | 'battery' | 'uptime' | 'ip' | 'online' | 'topcpu' | 'topram' | 'all';
export type Machine = { ask: Ask } | { media: 'volume' | 'by'; n: number } | { media: 'next' | 'prev' | 'play' | 'pause' } | { open: 'who' | 'doors' } | { port: number } | { out: string } | { find: string };

const PC = '(?:(?:the|my|this) )?(?:pc|computer|machine|system|laptop)', BnPc = '(?:(?:আমার|এই) )?(?:পিসি|কম্পিউটার)', Koto = '(?:koto|kemon|কত|কেমন)', Song = '(?:the )?(?:song|track|music|gaan|gan|video)', End = '(?: (?:ache|ase|achhe|now|right now|ekhon|আছে|এখন))?';
const Asks: [Ask, string][] = [
  ['heat', `how (?:hot|warm) is (?:it|${PC}|the (?:processor|cpu|gpu|graphics card))|(?:what(?:'?s| is) )?(?:the )?(?:${PC}|cpu|gpu|processor)(?:'?s)? (?:temperature|temp|heat)|(?:pc|computer) ${Koto} gorom|${BnPc} কত গরম|${BnPc}র? তাপ(?:মাত্রা)? কত`],
  ['cpu', `how (?:busy|loaded) is (?:${PC}|the (?:processor|cpu))|(?:cpu|processor)(?: (?:usage|use|load))?|(?:cpu|processor) (?:koto|kemon)|প্রসেসর ${Koto}(?: ব্যস্ত)?`],
  ['ram', `how much (?:memory|ram)(?: is| do i have)?(?: free| left| used| in use)?|ram|(?:ram|memory) (?:usage|use)|(?:ram|memory) koto(?: khali| lagche)?|(?:র‍্যাম|র্যাম|মেমোরি|মেমরি) কত(?: খালি| লাগছে)?`],
  ['disk', `how much (?:disk|space|storage|disk space)(?: is| do i have)?(?: free| left| used)?|(?:disk|storage) (?:space|usage)|(?:disk|storage|drive)(?: e| er)? (?:koto(?: jayga)?(?: khali)?)|(?:ডিস্কে?|স্টোরেজে?|ড্রাইভে?) কত(?: জায়গা| জায়গা)?(?: খালি)?`],
  ['battery', `(?:how much )?battery(?: level| is left| left)?|(?:how(?:'?s| is) the battery)|battery koto|ব্যাটারি কত`],
  ['uptime', `(?:pc )?uptime|how long has ${PC} been (?:on|up|running)|(?:pc|computer) kot[oa]k?khon(?: dhore)? (?:chalu|cholche|on)|${BnPc} কতক্ষণ (?:চালু|চলছে)`],
  ['ip', `(?:what(?:'?s| is) )?(?:my|the) ip(?: address)?|ip address|amar ip(?: koto| ki)?|আমার আইপি(?: কত| কী)?`],
  ['online', `am i online|is (?:the |my )?(?:internet|net|wifi|wi fi) (?:working|on|up|connected|ok)|(?:net|internet) ache(?: ki)?|(?:নেট|ইন্টারনেট) আছে(?: কি| কী)?`],
  ['topcpu', `(?:what|who|which (?:app|program))(?:'?s| is)? (?:using|eating|taking|uses)(?: up)?(?: all| most of| the most)?(?: the| my)? (?:cpu|processor)|kon app (?:beshi )?(?:cpu|processor) (?:khacche|nicche)|কোন অ্যাপ (?:বেশি )?প্রসেসর (?:খাচ্ছে|নিচ্ছে)`],
  ['topram', `(?:what|who|which (?:app|program))(?:'?s| is)? (?:using|eating|taking|uses)(?: up)?(?: all| most of| the most)?(?: the| my)? (?:memory|ram)|kon app (?:beshi )?(?:ram|memory) (?:khacche|nicche)|কোন অ্যাপ (?:বেশি )?(?:র‍্যাম|র্যাম|মেমোরি|মেমরি) (?:খাচ্ছে|নিচ্ছে)`],
  ['all', `how are you|kemon (?:acho|achen)|(?:তুমি |আপনি )?কেমন (?:আছ|আছো|আছেন)|status report|give me a status report|how(?:'?s| is) ${PC}(?: doing| feeling)?|(?:pc|computer) (?:kemon ache|er ki obostha)|${BnPc} কেমন আছে`],
];
const Rules = Asks.map(([a, r]) => [a, new RegExp(`^(?:${r})${End}$`, 'u')] as [Ask, RegExp]);
const say = (r: string) => new RegExp(`^(?:${r})$`, 'u');
const Next = say(`next ${Song}|skip (?:this |it|this|the )?(?:${Song})?|porer (?:gaan|gan|ta)|পরের (?:গান|গানটা)`), Prev = say(`(?:previous|last) ${Song}|ager (?:gaan|gan)|আগের (?:গান|গানটা)`);
const Play = say(`(?:play|resume|start)(?: (?:the |some |my )?(?:music|song|video))|(?:gaan|gan) (?:chalao|chalu koro)|গান (?:চালাও|চালু করো|চালান)`), Pause = say(`(?:pause|stop)(?: (?:the |my )?(?:music|song|video))|(?:gaan|gan) (?:thamao|bondho koro|bondho)|গান (?:থামাও|বন্ধ করো|থামান)`);
const Louder = say(`(?:turn (?:it|the volume|the sound) up|(?:volume|sound) up|louder|volume (?:barao|baraw)|(?:ভলিউম|শব্দ) বাড়াও|(?:ভলিউম|শব্দ) বাড়াও)`), Quieter = say(`(?:turn (?:it|the volume|the sound) down|(?:volume|sound) down|quieter|volume (?:komao|komaw)|(?:ভলিউম|শব্দ) কমাও)`);

/** What a sentence asks of this computer, or null when it is about something else. */
export function machine(text: string): Machine | null {
  const s = text.toLowerCase().replace(/[০-৯]/g, d => String(d.charCodeAt(0) - 0x9e6)).replace(/[^\p{L}\p{M}\p{N}'\u200d ]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^(?:hey |ok )?(?:jarvis|cockpit|nemesis|জার্ভিস) /, '').replace(/^(?:please|can you|tell me) | please$/g, '').trim(); if (!s || s.length > 80) return null;
  const v = /^(?:set |turn |put )?(?:the )?(?:volume|ভলিউম)(?: to| at)? (\d{1,3})(?: percent)?(?: koro| dao| করো| দাও)?$/u.exec(s); if (v) return Number(v[1]) <= 100 ? { media: 'volume', n: Number(v[1]) } : null;
  if (Louder.test(s)) return { media: 'by', n: 10 }; if (Quieter.test(s)) return { media: 'by', n: -10 }; if (Next.test(s)) return { media: 'next' }; if (Prev.test(s)) return { media: 'prev' }; if (Play.test(s)) return { media: 'play' }; if (Pause.test(s)) return { media: 'pause' };
  if (/^(?:who|what|which (?:apps?|programs?))(?:'?s| is| are)? (?:using|on|connected to|talking to) the (?:internet|net|network)$|^ke ke net e(?: ache)?$|^কে কে (?:ইন্টারনেটে|নেটে)(?: আছে)?$/u.test(s)) return { open: 'who' };
  if (/^(?:what|which) ports (?:are|is) (?:open|in use|used|listening)$|^(?:show )?(?:the )?open ports$|^(?:kon kon |কোন কোন )?(?:port|পোর্ট) (?:khola|খোলা)(?: ache| আছে)?$/u.test(s)) return { open: 'doors' };
  if (/^(?:(?:show |find |what are )?(?:me )?(?:my |the )?(?:biggest|largest) files|what is (?:taking|eating|using) (?:up )?(?:my |the |all the )?(?:disk|space|storage)|(?:sob ?cheye |shob ?cheye )?boro file(?: gulo)?(?: dekhao)?|(?:সবচেয়ে |সবচেয়ে )?বড় ফাইল(?:গুলো)?(?: দেখাও)?|(?:সবচেয়ে |সবচেয়ে )?বড় ফাইল(?:গুলো)?(?: দেখাও)?)$/u.test(s)) return { find: '*' };
  const f = /^(?:find|search for|look for|where(?:'?s| is| are)) (?:me )?(?:(?:my|the|a) )?(?:files? (?:called |named )?)?(.{2,60}?)(?: files?)?$/u.exec(s) ?? /^(?:amar |আমার )?(.{2,60}?)(?: file| ফাইল)(?:ta|টা| ta)? (?:khujo|khuje dao|khoj|koi|kothay|খোঁজো|খুঁজুন|খুঁজে দাও|কোথায়|কোথায়|কই)$/u.exec(s);
  if (f && (/^(?:find|search|look)/.test(s) || /\b(?:my|files?)\b|ফাইল/.test(s))) return { find: f[1].trim() };
  const o = /^(?:switch|change|move|send) (?:the )?(?:sound|audio|output|music) (?:over )?to (?:the |my )?(.{2,40})$/u.exec(s) ?? /^(?:sound|audio|শব্দ) (.{2,40}?)(?:e|এ|তে) (?:dao|nao|দাও|নাও|দিন)$/u.exec(s); if (o) return { out: o[1].trim() };
  const p = /^(?:(?:what|who)(?:'?s| is)?(?: running| listening| using)?(?: on)?|is|(?:kon app|কে|কী|কোন অ্যাপ))? ?(?:port|পোর্ট) (\d{1,5})(?: free| open| in use| used| busy| (?:e|te) (?:ke|ki)(?: ache)?| khali(?: ache)?|[ -]?(?:এ|তে|এ কে|তে কে)(?: কী)?(?: আছে)?| খালি(?: আছে)?)?$/u.exec(s); if (p && Number(p[1]) < 65536) return { port: Number(p[1]) };
  const hit = Rules.find(([, r]) => r.test(s)); return hit ? { ask: hit[0] } : null;
}

export interface Hands { readings(): Promise<ReadingsSample | null>; live(topic: string): Promise<any>; pc(what: string, arg?: unknown): Promise<any>; open(id: string, part?: string): void }
const pct = (v: number) => `${Math.round(v * 100)} %`;
/** Does it, and gives what to say about it. `ok` is false when it could not be done. */
export async function serve(m: Machine, h: Hands): Promise<{ text: string; ok: boolean }> {
  const L = IX.live, F = NX.f, no = (text = L.noReading) => ({ text, ok: false }), yes = (text: string) => ({ text: digits(text), ok: true });
  if ('open' in m) { h.open('network', m.open); return yes(F.doneIt); }
  if ('find' in m) { h.open('files', m.find); return yes(m.find === '*' ? LX.biggest : LX.lookFor(m.find)); }
  if ('port' in m) { const x = await h.live('listening'); if (!x) return no(); const d = x.doors.find((d: any) => d.port === m.port); return yes(d ? LX.portBy(m.port, d.name || Served[m.port] || LX.system) + (d.wide ? `. ${LX.wide}` : '') : LX.portFree(m.port)); }
  if ('media' in m || 'out' in m) {
    const now = await h.pc('now').catch(() => null); if (now?.off) { h.open('media'); return no(F.allowFirst); } if (now?.refused) return no(LX.notYou); if (now?.missing) return no(LX.needs(now.missing)); if (!now || now.error) return no(LX.cannot);
    if ('out' in m) { const q = m.out.replace(/s$/, ''), to = now.outs?.find((x: any) => x.name.toLowerCase().includes(q)); if (!to) { h.open('media'); return no(LX.notFound(m.out)); } const r = await h.pc('out', to.id); return r?.ok ? yes(LX.soundTo(to.name)) : no(LX.failed); }
    if (m.media === 'volume' || m.media === 'by') { const n = m.media === 'volume' ? m.n : Math.min(100, Math.max(0, Math.round(now.volume * 100) + m.n)), r = await h.pc('volume', n); return r?.ok === false || !r ? no(LX.failed) : yes(`${LX.volume}: ${n} %`); }
    if (m.media === 'play' || m.media === 'pause') { if ((now.state === 'Playing') === (m.media === 'play')) return yes(F.already); if (!now.state) return no(LX.nothingPlays); }
    else if (!now.state) return no(LX.nothingPlays); const r = await h.pc(m.media === 'pause' ? 'play' : m.media); return r?.ok === false || !r ? no(LX.failed) : yes(F.doneIt);
  }
  const a = m.ask; if (a === 'online') return navigator.onLine ? yes(F.onLine) : { text: F.offLine, ok: false };
  if (a === 'ip') { const n = await h.live('network'); return n?.ip ? yes(`${L.address}: ${n.ip}`) : no(); }
  if (a === 'uptime') { const d = await h.live('device'); return d ? yes(`${L.uptime}: ${L.time(Math.floor(d.uptime / 3600), Math.floor(d.uptime / 60) % 60)}`) : no(); }
  if (a === 'topcpu' || a === 'topram') { const x = await h.live('apps'), mem = a === 'topram', l = [...x?.apps ?? []].sort((p: any, q: any) => mem ? q.mem - p.mem : q.cpu - p.cpu).slice(0, 3); return l.length ? yes(`${mem ? S.vitals.ram : S.vitals.cpu}: ${l.map((p: any) => `${p.name} ${mem ? (p.mem / 1e9).toFixed(1) + ' GB' : p.cpu.toFixed(0) + ' %'}`).join(', ')}`) : no(); }
  const r = await h.readings(); if (!r) return no(); const heat = r.heat && r.heat !== '–' ? `${r.heat} °C` : '', disks = r.drives.map(d => `${S.vitals.drive(d.Letter)}: ${LX.free(Readings.Size(d.Total - d.Used))}`).join(', ');
  if (a === 'heat') return heat ? yes(`${S.vitals.gpu}: ${heat}`) : no(); if (a === 'cpu') return yes(`${S.vitals.cpu}: ${pct(r.cpu)}`); if (a === 'disk') return disks ? yes(disks) : no(); if (a === 'battery') return r.battery >= 0 ? yes(`${L.battery}: ${r.battery} %`) : no(F.noBattery);
  if (a === 'ram') { const d = await h.live('device'); return yes(`${S.vitals.ram}: ${d ? LX.free(`${((d.total - d.used) / GB).toFixed(1)} GB`) + ', ' : ''}${F.used(pct(r.ram))}`); }
  return yes([`${S.vitals.cpu} ${pct(r.cpu)}`, `${S.vitals.ram} ${pct(r.ram)}`, heat && `${S.vitals.gpu} ${heat}`, disks, r.battery >= 0 && `${L.battery} ${r.battery} %`].filter(Boolean).join('  ·  '));
}
