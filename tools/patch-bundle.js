'use strict';
/**
 * Product rules applied to the renderer bundle (run after tools/rebrand.js):
 *   - no billing / subscription / plans / checkout anywhere
 *   - no information about the previous vendor, its team or its people
 *   - first run goes through the local onboarding (name → character → persona → about → memory → awaken)
 *
 *   node tools/patch-bundle.js          dry run
 *   node tools/patch-bundle.js --apply  write (idempotent)
 *
 * CODE patches touch only the runnable bundle; STRING rules touch the bundle and its readable copy.
 * Language: Jarvis speaks and shows English and Bangla only — the literal pairs live in tools/lang-rules.js.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const APPLY = process.argv.includes('--apply');
const BUNDLE = path.join(ROOT, 'dist/assets/index-jctDx1f9.js');
const DEOB = path.join(ROOT, 'dist-src/index-jctDx1f9.deob.js');
const LANG = require('./lang-rules.js');
// Recorded voice lines (onboarding + tour): original text -> English caption. The audio is
// recorded from the same English text by tools/gen-voice.py.
const VOICE = (() => {
  const src = require('./voice-lines.src.json');
  const en = require('./voice-lines.en.json');
  const pairs = new Map();
  for (const part of ['onboarding', 'tour']) {
    for (const [key, old] of Object.entries(src[part])) {
      const now = en[part][key];
      if (old && typeof now === 'string' && now && now !== old) pairs.set(old, now);
    }
  }
  return [...pairs].sort((a, b) => b[0].length - a[0].length);
})();

const STEP_MAP = '{source:"character",contact:"about",link:"awaken",signed_in:"awaken",note:"awaken",threshold:"awaken",payment_opened:"awaken",pay_tab:"awaken",checkout:"awaken",skip_signin:"awaken"}';

// Bangla (Bengali script and Roman) date words -> the English words the quick-add reader knows.
// Longer phrases first. "কাল" alone means tomorrow here: a to-do looks ahead.
const BANGLA_DATES = [
  ['আজ রাতে', 'tonight'], ['আজ রাত', 'tonight'], ['aj rate', 'tonight'], ['aj raat', 'tonight'],
  ['আগামী সপ্তাহে', 'next week'], ['আগামী সপ্তাহ', 'next week'], ['পরের সপ্তাহে', 'next week'], ['agami shoptahe', 'next week'], ['porer shoptahe', 'next week'],
  ['আগামী মাসে', 'next month'], ['আগামী মাস', 'next month'], ['পরের মাসে', 'next month'], ['agami mashe', 'next month'], ['porer mashe', 'next month'],
  ['প্রতি সপ্তাহে', 'weekly'], ['প্রতি সপ্তাহ', 'weekly'], ['proti shoptahe', 'weekly'],
  ['প্রতি মাসে', 'monthly'], ['প্রতি মাস', 'monthly'], ['proti mashe', 'monthly'],
  ['প্রতি বছর', 'yearly'], ['proti bochor', 'yearly'],
  ['প্রতিদিন', 'daily'], ['রোজ', 'daily'], ['protidin', 'daily'],
  ['আগামীকাল', 'tomorrow'], ['কালকে', 'tomorrow'], ['কাল', 'tomorrow'], ['agamikal', 'tomorrow'], ['kalke', 'tomorrow'],
  ['পরশু', 'day after tomorrow'], ['porshu', 'day after tomorrow'],
  ['আজকে', 'today'], ['আজ', 'today'], ['ajke', 'today'], ['aj', 'today'],
  ['রবিবার', 'sunday'], ['সোমবার', 'monday'], ['মঙ্গলবার', 'tuesday'], ['বুধবার', 'wednesday'], ['বৃহস্পতিবার', 'thursday'], ['শুক্রবার', 'friday'], ['শনিবার', 'saturday'],
  ['robibar', 'sunday'], ['shombar', 'monday'], ['sombar', 'monday'], ['mongolbar', 'tuesday'], ['budhbar', 'wednesday'], ['brihoshpotibar', 'thursday'], ['shukrobar', 'friday'], ['shonibar', 'saturday'],
];

// ---- code patches (bundle only) -------------------------------------------------------------
const CODE = [
  // Key proxy (security review E-10): the page holds placeholder Gemini keys and main swaps in the
  // real one on the way out. A WebSocket URL cannot be rewritten in Electron and Google reads
  // `?key=` first, so for a placeholder the Live socket URL carries no key, only the slot
  // (prettyPrint=false primary, =true backup); main adds x-goog-api-key (electron/services/key-proxy.js).
  { name: 'key proxy: Gemini Live socket URL without the placeholder key',
    find: 'h=`${o}/ws/google.ai.generativelanguage.${d}.GenerativeService.${H}?${S}=${_}`',
    replace: 'h=/*jv:keyproxy*/S==="key"&&/^AIzaJarvisKeyProxy(Primary|Backup)Slot0+$/.test(_||"")?`${o}/ws/google.ai.generativelanguage.${d}.GenerativeService.${H}?prettyPrint=${/Backup/.test(_)?"true":"false"}`:`${o}/ws/google.ai.generativelanguage.${d}.GenerativeService.${H}?${S}=${_}`',
    done: '/*jv:keyproxy*/' },
  // Classic voice: Gemini Live often says the line it spoke before a tool call once more after the
  // tool answers. The repeat (same words, right after) is dropped when its turn ends.
  { name: 'classic voice: no repeated line after a tool call',
    find: 'sx=q0[Kt(504)](kt=>kt.id===V0);if(sx!==-1){const kt=[...q0];return kt[sx]={...kt[sx],isStreaming:!1,thought:X0||kt[sx].thought},kt}',
    replace: 'sx=q0[Kt(504)](kt=>kt.id===V0);if(sx!==-1){const kt=[...q0];/*jv:dup*/const __jt=String(kt[sx].text||"").trim();if(__jt&&!(kt[sx].toolCalls&&kt[sx].toolCalls.length)){for(let __j=sx-1;__j>=0;__j--){const __p=kt[__j];if(__p.isHidden)continue;if(__p.role!=="assistant")break;if(String(__p.text||"").trim()===__jt){kt.splice(sx,1);return kt}break}}return kt[sx]={...kt[sx],isStreaming:!1,thought:X0||kt[sx].thought},kt}',
    done: '/*jv:dup*/' },
  { name: 'onboarding shows on every first run',
    find: 'const U=!E&&(!t||n);', replace: 'const U=!E;/*jv:gate*/', done: '/*jv:gate*/' },
  { name: 'onboarding step state (A)',
    find: '[xe,z]=p.useState(()=>{const Re=Z;return!F[Re(495)]', replace: '[__xe,__z]=p.useState(()=>{const Re=Z;return!F[Re(495)]', done: '[__xe,__z]=p.useState(' },
  { name: 'onboarding step state (B): skip contact / sign-in / payment steps',
    find: 'Re(n?520:488)}),[le,ce]=p.useState(null)',
    replace: `Re(n?520:488)}),__JM=${STEP_MAP},xe=__JM[__xe]||__xe,z=__v=>__z(typeof __v=="function"?__v:__JM[__v]||__v),[le,ce]=p.useState(null)`,
    done: 'xe=__JM[__xe]||__xe' },
  { name: 'onboarding progress shows only the steps that exist',
    find: '}],rhe=x=>{', replace: '}],__oIf=(oI.splice(0,oI.length,...oI.filter(s=>!["source","contact","link","threshold"].includes(s.stage))),0)/*jv:steps*/,rhe=x=>{', done: '/*jv:steps*/' },
  { name: 'no auto-jump to the last step for a signed-in session',
    find: 'if(!(!e||xe==="awaken")){if(fe(!1)', replace: 'if(!1){if(fe(!1)', done: 'if(!1){if(fe(!1)' },
  // Notes / to-dos: the quick-add date reader knows English; Bangla date words are turned into their
  // English ones first ("আজ বাজার করা" -> due today, title "বাজার করা").
  { name: 'Bangla date words in quick-add',
    find: 'function Oce(x,t=new Date){const e=Bt,n=',
    replace: `function __jvBn(x){const M=${JSON.stringify(BANGLA_DATES)};let s=" "+String(x??"")+" ";for(const [w,r] of M)s=s.split(" "+w+" ").join(" "+r+" ");return s.slice(1,-1)}/*jv:bn-dates*/function Oce(x,t=new Date){x=__jvBn(x);const e=Bt,n=`,
    done: '/*jv:bn-dates*/' },
  // Notes and to-dos live in the project's "public" tables (supabase/schema.sql), the same ones the
  // phone page uses; the bundle asked for a separate "app" schema that this project does not have.
  { name: 'notes and to-dos use the public tables',
    find: 'async function dc(){const x=Ji;return(await tEe())[x(461)](x(454))}',
    replace: 'async function dc(){const x=Ji;return(await tEe())[x(461)]("public")}/*jv:schema*/',
    done: '/*jv:schema*/' },
  // "How did you find us" is asked again (its answer is kept in the events table).
  { name: 'onboarding asks how they found Jarvis',
    find: '__JM={source:"character",contact:"about",', replace: '__JM={contact:"about",/*jv:source*/', done: '/*jv:source*/' },
  { name: 'progress bar counts the found-us step',
    find: '!["source","contact","link","threshold"].includes(s.stage)', replace: '!["contact","link","threshold"].includes(s.stage)/*jv:source-bar*/', done: '/*jv:source-bar*/' },
  // The onboarding contact step (email + optional WhatsApp) is asked again; its answers go to the
  // events table. An earlier build blanked its words, so they are put back from the rebranded bundle.
  { name: 'contact step text 1', find: "?\",\"addEventListener\",\"value\",\"primary\",\"press\",\"ob-after\",\"\",\"18UHWjvv\",\"6015152kCBoHn\",\"toLowerCase\",\"dial\",\"ob-input\"", replace: "?\",\"addEventListener\",\"value\",\"primary\",\"press\",\"ob-after\",\"Enter your full WhatsApp number, or leave it empty.\",\"18UHWjvv\",\"6015152kCBoHn\",\"toLowerCase\",\"dial\",\"ob-input\"", done: "?\",\"addEventListener\",\"value\",\"primary\",\"press\",\"ob-after\",\"Enter your full WhatsApp number, or leave it empty.\",\"18UHWjvv\",\"6015152kCBoHn\",\"toLowerCase\",\"dial\",\"ob-input\"" },
  { name: 'contact step text 2', find: "bout Jarvis?\",rMe=\"Where did you first hear about me?\",dMe=\"\",uMe=\"fixed\",hMe=[{id:\"tiktok\",label:\"TikTok\",icon:\"tiktok\"", replace: "bout Jarvis?\",rMe=\"Where did you first hear about me?\",dMe=\"One tap. It helps a small team reach more people like you.\",uMe=\"fixed\",hMe=[{id:\"tiktok\",label:\"TikTok\",icon:\"tiktok\"", done: "bout Jarvis?\",rMe=\"Where did you first hear about me?\",dMe=\"One tap. It helps a small team reach more people like you.\",uMe=\"fixed\",hMe=[{id:\"tiktok\",label:\"TikTok\",icon:\"tiktok\"" },
  { name: 'contact step text 3', find: "\"Press Enter to keep\",\"\",\"628Iboiez\",\"Country code: \",\"\",\"\",\"name\",\" is-wrong\"", replace: "\"Press Enter to keep\",\"WhatsApp number — \",\"628Iboiez\",\"Country code: \",\"WhatsApp number \",\"we'll reach you here\",\"name\",\" is-wrong\"", done: "\"Press Enter to keep\",\"WhatsApp number — \",\"628Iboiez\",\"Country code: \",\"WhatsApp number \",\"we'll reach you here\",\"name\",\" is-wrong\"" },
  { name: 'onboarding asks for contact details', find: '__JM={contact:"about",/*jv:source*/', replace: '__JM={/*jv:source*//*jv:contact*/', done: '/*jv:contact*/' },
  { name: 'progress bar counts the contact step', find: '!["contact","link","threshold"].includes(s.stage)', replace: '!["link","threshold"].includes(s.stage)/*jv:contact-bar*/', done: '/*jv:contact-bar*/' },
  // The contact step's phone number starts on Bangladesh (+880).
  { name: 'phone number starts on Bangladesh', find: 'mIe={iso:"PK",number:""}', replace: 'mIe={iso:"BD",number:""}/*jv:bd*/', done: '/*jv:bd*/' },
  // Manual payment (bKash / Nagad / Rocket / Upay), served from the owner's Supabase
  // (electron/services/billing.js). The page only knew the original's six methods.
  { name: 'payment page knows bKash, Nagad, Rocket and Upay',
    find: 'Gte=[sc(453),sc(406),"bank","binance","crypto",sc(456)]',
    replace: 'Gte=[sc(453),sc(406),"bank","binance","crypto",sc(456),"bkash","nagad","rocket","upay"]/*jv:bd-pay*/', done: '/*jv:bd-pay*/' },
  // The built-in fallback had the original's accounts (blanked), which left the page with no
  // config and crashed it offline. The owner's config, handed over before the page loads, comes first.
  { name: 'payment page falls back to the owner config',
    find: 'Khe=ST(tBe),', replace: 'Khe=ST(globalThis.jarvisConfig&&globalThis.jarvisConfig.payment||null)||ST(tBe)||{methods:[],card:{enabled:!1},notice:null,whatsappNumber:""}/*jv:pay-fallback*/,', done: '/*jv:pay-fallback*/' },
  // Billing labels come back with the manual payment (the header button, the Subscription tab,
  // Billing history, the licence name). An earlier build hid or renamed them.
  { name: 'billing label 1', find: "tle*=\"floating\" i]','[data-tour=\"audio-section\"]',\"⁣⁣\",\"screen\",'[data-tour=\"settings-engine\"]',\"setting", replace: "tle*=\"floating\" i]','[data-tour=\"audio-section\"]',\"Manage Billing\",\"screen\",'[data-tour=\"settings-engine\"]',\"setting", done: "tle*=\"floating\" i]','[data-tour=\"audio-section\"]',\"Manage Billing\",\"screen\",'[data-tour=\"settings-engine\"]',\"setting" },
  { name: 'billing label 2', find: "lue-500/10 transition-all placeholder:text-white/40\",\"round\",\"target\",\"enabled\",\"⁣⁣\",\"length\",\"invoke\",\"w-48 h-1 bg-white/5 rounded-full overflow-hidden relative\",\"", replace: "lue-500/10 transition-all placeholder:text-white/40\",\"round\",\"target\",\"enabled\",\"Manage Billing\",\"length\",\"invoke\",\"w-48 h-1 bg-white/5 rounded-full overflow-hidden relative\",\"", done: "lue-500/10 transition-all placeholder:text-white/40\",\"round\",\"target\",\"enabled\",\"Manage Billing\",\"length\",\"invoke\",\"w-48 h-1 bg-white/5 rounded-full overflow-hidden relative\",\"" },
  { name: 'billing label 3', find: "s(a(271),{type:a(271),onClick:W,className:a(239),children:[l.jsx(Ebe,{size:21}),\"⁣⁣\"]})]}),l.jsx(\"div\",{className:a(285),children:l.jsxs(a(242),{className:\"space-y-", replace: "s(a(271),{type:a(271),onClick:W,className:a(239),children:[l.jsx(Ebe,{size:21}),\"Manage Billing\"]})]}),l.jsx(\"div\",{className:a(285),children:l.jsxs(a(242),{className:\"space-y-", done: "s(a(271),{type:a(271),onClick:W,className:a(239),children:[l.jsx(Ebe,{size:21}),\"Manage Billing\"]})]}),l.jsx(\"div\",{className:a(285),children:l.jsxs(a(242),{className:\"space-y-" },
  { name: 'billing label 4', find: "ne \",\"6ABOXdh\",\"tour\",\"desktopLabel\",\"button\",\"current\",\"Support\",\"scrollWidth\",\"⁣⁣\",\"New\",\"feedbackLabel\",\"5187663zjpviZ\"];return Y9=function(){return x},Y9()}func", replace: "ne \",\"6ABOXdh\",\"tour\",\"desktopLabel\",\"button\",\"current\",\"Support\",\"scrollWidth\",\"Manage Billing\",\"New\",\"feedbackLabel\",\"5187663zjpviZ\"];return Y9=function(){return x},Y9()}func", done: "ne \",\"6ABOXdh\",\"tour\",\"desktopLabel\",\"button\",\"current\",\"Support\",\"scrollWidth\",\"Manage Billing\",\"New\",\"feedbackLabel\",\"5187663zjpviZ\"];return Y9=function(){return x},Y9()}func" },
  { name: 'billing label 5', find: "6 py-5 rounded-2xl border border-white/[0.08] bg-white/[0.02] space-y-4\",\"Free\",\"⁣⁣\",\"Free first month\",\"flex items-center gap-3 px-6 py-8 rounded-2xl border border", replace: "6 py-5 rounded-2xl border border-white/[0.08] bg-white/[0.02] space-y-4\",\"Free\",\"Manage billing\",\"Free first month\",\"flex items-center gap-3 px-6 py-8 rounded-2xl border border", done: "6 py-5 rounded-2xl border border-white/[0.08] bg-white/[0.02] space-y-4\",\"Free\",\"Manage billing\",\"Free first month\",\"flex items-center gap-3 px-6 py-8 rounded-2xl border border" },
  { name: 'billing label 6', find: "rline underline-offset-4 transition-colors cursor-pointer disabled:cursor-wait\",\"⁣⁣\",\"text-[12px] uppercase tracking-[0.14em] text-white/45 font-semibold leading-no", replace: "rline underline-offset-4 transition-colors cursor-pointer disabled:cursor-wait\",\"Billing history\",\"text-[12px] uppercase tracking-[0.14em] text-white/45 font-semibold leading-no", done: "rline underline-offset-4 transition-colors cursor-pointer disabled:cursor-wait\",\"Billing history\",\"text-[12px] uppercase tracking-[0.14em] text-white/45 font-semibold leading-no" },
  { name: 'billing label 7', find: "e-flex flex-wrap items-center gap-x-3 gap-y-1\",children:[l.jsx(\"span\",{children:\"⁣⁣\"}),V&&l.jsxs(s(477),{type:s(477),onClick:()=>R(jue(V[s(586)][s(559)],x)),classNa", replace: "e-flex flex-wrap items-center gap-x-3 gap-y-1\",children:[l.jsx(\"span\",{children:\"Billing questions?\"}),V&&l.jsxs(s(477),{type:s(477),onClick:()=>R(jue(V[s(586)][s(559)],x)),classNa", done: "e-flex flex-wrap items-center gap-x-3 gap-y-1\",children:[l.jsx(\"span\",{children:\"Billing questions?\"}),V&&l.jsxs(s(477),{type:s(477),onClick:()=>R(jue(V[s(586)][s(559)],x)),classNa" },
  { name: 'billing label 8', find: "ext-[14.5px]\",\"border-amber-400/25 bg-amber-400/10 text-amber-300\",\"Resets on \",\"Account\",\"Your plan is paused. Resume it and Jarvis Cloud unlocks again — nothing was lo", replace: "ext-[14.5px]\",\"border-amber-400/25 bg-amber-400/10 text-amber-300\",\"Resets on \",\"Subscription\",\"Your plan is paused. Resume it and Jarvis Cloud unlocks again — nothing was lo", done: "ext-[14.5px]\",\"border-amber-400/25 bg-amber-400/10 text-amber-300\",\"Resets on \",\"Subscription\",\"Your plan is paused. Resume it and Jarvis Cloud unlocks again — nothing was lo" },
  { name: 'billing label 9', find: "hite\",\"label\",\"flex items-center gap-2 text-white/85 text-[18px] font-semibold\",\"Account\",\"Lets Jarvis see you through your webcam.\",\"text-[15px] text-white/55\",\"img\",\"t", replace: "hite\",\"label\",\"flex items-center gap-2 text-white/85 text-[18px] font-semibold\",\"Subscription\",\"Lets Jarvis see you through your webcam.\",\"text-[15px] text-white/55\",\"img\",\"t", done: "hite\",\"label\",\"flex items-center gap-2 text-white/85 text-[18px] font-semibold\",\"Subscription\",\"Lets Jarvis see you through your webcam.\",\"text-[15px] text-white/55\",\"img\",\"t" },
  { name: 'billing label 10', find: "\",\"border-white/10 bg-white/[0.06] text-white/60\",\"WhatsApp \",\"ending\",\"detail\",\"Account\",\"It doesn't renew on its own. Renew to keep using Jarvis Cloud.\",\"Voice and age", replace: "\",\"border-white/10 bg-white/[0.06] text-white/60\",\"WhatsApp \",\"ending\",\"detail\",\"Your plan\",\"It doesn't renew on its own. Renew to keep using Jarvis Cloud.\",\"Voice and age", done: "\",\"border-white/10 bg-white/[0.06] text-white/60\",\"WhatsApp \",\"ending\",\"detail\",\"Your plan\",\"It doesn't renew on its own. Renew to keep using Jarvis Cloud.\",\"Voice and age" },
  { name: 'billing label 11', find: "x(hx,{size:16,className:s(433)}),\" Checking your plan…\"]}):ie=l.jsx(Nw,{eyebrow:\"Account\",title:b===\"failed\"?s(589):\"No plan on this account\",pill:null,action:b===s(532)", replace: "x(hx,{size:16,className:s(433)}),\" Checking your plan…\"]}):ie=l.jsx(Nw,{eyebrow:\"Your plan\",title:b===\"failed\"?s(589):\"No plan on this account\",pill:null,action:b===s(532)", done: "x(hx,{size:16,className:s(433)}),\" Checking your plan…\"]}):ie=l.jsx(Nw,{eyebrow:\"Your plan\",title:b===\"failed\"?s(589):\"No plan on this account\",pill:null,action:b===s(532)" },
  { name: 'billing label 12', find: "bscription\",\"Your card payment didn't go through\",\"Jarvis\",\"lastPlan\",\"grid grid-cols-1 sm:grid-cols-2 gap-x", replace: "bscription\",\"Your card payment didn't go through\",\"Jarvis Lifetime\",\"lastPlan\",\"grid grid-cols-1 sm:grid-cols-2 gap-x", done: "bscription\",\"Your card payment didn't go through\",\"Jarvis Lifetime\",\"lastPlan\",\"grid grid-cols-1 sm:grid-cols-2 gap-x" },
  { name: 'billing label 13', find: "-4 rounded-lg text-[14.5px] font-semibold transition-colors \",\"endedAt\",\"catch\",\"Jarvis\",\"your own keys\",\"isNaN\",\"Your own API keys\",\"includedWithLifetime\",\"Free month ", replace: "-4 rounded-lg text-[14.5px] font-semibold transition-colors \",\"endedAt\",\"catch\",\"Jarvis Lifetime\",\"your own keys\",\"isNaN\",\"Your own API keys\",\"includedWithLifetime\",\"Free month ", done: "-4 rounded-lg text-[14.5px] font-semibold transition-colors \",\"endedAt\",\"catch\",\"Jarvis Lifetime\",\"your own keys\",\"isNaN\",\"Your own API keys\",\"includedWithLifetime\",\"Free month " },
  { name: 'billing label 14', find: "rs hover:bg-white/[0.05] hover:text-white/80\",\"Watch: \",\"div\",\"invoke\",\"_blank\",\"Jarvis\",\"includedWithLifetime\",\"1147020zZMJtE\",\"flex h-12 w-12 items-center justify-cen", replace: "rs hover:bg-white/[0.05] hover:text-white/80\",\"Watch: \",\"div\",\"invoke\",\"_blank\",\"Jarvis Lifetime\",\"includedWithLifetime\",\"1147020zZMJtE\",\"flex h-12 w-12 items-center justify-cen", done: "rs hover:bg-white/[0.05] hover:text-white/80\",\"Watch: \",\"div\",\"invoke\",\"_blank\",\"Jarvis Lifetime\",\"includedWithLifetime\",\"1147020zZMJtE\",\"flex h-12 w-12 items-center justify-cen" },
  { name: 'billing label 15', find: "s\",\"exploreLabel\",\"flex-none\",\"flex items-baseline gap-2 pr-1\",\"awarenessLabel\",\"Usage\",\"clientWidth\",\"paddingLeft\",\"linear-gradient(90deg, rgb(var(--j-cyan-rgb)/0.035", replace: "s\",\"exploreLabel\",\"flex-none\",\"flex items-baseline gap-2 pr-1\",\"awarenessLabel\",\"Your plan, usage and billing\",\"clientWidth\",\"paddingLeft\",\"linear-gradient(90deg, rgb(var(--j-cyan-rgb)/0.035", done: "s\",\"exploreLabel\",\"flex-none\",\"flex items-baseline gap-2 pr-1\",\"awarenessLabel\",\"Your plan, usage and billing\",\"clientWidth\",\"paddingLeft\",\"linear-gradient(90deg, rgb(var(--j-cyan-rgb)/0.035" },
  { name: 'billing label 16', find: "\"Jarvis\",\"#ff6611\"", replace: "\"Jarvis App · Lifetime\",\"#ff6611\"", done: "\"Jarvis App · Lifetime\",\"#ff6611\"" },
  { name: 'billing label 17', find: "\"Usage\",\"no_subscription\"", replace: "\"Your plan, usage and billing.\",\"no_subscription\"", done: "\"Your plan, usage and billing.\",\"no_subscription\"" },
  // The Language switch reaches the Classic voice: its rule leads the Live instruction.
  { name: 'classic voice follows the Language switch',
    find: 'systemInstruction:qse(Le,{', replace: 'systemInstruction:(globalThis.jarvisConfig&&globalThis.jarvisConfig.languageRule?globalThis.jarvisConfig.languageRule+" | ":"")+qse(Le,{/*jv:lang*/', done: '/*jv:lang*/' },
  // Your world: with today's runs used up and nothing to show, say "I need to know you better" instead of loading forever.
  { name: 'Your world never loads forever',
    find: '}:{...F,status:"working"}},[x,s,f,n,i,X,V])', replace: '}:{...F,status:w.runs>=2?"unknown":"working"}/*jv:world*/},[x,s,f,n,i,X,V])', done: '/*jv:world*/' },
  // Home screen (dist/jv-home.js): the particle avatar shares its live voice level, wake and form
  // with the overlay layer, and takes a small head turn / tilt from it (the pointer's position).
  // globalThis.__jvAv exists only while jv-home.js runs; without it everything is as before.
  { name: 'avatar shares its voice level with the home overlay',
    find: 'const A0=M*C;', replace: 'const A0=M*C;/*jv:av*/globalThis.__jvAv&&Object.assign(globalThis.__jvAv,{level:A0,wake:C,form:R0,from:i0,mix:s0,rot:Math.sin(W*.21)*.28*h+(globalThis.__jvAv.yaw||0)*h,cy:_+(globalThis.__jvAv.tilt||0)*h,vh:Y,aspect:Z,at:Ie});', done: '/*jv:av*/' },
  { name: 'avatar turns a little toward the pointer',
    find: 'Math.sin(W*.21)*.28*h)', replace: 'Math.sin(W*.21)*.28*h+(globalThis.__jvAv&&globalThis.__jvAv.yaw||0)*h)/*jv:av-yaw*/', done: '/*jv:av-yaw*/' },
  { name: 'avatar tilts a little toward the pointer',
    find: '_,oQ-Le*.4*h)', replace: '_+(globalThis.__jvAv&&globalThis.__jvAv.tilt||0)*h,oQ-Le*.4*h)/*jv:av-tilt*/', done: '/*jv:av-tilt*/' },
  // A little more movement in the particles while Jarvis speaks (lift .045 -> .062, glow .12 -> .2).
  { name: 'avatar answers the voice a little more',
    find: 'wUe=.045,NUe=.12,', replace: 'wUe=.062,NUe=.2,/*jv:av-voice*/', done: '/*jv:av-voice*/' },
  // Your World globe: the city lights on the night side twinkle, each on its own beat. The phase
  // comes from the sweep value (a 0..1 saw that wraps cleanly), so no new uniform is needed; with
  // reduced motion the sweep is fixed and the lights stay still.
  { name: 'globe city lights twinkle',
    find: 'col += dotCol * dotA * limb * (1.0 + 1.6 * bar);',
    replace: 'float jvTw = sin(6.2831853 * ((uSweep + 1.3) / 2.6 + fract(sin(dot(vec2(row, cell), vec2(12.9898, 78.233))) * 43758.5453)));/*jv:globe-twinkle*/\r\n    col += dotCol * dotA * limb * (1.0 + 1.6 * bar) * (1.0 + 0.5 * night * jvTw);',
    done: '/*jv:globe-twinkle*/' },
  // Your World globe after dark: when the night side covers most of the face the globe sank into
  // the background and the cities were faint. Raise the night-side floor (glass, land dots, rim and
  // halo) and the city lights; the day/night line itself (`lit`) is unchanged.
  { name: 'globe night side: brighter glass',
    find: 'vec3 col = vec3(0.008, 0.017, 0.024) + uTint * (0.016 + 0.045 * lit * z);',
    replace: 'vec3 col = vec3(0.012, 0.024, 0.034) + uTint * (0.036 + 0.05 * lit * z);/*jv:globe-night*/',
    done: '/*jv:globe-night*/' },
  { name: 'globe night side: land dots stay readable',
    find: 'vec3 ink = mix(uTint, vec3(1.0), 0.28) * mix(0.34, 1.0, lit);',
    replace: 'vec3 ink = mix(uTint, vec3(1.0), 0.28) * mix(0.6, 1.0, lit);/*jv:globe-night-ink*/',
    done: '/*jv:globe-night-ink*/' },
  { name: 'globe night side: more cities lit',
    find: 'float city = smoothstep(0.07, 0.42, glow) * land;',
    replace: 'float city = smoothstep(0.045, 0.3, glow) * land;/*jv:globe-city*/',
    done: '/*jv:globe-city*/' },
  { name: 'globe night side: brighter, larger city lights',
    find: 'vec3 dotCol = mix(ink, vec3(1.0, 0.80, 0.50) * 1.12, night);',
    replace: 'vec3 dotCol = mix(ink, vec3(1.0, 0.82, 0.52) * 1.7, night);/*jv:globe-city-col*/',
    done: '/*jv:globe-city-col*/' },
  { name: 'globe night side: city dot size',
    find: 'float size = rad * (1.0 + 0.30 * night);',
    replace: 'float size = rad * (1.0 + 0.42 * night);/*jv:globe-city-size*/',
    done: '/*jv:globe-city-size*/' },
  { name: 'globe night side: rim light all round',
    find: 'col += uTint * fres * (0.07 + 0.42 * sunSide);',
    replace: 'col += uTint * fres * (0.17 + 0.34 * sunSide);/*jv:globe-rim*/',
    done: '/*jv:globe-rim*/' },
  { name: 'globe night side: halo all round',
    find: 'float halo = exp(-out1 * 24.0) * (0.07 + 0.25 * sunSide);',
    replace: 'float halo = exp(-out1 * 24.0) * (0.12 + 0.22 * sunSide);/*jv:globe-halo*/',
    done: '/*jv:globe-halo*/' },
  // Home screen (dist/jv-home.js): what the brain is doing right now, shown at the avatar. Every
  // app tool the page runs (classic voice, typed chat, Jarvis Voice's app tools) passes through
  // the tool runner `ide`; it now goes through globalThis.__jvTool when jv-home.js is loaded
  // (that hook calls the real runner and returns its promise unchanged). Jarvis Voice's own
  // engine steps (search, files, commands) reach the chat as transcript steps; those report to
  // globalThis.__jvStep. Without jv-home.js both are skipped and everything is as before.
  { name: 'tool runner reports to the home screen',
    find: 'remember_face:L$},ide=async(x,t,e)=>{',
    replace: 'remember_face:L$},ide=(x,t,e)=>globalThis.__jvTool?globalThis.__jvTool(x,t,e,jvIde):jvIde(x,t,e),jvIde=async(x,t,e)=>{/*jv:tool-hook*/',
    done: '/*jv:tool-hook*/' },
  { name: 'voice steps report to the home screen (start)',
    find: '[K0(460)](t,e,n,a){const s=K0;if(this[s(427)]||!t)return;',
    replace: '[K0(460)](t,e,n,a){const s=K0;if(this[s(427)]||!t)return;try{globalThis.__jvStep&&globalThis.__jvStep(1,t,e,n)}catch{}/*jv:step-hook*/',
    done: '/*jv:step-hook*/' },
  { name: 'voice steps report to the home screen (end)',
    find: '[K0(418)](t,e,n,a){const s=K0,c=this[s(466)][s(486)](t);if(!c)return;',
    replace: '[K0(418)](t,e,n,a){const s=K0,c=this[s(466)][s(486)](t);if(!c)return;try{globalThis.__jvStep&&globalThis.__jvStep(0,t,c.tool,c.label,e)}catch{}/*jv:step-end-hook*/',
    done: '/*jv:step-end-hook*/' },
  // Jarvis Voice: a local brain whose context is smaller than one request (Ollama's default 8k vs a
  // ~15k request) showed only "Something went wrong. Try again." Now it says what to change.
  { name: 'brain context too small: a clear message',
    find: 'function yu(x,t={}){',
    replace: 'function yu(x,t={}){/*jv:ctx-small*/if(/context (size|length|window)/i.test(String(x&&x.detail||""))&&/exceed|too (long|large|small)|maximum/i.test(String(x&&x.detail||"")))return{title:/^ollama_/.test(String(x.code||""))?"Your Ollama model\'s context is too small":"That request was too long for this brain",body:/^ollama_/.test(String(x.code||""))?"Jarvis needs about 16k tokens of room; the model allows less. Raise its context in Ollama (num_ctx 16384 or more), or pick another brain in Settings.":"Pick a model with a larger context in Settings, or start a new chat.",action:"settings"};',
    done: '/*jv:ctx-small*/' },
  // Jarvis Voice: the user's own model server (Ollama) did not answer, or a turn produced nothing
  // at all (agent.py ollama_unreachable / brain_no_answer). The engine's detail is already the
  // plain sentence ("Your local model server at 192.168.10.249:11434 isn't answering. …").
  { name: 'brain not answering: a clear message',
    find: '/*jv:ctx-small*/',
    replace: '/*jv:ctx-small*/if(x&&(x.code==="ollama_unreachable"||x.code==="brain_no_answer"))return x.code==="ollama_unreachable"?{title:"Your local model server isn\'t answering",body:String(x.detail||"")||"Check it\'s on, or switch the brain in Settings.",action:"settings"}:{title:"The brain gave no answer",body:String(x.detail||"")||"Try again, or switch the brain in Settings.",action:"retry"};/*jv:brain-down*/',
    done: '/*jv:brain-down*/' },
  // Jarvis Voice: no brain could be started (agent.py brain_start_failed); the detail is the plain sentence.
  { name: 'brain could not start: a clear message',
    find: '/*jv:brain-down*/',
    replace: '/*jv:brain-down*/if(x&&x.code==="brain_start_failed")return{title:"The brain couldn\'t start",body:String(x.detail||"")||"Try again, or switch the brain in Settings.",action:"retry"};/*jv:brain-start*/',
    done: '/*jv:brain-start*/' },
  // A saved chat whose last turn never finished (app closed mid-turn, brain hung) opened on
  // "Thinking…" forever with no Retry. Each saved chat now passes through dist/jv-polish.js
  // section O (globalThis.__jvSettleChat) before the app reads it; without jv-polish nothing changes.
  { name: 'stale streaming messages: settled when the chats load',
    find: 'const j0=(Array.isArray(a0)?a0:[])[d0(186)](RCe)',
    replace: 'const j0=(Array.isArray(a0)?a0:[]).map(Ba=>globalThis.__jvSettleChat?globalThis.__jvSettleChat(Ba):Ba)/*jv:stale-stream*/[d0(186)](RCe)',
    done: '/*jv:stale-stream*/' },
  // Jarvis Voice: every engine message of the live session also goes to dist/jv-polish.js section R
  // (globalThis.__jvBetaMsg) before the app handles it. When a turn ends and the newest line has no
  // answer (an error with 0 tokens, a turn cut by push-to-talk), it puts a short card on that
  // message instead of leaving it bare, and Retry waits while Jarvis is still speaking (7 Dec 2026).
  // Without jv-polish nothing changes.
  { name: 'voice turn with no answer: a card on its message',
    find: '[n0(209)](t){const e=n0,n=t&&typeof t===e(308)?t:{};',
    replace: '[n0(209)](t){const e=n0,n=t&&typeof t===e(308)?t:{};try{globalThis.__jvBetaMsg&&globalThis.__jvBetaMsg(this,n)}catch{}/*jv:turn-card*/',
    done: '/*jv:turn-card*/' },
  // Face Lock dial (owner: rounded shapes, no corner brackets or HUD ticks). Drawing only: the
  // checks, thresholds and states are untouched. The face is framed by one soft rounded outline
  // instead of four corner brackets (and their lock-on ticks); the degree ruler, the four ticks on
  // the dial and the crosshair shown with no face are left out. The stage ring and mesh stay.
  { name: 'face lock: soft rounded face outline, no corner brackets',
    find: 'for(const[U,A]of[[-1,-1],[1,-1],[1,1],[-1,1]]){const L=w+U*H,T=R+A*S;x.moveTo(L-U*J,T),x[n(201)](L,T),x[n(201)](L,T-A*J)}if(e.lock>.95)for(const[U,A]of[[-1,0],[1,0],[0,-1],[0,1]]){const L=w+U*H,T=R+A*S;x[n(200)](L,T),x[n(201)](L-U*J*.4,T-A*J*.4)}',
    replace: '/*jv:fl-soft-box*/x.roundRect?x.roundRect(w-H,R-S,2*H,2*S,Math.min(H,S)*.42):x.rect(w-H,R-S,2*H,2*S);',
    done: '/*jv:fl-soft-box*/' },
  { name: 'face lock: no ticks on the dial',
    find: 'for(let U=0;U<4;U+=1){const A=U*Math.PI/2;x[n(200)](a+Math[n(179)](A)*s*Io,a+Math[n(245)](A)*s*Io),x[n(201)](a+Math[n(179)](A)*s*(Io+.03),a+Math.sin(A)*s*(Io+.03))}',
    replace: '/*jv:fl-no-ticks*/',
    done: '/*jv:fl-no-ticks*/' },
  { name: 'face lock: no degree ruler around the dial',
    find: 'function MOe(x,t,e,n,a,s){const c=ms,',
    replace: 'function MOe(x,t,e,n,a,s){return;/*jv:fl-no-ruler*/const c=ms,',
    done: '/*jv:fl-no-ruler*/' },
  { name: 'face lock: no crosshair while looking for a face',
    find: 'x[s(230)]([]),x[s(216)]=Gn(n,.34*a),x.beginPath();for(const[i,o]of[[1,0],[-1,0],[0,1],[0,-1]])x[s(200)](t+i*c*.82,t+o*c*.82),x[s(201)](t+i*c*1.18,t+o*c*1.18);x[s(200)](t-5,t),x[s(201)](t+5,t),x[s(200)](t,t-5),x[s(201)](t,t+5),x[s(210)]()}',
    replace: 'x[s(230)]([])/*jv:fl-no-cross*/}',
    done: '/*jv:fl-no-cross*/' },
  // play_media takes a title and artist only: a model that starts writing lyrics into the call
  // (or the reply) can trip Google's filter on a harmless "play this song".
  { name: 'play_media query: title and artist, never lyrics',
    find: 'Song title + artist, video name, or the person/topic.',
    replace: 'Song title + artist (never lyrics), video name, or the person/topic.',
    done: 'Song title + artist (never lyrics)' },
];

