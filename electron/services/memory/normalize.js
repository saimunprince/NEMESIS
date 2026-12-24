'use strict';
// Written from docs/cleanroom/memory.md (clean-room, 24 Dec 2026).
//
// Brings stored text and search questions into one shape so that spelling and script changes
// do not lose a memory. Two layers: the "fold" (same script, cleaned, Roman spelling variants
// merged) and the "skeleton" (each word's consonants in ASCII, the same for Latin, Urdu,
// Devanagari and Bangla). Both are written into the database and indexed, so every rule here
// is part of the file format: a change needs a migration that re-indexes old rows.

const crypto = require('node:crypto');

// ── word splitting ───────────────────────────────────────────────────────────────────────────

const APOSTROPHES = "'`\u2018\u2019\u00b4\u02bb\u02bc";
const POSSESSIVE = new RegExp(`(\\p{L})[${APOSTROPHES}]s(?![\\p{L}\\p{M}\\p{N}])`, 'gu');
const INNER_APOSTROPHE = /(?<=\p{L})['`\u2018\u2019\u00b4](?=\p{L})/gu;

// Code points that are removed outright: combining and Quranic marks, tatweel, joiners and
// direction controls, variation selectors, soft hyphen, BOM. Listed as [from, to] code points.
const DELETE_RANGES = [
  [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0x20d0, 0x20f0], [0x2060, 0x2064], [0x202a, 0x202e], [0x200b, 0x200f],
  [0x180e, 0x180e], [0x06ea, 0x06ed], [0x06e7, 0x06e8], [0x06df, 0x06e4], [0x06d6, 0x06dc], [0x0670, 0x0670],
  [0x064b, 0x065f], [0x0640, 0x0640], [0x061c, 0x061c], [0x0610, 0x061a], [0x0300, 0x036f], [0x02bb, 0x02bc],
  [0x00ad, 0x00ad],
];
const hex4 = (n) => `\\u${n.toString(16).padStart(4, '0')}`;
const DELETE_CHARS = new RegExp(`[${DELETE_RANGES.map(([a, b]) => (a === b ? hex4(a) : `${hex4(a)}-${hex4(b)}`)).join('')}]`, 'g');

const LATIN_SPECIAL = { 'þ': 'th', 'ð': 'd', 'đ': 'd', 'ß': 'ss', 'œ': 'oe', 'æ': 'ae', 'ı': 'i', 'ł': 'l', 'ø': 'o' };
const LATIN_SPECIAL_RE = new RegExp(`[${Object.keys(LATIN_SPECIAL).join('')}]`, 'g');
const ACCENTED_LATIN = /[\u00c0-\u024f\u1e00-\u1eff]/g;

// Arabic-script letter variants -> the Urdu letter they are read as (target: variants).
const SWAP_GROUPS = {
  '\u0902': '\u0901', // Devanagari candrabindu -> anusvara
  '\u06d2': '\u06d3',
  '\u0627': '\u0671\u0625\u0623',
  '\u06c1': '\u06d5\u06c3\u06c2\u06c0\u0629\u0647',
  '\u06a9': '\u06aa\u0643',
  '\u06cc': '\u06d0\u0649\u064a',
};
const LETTER_SWAP = {};
for (const [to, from] of Object.entries(SWAP_GROUPS)) for (const ch of from) LETTER_SWAP[ch] = to;
const LETTER_SWAP_RE = new RegExp(`[${Object.keys(LETTER_SWAP).join('')}]`, 'g');

// Arabic-Indic, Extended Arabic-Indic, Devanagari and Bangla digits.
const DIGIT_BLOCKS = [0x0660, 0x06f0, 0x0966, 0x09e6];
const OTHER_DIGITS = /[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\u09e6-\u09ef]/g;
function asciiDigit(ch) {
  const cp = ch.codePointAt(0);
  for (const base of DIGIT_BLOCKS) if (cp >= base && cp <= base + 9) return String(cp - base);
  return ch;
}

const GROUP_SEP = '[,\\u060c\\u066c]';
const THOUSANDS = new RegExp(`(?<=\\d)${GROUP_SEP}(?=(?:\\d{2}${GROUP_SEP}){0,4}\\d{3}(?!\\d))`, 'g');
const NOT_WORD_CHAR = /[^\p{L}\p{M}\p{N}]/gu;

// Script group used only to cut words where the script changes.
function cutGroup(cp) {
  if ((cp >= 0x0600 && cp <= 0x06ff) || (cp >= 0x0750 && cp <= 0x077f) || (cp >= 0xfb50 && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfeff)) return 'A';
  if (cp >= 0x0900 && cp <= 0x097f) return 'D';
  return 'L';
}

function splitScripts(word) {
  let out = '';
  let last = null;
  for (const ch of word) {
    const g = cutGroup(ch.codePointAt(0));
    if (last !== null && g !== last) out += ' ';
    out += ch;
    last = g;
  }
  return out;
}

function canonicalWords(text) {
  if (typeof text !== 'string' || !text) return [];
  let s = text.normalize('NFKC').toLowerCase();
  s = s.replace(POSSESSIVE, '$1');
  s = s.replace(DELETE_CHARS, '');
  s = s.replace(LATIN_SPECIAL_RE, (c) => LATIN_SPECIAL[c]);
  s = s.replace(ACCENTED_LATIN, (c) => c.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  s = s.replace(LETTER_SWAP_RE, (c) => LETTER_SWAP[c]);
  s = s.replace(OTHER_DIGITS, asciiDigit);
  s = s.replace(THOUSANDS, '');
  s = s.replace(INNER_APOSTROPHE, '');
  s = s.replace(NOT_WORD_CHAR, ' ');
  const words = [];
  for (const chunk of s.split(' ')) {
    if (!chunk) continue;
    for (const w of splitScripts(chunk).split(' ')) if (w) words.push(w);
  }
  return words;
}

// 'latin' | 'urdu' | 'devanagari' | 'bengali' | 'other' | 'number', by the first non-digit char.
function wordKind(word) {
  for (const ch of word) {
    if (ch >= '0' && ch <= '9') continue;
    const cp = ch.codePointAt(0);
    if (ch >= 'a' && ch <= 'z') return 'latin';
    if ((cp >= 0x0600 && cp <= 0x06ff) || (cp >= 0x0750 && cp <= 0x077f)) return 'urdu';
    if (cp >= 0x0900 && cp <= 0x097f) return 'devanagari';
    if (cp >= 0x0980 && cp <= 0x09ff) return 'bengali';
    return 'other';
  }
  return 'number';
}

// ── Roman fold ───────────────────────────────────────────────────────────────────────────────

const isDigit = (c) => c >= '0' && c <= '9';

function phonetic(word) {
  let w = word.replace(/ph/g, 'f').replace(/c+(?=[kqx])/g, '');
  w = w.replace(/q/g, 'k').replace(/w/g, 'v').replace(/x/g, 'ks');
  w = w.replace(/(?:ch){2,}/g, 'ch');
  let out = '';
  let i = 0;
  while (i < w.length) {
    const c = w[i];
    let j = i + 1;
    if (!isDigit(c)) while (j < w.length && w[j] === c) j++;
    const n = j - i;
    let piece = c;
    if (isDigit(c)) piece = w.slice(i, j);
    else if (n >= 2 && c === 'e') piece = 'i';
    else if (n >= 2 && c === 'o') piece = 'u';
    if (!(piece.length === 1 && !isDigit(piece) && out.endsWith(piece))) out += piece;
    i = j;
  }
  if (out.length >= 5 && /[ae]y$/.test(out)) {
    const head = out.slice(0, -2);
    out = head.endsWith('e') ? head : `${head}e`;
  }
  return out;
}

// canonical: variants (the table is part of the stored format)
const ROMAN_TABLE = [
  ['hai', 'hae hay he hy'], ['hain', 'hein hen hyn'], ['hun', 'hoon houn hu'], ['tha', 'thay the thi thy'],
  ['nahi', 'nahein nahin nahe nhin nhe nai nhi'], ['kya', 'kia'], ['kyun', 'kiyun kion kyon kiun kyu q'],
  ['kyunki', 'kyonke kiunke kyunke kyonki kiunki kyuke kyuki'], ['kaise', 'kaisy kese kesy'], ['kaisa', 'kesa'],
  ['kaisi', 'kesi'], ['mein', 'main mai mei me'], ['maine', 'meine mene mne'], ['mujhe', 'mujhy mjhe muje mjy'],
  ['mere', 'mery'], ['apne', 'apny'], ['uske', 'usky'], ['iske', 'isky'], ['unke', 'unky'], ['tujhe', 'tujhy tuje'],
  ['ke', 'kay ky k'], ['se', 'say sy'], ['aur', 'aor or'], ['to', 'toh tou'], ['wo', 'voh woh'], ['ye', 'yeh yh'],
  ['bhi', 'bhy'], ['hum', 'ham'], ['theek', 'teek thek thik thk'],
  ['bohat', 'buhat bahot bohot bahut bohut boht bhot bht'], ['acha', 'achchha achcha'], ['raha', 'rha'],
  ['rahi', 'rhi'], ['rahe', 'rahy rhe rhy'], ['kar', 'kr'], ['karna', 'krna'], ['karne', 'krne krny'],
  ['karni', 'krni'], ['karo', 'kro'], ['karta', 'krta'], ['karti', 'krti'], ['karte', 'krte krty'],
  ['karke', 'krke'], ['karen', 'karain karein kren'], ['liye', 'liay liey lye'], ['liya', 'lia lya'],
  ['diya', 'dia dya'], ['diye', 'diay'], ['kiye', 'kiay kie'], ['gaya', 'geya gya'], ['gayi', 'gai gyi'],
  ['gaye', 'gaey gae gye'], ['hua', 'huwa hwa'], ['hue', 'huay huey'],
  ['chahiye', 'chaheye chahiay chahie chahye chaiye'], ['sakta', 'skta'], ['sakti', 'skti'], ['sakte', 'skte'],
  ['phir', 'pher phr fir'], ['lekin', 'laikin lakin lkn'], ['agar', 'agr'], ['sath', 'sth'],
  ['pehle', 'pahle pehly phle'], ['zyada', 'zayada ziyada ziada zyda'], ['thora', 'thoda'], ['thori', 'thodi'],
  ['kuch', 'kch kuj'], ['abhi', 'abi'], ['sirf', 'srf'], ['bilkul', 'bilkol bikul blkl'], ['zaroor', 'zror zrur'],
  ['shayad', 'shaid shayd shyd'], ['jaldi', 'jldi'], ['ghalat', 'galat'], ['matlab', 'matlb mtlb'], ['pata', 'pta'],
  ['yahan', 'yaha yhan'], ['wahan', 'waha whan'], ['kaun', 'koun kon'], ['kitna', 'ktna'], ['kitni', 'ktni'],
  ['kitne', 'ktne'], ['shukriya', 'shukria shukrya'], ['han', 'hn'], ['please', 'pls plz'],
  ['thanks', 'thnks thnx thx tnx'], ['ok', 'okay okey oky'], ['message', 'msg'],
];

const VARIANT_MAP = (() => {
  const rows = ROMAN_TABLE.map(([canon, variants]) => ({ target: phonetic(canon), variants: variants.split(' ') }));
  const reserved = new Set(rows.map((r) => r.target));
  const map = new Map();
  const put = (key, target) => {
    if (reserved.has(key) || map.has(key)) return;
    map.set(key, target);
  };
  for (const r of rows) for (const v of r.variants) put(v, r.target);
  for (const r of rows) for (const v of r.variants) put(phonetic(v), r.target);
  return map;
})();

function foldLatin(word) {
  const direct = VARIANT_MAP.get(word);
  if (direct !== undefined) return direct;
  const p = phonetic(word);
  const viaKey = VARIANT_MAP.get(p);
  return viaKey !== undefined ? viaKey : p;
}

function foldWord(word, kind = wordKind(word)) {
  if (kind === 'latin') return foldLatin(word);
  if (kind === 'devanagari') return word.replace(/\u093c/g, '');
  return word;
}

// ── skeletons ────────────────────────────────────────────────────────────────────────────────

const ASPIRATES = new Set(['b', 'c', 'd', 'g', 'j', 'k', 'r', 's', 't']);
const LATIN_SILENT = new Set(['a', 'e', 'i', 'o', 'u', 'y', 'v', 'w']);

function latinSkel(fold) {
  let out = '';
  let prevOut = '';
  let i = 0;
  while (i < fold.length) {
    const c = fold[i];
    let emit = '';
    let step = 1;
    if (fold.startsWith('sch', i)) { emit = 'sk'; step = 3; }
    else if (fold.startsWith('tion', i)) { emit = 'sn'; step = 4; }
    else if (fold.startsWith('ch', i)) { emit = 'c'; step = 2; }
    else if (c === 'c') emit = /[eiy]/.test(fold[i + 1] || '') ? 's' : 'k';
    else if (c === 'h') emit = ASPIRATES.has(prevOut) ? '' : 'h';
    else if (!LATIN_SILENT.has(c)) emit = c;
    out += emit;
    prevOut = emit ? emit[emit.length - 1] : '';
    i += step;
  }
  return out;
}

// { out: 'letters' } -> { letter: out }, plus any extra single entries.
function byOutput(groups, extra = {}) {
  const map = { ...extra };
  for (const [out, letters] of Object.entries(groups)) for (const ch of letters) map[ch] = out;
  return map;
}

// Urdu letters grouped by the ASCII consonant they write (each string is a set of letters).
const URDU_SKEL = byOutput({
  b: 'ب', p: 'پ', f: 'ف', m: 'م', t: 'تٹط', d: 'دڈ', s: 'ثسشص', z: 'ذزژضظ', j: 'ج', c: 'چ',
  k: 'خقک', g: 'غگ', h: 'حہ', r: 'رڑ', l: 'ل', n: 'نں',
});

function urduSkel(word) {
  const chars = [...word];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === 'پ' && chars[i + 1] === 'ھ') { out += 'f'; i++; continue; }
    out += URDU_SKEL[c] || '';
  }
  return out;
}

