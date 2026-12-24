// Text normalisation for matching. None of this changes what is spoken.

// Zero width and other invisible characters, bidi controls, variation
// selectors, Hangul fillers and tag characters.
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;

// Cyrillic and Greek letters that look like Latin ones.
const CONFUSABLES = {
  "а": "a", "в": "b", "е": "e", "ё": "e", "к": "k", "м": "m", "н": "h", "о": "o", "р": "p", "с": "c",
  "т": "t", "у": "y", "х": "x", "і": "i", "ї": "i", "ј": "j", "ѕ": "s", "ԁ": "d", "ԛ": "q", "ԝ": "w",
  "ɡ": "g", "ı": "i", "α": "a", "β": "b", "ε": "e", "η": "n", "ι": "i", "κ": "k", "ν": "v", "ο": "o",
  "ρ": "p", "τ": "t", "υ": "u", "χ": "x", "ω": "w", "ς": "s",
  // Small capitals, which NFKC leaves alone.
  "ᴀ": "a", "ʙ": "b", "ᴄ": "c", "ᴅ": "d", "ᴇ": "e", "ꜰ": "f", "ɢ": "g", "ʜ": "h", "ɪ": "i", "ᴊ": "j", "ᴋ": "k",
  "ʟ": "l", "ᴍ": "m", "ɴ": "n", "ᴏ": "o", "ᴘ": "p", "ʀ": "r", "ꜱ": "s", "ᴛ": "t", "ᴜ": "u", "ᴠ": "v", "ᴡ": "w", "ʏ": "y", "ᴢ": "z",
};

// Small capitals to plain letters, for speech (no other look-alikes, so real
// Cyrillic or Greek text is left alone when spoken).
export function plainSmallCaps(s) {
  return s.replace(/[\u0250-\u02AF\u1D00-\u1D2B\uA730-\uA7FF]/g, (c) => (/[a-z]/.test(CONFUSABLES[c] ?? "") ? CONFUSABLES[c] : c));
}

export function stripControl(s) {
  return String(s ?? "").replace(CONTROL, " ");
}

export function stripInvisible(s) {
  return s.replace(INVISIBLE, "");
}

// NFKC, lower case, no invisible characters, look-alike letters mapped to
// Latin, Devanagari digits mapped to ASCII digits.
export function baseForm(s) {
  let t = stripControl(s).normalize("NFKC").toLowerCase();
  t = stripInvisible(t);
  t = t.replace(/[\u0370-\u03FF\u0400-\u052F\u0131\u0250-\u02AF\u1D00-\u1D2B\uA730-\uA7FF]/g, (c) => CONFUSABLES[c] ?? c);
  t = t.replace(/[\u0966-\u096F]/g, (c) => String(c.charCodeAt(0) - 0x966));
  t = t.replace(/[\u0A66-\u0A6F]/g, (c) => String(c.charCodeAt(0) - 0xA66));
  return t;
}

// Gurmukhi and Devanagari share Unicode's ISCII layout: most Gurmukhi code
// points are the Devanagari ones plus 0x100. Tippi and bindi become anusvara,
// addak doubles the next consonant, and the ੲ/ੳ vowel bearers combine with
// their vowel sign.
const BEARERS = {
  "ੲਿ": "इ", "ੲੀ": "ई", "ੲੇ": "ए", "ੳੁ": "उ", "ੳੂ": "ऊ", "ੳੋ": "ओ",
};

