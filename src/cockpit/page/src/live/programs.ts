// "open firefox", "vs code kholo", "lock the pc", "পিসি বন্ধ করো": which installed program or power button a sentence asks for.
export interface Program { id: string; name: string; words: string; about: string; icon: string; run: string }
export type Power = 'lock' | 'sleep' | 'restart' | 'off';
const clean = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}+ ]+/gu, ' ').replace(/\s+/g, ' ').trim(), name = (s: string) => clean(s).replace(/^(?:hey |ok )?(?:jarvis|cockpit|nemesis|জার্ভিস) /, '').replace(/^(?:please|can you) | please$/g, '');
const Pc = '(?:(?:the|my|this) )?(?:pc|computer|machine|laptop|system)', Bn = '(?:পিসি|কম্পিউটার)(?:টা)?', Do = '(?: (?:koro|kore dao|dao|করো|করুন|করে দাও|দাও))?';
const Powers: [Power, RegExp][] = ([
  ['lock', `lock(?: ${Pc}| (?:the )?screen)?|(?:pc|computer|screen) lock${Do}|(?:${Bn}|স্ক্রিন) লক${Do}`], ['sleep', `(?:sleep|suspend) ${Pc}|put ${Pc} to sleep|(?:pc|computer) (?:sleep|ghum paraw|ghum parao)${Do}|${Bn} (?:স্লিপ|ঘুম পাড়াও|ঘুম পাড়াও)${Do}`],
  ['restart', `(?:restart|reboot) ${Pc}|(?:pc|computer) (?:restart|reboot)${Do}|${Bn} রিস্টার্ট${Do}`], ['off', `(?:shut ?down|turn off|switch off|power off) ${Pc}|(?:pc|computer) (?:off|bondho|shut ?down)${Do}|${Bn} (?:বন্ধ|শাটডাউন|অফ)${Do}`],
] as [Power, string][]).map(([k, r]) => [k, new RegExp(`^(?:${r})$`, 'u')]);
export const powerOf = (text: string): Power | null => { const s = name(text); return Powers.find(([, r]) => r.test(s))?.[0] ?? null; };
/** What a sentence wants opened, or null. */
export function wanted(text: string): string | null {
  const s = name(text), m = /^(?:open|launch|start|run|kholo) (?:up )?(?:the |my )?(.+?)(?: app| program)?$/u.exec(s) ?? /^(.+?)(?:টা| ta)? (?:kholo|khulo|khule dao|open koro|chalu koro|chalao|খোলো|খুলুন|খুলে দাও|ওপেন করো|চালু করো|চালাও)$/u.exec(s); return m && m[1].length <= 50 ? m[1] : null;
}
/** What a sentence wants closed, or null. */
export function unwanted(text: string): string | null { const s = name(text), m = /^(?:close|quit|exit|end) (?:the |my )?(.+?)(?: app| program)?$/u.exec(s) ?? /^(.+?)(?:টা| ta)? (?:bondho koro|bondho kore dao|বন্ধ করো|বন্ধ করুন|বন্ধ করে দাও)$/u.exec(s); return m && m[1].length <= 50 ? m[1] : null; }
/** Each word of `q` starts the next word of the name, or is the first letters of the next few: "vs code" and "vscode" are Visual Studio Code. */
function fits(q: string[], w: string[]): boolean {
  if (!q.length) return true; if (!w.length) return false; const [t, ...rest] = q; if (w[0].startsWith(t) && fits(rest, w.slice(1))) return true;
for (let k = Math.min(t.length, w.length); k > 1; k--) if (w.slice(0, k).every((x, i) => x[0] === t[i]) && fits(k < t.length ? [t.slice(k), ...rest] : rest, w.slice(k))) return true; return false;
}
export function find(list: Program[], q: string): Program | null {
  const s = clean(q), t = s.split(' '); if (!s) return null; const all = list.map(p => ({ p, n: clean(p.name), w: clean(p.words) })), short = (l: typeof all) => l.sort((a, b) => a.n.length - b.n.length)[0]?.p;
  const from = (w: string) => { const x = w.split(' '); return x.some((_, i) => fits(t, x.slice(i))); };
  return short(all.filter(x => x.n === s)) ?? short(all.filter(x => fits(t, x.n.split(' ')))) ?? short(all.filter(x => from(x.n))) ?? (s.length > 3 ? short(all.filter(x => ` ${x.w} `.includes(` ${s} `))) : undefined) ?? null;
}
