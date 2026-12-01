// Do zubanon ka chhota lughat — talash ke liye.
//
// ════════════════════════════════════════════════════════════════════════════
//  YE KYUN HAI
// ════════════════════════════════════════════════════════════════════════════
//
//  Hamare users ek hi baat ko kabhi Bangla mein kehte hain, kabhi English mein:
//  aaj "beton", kal "salary"; aaj "Robibar", kal "Sunday". Lafzi talash in
//  dono ko alag lafz samajhti hai, aur golden set (scripts/memory-eval) ne
//  dikhaya ke isi ek wajah se bohat se sawal chook jate hain.
//
//  Ye file rozmarra ke lafzon ke JORE rakhti hai: ek group ke saare lafz ek hi
//  cheez hain, chahe English, Roman Bangla ya Bangla likhai mein. Sawal ka
//  lafz kisi group mein ho to us group ke baqi lafz bhi dhoonde jate hain.
//
// ── YE KYA NAHI HAI ─────────────────────────────────────────────────────────
//
//  Ye tarjuma nahi karta aur matlab nahi samajhta — sirf aam, saaf lafzon ke
//  jore hain. "japani client" se "Tanaka" tak ka rasta is ke bas ka nahi: wo
//  nichor (digest) ke English jumle aur naamon ka kaam hai.
//
//  Sirf wo lafz yahan aate hain jin ka ek hi saaf matlab ho. Jis lafz ke do
//  matlab hon ("hafta" = week aur Saturday) wo sirf apne zyada aam matlab mein
//  hai — ghalat jor sahi yaad ko neeche dhakel deta hai.
//
// ── SPELLING ────────────────────────────────────────────────────────────────
//
//  Lafz jaise chahein likhein: load hote waqt har lafz `normalize.foldText` se
//  guzarta hai, to "tankhwa" aur "tankhwah" ki fikr yahan nahi karni.

const { foldText, skeleton } = require('./normalize');

