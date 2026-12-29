// Sums and units typed into the palette or the type box: "15% of 240", "200 + 10%", "72 f to c", "৫ কেজি to lb". Read by hand, never
// run as code. Said in words too: "12 times 8", "500 er 15 percent", "5 lakh / 12". Null for anything that isn't clearly a sum, so names and questions pass by untouched.
import { dates } from './dates';
const Units: Record<string, [kind: string, size: number, names: RegExp]> = {
  mm: ['length', .001, /^(mm|millimet(er|re)s?)$/], cm: ['length', .01, /^(cm|centimet(er|re)s?|সেমি)$/], m: ['length', 1, /^(m|met(er|re)s?|মিটার)$/], km: ['length', 1000, /^(km|kilomet(er|re)s?|কিমি|কিলোমিটার)$/], in: ['length', .0254, /^(in|inch(es)?|ইঞ্চি)$/], ft: ['length', .3048, /^(ft|foot|feet|ফুট)$/], yd: ['length', .9144, /^(yd|yards?|গজ)$/], mi: ['length', 1609.344, /^(mi|miles?|মাইল)$/],
  g: ['weight', 1, /^(g|grams?|গ্রাম)$/], kg: ['weight', 1000, /^(kg|kgs|kilos?|kilograms?|কেজি)$/], lb: ['weight', 453.59237, /^(lbs?|pounds?|পাউন্ড)$/], oz: ['weight', 28.349523125, /^(oz|ounces?)$/], vori: ['weight', 11.6638038, /^(vori|bhori|tola|ভরি|তোলা)$/],
  // land as Bangladesh measures it: a bigha is 20 katha of 720 square feet, a hundred decimals are an acre
  sqft: ['land', 1, /^(sqft|sft|ft2|বর্গফুট)$/], 'm²': ['land', 10.7639104, /^(sqm|m2|m²|বর্গমিটার)$/], decimal: ['land', 435.6, /^(decimals?|shotok|shotangsho|শতক|শতাংশ)$/], katha: ['land', 720, /^(katha|kattha|কাঠা)$/], bigha: ['land', 14400, /^(bigha|বিঘা)$/], acre: ['land', 43560, /^(acres?|একর)$/],
  thousand: ['count', 1e3, /^(thousand|hajar|হাজার)$/], lakh: ['count', 1e5, /^(lakhs?|lacs?|লাখ|লক্ষ)$/], million: ['count', 1e6, /^millions?$/], crore: ['count', 1e7, /^(crores?|koti|কোটি)$/], billion: ['count', 1e9, /^billions?$/],
  ml: ['volume', 1, /^(ml|millilit(er|re)s?)$/], l: ['volume', 1000, /^(l|lit(er|re)s?|লিটার)$/], gal: ['volume', 3785.411784, /^(gal|gallons?)$/],
  B: ['data', 1, /^(b|bytes?)$/], KB: ['data', 1e3, /^kb$/], MB: ['data', 1e6, /^mb$/], GB: ['data', 1e9, /^gb$/], TB: ['data', 1e12, /^tb$/], MiB: ['data', 1048576, /^mib$/], GiB: ['data', 1073741824, /^gib$/],
  s: ['time', 1, /^(s|secs?|seconds?|সেকেন্ড)$/], min: ['time', 60, /^(min|mins|minutes?|মিনিট)$/], h: ['time', 3600, /^(h|hrs?|hours?|ঘণ্টা)$/], days: ['time', 86400, /^(d|days?|দিন)$/], weeks: ['time', 604800, /^(weeks?|সপ্তাহ)$/],
  'km/h': ['speed', 1, /^(km\/h|kmh|kph)$/], mph: ['speed', 1.609344, /^mph$/], 'm/s': ['speed', 3.6, /^m\/s$/],
  '°C': ['heat', 1, /^(°?c|celsius|সেলসিয়াস)$/], '°F': ['heat', 1, /^(°?f|fahrenheit|ফারেনহাইট)$/],
};
const unit = (s: string) => Object.keys(Units).find(k => Units[k][2].test(s));
const show = (x: number) => !Number.isFinite(x) ? null : x !== 0 && (Math.abs(x) < 1e-6 || Math.abs(x) >= 1e15) ? String(Number(x.toPrecision(8))) : Number(x.toPrecision(13)).toLocaleString('en-US', { maximumFractionDigits: 8 });