export function gurmukhiToDevanagari(s) {
  // ਸ਼ and ਲ਼ are stored as letter + nukta, but Devanagari has separate
  // letters for them (श, ळ), so they are mapped before the offset rule.
  const pre = String(s).replace(/\u0A38\u0A3C|\u0A36/g, "श").replace(/\u0A32\u0A3C|\u0A33/g, "ळ");
  const chars = [...pre.replace(/[ੲੳ][ਿੀੇੁੂੋ]/g, (m) => BEARERS[m] ?? m)];
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const cp = c.codePointAt(0);
    if (cp < 0x0A00 || cp > 0x0A7F) { out += c; continue; }
    if (cp === 0x0A70 || cp === 0x0A02) { out += "\u0902"; continue; }
    if (cp === 0x0A71) {
      const n = chars[i + 1]?.codePointAt(0) ?? 0;
      if ((n >= 0x0A15 && n <= 0x0A39) || (n >= 0x0A59 && n <= 0x0A5E)) out += String.fromCodePoint(n - 0x100) + "\u094D";
      continue;
    }
    if (cp === 0x0A72) { out += "इ"; continue; }
    if (cp === 0x0A73) { out += "उ"; continue; }
    if (cp === 0x0A74 || cp === 0x0A75 || cp === 0x0A51) continue;
    out += String.fromCodePoint(cp - 0x100);
  }
  return out;
}

// Matching treats Gurmukhi as Devanagari after conversion, so one list entry
// in either script covers both.
export function scriptOf(token) {
  if (/\p{Script=Devanagari}|\p{Script=Gurmukhi}/u.test(token)) return "deva";
  if (/\p{Script=Latin}/u.test(token)) return "latin";
  return "other";
}

// Strict Latin form, used for every entry: accents dropped, "oo" read as a
// long u (so ladoo stays apart from lado), then every repeat collapsed
// (fuuuuck -> fuck). Callers also require the typed word to be at least as
// long as the entry, so "as" never equals "ass".
export function strictLatin(tok) {
  const t = tok.normalize("NFD").replace(/\p{M}/gu, "").replace(/(.)\1{2,}/gu, "$1$1").replace(/oo/g, "u");
  return t.replace(/(.)\1+/gu, "$1");
}

// Fuzzy Latin form, used only for entries of 5+ letters, where it catches
// Hinglish spellings without colliding with short English words (sheet/shit).
// Latin token: drop accents, collapse long repeats, fold common Hinglish
// spelling variants (oo/u, ee/i, ph/f, w/v, z/j, q/k, iy/i), then collapse
// every repeat to one letter. "chooootiya" and "chutiya" end up equal.
export function normLatin(tok) {
  let t = tok.normalize("NFD").replace(/\p{M}/gu, "");
  t = t.replace(/(.)\1{2,}/gu, "$1$1");
  t = t.replace(/oo/g, "u").replace(/ee/g, "i").replace(/ph/g, "f").replace(/w/g, "v").replace(/z/g, "j").replace(/q/g, "k").replace(/iy/g, "i");
  return t.replace(/(.)\1+/gu, "$1");
}

// Devanagari folds: long vowels to short, chandrabindu to anusvara, no nukta,
// retroflex t/d to dental (but not retroflex n, so English "land" never
// equals लण्ड), sh/ssh to s, doubled consonants to one.
const DEVA_FOLD = {
  "\u0940": "\u093F", "\u0942": "\u0941", "\u0908": "\u0907", "\u090A": "\u0909", "\u0901": "\u0902",
  "\u0949": "\u094B", "\u0911": "\u0913", "\u091F": "\u0924", "\u0920": "\u0925", "\u0921": "\u0926",
  "\u0922": "\u0927", "\u0936": "\u0938", "\u0937": "\u0938",
};

export function normDeva(tok) {
  let t = gurmukhiToDevanagari(tok).normalize("NFKC").replace(/\u093C/g, "");
  t = t.replace(/[\u0900-\u097F]/g, (c) => DEVA_FOLD[c] ?? c);
  t = t.replace(/(\p{L})\u094D\1/gu, "$1");
  return [...t].filter((c, i, a) => i === 0 || c !== a[i - 1]).join("");
}

export function normToken(raw, script) {
  if (script === "latin") return normLatin(raw);
  if (script === "deva") return normDeva(raw);
  return raw;
}
