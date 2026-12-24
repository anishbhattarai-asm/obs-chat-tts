// Which language a message is in, using the "languages" list in config.json.
//   1. Script first: a message mostly in Gurmukhi goes to the language that
//      lists "Gurmukhi", Tamil script to the one that lists "Tamil", and so on.
//   2. Roman (Latin) text goes to a language only if enough of its marker
//      words appear (a file of "word weight" lines; the weights must add up
//      to 2: two ordinary markers or one very distinctive word).
//   3. Otherwise the default language.

// Writing systems that can be named in a language's "scripts" list.
export const SCRIPTS = [
  "Latin", "Devanagari", "Gurmukhi", "Bengali", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam",
  "Sinhala", "Arabic", "Hebrew", "Cyrillic", "Greek", "Armenian", "Georgian", "Thai", "Lao", "Khmer", "Myanmar",
  "Tibetan", "Ethiopic", "Hangul", "Hiragana", "Katakana", "Han",
];
const PATTERNS = SCRIPTS.map((s) => [s, new RegExp(`\\p{Script=${s}}`, "gu")]);

export function parseMarkers(lines) {
  const map = new Map();
  for (const line of lines) {
    const [word, weight] = line.trim().toLowerCase().split(/\s+/);
    if (!word || !/^[a-z]+$/.test(word)) continue;
    const w = Number(weight ?? 1);
    map.set(word, Number.isFinite(w) && w > 0 ? w : 1);
  }
  return map;
}

export function scriptCounts(text) {
  const s = String(text ?? "");
  const out = {};
  for (const [name, re] of PATTERNS) {
    const n = (s.match(re) ?? []).length;
    if (n) out[name] = n;
  }
  return out;
}

export function defaultLanguage(languages) {
  return languages.find((l) => l.default) ?? languages[0];
}

// languages: config.languages. markersByCode: Map(code -> Map(word -> weight)).
export function detectLanguage(text, languages, markersByCode = new Map()) {
  const def = defaultLanguage(languages);
  const counts = scriptCounts(text);
  const native = Object.entries(counts).filter(([s]) => s !== "Latin").sort((a, b) => b[1] - a[1]);
  for (const [script] of native) {
    const lang = languages.find((l) => l.scripts?.includes(script));
    if (lang) return { lang: lang.code, script, reason: `${script} script` };
  }
  if (native.length) return { lang: def.code, script: native[0][0], reason: `${native[0][0]} script, which no language in config.json lists; using ${def.code}` };

  const words = (String(text ?? "").toLowerCase().match(/[a-z]+/g) ?? []).map((w) => w.replace(/(.)\1{2,}/g, "$1$1"));
  let best = null;
  for (const lang of languages) {
    const markers = markersByCode.get(lang.code);
    if (!markers?.size) continue;
    let score = 0;
    const hits = [];
    for (const w of words) {
      const weight = markers.get(w);
      if (weight) { score += weight; hits.push(w); }
    }
    if (score >= 2 && (!best || score > best.score)) best = { lang, score, hits };
  }
  if (best) return { lang: best.lang.code, script: "Latin", reason: `${best.lang.name ?? best.lang.code} marker words: ${best.hits.join(", ")}` };
  return { lang: def.code, script: "Latin", reason: `no marker words, using ${def.code}` };
}