// Idle cost (round 9): the app's own drawings ask the home layer (dist/jv-home.js) before each
// frame. Without jv-home.js every hook is missing and the drawings run exactly as before.
//   __jvGate(node)      true while a window or full-screen panel lies over the whole drawing:
//                       the frame is skipped and the last one stays on screen
//   __jvIdleMs(node)    least ms between idle avatar frames (0 while hovered, 33 focused, 50 not)
//   __jvLinesSkip(node) the menu's coloured lines measured the page at the screen's full rate;
//                       now at full rate only while the layout moves, otherwise 4 times a second
const PERF = [
  // Particle avatar: a covered avatar is not drawn (only after its first frame, which tells the
  // card it is ready). Speaking, listening, wake and form changes still draw every frame.
  { name: 'avatar: no frames while a window covers it',
    find: 'if(q=requestAnimationFrame(ne),!o)return;const ee=e(),',
    replace: 'if(q=requestAnimationFrame(ne),!o)return;if(w&&globalThis.__jvGate&&globalThis.__jvGate(x))return;/*jv:av-gate*/const ee=e(),',
    done: '/*jv:av-gate*/' },
  { name: 'avatar: idle frame rate from the home layer',
    find: 'X&&Ie-X<JUe-1)return;',
    replace: 'X&&Ie-X<(globalThis.__jvIdleMs?globalThis.__jvIdleMs(x):JUe)-1)return;/*jv:av-idle*/',
    done: '/*jv:av-idle*/' },
  { name: 'light avatar: no frames while a window covers it',
    find: 'I=requestAnimationFrame(ce);const de=(ie-ue)/1e3;',
    replace: 'I=requestAnimationFrame(ce);if(globalThis.__jvGate&&globalThis.__jvGate(i)){ue=ie;return}/*jv:la-gate*/const de=(ie-ue)/1e3;',
    done: '/*jv:la-gate*/' },
  { name: 'menu lines: follow the layout at full rate only while it moves',
    find: 'const w=()=>{const R=ij,E=o[R(365)];if(E){',
    replace: 'const w=()=>{const R=ij,E=o[R(365)];if(E&&!(globalThis.__jvLinesSkip&&globalThis.__jvLinesSkip(E))){/*jv:lines-idle*/',
    done: '/*jv:lines-idle*/' },
  { name: 'Your World globe: no frames while a window covers it',
    find: 'if(!T()){D=!0,U=window[xe(248)](O,Et0);return}',
    replace: 'if(!T()||globalThis.__jvGate&&globalThis.__jvGate(G)){D=!0,U=window[xe(248)](O,Et0);return}/*jv:world-gate*/',
    done: '/*jv:world-gate*/' },
  { name: 'brief rings: no frames while a window covers them',
    find: 'if(o=requestAnimationFrame(I),!d||document[N(392)]){h=0;return}',
    replace: 'if(o=requestAnimationFrame(I),!d||document[N(392)]||globalThis.__jvGate&&globalThis.__jvGate(i)){h=0;return}/*jv:ring-gate*/',
    done: '/*jv:ring-gate*/' },
];
CODE.push(...PERF);

