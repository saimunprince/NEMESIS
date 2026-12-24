'use strict';
// Written from docs/cleanroom/memory.md (clean-room, 24 Dec 2026).
//
// A small list of everyday words with one clear meaning, each written in English, Roman Bangla
// and Bangla script. Search uses it so that "beton" also finds a memory saved as "salary".
// It is a lookup table only: no translation, no understanding.

const { foldText, skeleton } = require('./normalize');

// One line per meaning. A word listed in two lines is looked up from the first one.
const GROUPS = [
  // people and family
  'mother mom mum mama ma ammu amma maa আম্মু মা মাতা',
  'father dad papa abbu baba bapi আব্বু বাবা পিতা',
  'sister sis apu bon didi আপু বোন দিদি',
  'brother bro bhai bhaiya dada ভাই ভাইয়া দাদা',
  'wife bou stri biwi বউ স্ত্রী',
  'husband shami jamai স্বামী জামাই',
  'son chele beta ছেলে',
  'daughter meye beti মেয়ে',
  'friend friends bondhu dost বন্ধু',
  'grandmother grandma nani dadi নানী দাদী',
  'grandfather grandpa nana দাদু নানা',
  'uncle chacha mama kaka khalu fupa চাচা মামা কাকা খালু',
  'aunt aunty chachi mami khala fupu চাচী মামী খালা ফুপু',
  'child children kid kids baccha bachcha shishu বাচ্চা শিশু',
  'family poribar paribar পরিবার',
  'wedding marriage biye shadi বিয়ে',
  'birthday jonmodin জন্মদিন',
  'guest guests mehman atithi অতিথি মেহমান',
  'neighbour neighbor protibeshi প্রতিবেশী',
  'teacher sir madam shikkhok শিক্ষক',
  'doctor daktar ডাক্তার',
  // time
  'today aaj aj আজ',
  'tomorrow agamikal আগামীকাল',
  'yesterday gotokal গতকাল',
  'morning sokal shokal সকাল',
  'evening shondha sondhya সন্ধ্যা',
  'night raat rat রাত',
  'afternoon bikel dupur বিকেল দুপুর',
  'week weeks soptaho shoptaho সপ্তাহ',
  'month months mash মাস',
  'year years bochor bochhor বছর',
  'day days din দিন',
  'date tarikh তারিখ',
  'sunday robibar রবিবার',
  'monday sombar সোমবার',
  'tuesday mongolbar মঙ্গলবার',
  'wednesday budhbar বুধবার',
  'thursday brihospotibar বৃহস্পতিবার',
  'friday shukrobar sukrobar শুক্রবার',
  'saturday shonibar sonibar শনিবার',
  'daily everyday protidin roj প্রতিদিন রোজ',
  'next agami porer আগামী',
  'last previous gotobar গতবার',
  'deadline shesh-tarikh',
  // money and work
  'money taka poisa টাকা পয়সা',
  'salary wage wages beton বেতন',
  'price cost dam daam দাম',
  'payment pay paid payment shodh পরিশোধ',
  'bill bills',
  'loan rin dhar ঋণ ধার',
  'profit labh লাভ',
  'loss lokshan khoti ক্ষতি লোকসান',
  'expensive costly dami দামী',
  'cheap sosta সস্তা',
  'work job kaj chakri কাজ চাকরি',
  'office offis অফিস',
  'shop store dokan দোকান',
  'business bebsha byabsa ব্যবসা',
  'customer client kreta ক্রেতা',
  'meeting baithak মিটিং',
  'company kompani কোম্পানি',
  'accountant hishabrokkhok',
  'account hishab হিসাব',
  'message sms barta বার্তা',
  'call phone fon ফোন',
  'advance agrim অগ্রিম',
  'condition shorto শর্ত',
  'decision siddhanto সিদ্ধান্ত',
  'promise kotha-dewa protisruti প্রতিশ্রুতি',
  'plan porikolpona পরিকল্পনা',
  'holiday vacation leave chuti ছুটি',
  'bonus',
  'percent shotangsho শতাংশ',
  'thousand hajar হাজার',
  'lakh lac লাখ',
  'half ordhek আধা অর্ধেক',
  // health and food
  'medicine medicines oshudh oushodh ওষুধ',
  'hospital haspatal হাসপাতাল',
  'sick ill osustho অসুস্থ',
  'health shastho স্বাস্থ্য',
  'pain byatha betha ব্যথা',
  'fever jor jvor জ্বর',
  'sleep ghum ঘুম',
  'food khabar খাবার',
  'water pani jol পানি জল',
  'tea cha চা',
  'milk dudh দুধ',
  'sugar chini চিনি',
  'breakfast nasta nashta নাস্তা',
  'exercise byayam ব্যায়াম',
  'walk hata hanta হাঁটা',
  'weight ojon ওজন',
  // places and things
  'home house bari basha বাড়ি বাসা',
  'city shohor শহর',
  'village gram গ্রাম',
  'country desh দেশ',
  'school iskul স্কুল',
  'exam pariksha porikkha পরীক্ষা',
  'book books boi বই',
  'car gari গাড়ি',
  'trip travel journey vromon ভ্রমণ',
  'room kamra kotha-ghor রুম',
  'market bazar bajar বাজার',
  'mosque masjid moshjid মসজিদ',
  'prayer namaz namaj নামাজ',
  'gift present upohar উপহার',
  'clothes jama kapor কাপড়',
  'colour color rong রং',
  'name nam নাম',
  'age boyosh boyos বয়স',
  'language bhasha ভাষা',
  'game khela খেলা',
  'movie film cinema chobi সিনেমা',
  'song gaan gan গান',
  'photo picture chhobi ছবি',
  // likes and states
  'favourite favorite priyo প্রিয়',
  'dislike opochondo অপছন্দ',
  'happy khushi anondo খুশি আনন্দ',
  'sad dukkho dukhi mon kharap দুঃখ',
  'angry rag raag রাগ',
  'tired klanto ক্লান্ত',
  'problem shomossha somossa সমস্যা',
  'new notun নতুন',
  'old puran purono পুরানো',
  'big boro বড়',
  'small choto ছোট',
  'first prothom প্রথম',
  'second ditiyo দ্বিতীয়',
  'third tritiyo তৃতীয়',
  'start begin shuru শুরু',
  'end finish shesh শেষ',
  'buy kena kinbo কেনা',
  'strict kora কড়া',
  'rule rules niyom নিয়ম',
];

// Built once: each group is a list of { fold, skel }; each fold points at the first group it is in.
const MEMBERS = [];
const HOME_GROUP = new Map();

for (const line of GROUPS) {
  const group = [];
  const seen = new Set();
  for (const written of line.split(/\s+/)) {
    if (!written) continue;
    const fold = foldText(written);
    if (!fold || fold.includes(' ') || seen.has(fold)) continue;
    seen.add(fold);
    group.push({ fold, skel: skeleton(written) });
  }
  if (!group.length) continue;
  const index = MEMBERS.push(group) - 1;
  for (const m of group) if (!HOME_GROUP.has(m.fold)) HOME_GROUP.set(m.fold, index);
}

// The other words of the word's group (the word must already be folded).
function synonymsOf(fold) {
  if (typeof fold !== 'string' || !fold || fold.includes(' ')) return [];
  const index = HOME_GROUP.get(fold);
  if (index === undefined) return [];
  return MEMBERS[index].filter((m) => m.fold !== fold).map((m) => ({ fold: m.fold, skel: m.skel }));
}

module.exports = { synonymsOf };
