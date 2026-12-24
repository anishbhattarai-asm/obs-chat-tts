// Runs every check on a chat message before any TTS request is made.
// Each check is wrapped: if one throws, the message is not spoken
// (reason check_error). The order is cheapest and most decisive first.
// Only a message that passes every check is remembered for duplicates and
// counted for rate limits; if it is dropped later without being spoken,
// release() forgets it again.
import { stripControl } from "./normalize.js";
import { findLink, findEmail, findPhone, contentKind, cleanForSpeech, dupKey, DuplicateTracker } from "./spam.js";
import { detectLanguage } from "./language.js";
import { gurmukhiToDevanagari } from "./normalize.js";
import { convertLine } from "./translit.js";
import { RateLimiter, Mutes, Strikes } from "./ratelimit.js";
import { chooseName, nameFrame, pickScript } from "../names.js";

const NO_REGULARS = { get: () => null };

const HARD_CAP = 500;

// Rough speech length before synthesis, from measured clips:
// about 1.2 s of fixed overhead plus 0.083 s per character at speed 1.0.
export function estimateSpeechSec(text, speed) {
  return (1.2 + 0.083 * [...text].length) / speed;
}

export class Moderator {
  // markers: Map(language code -> Map(word -> weight)), from the files named
  // in each language's "markers" setting.
  // regulars: nicknames and "never say this name", by channel ID (names.js).
  constructor({ config, wordFilter, markers = new Map(), blockedUsers = [], allowedUsers = [], regulars = NO_REGULARS, log = console }) {
    this.wordFilter = wordFilter;
    this.regulars = regulars;
    this.log = log;
    this.mutes = new Mutes();
    this.rates = new RateLimiter(config);
    this.strikes = new Strikes(config);
    this.dups = new DuplicateTracker({ windowMs: config.duplicates.windowSec * 1000, similarity: config.duplicates.similarity });
    this.markersByCode = new Map(markers);
    this.setBlockedUsers(blockedUsers);
    this.setAllowedUsers(allowedUsers);
    this.configure(config);
  }

  configure(config) {
    this.cfg = config;
    this.rates.configure(config);
    this.strikes.configure(config);
    this.dups.configure({ windowMs: config.duplicates.windowSec * 1000, similarity: config.duplicates.similarity });
  }

  setMarkers(code, map) { this.markersByCode.set(code, map); }
  clearMarkers() { this.markersByCode.clear(); }
  setBlockedUsers(lines) { this.blockedUsers = new Set(lines.map((l) => l.trim().toLowerCase())); }
  setAllowedUsers(lines) { this.allowedUsers = new Set(lines.map((l) => l.trim().toLowerCase())); }

  inList(set, msg) {
    return set.has(String(msg.userId).toLowerCase()) || set.has(String(msg.user).toLowerCase()) || set.has(String(msg.user).toLowerCase().replace(/^@/, ""));
  }

  permitted(msg) {
    if (msg.isOwner) return true;
    switch (this.cfg.whoCanTrigger) {
      case "mods": return !!msg.isModerator;
      case "members": return !!(msg.isModerator || msg.isMember);
      case "allowlist": return this.inList(this.allowedUsers, msg);
      default: return true;
    }
  }

  // Gurmukhi is converted to Devanagari unless a pa-IN voice is in use (the
  // Hindi voices give no audio for Gurmukhi). Roman text is converted to
  // Devanagari only for a language with romanToDevanagari: true.
  prepareSpeech(text, lang, voice) {
    let out = text;
    if (!/^pa-/i.test(voice)) out = gurmukhiToDevanagari(out);
    const conf = this.cfg.languages.find((l) => l.code === lang);
    if (conf?.romanToDevanagari) out = convertLine(out, lang === "pa" ? "pa" : "hi");
    return out;
  }

  // The words said around the message, such as "Ravi says, hello bro".
  // An offensive or unspeakable YouTube name becomes "Someone"; the message
  // is still read. nickname: try this instead of the saved one (Test button).
  // nameSec: the rough length of those extra words, which does not count
  // against maxSpeechSec.
  withName({ userId, user, clean, message, lang, voice }, { nickname = null } = {}) {
    const n = this.cfg.names;
    const convert = (s) => this.prepareSpeech(s, lang, voice);
    const choice = chooseName({ msg: { userId, user }, mode: n.mode, regulars: this.regulars, wordFilter: this.wordFilter, maxChars: n.maxChars, nickname, convert });
    const frame = nameFrame(choice, n.say[pickScript(clean, n.say)] ?? n.say.Latin);
    if (!frame) return { text: message, name: null, nameSource: choice.source, nameSec: 0 };
    const [before, after] = frame.map(convert);
    return { text: `${before}${message}${after}`, name: choice.name, nameSource: choice.source, nameReason: choice.reason, nameSec: (0.083 * [...(before + after)].length) / this.cfg.speed };
  }

