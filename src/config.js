// Loads config.json, fills in defaults, validates every value, and reloads
// when the file changes. A broken edit keeps the last good config.
// The video URL is not here: it is entered on the control page.
import { readFileSync } from "node:fs";
import { onFileChange } from "./util/watch.js";
import { SCRIPTS } from "./moderation/language.js";
import { NAME_MODES } from "./names.js";
import { STRIKE_REASONS } from "./moderation/ratelimit.js";

export const DEFAULTS = {
  port: 8787,
  // One entry per language. "scripts" picks the language by writing system,
  // "markers" (a word list file) picks it for Roman text. See README.
  languages: [
    { code: "hi", name: "Hindi, Hinglish and English", voice: "hi-IN-MadhurNeural", scripts: ["Devanagari"], default: true, romanToDevanagari: false },
    { code: "pa", name: "Punjabi", voice: "hi-IN-MadhurNeural", scripts: ["Gurmukhi"], markers: "punjabi-markers.txt", romanToDevanagari: false },
  ],
  voices: { fallback: "hi-IN-SwaraNeural" },
  speed: 1.1,
  volume: 80,
  maxSpeechSec: 8,
  // Names said before a message: "all" (regulars' nicknames, others' YouTube
  // names), "regulars" (nicknames only) or "off". "say" holds the words for
  // each writing system; the message's script picks one, Latin otherwise.
  names: {
    mode: "all",
    maxChars: 20,
    say: {
      Latin: { name: "{name} says, {message}", someone: "Someone says, {message}" },
      Devanagari: { name: "{name} ने कहा, {message}", someone: "किसी ने कहा, {message}" },
      Gurmukhi: { name: "{name} ਨੇ ਕਿਹਾ, {message}", someone: "ਕਿਸੇ ਨੇ ਕਿਹਾ, {message}" },
    },
  },
  whoCanTrigger: "everyone",
  ttsOnly: { enabled: true, prefix: "!tts" },
  approvalMode: false,
  approval: { maxPending: 20, maxAgeSec: 180 },
  maxChars: 100,
  maxWords: 20,
  // Defaults for a small stream; the control page has "Busy stream" too.
  // regulars: a shorter gap for nicknamed regulars, off by default.
  perUser: { minIntervalSec: 10, maxPerWindow: 20, windowMin: 10, regulars: { enabled: false, minIntervalSec: 5 } },
  global: { maxPerMinute: 8 },
  // maxAgeSec counts from when the app received a message; maxSinceSentSec
  // is the limit since it was sent.
  queue: { maxSize: 3, maxAgeSec: 20, maxSinceSentSec: 40 },
  duplicates: { windowSec: 60, similarity: 0.85 },
  strikes: {
    count: 3,
    windowMin: 10,
    muteMin: 15,
    reasons: ["blocked_word", "link", "phone"],
  },
  staffBypassRateLimits: true,
  // reconnectDelaySec while chat is active; quietDelaySec after quietAfterSec
  // without a message (saves quota).
  chat: { reconnectDelaySec: 5, quietDelaySec: 15, quietAfterSec: 180, method: "auto", listMinIntervalSec: 15, dailyQuota: 10000, quotaWarnPercent: 80 },
  youtube: { channelId: "", autoConnect: true, findMinutes: 3, findIntervalSec: 10 },
  tts: { cacheEntries: 50, idleCloseSec: 30 },
  log: { skipReasons: ["not_permitted", "no_prefix"] },
  // Once a day, asks GitHub whether a newer release exists. Never installs
  // anything.
  updates: { check: true, repo: "anishbhattarai-asm/obs-chat-tts" },
};

const MODES = ["everyone", "members", "mods", "allowlist"];
const VOICE = /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z]+Neural$/;

export function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) {
    if (k.startsWith("_")) continue; // "_comment" keys are notes for humans
    const b = base[k];
    out[k] = v && typeof v === "object" && !Array.isArray(v) && b && typeof b === "object" && !Array.isArray(b) ? merge(b, v) : v;
  }
  return out;
}