// Devanagari consonants grouped by output; an aspirate writes the same letter as its plain pair.
const DEVA_SKEL = byOutput({
  k: 'कख', g: 'गघ', c: 'चछ', j: 'जझ', t: 'टठतथ', d: 'डढदध', n: 'ङञणनऩ',
  p: 'प', f: 'फ', b: 'बभ', m: 'म', l: 'लळऴ', s: 'शषस', h: 'ह',
  r: 'रऱऋॠ\u0943\u0944',
});
const DEVA_NUKTA = { 'ज': 'z', 'झ': 'z', 'ड': 'r', 'ढ': 'r' };
const DEVA_LABIAL = new Set(['प', 'फ', 'ब', 'भ', 'म']);

// Bangla consonants grouped by output. ং writes two letters, so it is added on its own.
const BENG_SKEL = byOutput({
  k: 'কখ', g: 'গঘ', c: 'চছ', j: 'জঝয', t: 'টঠতথৎ', d: 'ডঢদধ', n: 'ঙঞণন',
  p: 'প', f: 'ফ', b: 'বভ', m: 'ম', r: 'রঋ\u09c3', l: 'ল', s: 'শষস', h: 'হ',
}, { 'ং': 'ng' });
const BENG_NUKTA = { 'ড': 'r', 'ঢ': 'r', 'য': '' };