  // now: corrected clock in ms. voiceFor(lang) picks the voice.
  // Returns { ok: true, item } or { ok: false, reason, detail, mutedUntil? }.
  check(msg, now, voiceFor = () => "hi-IN-MadhurNeural") {
    const cfg = this.cfg;
    const ctx = { text: stripControl(msg.text ?? "").trim(), user: stripControl(msg.user ?? "").trim() };
    const staff = !!(msg.isOwner || msg.isModerator);
    const steps = [
      ["hard_cap", () => ([...ctx.text].length > HARD_CAP ? { reason: "too_long_chars", detail: `${[...ctx.text].length} characters` } : null)],
      ["tts_only", () => {
        if (!cfg.ttsOnly.enabled) return null;
        const p = cfg.ttsOnly.prefix.toLowerCase();
        const t = ctx.text;
        if (t.toLowerCase().startsWith(p) && (t.length === p.length || /\s/.test(t[p.length]))) { ctx.text = t.slice(p.length).trim(); return null; }
        return { reason: "no_prefix", detail: `does not start with ${cfg.ttsOnly.prefix}` };
      }],
      ["permission", () => (this.permitted(msg) ? null : { reason: "not_permitted", detail: `mode ${cfg.whoCanTrigger}` })],
      ["user_blocklist", () => (!msg.isOwner && this.inList(this.blockedUsers, msg) ? { reason: "user_blocked", detail: "in blocked-users.txt" } : null)],
      ["mute", () => { const m = this.mutes.isMuted(msg.userId, now) ?? this.mutes.isMuted(`name:${String(msg.user).toLowerCase()}`, now); return m ? { reason: "user_muted", detail: `${Math.ceil((m.until - now) / 1000)} s left${m.by ? ` (${m.by})` : ""}` } : null; }],
      ["link", () => { const m = findLink(ctx.text); return m ? { reason: "link", detail: m } : null; }],
      ["email", () => { const m = findEmail(ctx.text); return m ? { reason: "email", detail: m } : null; }],
      ["phone", () => { const m = findPhone(ctx.text); return m ? { reason: "phone", detail: m } : null; }],
      ["words", () => { const r = this.wordFilter.check(ctx.text); return r.blocked ? { reason: "blocked_word", detail: `${r.entry} (${r.how}, matched "${r.match}")` } : null; }],
      ["content", () => { const k = contentKind(ctx.text); return k === "ok" ? null : { reason: k === "empty" ? "symbol_only" : k, detail: "" }; }],
      ["speech_text", () => {
        ctx.clean = cleanForSpeech(ctx.text);
        if (!ctx.clean || contentKind(ctx.clean) !== "ok") return { reason: "symbol_only", detail: "nothing left to say" };
        ctx.lang = detectLanguage(ctx.clean, cfg.languages, this.markersByCode);
        ctx.voice = voiceFor(ctx.lang.lang);
        ctx.spoken = this.prepareSpeech(ctx.clean, ctx.lang.lang, ctx.voice);
        return null;
      }],
      // Every script version that exists is checked: the original above,
      // plus the cleaned and converted text that would actually be spoken.
      ["words_spoken", () => {
        for (const v of new Set([ctx.clean, ctx.spoken])) {
          const r = this.wordFilter.check(v);
          if (r.blocked) return { reason: "blocked_word", detail: `${r.entry} (${r.how} in the spoken text, matched "${r.match}")` };
        }
        return null;
      }],
      ["length", () => {
        const chars = [...ctx.clean].length;
        if (chars > cfg.maxChars) return { reason: "too_long_chars", detail: `${chars} > ${cfg.maxChars}` };
        const words = ctx.clean.split(/\s+/).length;
        if (words > cfg.maxWords) return { reason: "too_long_words", detail: `${words} > ${cfg.maxWords}` };
        // Only clearly long text is skipped here; the real audio length is
        // checked again after synthesis.
        const est = estimateSpeechSec(ctx.spoken, cfg.speed);
        if (est > cfg.maxSpeechSec * 1.25) return { reason: "too_long_speech", detail: `about ${est.toFixed(1)} s > ${cfg.maxSpeechSec} s` };
        return null;
      }],
      ["duplicate", () => {
        ctx.dupKey = dupKey(ctx.clean);
        const hit = this.dups.check(ctx.dupKey, msg.userId, now);
        if (!hit) return null;
        return { reason: hit.self ? "duplicate_self" : "duplicate_other", detail: hit.near ? `near duplicate (${Math.round(hit.score * 100)}%)` : "same text" };
      }],
      ["user_rate", () => {
        if (staff && cfg.staffBypassRateLimits) return null;
        // Nicknamed regulars may get a shorter gap (off by default).
        const reg = cfg.perUser.regulars.enabled && this.regulars.get(msg.userId)?.nickname;
        return this.rates.checkUser(msg.userId, now, reg ? cfg.perUser.regulars.minIntervalSec * 1000 : undefined);
      }],
      ["global_rate", () => (staff && cfg.staffBypassRateLimits ? null : this.rates.checkGlobal(now))],
    ];

    for (const [name, fn] of steps) {
      let verdict;
      try {
        verdict = fn();
      } catch (e) {
        verdict = { reason: "check_error", detail: `${name}: ${e.message}` };
      }
      if (verdict) {
        const out = { ok: false, step: name, ...verdict };
        if (!staff) {
          const until = this.strikes.add(msg.userId, verdict.reason, now);
          if (until) {
            this.mutes.mute(msg.userId, until, { by: "auto", name: msg.user });
            out.mutedUntil = until;
          }
        }
        return out;
      }
    }

    this.dups.record(ctx.dupKey, msg.userId, now, msg.id);
    this.rates.record(msg.userId, now);
    const base = { userId: msg.userId, user: ctx.user, clean: ctx.clean, message: ctx.spoken, lang: ctx.lang.lang, voice: ctx.voice };
    return {
      ok: true,
      item: {
        id: msg.id,
        userId: msg.userId,
        user: msg.user,
        original: msg.text,
        clean: ctx.clean,
        message: ctx.spoken,
        ...this.withName(base),
        lang: ctx.lang.lang,
        langReason: ctx.lang.reason,
        voice: ctx.voice,
        publishedAt: msg.publishedAt,
        staff,
        acceptedAt: now,
      },
    };
  }

  // An accepted message left without being spoken (queue full, expired,
  // voice failure, removed and so on): a retry of it is not a duplicate, and
  // it gives back its place in the rate limits.
  release(item) {
    this.dups.forget(item.id);
    if (item.acceptedAt != null) this.rates.release(item.userId, item.acceptedAt);
  }
}
