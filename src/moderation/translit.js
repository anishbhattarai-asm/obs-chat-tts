// Roman Hindi/Nepali to Devanagari: a small rule set plus a list of common
// chat words. Used only by the word filter as a second net, so it aims to be
// fast and predictable rather than perfect. Speech does not use it.

const COMMON = {
  bhai: "भाई", bhaiya: "भैया", kya: "क्या", hai: "है", hain: "हैं", ho: "हो", nahi: "नहीं", nhi: "नहीं", nahin: "नहीं",
  haan: "हाँ", han: "हाँ", kaise: "कैसे", kaisa: "कैसा", kar: "कर", karo: "करो", karna: "करना", raha: "रहा", rahe: "रहे",
  rahi: "रही", mast: "मस्त", accha: "अच्छा", acha: "अच्छा", achha: "अच्छा", bahut: "बहुत", bohot: "बहुत", bhot: "बहुत",
  yaar: "यार", yar: "यार", kab: "कब", kheloge: "खेलोगे", khelo: "खेलो", khel: "खेल", aaj: "आज", kal: "कल", main: "मैं",
  mai: "मैं", mein: "में", me: "में", tu: "तू", tum: "तुम", aap: "आप", ye: "ये", yeh: "यह", wo: "वो", woh: "वह", kuch: "कुछ",
  sab: "सब", kaun: "कौन", kyu: "क्यों", kyun: "क्यों", kyon: "क्यों", kahan: "कहाँ", kaha: "कहा", bhi: "भी", toh: "तो",
  to: "तो", ab: "अब", phir: "फिर", fir: "फिर", hum: "हम", ji: "जी", mera: "मेरा", meri: "मेरी", mere: "मेरे", tera: "तेरा",
  teri: "तेरी", tere: "तेरे", apna: "अपना", ek: "एक", do: "दो", teen: "तीन", jaldi: "जल्दी", dekho: "देखो", dekh: "देख",
  bolo: "बोलो", bol: "बोल", sun: "सुन", suno: "सुनो", pyar: "प्यार", dil: "दिल", khush: "खुश", maza: "मज़ा", mazaa: "मज़ा",
  didi: "दीदी", namaste: "नमस्ते", shukriya: "शुक्रिया", dhanyavaad: "धन्यवाद", gaana: "गाना", khana: "खाना",
  paani: "पानी", ghar: "घर", log: "लोग", sach: "सच", galat: "ग़लत", sahi: "सही", theek: "ठीक", thik: "ठीक", chalo: "चलो",
  chal: "चल", aaja: "आजा", ruk: "रुक", ruko: "रुको", matlab: "मतलब", kitna: "कितना", kitne: "कितने", wala: "वाला",
  wali: "वाली", wale: "वाले", gaya: "गया", gayi: "गई", aaya: "आया", hua: "हुआ", hoga: "होगा", hogi: "होगी", ganda: "गंदा",
  gandi: "गंदी", chutti: "छुट्टी", chhutti: "छुट्टी", mujhe: "मुझे", tujhe: "तुझे", laddu: "लड्डू", ladoo: "लड्डू",
  // Nepali
  kasto: "कस्तो", cha: "छ", chha: "छ", hajur: "हजुर", dai: "दाइ", ramro: "राम्रो", khelnu: "खेल्नु", garnu: "गर्नु",
  garera: "गरेर", hoina: "होइन", timi: "तिमी", ma: "म", malai: "मलाई", ke: "के", kina: "किन", sathi: "साथी", nepal: "नेपाल",
};

// Roman Punjabi chat words (spoken through a Hindi voice in Devanagari).
const PUNJABI = {
  veere: "वीरे", veer: "वीर", tusi: "तुसीं", tussi: "तुसीं", tuhada: "तुहाडा", tuhadi: "तुहाडी", tuhanu: "तुहानूं",
  kiddan: "किद्दां", kidda: "किद्दां", vadiya: "वधिया", vadhiya: "वधिया", khed: "खेड", khedo: "खेडो", khedde: "खेडदे",
  kado: "कदों", kadon: "कदों", kithe: "किथे", sanu: "सानूं", menu: "मैनूं", mainu: "मैनूं", tenu: "तैनूं", haiga: "हैगा",
  paaji: "पाजी", paji: "पाजी", haal: "हाल", ki: "की", hun: "हुण", lagauna: "लगाउणा", karde: "करदे", assi: "असीं",
  sade: "साडे", sada: "साडा", oye: "ओए", balle: "बल्ले", changa: "चंगा", sohna: "सोहणा", kudi: "कुड़ी", munda: "मुंडा",
  gal: "गल्ल", nal: "नाल", vich: "विच", hor: "होर", kuj: "कुझ", kujh: "कुझ", kiven: "किवें", chak: "चक्क", ae: "ए",
};