// Shared walker for the two Indic scripts. `rules` decides what each consonant writes.
function indicSkel(word, rules) {
  const chars = [...word];
  let out = '';
  let joined = false; // the previous mark was a virama
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === rules.virama) { joined = true; continue; }
    const pair = rules.ligature(c, chars[i + 1], chars[i + 2]);
    let emit;
    let skip = 0;
    if (pair !== undefined) { emit = pair; skip = 2; }
    else if (chars[i + 1] === rules.nukta && c in rules.nuktaMap) { emit = rules.nuktaMap[c]; skip = 1; }
    else emit = rules.letter(c, chars[i + 1], joined, out);
    if (emit) {
      if (!(joined && out.endsWith(emit))) out += emit;
    }
    joined = false;
    i += skip;
  }
  return out;
}

const DEVA_RULES = {
  virama: '\u094d',
  nukta: '\u093c',
  nuktaMap: DEVA_NUKTA,
  ligature: (a, b, c) => (a === 'ज' && b === '\u094d' && c === 'ञ' ? 'g' : undefined),
  letter(c, next) {
    if (c === '\u0902') return DEVA_LABIAL.has(next) ? 'm' : 'n';
    return DEVA_SKEL[c] || '';
  },
};

const BENG_RULES = {
  virama: '\u09cd',
  nukta: '\u09bc',
  nuktaMap: BENG_NUKTA,
  ligature(a, b, c) {
    if (b !== '\u09cd') return undefined;
    if (a === 'ক' && c === 'ষ') return 'k';
    if (a === 'জ' && c === 'ঞ') return 'g';
    return undefined;
  },
  letter(c, next, joined, soFar) {
    if (joined && c === 'য') return '';
    if (joined && c === 'ব' && !soFar.endsWith('m')) return '';
    return BENG_SKEL[c] || '';
  },
};