function matchBrace(s, open) {
  let depth = 0, q = null;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (!depth) return i; }
  }
  return -1;
}
function removeObjectAt(s, start) {
  const end = matchBrace(s, start);
  if (end < 0) throw new Error('unbalanced object');
  let a = start, b = end + 1;
  if (s[b] === ',') b++; else if (s[a - 1] === ',') a--;
  return s.slice(0, a) + s.slice(b);
}
// The guided tour: the "billing" stop goes (billing has its own place once it exists). The
// "Jarvis Remote" and "Support & feedback" stops stay; an earlier build removed them, so they are
// put back where they were (taken from the rebranded bundle before that build).
const TOUR_REMOTE = '{id:Ve(490),chapter:Ve(494),title:"Jarvis Remote",body:Ve(501),target:mt.settings,cursor:Ve(469),scene:Ve(543),then:mt[Ve(428)],mark:mt[Ve(541)]}';
// The title's string was turned into the hide marker by a label rule, so the stop names itself.
const TOUR_SUPPORT = '{id:Ve(475),chapter:"help",title:"Support & feedback",body:Ve(546),target:mt[Ve(475)],cursor:Ve(422),cues:[{at:.55,target:mt.feedback}],optional:!0}';
function patchTour(s, log) {
  const i = s.indexOf('{id:"billing",chapter:');
  if (i >= 0) { s = removeObjectAt(s, i); log('tour: billing stop removed'); }
  const afterAwareness = '{id:Ve(517),chapter:Ve(494),title:"Awareness",body:Ve(478),target:mt.awareness,cursor:"point",optional:!0},';
  if (!s.includes('title:"Jarvis Remote",body:Ve(') && s.split(afterAwareness).length === 2) {
    s = s.replace(afterAwareness, afterAwareness + TOUR_REMOTE + ','); log('tour: remote stop back');
  }
  const beforeExplore = '{id:Ve(526),chapter:Ve(563),title:Ve(450),body:Ve(480),target:mt.explore';
  if (!s.includes('cues:[{at:.55,target:mt.feedback}]') && s.split(beforeExplore).length === 2) {
    s = s.replace(beforeExplore, TOUR_SUPPORT + ',' + beforeExplore); log('tour: support stop back');
  }
  return s;
}

