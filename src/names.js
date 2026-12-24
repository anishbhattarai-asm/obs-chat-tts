// Which name to say before a message, and the list of regulars.
//   mode "all":      a regular's nickname, otherwise the cleaned YouTube name
//   mode "regulars": only regulars' nicknames; others are read without a name
//   mode "off":      never a name
// A YouTube name that fails the word filter, has nothing speakable left after
// cleaning, or is marked "never say" is replaced by "Someone" (the template's
// "someone" form); the message itself is still read if it is clean.
import { stripInvisible, stripControl, plainSmallCaps } from "./moderation/normalize.js";
import { scriptCounts } from "./moderation/language.js";
import { writeJsonAtomic, readJson } from "./util/atomic.js";

export const NAME_MODES = ["all", "regulars", "off"];
export const NICKNAME_MAX = 30;
// Channel IDs as chat gives them (fake chat uses shorter ones).
export const USER_ID = /^UC[\w-]{10,40}$/;

const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{1F1E6}-\u{1F1FF}\u20E3\uFE0F\u200D]/gu;

// Keep the name close to the original; only drop what cannot be spoken well:
// @, underscores and other symbols, emoji, and long trailing numbers (3 or
// more digits). "@ravi_gamer_4821" becomes "ravi gamer".
export function cleanName(raw, maxChars = 20) {
  let s = plainSmallCaps(stripInvisible(stripControl(String(raw ?? ""))).normalize("NFKC"));
  // YouTube's automatic handles ("@user-xk9fw2lq1z") are not a name anyone chose.
  if (/^@?user-[a-z0-9]{6,}$/i.test(s.trim())) return "";
  s = s.replace(EMOJI, " ").replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ");
  s = s.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2"); // RaviGamer -> Ravi Gamer
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(/(\p{L}[\p{L}\p{M}]*)\s*\p{N}{3,}$/u, "$1").replace(/\s+\p{N}{3,}$/u, "").trim();
  if ([...s].length > maxChars) {
    const cut = [...s].slice(0, maxChars).join("");
    const atSpace = cut.lastIndexOf(" ");
    s = (atSpace >= Math.floor(maxChars / 2) ? cut.slice(0, atSpace) : cut).trim();
  }
  return /[\p{L}\p{N}]/u.test(s) ? s : "";
}

// Nicknames are typed by the streamer: one line, 1 to 30 characters.
export function validNickname(s) {
  return typeof s === "string" && s.trim().length > 0 && [...s.trim()].length <= NICKNAME_MAX && !/[\u0000-\u001F\u007F-\u009F]/.test(s);
}

// The template set for the writing system most of the message is in.
export function pickScript(text, say) {
  const counts = Object.entries(scriptCounts(text)).filter(([s]) => say[s]);
  counts.sort((a, b) => b[1] - a[1] || (a[0] === "Latin") - (b[0] === "Latin"));
  return counts[0]?.[0] ?? "Latin";
}

// Returns { name, source, reason }: source is nickname, youtube, someone or
// none; name is null for someone and none. convert(text) is the same
// conversion the message gets (Gurmukhi to Devanagari and so on): the
// converted name must pass the word filter too. nickname, when given, is
// tried instead of the saved one (the Test button in the edit form).
export function chooseName({ msg, mode, regulars, wordFilter, maxChars = 20, nickname = null, convert = (s) => s }) {
  if (mode === "off") return { name: null, source: "none" };
  const reg = msg.userId ? regulars?.get(msg.userId) : null;
  if (reg?.neverSay && nickname == null) return { name: null, source: "someone", reason: "marked never say" };
  const nick = nickname ?? reg?.nickname;
  if (nick) return { name: nick.trim(), source: "nickname" };
  if (mode === "regulars") return { name: null, source: "none" };
  const cleaned = cleanName(msg.user, maxChars);
  if (!cleaned) return { name: null, source: "someone", reason: "nothing speakable in the name" };
  for (const v of new Set([String(msg.user ?? ""), cleaned, convert(cleaned)])) {
    const r = wordFilter.check(v, { username: true });
    if (r.blocked) return { name: null, source: "someone", reason: `name failed the word filter (${r.entry})` };
  }
  return { name: cleaned, source: "youtube" };
}