// Returns a list of problems; empty means the config is usable.
export function validate(c) {
  const errs = [];
  const num = (path, v, min, max) => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) errs.push(`${path} must be a number from ${min} to ${max}`);
  };
  const bool = (path, v) => { if (typeof v !== "boolean") errs.push(`${path} must be true or false`); };

  num("port", c.port, 1024, 65535);
  // Voice names go into SSML, so only the Edge voice name shape is allowed.
  if (typeof c.voices?.fallback !== "string" || !VOICE.test(c.voices.fallback)) errs.push("voices.fallback must look like hi-IN-SwaraNeural");
  if (!Array.isArray(c.languages) || c.languages.length < 1 || c.languages.length > 30) errs.push("languages must be a list of 1 to 30 entries");
  else {
    const codes = new Set();
    c.languages.forEach((l, i) => {
      const at = `languages[${i}]`;
      if (!l || typeof l !== "object") return errs.push(`${at} must be an object`);
      if (typeof l.code !== "string" || !/^[a-z]{2,8}$/.test(l.code)) errs.push(`${at}.code must be a short lower-case code like hi or ta`);
      else if (codes.has(l.code)) errs.push(`${at}.code ${l.code} is listed twice`);
      codes.add(l.code);
      if (typeof l.voice !== "string" || !VOICE.test(l.voice)) errs.push(`${at}.voice must look like ta-IN-PallaviNeural`);
      if (l.scripts !== undefined && (!Array.isArray(l.scripts) || !l.scripts.every((x) => SCRIPTS.includes(x)))) errs.push(`${at}.scripts may only contain: ${SCRIPTS.join(", ")}`);
      if (l.markers !== undefined && (typeof l.markers !== "string" || !/^[\w.-]+\.txt$/.test(l.markers))) errs.push(`${at}.markers must be a .txt file name in the app folder`);
      for (const k of ["default", "romanToDevanagari"]) if (l[k] !== undefined && typeof l[k] !== "boolean") errs.push(`${at}.${k} must be true or false`);
    });
    if (c.languages.filter((l) => l?.default).length > 1) errs.push("only one language may have default: true");
  }
  num("speed", c.speed, 0.5, 2);
  num("volume", c.volume, 0, 100);
  num("maxSpeechSec", c.maxSpeechSec, 1, 60);
  if (!NAME_MODES.includes(c.names?.mode)) errs.push(`names.mode must be one of ${NAME_MODES.join(", ")}`);
  num("names.maxChars", c.names?.maxChars, 5, 50);
  if (!c.names?.say || typeof c.names.say !== "object" || !c.names.say.Latin) errs.push("names.say must have at least a Latin entry");
  else {
    for (const [script, e] of Object.entries(c.names.say)) {
      const at = `names.say.${script}`;
      if (!SCRIPTS.includes(script)) errs.push(`${at}: ${script} is not one of ${SCRIPTS.join(", ")}`);
      const ok = (t, needsName) => typeof t === "string" && t.length <= 120 && t.split("{message}").length === 2 && (needsName ? t.split("{name}").length === 2 : !t.includes("{name}"));
      if (!ok(e?.name, true)) errs.push(`${at}.name must contain {name} and {message} once each`);
      if (!ok(e?.someone, false)) errs.push(`${at}.someone must contain {message} once, and no {name}`);
    }
  }
  if (!MODES.includes(c.whoCanTrigger)) errs.push(`whoCanTrigger must be one of ${MODES.join(", ")}`);
  bool("ttsOnly.enabled", c.ttsOnly?.enabled);
  if (typeof c.ttsOnly?.prefix !== "string" || !/^\S{1,20}$/.test(c.ttsOnly.prefix)) errs.push("ttsOnly.prefix must be 1 to 20 characters with no spaces");
  bool("approvalMode", c.approvalMode);
  num("approval.maxPending", c.approval?.maxPending, 1, 200);
  num("approval.maxAgeSec", c.approval?.maxAgeSec, 10, 3600);
  num("maxChars", c.maxChars, 5, 500);
  num("maxWords", c.maxWords, 1, 100);
  num("perUser.minIntervalSec", c.perUser?.minIntervalSec, 0, 3600);
  num("perUser.maxPerWindow", c.perUser?.maxPerWindow, 1, 1000);
  num("perUser.windowMin", c.perUser?.windowMin, 1, 1440);
  bool("perUser.regulars.enabled", c.perUser?.regulars?.enabled);
  num("perUser.regulars.minIntervalSec", c.perUser?.regulars?.minIntervalSec, 0, 3600);
  num("global.maxPerMinute", c.global?.maxPerMinute, 1, 120);
  num("queue.maxSize", c.queue?.maxSize, 1, 100);
  num("queue.maxAgeSec", c.queue?.maxAgeSec, 5, 3600);
  num("queue.maxSinceSentSec", c.queue?.maxSinceSentSec, 5, 3600);
  if (c.queue?.maxSinceSentSec < c.queue?.maxAgeSec) errs.push("queue.maxSinceSentSec must be at least queue.maxAgeSec");
  num("duplicates.windowSec", c.duplicates?.windowSec, 0, 3600);
  num("duplicates.similarity", c.duplicates?.similarity, 0.5, 1);
  num("strikes.count", c.strikes?.count, 1, 100);
  num("strikes.windowMin", c.strikes?.windowMin, 1, 1440);
  num("strikes.muteMin", c.strikes?.muteMin, 1, 1440);
  if (!Array.isArray(c.strikes?.reasons) || !c.strikes.reasons.every((r) => STRIKE_REASONS.includes(r))) errs.push(`strikes.reasons may only list ${STRIKE_REASONS.join(", ")}`);
  bool("staffBypassRateLimits", c.staffBypassRateLimits);
  num("chat.reconnectDelaySec", c.chat?.reconnectDelaySec, 1, 300);
  num("chat.quietDelaySec", c.chat?.quietDelaySec, 1, 300);
  num("chat.quietAfterSec", c.chat?.quietAfterSec, 10, 3600);
  if (!["auto", "stream", "list"].includes(c.chat?.method)) errs.push("chat.method must be auto, stream or list");
  num("chat.listMinIntervalSec", c.chat?.listMinIntervalSec, 1, 600);
  num("chat.dailyQuota", c.chat?.dailyQuota, 100, 10000000);
  num("chat.quotaWarnPercent", c.chat?.quotaWarnPercent, 1, 100);
  if (typeof c.youtube?.channelId !== "string" || (c.youtube.channelId && !/^UC[A-Za-z0-9_-]{22}$/.test(c.youtube.channelId))) errs.push("youtube.channelId must be empty or a channel ID (UC followed by 22 letters, numbers, - or _)");
  bool("youtube.autoConnect", c.youtube?.autoConnect);
  num("youtube.findMinutes", c.youtube?.findMinutes, 0.5, 60);
  num("youtube.findIntervalSec", c.youtube?.findIntervalSec, 5, 300);
  num("tts.cacheEntries", c.tts?.cacheEntries, 0, 1000);
  num("tts.idleCloseSec", c.tts?.idleCloseSec, 5, 3600);
  if (!Array.isArray(c.log?.skipReasons)) errs.push("log.skipReasons must be a list");
  bool("updates.check", c.updates?.check);
  if (typeof c.updates?.repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(c.updates.repo)) errs.push("updates.repo must look like owner/repo");
  return errs;
}

