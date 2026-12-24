// Blocked word matching for English, Hindi, Punjabi and Nepali, in Roman,
// Devanagari and Gurmukhi script.
//
// Entry syntax (blocklist.txt and allowlist.txt):
//   word      the whole word only, so "ass" does not hit "class"
//   word*     words that start with it: fuck* hits fucking, fucker
//   *word     words that end with it
//   *word*    anywhere inside a word (use rarely)
//   two words a phrase
//
// Every message is checked several ways, and one hit blocks it:
//   1. as typed, after normalisation (NFKC, lower case, invisible characters
//      removed, look-alike letters, leetspeak, repeated letters)
//   2. with words split by spaces or dots joined back (f u c k, b.a.d, bhen chod)
//   3. masked words such as f*ck matched against the list
//   4. Roman words converted to Devanagari, against the Devanagari entries
// Usernames also get a substring check for longer entries, because names
// are often written as one word (xxChutiyaxx).
//
// Latin matching has two strengths. Every entry uses the strict form
// (repeats collapsed, "oo" as u) and the typed word must be at least as long
// as the entry. Entries of 5+ letters also match the fuzzy form, which folds
// Hinglish spellings (ee/i, ph/f, w/v, z/j). Short English words therefore
// never collide (as/ass, sheet/shit, ladoo/lado), while chootiya, lawde and
// maachikne are still caught.
import { baseForm, scriptOf, normDeva, normLatin, strictLatin } from "./normalize.js";
import { romanToDevanagari, ENGLISH } from "./translit.js";

const LEET = { "@": "a", "4": "a", "0": "o", "1": "i", "3": "e", "$": "s", "5": "s", "7": "t" };
const SPELLED = /^\p{L}(?:[.\-_|·•,~+:/\\]+\p{L})+$/u;
const SCRIPT_RUNS = /[\p{Script=Devanagari}]+|[\p{Script=Gurmukhi}]+|[\p{Script=Latin}\p{M}\p{N}]+|[\p{L}\p{M}\p{N}]+/gu;
const FUZZY_MIN = 5;

const VARIANTS = [
  { name: "leet", leet: true, one: "i", stripMention: false },
  { name: "leet-l", leet: true, one: "l", stripMention: true },
  { name: "plain", leet: false },
];

// strict: compared with every entry. fuzzy: compared with long Latin entries.
function forms(raw) {
  const script = scriptOf(raw);
  if (script === "latin") return { script, strict: strictLatin(raw), fuzzy: normLatin(raw), len: [...raw].length };
  if (script === "deva") { const n = normDeva(raw); return { script, strict: n, fuzzy: n, len: [...n].length }; }
  return { script, strict: raw, fuzzy: raw, len: [...raw].length };
}

function makeToken(raw) {
  return { raw, ...forms(raw) };
}