// The text before and after the message, or null when no name is said.
export function nameFrame(choice, entry) {
  if (choice.source === "none" || !entry) return null;
  const t = choice.source === "someone" ? entry.someone : entry.name.replace("{name}", () => choice.name);
  const i = t.indexOf("{message}");
  return [t.slice(0, i), t.slice(i + "{message}".length)];
}

// Regulars, saved in data/regulars.json: channel ID, YouTube name, handle,
// nickname, and "never say this name".
export class Regulars {
  constructor({ path = null, log = console } = {}) {
    this.path = path;
    this.log = log;
    this.map = new Map();
    const saved = path ? readJson(path) : null;
    for (const r of saved?.regulars ?? []) if (USER_ID.test(r?.channelId ?? "")) this.map.set(r.channelId, r);
  }

  get(channelId) { return this.map.get(channelId) ?? null; }
  byHandle(h) { const n = String(h).toLowerCase(); return [...this.map.values()].find((r) => r.handle && r.handle.toLowerCase() === n) ?? null; }
  list() { return [...this.map.values()].sort((a, b) => (a.nickname || a.name || "").localeCompare(b.nickname || b.name || "")); }

  // Returns the saved entry, or null when nothing is left to save (no
  // nickname and not "never say"), in which case the entry is removed.
  upsert(entry) {
    const old = this.map.get(entry.channelId) ?? { channelId: entry.channelId, addedAt: Date.now() };
    const next = { ...old, ...entry, updatedAt: Date.now() };
    if (entry.name || entry.handle) next.nameSeenAt = Date.now();
    for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === "" || next[k] === false) delete next[k];
    if (!next.nickname && !next.neverSay) {
      this.remove(entry.channelId);
      return null;
    }
    this.map.set(entry.channelId, next);
    this.save();
    return next;
  }

  remove(channelId) {
    const had = this.map.delete(channelId);
    if (had) this.save();
    return had;
  }

  // Keeps the stored YouTube name current when a regular chats (saved when
  // it changed, or once a day to note that it was seen).
  seen(channelId, name) {
    const r = this.map.get(channelId);
    if (!r || !name) return;
    const stale = Date.now() - (r.nameSeenAt ?? 0) > 24 * 3600 * 1000;
    if (r.name !== name || stale) {
      r.name = name;
      r.nameSeenAt = Date.now();
      this.save();
    }
  }

  // YouTube names and handles not seen for maxAgeMs are forgotten (YouTube
  // API data is kept at most 30 days). The channel ID, nickname and "never
  // say" stay: they are your own settings. Returns how many were forgotten.
  forgetOldNames(maxAgeMs, now = Date.now()) {
    let n = 0;
    for (const r of this.map.values()) {
      if (!r.name && !r.handle) continue;
      if (now - (r.nameSeenAt ?? r.updatedAt ?? r.addedAt ?? 0) <= maxAgeMs) continue;
      delete r.name;
      delete r.handle;
      delete r.nameSeenAt;
      n++;
    }
    if (n) this.save();
    return n;
  }

  save() {
    if (!this.path) return;
    try {
      writeJsonAtomic(this.path, { regulars: [...this.map.values()] });
    } catch (e) {
      this.log.warn(`could not save regulars.json: ${e.message}`);
    }
  }
}

// How many messages each recent chatter has sent since the app started, so
// regulars are easy to spot. Memory only, at most 300 people.
export class Chatters {
  constructor(max = 300) { this.max = max; this.map = new Map(); }

  seen(msg) {
    if (!msg.userId || String(msg.id ?? "").startsWith("test-")) return;
    const c = this.map.get(msg.userId) ?? { channelId: msg.userId, name: msg.user, count: 0 };
    c.count++;
    c.name = msg.user || c.name;
    c.lastSeen = Date.now();
    this.map.delete(msg.userId);
    this.map.set(msg.userId, c);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }

  get(channelId) { return this.map.get(channelId) ?? null; }
  byName(name) {
    const n = String(name).toLowerCase().replace(/^@/, "");
    return [...this.map.values()].find((c) => String(c.name).toLowerCase().replace(/^@/, "") === n) ?? null;
  }
  top(n = 40) { return [...this.map.values()].sort((a, b) => b.count - a.count || b.lastSeen - a.lastSeen).slice(0, n); }
}
