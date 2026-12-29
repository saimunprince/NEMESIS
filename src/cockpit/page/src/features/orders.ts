// Short orders the cockpit can carry out by itself: "timer 12 minutes", "mute", "close everything", "go gold", "বাংলায় কথা বলো".
// Gives the interface's own action, '' when things already are as asked, or null when it is no order.
const Num = String.raw`(\d{1,3})`, Unit = String.raw`(minutes?|mins?|m|hours?|hrs?|h|ghonta|মিনিট|ঘণ্টা|ঘন্টা)`;
export function order(text: string, on: (id: string) => boolean, quiet: boolean, lang: string, own = false): string | null {
  const s = text.toLowerCase().replace(/[০-৯]/g, d => String(d.charCodeAt(0) - 0x9e6)).replace(/[^\p{L}\p{M}\p{N}. ]+/gu, ' ').replace(/[. ]+$/, '').replace(/\s+/g, ' ').replace(/^ ?(?:hey |ok )?(?:jarvis|cockpit|nemesis|জার্ভিস) /, '').replace(/^(?:please|can you) | please$/g, '').trim(); let m;
  const flip = (now: boolean, to: boolean, act: string) => now === to ? '' : act;
  if ((m = new RegExp(`^(?:set |start )?(?:a |the )?(?:timer|টাইমার)(?: for| of)? ${Num} ?${Unit}(?: dao| দাও)?$`, 'u').exec(s) ?? new RegExp(`^(?:set |start )?(?:a )?${Num} ?${Unit}(?:er|ের|র)? (?:timer|টাইমার)(?: dao| chalu koro| দাও| চালু করো)?$`, 'u').exec(s))) { const n = Number(m[1]) * (/^(h|g|ঘ)/.test(m[2]) ? 60 : 1); return n >= 1 && n <= 600 ? `timer.${n}` : null; }
  if (/^(?:stop|cancel|end) (?:the |my )?timer$|^timer (?:off|bondho(?: koro)?)$|^টাইমার বন্ধ(?: করো| করুন)?$/.test(s)) return flip(on('timer.on'), false, 'timer.stop');
  if (/^pause (?:the |my )?timer$/.test(s)) return flip(!on('timer.run'), true, 'timer.pause'); if (/^(?:resume|continue) (?:the |my )?timer$/.test(s)) return on('timer.on') ? flip(on('timer.run'), true, 'timer.pause') : null;
  if (!own) {
  if (/^(?:mute|be quiet|silence|sounds? off|(?:mute|turn off) (?:the |all )?sounds?|(?:sound|shobdo) bondho(?: koro)?|chup(?: koro)?|(?:শব্দ|সাউন্ড) বন্ধ(?: করো| করুন)?|চুপ(?: করো)?)$/.test(s)) return flip(on('mute'), true, 'mute');
  if (/^(?:unmute|sounds? on|(?:unmute|turn on) (?:the )?sounds?|(?:sound|shobdo) chalu(?: koro)?|(?:শব্দ|সাউন্ড) চালু(?: করো| করুন)?)$/.test(s)) return flip(on('mute'), false, 'mute');
  if (/^(?:do not disturb|don t disturb(?: me)?|hold (?:my |the |all )?(?:notices|notifications)(?: for an hour)?|birokto koro na|বিরক্ত করো না)$/.test(s)) return flip(quiet, true, 'quiet');
  }
  if (/^(?:close|hide|clear) (?:everything|all|all windows|every window|the screen)$|^(?:shob|sob) bondho(?: koro)?$|^সব বন্ধ(?: করো| করুন)?$/.test(s)) return 'clear';
  if ((m = /^(?:go|turn|make it|(?:change|set) (?:the )?(?:colou?r|theme|accent) to|colou?r|theme|accent) (blue|cyan|gold|emerald|green|violet|purple|pink|crimson|red)$/.exec(s))) { const c = ({ green: 'emerald', purple: 'violet', red: 'crimson' } as Record<string, string>)[m[1]] ?? m[1]; return flip(on('theme.' + c), true, 'theme.' + c); }
  if (/^(?:less motion|calm down|stop moving)$/.test(s)) return flip(on('still'), true, 'still'); if (/^(?:full|more) motion$/.test(s)) return flip(on('still'), false, 'still');
  if (!own && /^(?:speak|talk|switch to|change to|use)(?: in)? (?:bangla|bengali|বাংলা)$|^bangla(?:y|te|e)? (?:kotha )?bolo$|^বাংলায় (?:কথা )?(?:বলো|বলুন)$/.test(s)) return flip(lang === 'bn', true, 'lang.toggle'); if (!own && /^(?:speak|talk|switch to|change to|use)(?: in)? english$|^ইংরেজিতে (?:কথা )?(?:বলো|বলুন)$/.test(s)) return flip(lang === 'en', true, 'lang.toggle');
  if ((m = /^(scan|glitch|pulse|shake|flash) (?:it|the screen|the room)$/.exec(s))) return 'fx.' + m[1];
  return null;
}