function tokenize(base, v) {
  const tokens = [];
  const masked = [];
  for (let chunk of base.split(/\s+/)) {
    chunk = chunk.replace(/['’`]/g, "");
    if (!chunk) continue;
    const latin = /\p{Script=Latin}/u.test(chunk);
    if (latin && v.leet) {
      if (v.stripMention) chunk = chunk.replace(/^@+(?=\p{L})/u, "");
      chunk = chunk.replace(/(?<=\p{L})!(?=\p{L})/gu, "i");
      chunk = [...chunk].map((c) => (c === "1" ? v.one : LEET[c] ?? c)).join("");
    } else if (latin) {
      chunk = chunk.replace(/\p{N}/gu, " ");
    }
    for (const piece of chunk.split(" ")) {
      const core = piece.replace(/^[^\p{L}\p{M}\p{N}*#]+|[^\p{L}\p{M}\p{N}*#]+$/gu, "");
      if (!core) continue;
      if (/\p{Script=Latin}/u.test(core) && SPELLED.test(core)) {
        tokens.push(makeToken(core.replace(/[^\p{L}]/gu, "")));
        continue;
      }
      if (/[*#]/.test(core) && /^[\p{Script=Latin}*#]+$/u.test(core) && (core.match(/\p{L}/gu) ?? []).length >= 2) {
        masked.push(core);
        continue;
      }
      for (const part of core.split(/[^\p{L}\p{M}\p{N}]+/u)) {
        for (const run of part.match(SCRIPT_RUNS) ?? []) tokens.push(makeToken(run));
      }
    }
  }
  // Letters typed one by one with spaces: "f u c k" becomes "fuck".
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    let j = i;
    while (j < tokens.length && tokens[j].script === "latin" && [...tokens[j].raw].length === 1) j++;
    if (j - i >= 3) {
      out.push(makeToken(tokens.slice(i, j).map((t) => t.raw).join("")));
      i = j - 1;
    } else {
      out.push(tokens[i]);
    }
  }
  return { tokens: out, masked };
}

function parseWord(word) {
  const f = forms(word);
  return { ...f, isFuzzy: f.script === "latin" && f.len >= FUZZY_MIN };
}

function parseEntry(line) {
  let text = baseForm(line).trim();
  const starts = /\*$/.test(text);
  const ends = /^\*/.test(text);
  text = text.replace(/^\*+|\*+$/g, "").trim();
  if (!text) return null;
  const words = text.split(/\s+/).map(parseWord);
  return {
    raw: line.trim(),
    words,
    starts: words.length === 1 && starts,
    ends: words.length === 1 && ends,
    plain: words.length === 1 && words[0].script === "latin" ? text : null,
  };
}

// Does typed token t match one entry word w (with the entry's wildcards)?
function wordMatches(w, t, starts = false, ends = false) {
  if (!t || t.script !== w.script) return false;
  const test = (a, b) => (starts && ends ? a.includes(b) : starts ? a.startsWith(b) : ends ? a.endsWith(b) : a === b);
  const wild = starts || ends;
  if (test(t.strict, w.strict) && (wild || t.len >= w.len)) return true;
  if (w.isFuzzy && test(t.fuzzy, w.fuzzy) && (wild || t.len >= w.len - 2)) return true;
  return false;
}

export class WordFilter {
  constructor() {
    this.loaded = false;
    this.setLists([], []);
    this.loaded = false;
  }

  setLists(blockLines, allowLines) {
    const block = blockLines.map(parseEntry).filter(Boolean);
    this.single = block.filter((e) => e.words.length === 1);
    this.phrases = block.filter((e) => e.words.length > 1);
    // Fast lookups for whole-word entries, by strict and by fuzzy form.
    this.byStrict = new Map();
    this.byFuzzy = new Map();
    for (const e of this.single) {
      if (e.starts || e.ends) continue;
      const w = e.words[0];
      this.byStrict.set(`${w.script}:${w.strict}`, [...(this.byStrict.get(`${w.script}:${w.strict}`) ?? []), e]);
      if (w.isFuzzy) this.byFuzzy.set(`${w.script}:${w.fuzzy}`, [...(this.byFuzzy.get(`${w.script}:${w.fuzzy}`) ?? []), e]);
    }
    this.wild = this.single.filter((e) => e.starts || e.ends);
    this.allow = allowLines.map(parseEntry).filter(Boolean);
    this.loaded = true;
    this.counts = { blocked: block.length, allowed: this.allow.length };
  }

  matchWord(t) {
    const candidates = [...(this.byStrict.get(`${t.script}:${t.strict}`) ?? []), ...(this.byFuzzy.get(`${t.script}:${t.fuzzy}`) ?? [])];
    for (const e of candidates) if (wordMatches(e.words[0], t)) return e;
    return this.wild.find((e) => wordMatches(e.words[0], t, e.starts, e.ends)) ?? null;
  }

  removeAllowed(tokens) {
    const out = [...tokens];
    for (let i = 0; i < out.length; i++) {
      for (const a of this.allow) {
        const n = a.words.length;
        if (i + n > out.length) continue;
        let ok = true;
        for (let k = 0; k < n && ok; k++) ok = wordMatches(a.words[k], out[i + k], n === 1 && a.starts, n === 1 && a.ends);
        if (ok) for (let k = 0; k < n; k++) out[i + k] = null;
      }
    }
    return out;
  }

  matchList(tokens) {
    for (const t of tokens) {
      if (!t) continue;
      const e = this.matchWord(t);
      if (e) return { entry: e.raw, how: "word", match: t.raw };
    }
    for (const e of this.phrases) {
      const n = e.words.length;
      for (let i = 0; i + n <= tokens.length; i++) {
        let ok = true;
        for (let k = 0; k < n && ok; k++) ok = wordMatches(e.words[k], tokens[i + k]);
        if (ok) return { entry: e.raw, how: "phrase", match: tokens.slice(i, i + n).map((t) => t.raw).join(" ") };
      }
    }
    // Words split apart by spaces or dots, joined back: "bhen chod", "fu ck".
    for (let n = 2; n <= 4; n++) {
      for (let i = 0; i + n <= tokens.length; i++) {
        const win = tokens.slice(i, i + n);
        if (win.some((t) => !t || t.script !== win[0].script || t.script === "other")) continue;
        const joined = makeToken(win.map((t) => t.raw).join(""));
        const e = this.matchWord(joined);
        if (e) return { entry: e.raw, how: "joined", match: win.map((t) => t.raw).join(" ") };
      }
    }
    return null;
  }

  matchMasked(masked) {
    for (const m of masked) {
      for (const e of this.single) {
        if (!e.plain) continue;
        const len = e.plain.length;
        if (m.length < len || (!e.starts && m.length !== len)) continue;
        const re = new RegExp(`^${m.slice(0, len).replace(/[*#]/g, ".")}$`, "u");
        if (re.test(e.plain)) return { entry: e.raw, how: "masked", match: m };
      }
    }
    return null;
  }

  matchInside(tokens) {
    for (const t of tokens) {
      if (!t) continue;
      for (const e of this.single) {
        const w = e.words[0];
        // Strict forms of 5+ letters only: "gaand" folds to "gand", which
        // sits inside "gandhi", so short folded forms are never searched for.
        if (w.script !== t.script || [...w.strict].length < FUZZY_MIN) continue;
        if (t.strict.includes(w.strict)) return { entry: e.raw, how: "inside name", match: t.raw };
      }
    }
    return null;
  }

  toDeva(tokens) {
    return tokens.map((t) => {
      if (!t || t.script !== "latin") return t;
      // Common English words are never compared in Devanagari: "land" must
      // not be read as a Hindi word.
      if (ENGLISH.has(t.raw)) return null;
      const d = romanToDevanagari(t.raw.replace(/[^a-z]/g, ""));
      return d ? makeToken(d) : null;
    });
  }

  // Returns { blocked: false } or { blocked: true, entry, how, match, variant }.
  // Throws if no list was loaded, so the caller fails closed.
  check(text, { username = false } = {}) {
    if (!this.loaded) throw new Error("blocklist not loaded");
    const split = String(text ?? "").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2");
    const base = baseForm(split);
    for (const v of VARIANTS) {
      const { tokens, masked } = tokenize(base, v);
      const kept = this.removeAllowed(tokens);
      let m = this.matchList(kept) ?? this.matchMasked(masked) ?? (username ? this.matchInside(kept) : null);
      if (!m) {
        const d = this.matchList(this.toDeva(kept));
        if (d) m = { ...d, how: `${d.how} after Devanagari conversion` };
      }
      if (m) return { blocked: true, variant: v.name, ...m };
    }
    return { blocked: false };
  }
}
