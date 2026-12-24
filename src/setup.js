// Setup and Settings pages: the user's config.json, the API key, the
// first-run state, and settings export and import.
//
// The API key is written to the user folder's .env and never returned to a
// page, logged, or included in an export.
import { readFileSync, existsSync, writeFileSync, renameSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULTS, merge, validate, upgradeLegacy } from "./config.js";
import { readEnv, redact } from "./util/env.js";
import { writeJsonAtomic, readJson } from "./util/atomic.js";
import { parseList } from "./util/listfile.js";

// The user's own config.json as written (not merged with the defaults).
export function readUserConfig(path) {
  if (!existsSync(path)) return {};
  const raw = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

// Deep merge for a patch: objects merge, arrays and values replace, and
// null removes a key (back to the default).
export function applyPatch(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (v === null) delete out[k];
    else if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) out[k] = applyPatch(out[k], v);
    else out[k] = v;
  }
  return out;
}

// Saves a change to config.json if the result is valid. Returns { ok } or
// { ok: false, error }. The app picks the change up by watching the file.
export function patchUserConfig(path, patch) {
  let raw;
  try {
    raw = readUserConfig(path);
  } catch (e) {
    return { ok: false, error: `config.json could not be read (${e.message}); fix or delete it first` };
  }
  const next = applyPatch(raw, patch);
  const errs = validate(merge(DEFAULTS, upgradeLegacy(next)));
  if (errs.length) return { ok: false, error: errs.join("; ") };
  writeFileAtomic(path, `${JSON.stringify(next, null, 2)}\n`);
  return { ok: true };
}

export function writeFileAtomic(path, text) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, path);
}

// First-run state: setup.json { agreedAt, done, keyCheckedAt }.
export function readSetup(path) { return readJson(path) ?? {}; }
export function writeSetup(path, change) {
  const next = { ...readSetup(path), ...change };
  writeJsonAtomic(path, next);
  return next;
}

// API key

export const KEY_SHAPE = /^[A-Za-z0-9_-]{30,60}$/;

export function keySaved(envPath) {
  return !!readEnv(envPath).YOUTUBE_API_KEY;
}

// Writes the key into .env, keeping any other lines.
export function saveKey(envPath, key) {
  const lines = existsSync(envPath) ? readFileSync(envPath, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() && !/^\s*(export\s+)?YOUTUBE_API_KEY\s*=/.test(l)) : [];
  if (key) lines.push(`YOUTUBE_API_KEY=${key}`);
  writeFileAtomic(envPath, lines.length ? `${lines.join("\n")}\n` : "");
}

// Plain explanations for what Google answers.
function explainKeyError(status, body) {
  const err = body?.error ?? {};
  const reasons = [...(err.errors ?? []).map((e) => e.reason), ...(err.details ?? []).map((d) => d.reason)].filter(Boolean).join(" ");
  const msg = String(err.message ?? "");
  if (/keyInvalid|API_KEY_INVALID/i.test(reasons) || /API key not valid/i.test(msg)) return { code: "invalid", error: "Google says this key is not valid. Copy it again from Google Cloud (APIs & Services, Credentials) and paste the whole key." };
  if (/accessNotConfigured|SERVICE_DISABLED/i.test(reasons) || /has not been used|is disabled/i.test(msg)) return { code: "api_off", error: "The YouTube Data API v3 is not turned on for this key's project. In Google Cloud open APIs & Services, Library, YouTube Data API v3, press Enable, wait a minute, then check again." };
  if (/API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED|API_KEY_ANDROID_APP_BLOCKED|API_KEY_IOS_APP_BLOCKED/i.test(reasons) || /referer|referrer|IP address/i.test(msg)) return { code: "app_restricted", error: "This key only works for certain websites, IP addresses or apps. In Credentials, open the key and set Application restrictions to None. The key stays on your PC." };
  if (/API_KEY_SERVICE_BLOCKED/i.test(reasons) || /requests to this API .* are blocked/i.test(msg)) return { code: "api_restricted", error: "This key is limited to other APIs. In Credentials, open the key, and under API restrictions allow YouTube Data API v3 (or choose Don't restrict key)." };
  if (/quotaExceeded|dailyLimitExceeded|RATE_LIMIT_EXCEEDED/i.test(reasons) || status === 429) return { code: "quota", error: "This key's daily YouTube quota is used up. It resets at midnight Pacific time; try again then." };
  return { code: "other", error: `Google answered with an error (HTTP ${status}): ${msg.slice(0, 200) || "no details"}` };
}