function dropFinalH(s) {
  return s.endsWith('h') ? s.slice(0, -1) : s;
}

function wordSkeleton(word, kind = wordKind(word), fold = null) {
  if (kind === 'number') return word;
  let raw = '';
  if (kind === 'latin') raw = latinSkel(fold == null ? foldLatin(word) : fold);
  else if (kind === 'urdu') raw = urduSkel(word);
  else if (kind === 'devanagari') raw = indicSkel(word, DEVA_RULES);
  else if (kind === 'bengali') raw = indicSkel(word, BENG_RULES);
  raw = dropFinalH(raw);
  return raw.length >= 2 ? raw : '';
}

// ── public functions ────────────────────────────────────────────────────────────────────────

function foldText(text) {
  return canonicalWords(text).map((w) => foldWord(w)).filter(Boolean).join(' ');
}

function skeleton(text) {
  return canonicalWords(text).map((w) => wordSkeleton(w)).filter(Boolean).join(' ');
}

function inRanges(cp, ranges) {
  for (const [lo, hi] of ranges) if (cp >= lo && cp <= hi) return true;
  return false;
}
// Letter ranges per script for detectScript (order inside each list does not matter).
const URDU_LETTERS = [[0xfe70, 0xfefc], [0xfb50, 0xfdff], [0x0750, 0x077f], [0x06fa, 0x06ff], [0x06ee, 0x06ef],
  [0x06d5, 0x06d5], [0x0671, 0x06d3], [0x066e, 0x066f], [0x0620, 0x064a]];