const GROUPS = [
  // ── manush ──
  'mother mom mum mama ma amma ammu মা আম্মা আম্মু',
  'father dad papa baba abba abbu বাবা আব্বা আব্বু',
  'sister bon apa apu didi বোন আপা আপু দিদি',
  'brother bhai bhaiya dada ভাই ভাইয়া দাদা',
  'wife bou stri বউ স্ত্রী',
  'husband shami bor স্বামী বর',
  'son chele ছেলে',
  'daughter meye মেয়ে',
  'friend bondhu dost বন্ধু দোস্ত',
  'grandmother nani dadi thakuma নানি দাদি ঠাকুমা',
  'grandfather nana thakurda নানা ঠাকুরদা',
  'uncle chacha mama kaka khalu fufa চাচা মামা কাকা খালু ফুফা',
  'aunt khala fufu chachi mami kaki খালা ফুফু চাচি মামি কাকি',
  'child children kid kids baccha bacchara বাচ্চা বাচ্চারা',
  'family poribar পরিবার',
  'wedding marriage biye bibaho বিয়ে বিবাহ',
  'birthday jonmodin জন্মদিন',
  'guest guests mehman otithi মেহমান অতিথি',
  'neighbour neighbor protibeshi প্রতিবেশী',
  'teacher shikkhok sir শিক্ষক স্যার',
  'doctor daktar ডাক্তার',
  // ── somoy ──
  'today aj ajke আজ আজকে',
  'tomorrow agamikal আগামীকাল',
  'yesterday gotokal গতকাল',
  'morning shokal sokal সকাল',
  'evening shondha sondha সন্ধ্যা',
  'night rat raat রাত',
  'afternoon noon dupur bikel দুপুর বিকেল',
  'week weekly shoptaho soptaho সপ্তাহ',
  'month monthly mash mas মাস',
  'year yearly bochor bosor বছর',
  'day din দিন',
  'date tarikh তারিখ',
  'sunday robibar রবিবার',
  'monday shombar sombar সোমবার',
  'tuesday mongolbar মঙ্গলবার',
  'wednesday budhbar বুধবার',
  'thursday brihoshpotibar বৃহস্পতিবার',
  'friday shukrobar শুক্রবার',
  'saturday shonibar শনিবার',
  'daily everyday protidin roj প্রতিদিন রোজ',
  'next porer agami পরের আগামী',
  'last previous ager goto shesh আগের গত শেষ',
  'deadline ডেডলাইন',
  // ── taka aur kaam ──
  'money taka poysha টাকা পয়সা',
  'salary wage wages beton বেতন',
  'price cost rate dam mullo দাম মূল্য',
  'payment পেমেন্ট',
  'bill invoice বিল ইনভয়েস',
  'loan debt rin dhar ঋণ ধার',
  'profit labh munafa লাভ মুনাফা',
  'loss khoti lokshan ক্ষতি লোকসান',
  'expensive dami দামি',
  'cheap shosta sosta সস্তা',
  'work job kaj chakri কাজ চাকরি',
  'office অফিস',
  'shop store dokan দোকান',
  'business bebsha byabsha ব্যবসা',
  'customer client kreta ক্রেতা ক্লায়েন্ট কাস্টমার',
  'meeting মিটিং সভা',
  'company কোম্পানি',
  'accountant hishabrokkhok হিসাবরক্ষক',
  'account hishab hisab হিসাব অ্যাকাউন্ট',
  'message barta মেসেজ বার্তা',
  'call phone কল ফোন',
  'advance ogrim অগ্রিম',
  'condition shorto শর্ত',
  'decision decided decide shiddhanto সিদ্ধান্ত',
  'promise promised kotha wada কথা ওয়াদা প্রতিশ্রুতি',
  'plan porikolpona পরিকল্পনা প্ল্যান',
  'holiday leave chuti ছুটি',
  'bonus বোনাস',
  'percent shotangsho শতাংশ',
  'thousand hajar হাজার',
  'lakh lac লাখ লক্ষ',
  'half ordhek adha অর্ধেক আধা',
  // ── shorir aur khabar ──
  'medicine tablet pill oshudh ওষুধ',
  'hospital hashpatal হাসপাতাল',
  'sick ill oshustho osustho অসুস্থ',
  'health shastho sastho স্বাস্থ্য শরীর',
  'pain betha byatha ব্যথা',
  'fever jor জ্বর',
  'sleep ghum ঘুম',
  'food meal khabar খাবার খাওয়া',
  'water pani jol পানি জল',
  'tea cha চা',
  'milk dudh দুধ',
  'sugar chini চিনি',
  'breakfast nasta nashta নাস্তা',
  'exercise workout bayam byayam ব্যায়াম',
  'walk hata হাঁটা',
  'weight ojon ওজন',
  // ── jayga aur jinish ──
  'home house bari basha basa বাড়ি বাসা',
  'city shohor sohor শহর',
  'village gram গ্রাম',
  'country desh দেশ',
  'school iskul স্কুল',
  'exam porikkha পরীক্ষা',
  'book boi বই',
  'car gari গাড়ি',
  'trip travel journey tour bhromon ভ্রমণ সফর',
  'room ghor rum ঘর রুম',
  'market bazar বাজার',
  'mosque moshjid mosjid মসজিদ',
  'prayer namaj namaz নামাজ',
  'gift present upohar উপহার',
  'clothes dress kapor jama কাপড় জামা',
  'color colour rong রং রঙ',
  'name nam নাম',
  'age boyosh boyos বয়স',
  'language bhasha vasha ভাষা',
  'game khela খেলা',
  'movie film cinema সিনেমা ছবি',
  'song music gan গান সংগীত',
  'photo picture chobi ফটো',
  // ── pochondo aur obostha ──
  'favorite favourite like likes pochondo pochonder পছন্দ পছন্দের প্রিয়',
  'dislike hate opochondo ghrina অপছন্দ ঘৃণা',
  'happy khushi খুশি',
  'sad upset dukhi dukkhito mon kharap দুঃখী দুঃখিত',
  'angry rag raga রাগ',
  'tired klanto ক্লান্ত',
  'problem issue shomossha somossa সমস্যা',
  'new notun নতুন',
  'old purono purano পুরনো পুরানো',
  'big boro বড়',
  'small little choto ছোট',
  'first prothom প্রথম',
  'second ditiyo দ্বিতীয়',
  'third tritiyo তৃতীয়',
  'start begin shuru suru শুরু',
  'end finish complete done shesh ses শেষ',
  'buy purchase kena kinbo কেনা',
  'strict kothor কঠোর কড়া',
  'rule niyom নিয়ম',
];

/** fold -> group ka number; aur har group ke fold/skel. */
const groupOf = new Map();
const members = [];

GROUPS.forEach((line, index) => {
  const seen = new Set();
  const list = [];
  for (const raw of line.split(/\s+/)) {
    const fold = foldText(raw);
    // Ek "lafz" fold ke baad do ho jaye (ya khali) to wo jora nahi ban sakta.
    if (!fold || fold.includes(' ') || seen.has(fold)) continue;
    seen.add(fold);
    list.push({ fold, skel: skeleton(raw) });
    // Jo lafz pehle kisi group mein aa chuka wo wahin rehta hai: ek lafz, ek matlab.
    if (!groupOf.has(fold)) groupOf.set(fold, index);
  }
  members.push(list);
});

/**
 * Is lafz ke hum-maani lafz (khud ko chhor kar). Lughat mein na ho to khali.
 * @param {string} fold  normalize.foldText se guzra hua lafz
 * @returns {Array<{ fold: string, skel: string }>}
 */
function synonymsOf(fold) {
  const index = groupOf.get(fold);
  if (index == null) return [];
  return members[index].filter((m) => m.fold !== fold);
}

module.exports = { synonymsOf, GROUP_COUNT: GROUPS.length };