// One cheap request (i18nLanguages.list, 1 quota unit) to see whether the key
// works for the YouTube Data API. The key goes in a header only.
export async function checkKey(key, { fetchImpl = fetch, quota = null, timeoutMs = 10000 } = {}) {
  if (!key) return { ok: false, code: "missing", error: "Paste your API key first." };
  if (!KEY_SHAPE.test(key)) return { ok: false, code: "shape", error: "That does not look like an API key: it should be one word of letters, numbers, - and _ (about 39 characters, usually starting with AIza)." };
  let res;
  try {
    res = await fetchImpl("https://www.googleapis.com/youtube/v3/i18nLanguages?part=snippet&hl=en", { headers: { "X-Goog-Api-Key": key, Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    return { ok: false, code: "network", error: `Could not reach Google: ${redact(e.message, key)}. Check the internet connection and try again.` };
  }
  quota?.spend?.(1);
  if (res.ok) return { ok: true };
  const body = await res.json().catch(() => null);
  const out = explainKeyError(res.status, body);
  return { ok: false, ...out, error: redact(out.error, key) };
}

// Export and import

export const EXPORT_FORMAT = "obs-chat-tts-settings";

export function exportSettings({ configPath, paths, regulars, version }) {
  const lines = (p) => (existsSync(p) ? parseList(readFileSync(p, "utf8")) : []);
  const config = readUserConfig(configPath);
  delete config.port; // a port is per PC
  return {
    format: EXPORT_FORMAT,
    version,
    exportedAt: new Date().toISOString(),
    note: "Chat TTS settings. The API key is not included.",
    config,
    nicknames: regulars.list().map((r) => ({ channelId: r.channelId, ...(r.nickname ? { nickname: r.nickname } : {}), ...(r.neverSay ? { neverSay: true } : {}) })),
    myBlockedWords: lines(paths.myBlocked),
    myAllowedWords: lines(paths.myAllowed),
    blockedUsers: lines(paths.blockedUsers),
    allowedUsers: lines(paths.allowedUsers),
  };
}

const CHANNEL = /^UC[\w-]{10,40}$/;
const LINE_OK = (s) => typeof s === "string" && s.length > 0 && s.length <= 100 && !/[\r\n]/.test(s);

// Checks an export file. Returns { ok, data } with only the known parts, or
// { ok: false, error }. Nothing is written here.
export function checkImport(data) {
  if (!data || typeof data !== "object" || data.format !== EXPORT_FORMAT) return { ok: false, error: "This is not a Chat TTS settings file." };
  const config = data.config && typeof data.config === "object" && !Array.isArray(data.config) ? { ...data.config } : {};
  delete config.port;
  const errs = validate(merge(DEFAULTS, upgradeLegacy(config)));
  if (errs.length) return { ok: false, error: `The settings in this file are not valid: ${errs.join("; ")}` };
  const list = (v, name) => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > 5000 || !v.every(LINE_OK)) throw new Error(`${name} is not a list of short lines`);
    return v;
  };
  try {
    const nicknames = data.nicknames ?? [];
    if (!Array.isArray(nicknames) || nicknames.length > 5000 || !nicknames.every((n) => n && typeof n === "object" && CHANNEL.test(n.channelId ?? "") && (n.nickname === undefined || LINE_OK(n.nickname)))) throw new Error("nicknames are not valid");
    return {
      ok: true,
      data: {
        config,
        nicknames: nicknames.map((n) => ({ channelId: n.channelId, nickname: n.nickname, neverSay: n.neverSay === true })),
        myBlockedWords: list(data.myBlockedWords, "myBlockedWords"),
        myAllowedWords: list(data.myAllowedWords, "myAllowedWords"),
        blockedUsers: list(data.blockedUsers, "blockedUsers"),
        allowedUsers: list(data.allowedUsers, "allowedUsers"),
      },
    };
  } catch (e) {
    return { ok: false, error: `This file could not be imported: ${e.message}` };
  }
}

// Writes a checked import. The files it replaces are copied to backups\ first.
export function applyImport(d, { configPath, paths, regulars, templates }) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = join(paths.backups, `before-import-${stamp}`);
  mkdirSync(dir, { recursive: true });
  for (const p of [configPath, paths.myBlocked, paths.myAllowed, paths.blockedUsers, paths.allowedUsers, paths.regulars]) {
    if (existsSync(p)) copyFileSync(p, join(dir, p.split(/[\\/]/).pop()));
  }
  const keepPort = readUserConfig(configPath).port;
  writeFileAtomic(configPath, `${JSON.stringify({ ...d.config, ...(keepPort ? { port: keepPort } : {}) }, null, 2)}\n`);
  const writeList = (p, header, entries) => writeFileAtomic(p, `${header}${entries.join("\n")}${entries.length ? "\n" : ""}`);
  writeList(paths.myBlocked, templates.myBlocked, d.myBlockedWords);
  writeList(paths.myAllowed, templates.myAllowed, d.myAllowedWords);
  writeList(paths.blockedUsers, templates.blockedUsers, d.blockedUsers);
  writeList(paths.allowedUsers, templates.allowedUsers, d.allowedUsers);
  for (const n of d.nicknames) regulars.upsert({ channelId: n.channelId, nickname: n.nickname, neverSay: n.neverSay });
  return { backup: dir };
}