// Configs written before the languages list existed keep working. The old
// readUsernames and usernameTemplate settings were replaced by "names".
export function upgradeLegacy(raw) {
  if ("readUsernames" in raw || "usernameTemplate" in raw) {
    raw = { ...raw };
    delete raw.readUsernames;
    delete raw.usernameTemplate;
  }
  // Strikes once also counted duplicates and long messages; those reasons
  // are dropped from older configs.
  if (Array.isArray(raw.strikes?.reasons) && raw.strikes.reasons.some((r) => !STRIKE_REASONS.includes(r))) {
    raw = { ...raw, strikes: { ...raw.strikes, reasons: raw.strikes.reasons.filter((r) => STRIKE_REASONS.includes(r)) } };
  }
  if (raw.languages || !(raw.voices?.hindi || raw.voices?.punjabi || raw.romanToDevanagari)) return raw;
  const [hi, pa] = DEFAULTS.languages;
  const out = { ...raw, languages: [
    { ...hi, voice: raw.voices?.hindi ?? hi.voice, romanToDevanagari: !!raw.romanToDevanagari?.hindi },
    { ...pa, voice: raw.voices?.punjabi ?? pa.voice, romanToDevanagari: !!raw.romanToDevanagari?.punjabi },
  ] };
  delete out.romanToDevanagari;
  if (out.voices) out.voices = { fallback: out.voices.fallback ?? DEFAULTS.voices.fallback };
  return out;
}

export function loadConfig(path) {
  const raw = upgradeLegacy(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
  const cfg = merge(DEFAULTS, raw);
  const errs = validate(cfg);
  if (errs.length) throw new Error(`config.json: ${errs.join("; ")}`);
  return cfg;
}

// Calls onChange(newConfig) after each valid edit; logs and ignores bad ones.
export function watchConfig(path, onChange, log = console) {
  return onFileChange(path, () => {
    try {
      onChange(loadConfig(path));
      log.info("config.json reloaded");
    } catch (e) {
      log.warn(`config.json not reloaded, keeping the previous settings: ${e.message}`);
    }
  });
}