const DEVA_LETTERS = [[0x0972, 0x097f], [0x0958, 0x0961], [0x0950, 0x0950], [0x093d, 0x093d], [0x0904, 0x0939]];
const LATIN_LETTERS = [[0x1e00, 0x1eff], [0x00c0, 0x024f], [0x61, 0x7a], [0x41, 0x5a]];
const IS_LETTER = /\p{L}/u;

function detectScript(text) {
  if (typeof text !== 'string' || !text) return 'other';
  const tally = { urdu: 0, devanagari: 0, latin: 0, other: 0 };
  let total = 0;
  for (const ch of text) {
    if (!IS_LETTER.test(ch)) continue;
    const cp = ch.codePointAt(0);
    if (inRanges(cp, URDU_LETTERS)) tally.urdu++;
    else if (inRanges(cp, DEVA_LETTERS)) tally.devanagari++;
    else if (inRanges(cp, LATIN_LETTERS)) tally.latin++;
    else tally.other++;
    total++;
  }
  if (!total) return 'other';
  const order = ['urdu', 'devanagari', 'latin', 'other'];
  if (order.filter((k) => tally[k] / total >= 0.2).length >= 2) return 'mixed';
  let best = order[0];
  for (const k of order) if (tally[k] > tally[best]) best = k;
  return best;
}

