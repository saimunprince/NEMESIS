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
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const APPLY = process.argv.includes('--apply');
const BUNDLE = path.join(ROOT, 'dist/assets/index-jctDx1f9.js');
const DEOB = path.join(ROOT, 'dist-src/index-jctDx1f9.deob.js');

const STEP_MAP = '{source:"character",contact:"about",link:"awaken",signed_in:"awaken",note:"awaken",threshold:"awaken",payment_opened:"awaken",pay_tab:"awaken",checkout:"awaken",skip_signin:"awaken"}';

// ---- code patches (bundle only) -------------------------------------------------------------
const CODE = [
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
];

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
// The guided tour: drop the "billing" and "support & feedback" stops.
function patchTour(s, log) {
  const i = s.indexOf('{id:"billing",chapter:');
  if (i >= 0) { s = removeObjectAt(s, i); log('tour: billing stop removed'); }
  const rem = s.indexOf('title:"Jarvis Remote",body:Ve(');
  if (rem >= 0) { s = removeObjectAt(s, s.lastIndexOf('{id:', rem)); log('tour: remote stop removed'); }
  const cue = s.indexOf('cues:[{at:.55,target:mt.feedback}]');
  if (cue >= 0) {
    const start = s.lastIndexOf('{id:', cue);
    const obj = s.slice(start, matchBrace(s, start) + 1);
    if (!/target:mt\[/.test(obj) || obj.length > 600) throw new Error('tour: support stop not recognised');
    s = removeObjectAt(s, start); log('tour: support stop removed');
  }
  return s;
}

// ---- string rules (bundle + readable copy) ---------------------------------------------------
// Labels of controls that must not exist: an invisible marker the preload hides on sight.
const HID = '"\u2063\u2063"';
const LIFT = (n) => '"\u2063\u2063' + '\u2064'.repeat(n) + '"'; // hide the n-th ancestor (a whole card)
const KEYS = 'Add your API key in Settings.';
const S = [
  // people, accounts, numbers
  [/Pakistan(\\xa0| | )time/g, 'local time'],
  [/\/\.netlify\/functions\//g, '/api/'],
  [/AI-Setup-1\.0\.58\.exe/g, 'Setup.exe'],
  [/Download my lifetime app \(v1\.0\.58\)/g, 'Unavailable'],
  // maker / team
  [/- You were \*\*made by the Jarvis team\*\*\./g, '- If asked who made you, say you are Jarvis, their personal assistant. Never name a company or a person as your maker.'],
  [/A question, a problem, or something that just feels off — talk to a real person on our team\./g, 'Help and troubleshooting.'],
  [/Reach a real person, or tell us what to build next\./g, 'Help and troubleshooting.'],
  [/Kahin atak jao, to Support se seedha hamari team se baat karo\. Aur Feedback mein batao, aage kya banayein\./g, 'Kahin atak jao, to Settings dekh lo.'],
  [/Kahin mushkil ho, to Support se seedha hamari team se baat kijiye\. Aur Feedback mein bataiye, aage kya banayein\./g, 'Kahin mushkil ho, to Settings dekh lijiye.'],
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
  [/Aap ka plan khatam ho gaya hai\. jarvis\.local se renew karein\./g, 'AI service dastiyab nahi. Settings mein apni API key check karein.'],
  [/Renew your plan at jarvis\.local to keep using voice\./g, KEYS],
  [/"Plan ended"/g, '"Unavailable"'],
  [/Paused — your plan limit is reached/g, 'Paused — usage limit reached'],
  [/Aapki voice AI requests ki monthly limit khatam ho chuki hai\. Please upgrade karein\./g, 'Voice AI requests ki limit khatam ho chuki hai. Apni API key check karein.'],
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
  [/Your plan, usage and billing\.?/g, 'Usage'],
  [/Your plan, payments and invoices\./g, ''],
  // labels (their controls are also hidden at runtime)
  [/"Manage Billing"/g, HID],
  [/"Manage billing"/g, HID],
  [/"Manage subscription"/g, HID],
  [/"Subscription"/g, '"Account"'],
  [/"Billing history"/g, HID],
  [/"Billing questions\?"/g, HID],
  [/"See plans"/g, HID],
  [/"See plans in Jarvis"/g, HID],
  [/"View plans"/g, HID],
  [/"Get a plan"/g, HID],
  [/"Or get a Jarvis Cloud plan"/g, '""'],
  [/"Or run on Jarvis Cloud with a plan"/g, '""'],
  [/"Plan details"/g, HID],
  [/"Your plan"/g, '"Account"'],
  [/"Free month"/g, '""'],
  [/"Free month with Lifetime"/g, '""'],
  [/"Jarvis Lifetime"/g, '"Jarvis"'],
  [/"Jarvis App · Lifetime"/g, '"Jarvis"'],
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
  // onboarding: no contact capture, no marketing survey
  [/One tap\. It helps a small team reach more people like you\./g, ''],
  [/we'll reach you here/g, ''],
  [/Enter your full WhatsApp number, or leave it empty\./g, ''],
  [/"WhatsApp number — "/g, '""'],
  [/"WhatsApp number "/g, '""'],
  [/"WhatsApp number"/g, '""'],
  // version
  [/"3\.1\.25"/g, '"1.0.0"'],
];

function applyStrings(s, counts) {
  S.forEach(([re, rep], i) => {
    s = s.replace(re, (...a) => { counts[i] = (counts[i] || 0) + 1; return typeof rep === 'function' ? rep(...a) : rep; });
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