/** The words of a sum as its signs. Each needs a space or a digit on both sides, so no name is cut up. */
const Words: [RegExp, string][] = [
  [/^(?:split|divide) (\S+) (?:by|between|among|into) (\S+)(?: people| ways| parts)?$/, '$1 / $2'], [/square root of|বর্গমূল/g, 'sqrt '], [/(\d) ?(?:percent|parcent|per cent|শতাংশ)(?=\s|$)/g, '$1%'], [/(\d+(?:\.\d+)?) ?(?:er|এর|র) (\d+(?:\.\d+)?)%$/, '$2% * $1'],
  [/(?<=[\d.]) ?(?:hajar|thousand|হাজার)(?=\s|$)/g, '*1000'], [/(?<=[\d.]) ?(?:lakhs?|lacs?|লাখ|লক্ষ)(?=\s|$)/g, '*100000'], [/(?<=[\d.]) ?millions?(?=\s|$)/g, '*1000000'], [/(?<=[\d.]) ?(?:crores?|koti|কোটি)(?=\s|$)/g, '*10000000'], [/(?<=[\d.]) ?billions?(?=\s|$)/g, '*1000000000'],
  [/ (?:plus|jog|যোগ) /g, ' + '], [/ (?:minus|biyog|বিয়োগ|বিয়োগ) /g, ' - '], [/ (?:times|multiplied by|gun|গুণ) /g, ' * '], [/ (?:divided by|vag|bhag|ভাগ) /g, ' / '], [/ to the power(?: of)? /g, ' ^ '], [/ squared$/, '^2'], [/ cubed$/, '^3'],
];
/** The value of a sum, or null. A share added or taken away is a share of what stands before it, as on a pocket calculator. */
export function sum(text: string): number | null {
  const t = text.match(/\d+(?:\.\d+)?|\.\d+|sqrt|pi|[-+*/^()%]|\S/g) ?? []; let i = 0, bad = false, share = false;
  const atom = (): number => {
    const x = t[i++]; if (x === undefined) { bad = true; return 0; }
    if (/^[\d.]/.test(x)) return Number(x); if (x === 'pi') return Math.PI; if (x === 'sqrt') return Math.sqrt(atom());
    if (x === '(') { const v = plus(); if (t[i++] !== ')') bad = true; share = false; return v; } bad = true; return 0;
  };
  const post = () => { let v = atom(); share = false; if (t[i] === '%') { i++; v /= 100; share = true; } return v; };
  const power = (): number => { const v = post(); if (t[i] !== '^') return v; i++; const p = signed(); share = false; return v ** p; };
  const signed = (): number => t[i] === '-' ? (i++, -signed()) : t[i] === '+' ? (i++, signed()) : power();
  const times = () => { let v = signed(); while (t[i] === '*' || t[i] === '/') { const d = t[i++] === '/', x = signed(); v = d ? v / x : v * x; share = false; } return v; };
  const plus = (): number => { let v = times(); while (t[i] === '+' || t[i] === '-') { const s = t[i++] === '-' ? -1 : 1, x = times(); v += s * (share ? v * x : x); share = false; } return v; };
  const v = plus(); return bad || i < t.length || !Number.isFinite(v) ? null : v;
}
export function answer(text: string, now = new Date()): string | null {
  const q = text.toLowerCase().replace(/[০-৯]/g, d => String(d.charCodeAt(0) - 0x9e6)).replace(/(\d),(?=\d{2,3}\b)/g, '$1').replace(/^(what('?s| is)|how much is|calculate|convert|hishab koro)\s+/, '').replace(/[=?\s]+$/, '').replace(/ (?:koto|কত)(?: hoy| হয়| হয়)?$/, '').trim(); if (!q || q.length > 120) return null;
  const day = dates(q, now); if (day) return day;
  const c = /^(-?[\d.]+)\s*([^\d\s]+)\s+(?:to|in|into|=|theke)\s+([^\d\s]+)$/.exec(q);
  if (c) {
    const a = unit(c[2]), b = unit(c[3]), n = Number(c[1]); if (!a || !b || a === b || Units[a][0] !== Units[b][0] || !Number.isFinite(n)) return null;
    const v = show(Units[a][0] === 'heat' ? a === '°C' ? n * 9 / 5 + 32 : (n - 32) * 5 / 9 : n * Units[a][1] / Units[b][1]); return v && `${n} ${a} = ${v} ${b}`;
  }
  const s = Words.reduce((t, [a, b]) => t.replace(a, b), q).replace(/×|(?<=[\d)])\s*x\s*(?=[\d(])/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/%\s*of\b/g, '% *').replace(/\*\*/g, '^');
  if (!/[-+*/^%]|sqrt/.test(s.slice(1)) && !s.startsWith('sqrt') || /^[\d]+([-/][\d]+){1,2}$/.test(s) && /-|\/.*\//.test(s)) return null;   // a date or a phone number is no sum
  const v = sum(s), out = v == null ? null : show(v); return out && `${q} = ${out}`;
}