function normalizeForSearch(text) {
  if (typeof text !== 'string') return { fold: '', skel: '', script: 'other' };
  return { fold: foldText(text), skel: skeleton(text), script: detectScript(text) };
}

// Glue words, written as people type them; folded when the set is built.
const STOPWORD_SOURCE = [
  // English
  'a and the off if of with from in on to into onto up under over or for at out about by',
  'had did be done are were have being doing having has was does is',
  'he she me mine yourself itself myself i him her your his hers yours its it you my',
  'we them their our theirs ours us they',
  'here there where these those whose which whom when who this that what how why',
  'id youre ive im thats whats cant didnt arent werent dont wont wasnt doesnt isnt',
  'some please yeah hi ok than then hello too so also as yes just okay hey any very',
  'could should would can',
  // Roman Bangla
  'tara amra tomra amake tomake apnake take se ami tumi apni amar tomar apnar tar amader tader',
  'kivabe kobe ki kon kemon keno kothay',
  'hobe ache hocche achhe chilo chhilo holo hoy',
  'na nai nei noy',
  'ba tobe tahole ebong jodi kintu',
  'age kache niche sathe theke pore modhye diye jonno upor',
  'kora kore korte korechi kori korlam korbo koro',
  'khub onek ekhon abar shudhu ektu',
  // Bangla script
  'তার আপনার আমার তোমার আমরা তারা আপনি আমি তুমি আমাকে সে',
  'কেমন কেন কোথায় কি কী কবে',
  'ছিল হয় আছে হবে হলো',
  'নাই নেই নয় না',
  'এবং যদি কিন্তু তবে তাহলে',
  'জন্য থেকে আগে কাছে সাথে মধ্যে পরে দিয়ে',
  'করব করা করি করতে করে',
  'অনেক এখন খুব আবার একটু শুধু',
].join(' ');

const STOPWORDS = new Set(
  STOPWORD_SOURCE.split(/\s+/).filter(Boolean).flatMap((w) => canonicalWords(w).map((cw) => foldWord(cw))),
);

function queryTokens(text) {
  const tokens = [];
  const seen = new Set();
  for (const raw of canonicalWords(text)) {
    const kind = wordKind(raw);
    const fold = foldWord(raw, kind);
    if (kind !== 'number' && (raw.length < 2 || fold.length < 2)) continue;
    if (STOPWORDS.has(fold) || seen.has(fold)) continue;
    seen.add(fold);
    tokens.push({ raw, fold, skel: wordSkeleton(raw, kind, kind === 'latin' ? fold : null) });
  }
  return tokens;
}

function contentHash(text) {
  const compact = foldText(typeof text === 'string' ? text : '').replace(/ /g, '');
  return crypto.createHash('sha256').update(compact, 'utf8').digest('hex');
}

module.exports = { foldText, skeleton, normalizeForSearch, queryTokens, detectScript, contentHash, STOPWORDS };