// English words left in Roman script when converting a Hinglish line, so
// "next match" is not turned into Devanagari nonsense. Words that are also
// common Hindi (me, to, do, main) are left out on purpose.
export const ENGLISH = new Set(("next match game games stream streamer streaming bro brother hello hey love from nice good bad op gg wp lol live " +
  "video chat rank push kill kills team play player played playing win won lose lost pro noob sub subs subscribe like share please " +
  "thanks thank you your the a an is are was were be of and or in on at for with this that it my we they he she what when where why " +
  "how who yes no ok okay wow best great super awesome cool hi bye night morning song music sir madam mam delhi mumbai " +
  "punjab india nepal youtube channel round map squad duo solo rush camp zone loot gun shot headshot clutch level boss update " +
  "land landed landing hand band sand and end send mind find kind wind sound ground under bad bed bud mad mud lad lid load lord " +
  "lead lone lane line long run fun gun done gone one none tune dune ranked random rain ran rent run cute cut put but chat " +
  "class pass bass mass glass grass kiss miss boss loss cool fool pool tool talk walk time fine mine nine dine wine wait late").split(" "));

const CONSONANTS = [
  ["chh", "छ"], ["ksh", "क्ष"], ["kh", "ख"], ["gh", "घ"], ["ch", "च"], ["jh", "झ"], ["th", "थ"], ["dh", "ध"],
  ["ph", "फ"], ["bh", "भ"], ["sh", "श"], ["k", "क"], ["g", "ग"], ["c", "क"], ["j", "ज"], ["t", "त"], ["d", "द"],
  ["n", "न"], ["p", "प"], ["b", "ब"], ["m", "म"], ["y", "य"], ["r", "र"], ["l", "ल"], ["v", "व"], ["w", "व"],
  ["s", "स"], ["h", "ह"], ["f", "फ"], ["z", "ज"], ["q", "क"], ["x", "क्स"],
];

// [roman, independent vowel, vowel sign after a consonant]
const VOWELS = [
  ["aa", "आ", "ा"], ["ai", "ऐ", "ै"], ["au", "औ", "ौ"], ["ee", "ई", "ी"], ["ii", "ई", "ी"], ["oo", "ऊ", "ू"],
  ["uu", "ऊ", "ू"], ["a", "अ", ""], ["i", "इ", "ि"], ["u", "उ", "ु"], ["e", "ए", "े"], ["o", "ओ", "ो"],
];

export function romanToDevanagari(word, lang = "hi") {
  const w = String(word).toLowerCase().replace(/(.)\1{2,}/g, "$1$1");
  if (lang === "pa" && Object.hasOwn(PUNJABI, w)) return PUNJABI[w];
  if (Object.hasOwn(COMMON, w)) return COMMON[w];
  if (!/^[a-z]+$/.test(w)) return w;
  let out = "";
  let prevConsonant = false;
  let i = 0;
  while (i < w.length) {
    const last = i === w.length - 1;
    const v = VOWELS.find(([r]) => w.startsWith(r, i));
    if (v) {
      // A final "a" after a consonant is almost always a long aa in chat
      // spelling: raha, kya, mera.
      const sign = v[0] === "a" && last ? "ा" : v[2];
      out += prevConsonant ? sign : v[1];
      prevConsonant = false;
      i += v[0].length;
      continue;
    }
    const c = CONSONANTS.find(([r]) => w.startsWith(r, i));
    if (c) {
      if (prevConsonant) out += "्";
      out += c[1];
      prevConsonant = true;
      i += c[0].length;
      continue;
    }
    i++;
  }
  return out;
}

// Converts each Roman word in a line for speech; English words, Devanagari
// and other text are left alone.
export function convertLine(text, lang = "hi") {
  return String(text).replace(/[A-Za-z]+/g, (w) => (ENGLISH.has(w.toLowerCase()) ? w : romanToDevanagari(w, lang)));
}
