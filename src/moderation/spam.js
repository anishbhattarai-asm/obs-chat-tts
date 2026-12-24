// Spam detectors and the text clean-up applied before speaking.
import { baseForm, stripInvisible, stripControl, plainSmallCaps } from "./normalize.js";

const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{1F1E6}-\u{1F1FF}\u20E3\uFE0F\u200D]/gu;
// YouTube custom emoji arrive as text such as :hand-pink-waving:
const SHORTCODE = /:[\p{L}\p{N}_-]{2,40}:/gu;
const HAS_SHORTCODE = /:[\p{L}\p{N}_-]{2,40}:/u;

export function stripEmoji(s) {
  return s.replace(SHORTCODE, " ").replace(EMOJI, " ");
}

export function contentKind(s) {
  const t = stripInvisible(stripControl(s)).trim();
  if (!t) return "empty";
  if (/[\p{L}\p{N}]/u.test(stripEmoji(t))) return "ok";
  return /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]/u.test(t) || HAS_SHORTCODE.test(t) ? "emoji_only" : "symbol_only";
}

// Repeated words and short phrases: "lol lol lol" -> "lol", "gg wp gg wp" -> "gg wp".
export function collapseRepeatedWords(s) {
  const words = s.split(/\s+/).filter(Boolean);
  const key = (w) => w.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
  for (let n = 3; n >= 1; n--) {
    for (let i = 0; i + 2 * n <= words.length; ) {
      let same = true;
      for (let k = 0; k < n && same; k++) same = key(words[i + k]) !== "" && key(words[i + k]) === key(words[i + n + k]);
      if (same) words.splice(i + n, n);
      else i++;
    }
  }
  return words.join(" ");
}

// The text that will be spoken: plain letters, no emoji, long letter runs cut to two
// (heyyyyy -> heyy), Devanagari/Gurmukhi repeats and punctuation runs to one,
// repeated words collapsed, @ dropped from mentions.
export function cleanForSpeech(s) {
  // NFKC turns "fancy" letters (𝐁𝐎𝐋𝐃, 𝘪𝘵𝘢𝘭𝘪𝘤, ｆｕｌｌｗｉｄｔｈ, ⓒⓘⓡⓒⓛⓔⓓ) into plain
  // ones; Edge gives no audio for the fancy forms (seen in live chat).
  let t = plainSmallCaps(stripInvisible(stripControl(s)).normalize("NFKC"));
  t = stripEmoji(t);
  t = t.replace(/(\p{Script=Latin})\1{2,}/gu, "$1$1");
  t = t.replace(/([\p{Script=Devanagari}\p{Script=Gurmukhi}])\1+/gu, "$1");
  t = t.replace(/([^\p{L}\p{M}\p{N}\s])\1+/gu, "$1");
  t = t.replace(/(^|\s)@(?=\S)/gu, "$1");
  t = collapseRepeatedWords(t);
  return t.replace(/\s+/g, " ").trim();
}

const TLD = "com|net|org|in|io|gg|tv|xyz|me|co|ly|np|info|biz|ru|shop|live|site|online|app|dev|link|club|store|fun|top|click|pro|us|uk|cc|ws|tk|ml|ga|cf|gq|pk|bd|lk|ai|icu|vip|win|bet|cam|cn|su|ink|page|blog";
const DOT = String.raw`(?:\.|\s+\.\s+|\s*[([{]\s*(?:\.|dot)\s*[)\]}]\s*|\s+dot\s+)`;
const LINK_PATTERNS = [
  /(?:https?|ftp)\s*:\s*\/\//i,
  /(?:^|[^\p{L}\p{N}])www\s*\./iu,
  new RegExp(String.raw`(?:^|[^\p{L}\p{N}@])[\p{L}\p{N}-]+${DOT}(?:${TLD})(?![\p{L}\p{N}])`, "iu"),
  /(?:^|\D)\d{1,3}(?:\.\d{1,3}){3}(?:\D|$)/,
];

export function findLink(text) {
  const t = baseForm(text);
  for (const re of LINK_PATTERNS) { const m = t.match(re); if (m) return m[0].trim(); }
  return null;
}

const EMAIL_PATTERNS = [
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.[a-z]{2,}/iu,
  /[\p{L}\p{N}._%+-]+\s*(?:[([{]\s*at\s*[)\]}]|\s+at\s+)\s*[\p{L}\p{N}-]+\s*(?:\.|[([{]\s*dot\s*[)\]}]|\s+dot\s+)\s*(?:com|net|org|in|co|np|io|me)(?![\p{L}\p{N}])/iu,
];

export function findEmail(text) {
  const t = baseForm(text);
  for (const re of EMAIL_PATTERNS) { const m = t.match(re); if (m) return m[0]; }
  return null;
}

// Phone numbers: 10+ digits with separators, 8+ with a leading +, or 8+ in a row.
export function findPhone(text) {
  const t = baseForm(text);
  for (const run of t.match(/\+?\d[\d\s().-]{5,}\d/g) ?? []) {
    const digits = run.replace(/\D/g, "").length;
    if (digits >= 10 || (run.startsWith("+") && digits >= 8) || /\d{8,}/.test(run)) return run.trim();
  }
  return null;
}

// Key used for duplicate detection: case, punctuation, emoji, repeats and
// repeated words removed.
export function dupKey(text) {
  let t = stripEmoji(baseForm(text)).replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ");
  t = t.replace(/(.)\1+/gu, "$1");
  return collapseRepeatedWords(t).replace(/\s+/g, " ").trim();
}

function similarity(a, b) {
  if (a === b) return 1;
  const la = a.length, lb = b.length;
  if (!la || !lb) return 0;
  if (Math.min(la, lb) / Math.max(la, lb) < 0.7) return 0;
  let prev = Array.from({ length: lb + 1 }, (_, j) => j);
  for (let i = 1; i <= la; i++) {
    const cur = [i];
    for (let j = 1; j <= lb; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[lb] / Math.max(la, lb);
}

// Same or nearly the same text within the window, from anyone. Holds only
// messages that were accepted; one dropped before it was spoken is
// forgotten, so a retry of it is not a duplicate.
export class DuplicateTracker {
  constructor({ windowMs = 60000, similarity: threshold = 0.85, maxEntries = 400 } = {}) {
    this.windowMs = windowMs;
    this.threshold = threshold;
    this.maxEntries = maxEntries;
    this.entries = [];
  }

  configure({ windowMs, similarity: threshold }) {
    this.windowMs = windowMs;
    this.threshold = threshold;
  }

  // Returns null, or { self: boolean, near: boolean, score }.
  check(key, userId, now) {
    this.entries = this.entries.filter((e) => now - e.at <= this.windowMs);
    let best = null;
    for (const e of this.entries) {
      const exact = e.key === key;
      // Short texts must match exactly: "gg" vs "go" is not a near duplicate.
      const score = exact ? 1 : key.length >= 8 && e.key.length >= 8 ? similarity(key, e.key) : 0;
      if (score >= this.threshold) {
        const hit = { self: e.userId === userId, near: !exact, score };
        if (!best || (hit.self && !best.self)) best = hit;
      }
    }
    return best;
  }

  record(key, userId, now, id = null) {
    this.entries.push({ key, userId, at: now, id });
    if (this.entries.length > this.maxEntries) this.entries.shift();
  }

  forget(id) {
    if (id != null) this.entries = this.entries.filter((e) => e.id !== id);
  }
}
