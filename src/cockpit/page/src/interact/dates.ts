// "days until 16 dec", "90 days from now", "what day is 21 feb 2027", "time in tokyo", "১৬ ডিসেম্বর কত দিন বাকি": from this computer's own
// clock and list of time zones. Null for anything that isn't clearly one of these.
const Months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'], Mois = ['জানু', 'ফেব', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্ট', 'অক্টো', 'নভে', 'ডিসে'];
const Cities: Record<string, string> = { india: 'Asia/Kolkata', delhi: 'Asia/Kolkata', kolkata: 'Asia/Kolkata', bangladesh: 'Asia/Dhaka', japan: 'Asia/Tokyo', china: 'Asia/Shanghai', beijing: 'Asia/Shanghai', germany: 'Europe/Berlin', uk: 'Europe/London', england: 'Europe/London', california: 'America/Los_Angeles', 'san francisco': 'America/Los_Angeles', washington: 'America/New_York', boston: 'America/New_York', mecca: 'Asia/Riyadh', makkah: 'Asia/Riyadh', saudi: 'Asia/Riyadh', nepal: 'Asia/Kathmandu', kathmandu: 'Asia/Kathmandu', utc: 'UTC', gmt: 'UTC' };
const noon = (y: number, m: number, d: number) => { const t = new Date(y, m, d, 12); return t.getMonth() === m && t.getDate() === d ? t : null; };

/** The day in `s`. Without a year it is the next one (`way` 1), the last one (-1), or this year's (0). */
function dayOf(s: string, now: Date, way: number): Date | null {
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s); if (m) return noon(+m[1], +m[2] - 1, +m[3]); let d = 0, name = '', year = '';
  if ((m = /^(\d{1,2})(?:st|nd|rd|th|ই|শে)?(?: of)? (\S+?),?(?: (\d{4}))?$/.exec(s))) [, , name, year] = m, d = +m[1]; else if ((m = /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?,?(?: (\d{4}))?$/.exec(s))) [, name, , year] = m, d = +m[2]; else return null;
  const k = /^[a-z]+$/.test(name) ? /^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)$/.test(name) ? Months.indexOf(name.slice(0, 3)) : -1 : Mois.findIndex(x => name.startsWith(x)); if (k < 0) return null; if (year) return noon(+year, k, d);
  const today = noon(now.getFullYear(), now.getMonth(), now.getDate())!; for (let i = 0; i < 9; i++) { const t = noon(now.getFullYear() + i * (way || 1), k, d); if (t && (way >= 0 ? !way || t >= today : t <= today)) return t; } return null;   // 29 February can be years away
}
const long = (d: Date) => d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export function dates(q: string, now = new Date()): string | null {
  let m = /^(?:how many )?days? (?:are )?(?:left )?(until|till|to|before|since|after) (.+)$/.exec(q) ?? /^()(.+?)(?: (?:porjonto|aste|পর্যন্ত|আসতে))? (?:ar |আর )?(?:koto din(?: baki)?|কত দিন(?: বাকি)?)$/.exec(q);
  if (m) { const back = /since|after/.test(m[1]), d = dayOf(m[2], now, back ? -1 : 1); if (!d) return null; const n = Math.round((d.getTime() - noon(now.getFullYear(), now.getMonth(), now.getDate())!.getTime()) / 86400_000) * (back ? -1 : 1); return `${long(d)} = ${n} ${Math.abs(n) === 1 ? 'day' : 'days'}`; }
  if ((m = /^(?:in )?(\d{1,5}) (day|week|month|year)s? (from now|from today|later|ago|before)$/.exec(q) ?? /^(\d{1,5}) (din|দিন)(?:er)? (por|pore|পর|পরে|age|আগে)$/.exec(q))) {
    const n = +m[1] * (/ago|before|age|আগে/.test(m[3]) ? -1 : 1), d = new Date(now); if (/month|year/.test(m[2])) { const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n * (m[2] === 'year' ? 12 : 1)); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); } else d.setDate(d.getDate() + n * (m[2] === 'week' ? 7 : 1)); return `${q} = ${long(d)}`;
  }
  if ((m = /^(?:what|which) (?:week)?day (?:is|was|will be) (.+)$/.exec(q) ?? /^(.+) (?:ki bar|কী বার|কি বার)$/.exec(q))) { const d = dayOf(m[1], now, 0); return d && `${m[1]} = ${long(d)}`; }
  if ((m = /^(?:what )?(?:the )?(?:current )?time (?:is it )?(?:now )?in ([a-z .'-]{2,40})$/.exec(q) ?? /^([a-z .'-]{2,40}) time(?: now)?$/.exec(q))) {
    const name = m[1].trim(), zone = Object.hasOwn(Cities, name) ? Cities[name] : Intl.supportedValuesOf('timeZone').find(z => z.includes('/') && z.split('/').pop()!.replace(/_/g, ' ').toLowerCase() === name); if (!zone) return null;
    return `${zone === 'UTC' ? 'UTC' : name.replace(/(^|\s)\w/g, c => c.toUpperCase())} = ${now.toLocaleString('en-GB', { timeZone: zone, weekday: 'long', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/ at /, ', ')}`;
  }
  return null;
}