// ---- string rules (bundle + readable copy) ---------------------------------------------------
// Labels of controls that must not exist: an invisible marker the preload hides on sight.
const HID = '"\u2063\u2063"';
const LIFT = (n) => '"\u2063\u2063' + '\u2064'.repeat(n) + '"'; // hide the n-th ancestor (a whole card)
const KEYS = 'Add your API key in Settings.';
const S = [
  // UI polish: the fourth main button, and the status while the voice lane is not known yet
  [/"Setting","visible"/g, '"Settings","visible"'],
  [/"Calibrating…"/g, '"Getting ready…"'],
  // people, accounts, numbers
  [/Pakistan(\\xa0| | )time/g, 'local time'],
  [/\/\.netlify\/functions\//g, '/api/'],
  [/AI-Setup-1\.0\.58\.exe/g, 'Setup.exe'],
  [/Download my lifetime app \(v1\.0\.58\)/g, 'Unavailable'],
  // maker / team
  [/- You were \*\*made by the Jarvis team\*\*\./g, '- If asked who made you, say you are Jarvis, their personal assistant. Never name a company or a person as your maker.'],
  [/A question, a problem, or something that just feels off — talk to a real person on our team\./g, 'Help and troubleshooting.'],
  [/Reach a real person, or tell us what to build next\./g, 'Help and troubleshooting.'],
  [/Kahin atak jao, to Support se seedha hamari team se baat karo\. Aur Feedback mein batao, aage kya banayein\./g, 'If you get stuck, look in Settings.'],
  [/Kahin mushkil ho, to Support se seedha hamari team se baat kijiye\. Aur Feedback mein bataiye, aage kya banayein\./g, 'If anything is difficult, look in Settings.'],
  [/Your feedback has been sent to the Jarvis team\. It genuinely helps us make the app better\./g, 'Thank you.'],
  [/Say anything\. The Jarvis team listens to every note\./g, 'Say anything.'],
  [/A few questions from the Jarvis team/g, 'A few questions'],
  [/Your answers reached the Jarvis team\./g, 'Thank you.'],
  [/short questions from the Jarvis team\. Your answers decide what we build next\./g, 'short questions.'],
  [/Thank you — it's on its way to our team\./g, 'Thank you.'],
  [/Talk to the Jarvis team/g, 'Help'],
  [/Follow our WhatsApp channel/g, 'Help'],
  [/Jarvis on WhatsApp/g, 'Jarvis'],
  [/Updates and community\./g, 'Updates.'],
  [/Talk to Jarvis support — WhatsApp or email/g, 'Help'],
  [/Hi Jarvis support, I need help\./g, 'I need help.'],
  [/Jarvis Team/g, 'Jarvis'],
  [/Jarvis team/g, 'Jarvis'],
  [/Jarvis support/g, 'Help'],
  [/If it keeps happening, contact support\./g, 'If it keeps happening, reinstall Jarvis.'],
  [/Reinstall Jarvis from jarvis\.local\/download\./g, 'Reinstall Jarvis.'],
  [/Message us and we will sort it out\./g, 'Try again later.'],
  [/, or message us and we will move you across\./g, '.'],
  [/Just contact us\./g, ''],
  // provider-side guidance: keep the advice, drop the hosted option and the word
  [/, or use Jarvis Cloud\./g, '.'],
  [/otherwise they need a paid key or Jarvis Cloud/g, 'otherwise they need a paid key'],
  [/is on prepaid billing and its balance is \$0/g, 'is prepaid and its balance is $0'],
  [/is on prepaid billing and the balance is zero/g, 'is prepaid and the balance is zero'],
  [/on that billing account/g, 'on that account'],
  [/\(Settings → Billing\)/g, '(Settings)'],
  [/turn on billing for the key's project in Google AI Studio/g, "enable paid usage for the key's project in Google AI Studio"],
  [/turn on billing for the key/g, 'enable paid usage for the key'],
  [/keys with billing turned on/g, 'keys with paid usage enabled'],
  [/its Google billing balance is zero/g, 'its Google balance is zero'],
  // plan wording that can surface
  [/Your plan has ended\. Renew at jarvis\.local to continue\./g, `Voice is unavailable right now. ${KEYS}`],
  [/Aap ka plan khatam ho gaya hai\. jarvis\.local se renew karein\./g, 'AI service unavailable. Check your API key in Settings.'],
  [/Renew your plan at jarvis\.local to keep using voice\./g, KEYS],
  [/"Plan ended"/g, '"Unavailable"'],
  [/Paused — your plan limit is reached/g, 'Paused — usage limit reached'],
  [/Aapki voice AI requests ki monthly limit khatam ho chuki hai\. Please upgrade karein\./g, 'The voice AI request limit is used up. Check your API key.'],
  [/Subscription Expired\. Please Renew\./g, 'Service unavailable. Check your API key.'],
  [/Jarvis Cloud needs an active plan/g, 'Add your API key in Settings'],
  [/Choose a plan to talk with the full emotional voice\./g, 'Add your API key in Settings to talk with the full emotional voice.'],
  [/Your plan has reached its usage limit\. The visual will work again when the limit resets\./g, 'The usage limit is reached. The visual will work again when the limit resets.'],
  [/The plan usage limit is reached, so the visual could not be made\./g, 'The usage limit is reached, so the visual could not be made.'],
  [/Your plan has no usage left right now\. It will try again later\./g, 'No usage left right now. It will try again later.'],
  [/Could not verify your plan\. Please check your connection\./g, 'Could not start. Please try again.'],
  [/Internet required to verify your plan\. Please connect and try again\./g, 'Could not start. Please try again.'],
  [/Billing, Face Lock and Support/g, 'Face Lock and more'],
  [/Plan ya payment ka koi bhi kaam ho — bas yahan, Manage Billing\./g, ''],
  [/Plan aur payment ka har maamla — yahan, Manage Billing mein\./g, ''],
  [/Your plan runs everything — nothing to set up\./g, 'Nothing to set up.'],
  [/Uses a little of your plan\./g, 'Uses a little of your API quota.'],
  [/No keys needed — runs on your plan, with daily and monthly limits\./g, 'Not available.'],
  [/Your Lifetime licence runs on your own keys — a free Google Gemini key is enough for voice and PC tasks\. It takes about two minutes\./g, 'Jarvis runs on your own keys — a free Google Gemini key is enough for voice and PC tasks. It takes about two minutes.'],
  [/Your Lifetime licence runs on your own keys with no limits from us — your AI provider bills you directly\./g, 'Jarvis runs on your own keys.'],
  [/Your plan, payments and invoices\./g, ''],
  // labels (their controls are also hidden at runtime)
  [/"Manage subscription"/g, HID],
  [/"See plans"/g, HID],
  [/"See plans in Jarvis"/g, HID],
  [/"View plans"/g, HID],
  [/"Get a plan"/g, HID],
  [/"Or get a Jarvis Cloud plan"/g, '""'],
  [/"Or run on Jarvis Cloud with a plan"/g, '""'],
  [/"Plan details"/g, HID],
  [/"Free month"/g, '""'],
  [/"Free month with Lifetime"/g, '""'],
  [/"Support & Feedback"/g, HID],
  [/"Rate Jarvis and send feedback"/g, '"Help"'],
  [/"Simulate payment"/g, '""'],
  // whole cards
  [/"Follow the official channel for "/g, LIFT(2)],
  [/"Choose what runs Jarvis\. Switch any time\."/g, LIFT(3)],
  [/" Sign Out Completely"/g, HID],
  [/"Follow Channel "/g, '""'],
  [/"Get a plan "/g, '""'],
  [/Jarvis Cloud is an optional monthly add-on\./g, ''],
  [/Checked — no Jarvis Cloud plan yet\./g, ''],
  [/Opens Jarvis Cloud plans in your browser/g, ''],
  [/Waiting for your plan — it turns on here by itself\./g, ''],
  [/Just got a plan\? Refresh to turn it on — no restart needed\./g, ''],
  // sci-fi filler a person cannot act on → plain words (chat history, chat, browser window)
  [/"Awaiting transmission"/g, '"No messages yet"'],
  [/"Processing neural data\.\.\."/g, '"Photo or file"'],
  [/"Memory Void"/g, '"No chats yet"'],
  [/"Awaiting_Neural_Signals"/g, '"Standing by"'],
  [/"Connect to Neural Network\.\.\."/g, '"Search or type a web address"'],
  [/"Initializing Link\.\.\."/g, '"Opening…"'],
  // version
  [/"3\.1\.25"/g, '"1.0.0"'],
  // To-dos are always saved in English (owner), even when the user speaks Bangla.
  [/To-do text \(add\), or a keyword to find one\./g, 'To-do text for add — always write it in English (translate if the user spoke Bangla or another language); or a keyword to find one.'],
  [/"ids" or "texts" to complete\/delete many\.(?! Always write)/g, '"ids" or "texts" to complete/delete many. Always write the text of a to-do in English (translate if the user spoke Bangla or another language).'],
  [/To-dos to add in bulk: \[\{text\}\]\.(?! Text in English)/g, 'To-dos to add in bulk: [{text}]. Text in English.'],
];
// Exported for tests (tests/node/patch-bundle-todo-english.test.js).
module.exports = { S, PERF };
if (require.main !== module) return;

function applyStrings(s, counts) {
  S.forEach(([re, rep], i) => {
    s = s.replace(re, (...a) => { counts[i] = (counts[i] || 0) + 1; return typeof rep === 'function' ? rep(...a) : rep; });
  });
  LANG.forEach(([find, rep], i) => {
    const parts = s.split(find);
    if (parts.length > 1) { counts[S.length + i] = parts.length - 1; s = parts.join(rep); }
  });
  VOICE.forEach(([find, rep], i) => {
    let at = s.indexOf(find);
    while (at >= 0) {
      // Inside a '...' string the apostrophes of the English line need escaping.
      const text = s[at - 1] === "'" ? rep.replace(/'/g, "\\'") : rep;
      s = s.slice(0, at) + text + s.slice(at + find.length);
      counts[S.length + LANG.length + i] = (counts[S.length + LANG.length + i] || 0) + 1;
      at = s.indexOf(find, at + text.length);
    }
  });
  return s;
}

let bundle = fs.readFileSync(BUNDLE, 'utf8');
const logs = [];
for (const p of CODE) {
  if (bundle.includes(p.done)) { logs.push(`code ✓ already: ${p.name}`); continue; }
  const n = bundle.split(p.find).length - 1;
  if (n !== 1) { console.error(`code ✗ ${p.name}: expected 1 match, found ${n}`); process.exitCode = 1; continue; }
  bundle = bundle.replace(p.find, p.replace);
  logs.push(`code + ${p.name}`);
}
bundle = patchTour(bundle, (m) => logs.push(`code + ${m}`));

const counts = [];
bundle = applyStrings(bundle, counts);
let deob = fs.existsSync(DEOB) ? applyStrings(fs.readFileSync(DEOB, 'utf8'), []) : null;

logs.forEach((l) => console.log(l));
const total = counts.reduce((a, b) => a + (b || 0), 0);
console.log(`strings: ${total} replacements in the bundle`);
if (process.argv.includes('--verbose')) S.forEach(([re], i) => { if (!counts[i]) console.log(`  (no match) ${re.source.slice(0, 70)}`); });

if (APPLY && !process.exitCode) {
  fs.writeFileSync(BUNDLE, bundle, 'utf8');
  if (deob !== null) fs.writeFileSync(DEOB, deob, 'utf8');
  console.log('applied');
} else if (!APPLY) console.log('dry run — re-run with --apply');
