// Entry point.
//   npm start            real YouTube chat (video URL from the control page,
//                        or found automatically when OBS starts streaming)
//   npm run fake         fake chat, a message every few seconds
//   npm run fake-spam    fake chat, the 200 messages in 30 s spam test
// Options used by the OBS script: --started-by=obs --obs-pid=N --data-dir=PATH
import os from "node:os";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync, statSync, renameSync, unlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { loadConfig, watchConfig, validate } from "./config.js";
import { PRESETS, limitValues, cleanLimits, withLimits, presetOf } from "./limits.js";
import { ListFile } from "./util/listfile.js";
import { JsonLog } from "./util/jsonlog.js";
import { readEnv } from "./util/env.js";
import { writeJsonAtomic, readJson } from "./util/atomic.js";
import { onFileChange } from "./util/watch.js";
import { WordFilter } from "./moderation/wordfilter.js";
import { parseMarkers } from "./moderation/language.js";
import { Moderator } from "./moderation/moderator.js";
import { EdgeTts } from "./tts/edge.js";
import { Engine } from "./engine.js";
import { createServer } from "./server.js";
import { ServerClock } from "./chat/clock.js";
import { QuotaTracker } from "./chat/quota.js";
import { YouTubeChat, parseVideoId, chatEvent } from "./chat/youtube.js";
import { StreamFinder } from "./chat/finder.js";
import { FakeChat, makeMessage } from "./chat/fake.js";
import { parseChannelRef, lookupChannel } from "./chat/channel.js";
import { Regulars, chooseName, validNickname, NICKNAME_MAX, USER_ID } from "./names.js";
import { parseArgs, pidAlive, decideStartup, watchObs, EXIT } from "./lifecycle.js";
import { join } from "node:path";
import { userPaths, seedUserFolder, TEMPLATES } from "./paths.js";
import { readUserConfig, patchUserConfig, readSetup, writeSetup, keySaved, saveKey, checkKey, exportSettings, checkImport, applyImport, KEY_SHAPE } from "./setup.js";
import { LANGUAGE_PRESETS, buildLanguages, voicesFor, presetByCode } from "./languages.js";
import { UpdateChecker } from "./updates.js";
import { pruneAll, MAX_AGE_DAYS } from "./retention.js";
import { installFolder, folderWarning } from "./location.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const { fakeMode, demo, configPath, startedBy, obsPid, dataDir, logsDir, port: portArg } = parseArgs(process.argv.slice(2), root);
mkdirSync(dataDir, { recursive: true });
mkdirSync(logsDir, { recursive: true });
const VERSION = JSON.parse(readFileSync(`${root}package.json`, "utf8")).version;
// The user folder: key, settings, nicknames, own word lists, logs.
const P = userPaths(dataDir);
seedUserFolder(P, { configPath });
if (demo) seedDemo();
const startedAt = Date.now();

// Logging: the console, plus logs/app.log when OBS started the app (there is
// no console window then). app.log is capped at 1 MB with one older copy.
const appLogPath = `${logsDir}/app.log`;
const clean = (s) => String(s).replace(/[\u0000-\u001F\u007F-\u009F]/g, " ");
const stamp = () => new Date().toTimeString().slice(0, 8);
function toFile(line) {
  if (startedBy !== "obs") return;
  try {
    if (existsSync(appLogPath) && statSync(appLogPath).size > 1024 * 1024) renameSync(appLogPath, `${appLogPath}.1`);
    appendFileSync(appLogPath, `${new Date().toISOString().slice(0, 10)} ${line}\n`);
  } catch { /* logging must never stop the app */ }
}
const log = {
  info: (m) => { const l = `${stamp()} ${clean(m)}`; console.log(l); toFile(l); },
  warn: (m) => { const l = `${stamp()} warning: ${clean(m)}`; console.warn(l); toFile(l); },
};

// Files shared with the OBS script, always written atomically.
const statusPath = `${dataDir}/status.json`;
const pidPath = `${dataDir}/app.pid`;
const obsPath = `${dataDir}/obs.json`;
// config.json as written, and the settings in use: the same, plus any
// limits chosen on the control page (data/limits.json). Those stay until the
// limits in config.json are edited by hand, which then win.
const limitsPath = `${dataDir}/limits.json`;
let fileConfig = loadConfig(configPath);
let limitsSaved = readJson(limitsPath);
function dropLimits() {
  limitsSaved = null;
  try { unlinkSync(limitsPath); } catch { /* not there */ }
}
function effectiveConfig(fc) {
  const c = limitsApplied(fc);
  return portArg ? { ...c, port: portArg } : c;
}
function limitsApplied(fc) {
  if (!limitsSaved?.values) return fc;
  if (JSON.stringify(limitsSaved.base) !== JSON.stringify(limitValues(fc))) {
    log.info("the limits in config.json were edited; using them instead of the control page's");
    dropLimits();
    return fc;
  }
  const c = withLimits(fc, limitsSaved.values);
  const errs = validate(c);
  if (!errs.length) return c;
  log.warn(`limits.json ignored: ${errs.join("; ")}`);
  return fc;
}
let config = effectiveConfig(fileConfig);
let appState = { state: "starting", detail: "" };
// Declared before anything can call shutdown(): obs.json can already say
// "OBS is closing" when start-up reads it.
let closing = false;
function setAppStatus(state, detail = "") {
  appState = { state, detail };
  try {
    writeJsonAtomic(statusPath, { pid: process.pid, state, detail, port: config.port, startedBy, startedAt, updatedAt: Date.now(), version: VERSION, needsSetup: needsSetup(), update: updateInfo() });
  } catch (e) {
    log.warn(`could not write status.json: ${e.message}`);
  }
}

// A crash is logged and exits with a non-zero code, so the OBS script restarts us.
function crash(e) {
  log.warn(`crashed: ${e?.stack ?? e}`);
  try { setAppStatus("error", String(e?.message ?? e)); } catch { /* best effort */ }
  process.exit(EXIT.CRASH);
}
process.on("uncaughtException", crash);
process.on("unhandledRejection", crash);

// Below normal priority, so games and OBS always win.
try {
  os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL);
} catch (e) {
  log.warn(`could not lower process priority: ${e.message}`);
}

function loadToken(path) {
  if (existsSync(path)) {
    const t = readFileSync(path, "utf8").trim();
    if (/^[a-f0-9]{32}$/.test(t)) return t;
  }
  const t = randomBytes(16).toString("hex");
  writeFileSync(path, t);
  return t;
}
const token = loadToken(`${dataDir}/token.txt`);

// session.json: the video we read chat from, whether we should be connected,
// and whether the URL came from the control page or from auto-connect.
const sessionPath = `${dataDir}/session.json`;
let session = readJson(sessionPath) ?? {};
if (session.videoUrl && session.connected === undefined) session = { ...session, connected: true, source: "manual" };
const saveSession = () => {
  try { writeJsonAtomic(sessionPath, session); } catch (e) { log.warn(`could not save session.json: ${e.message}`); }
};

// Lists, reloaded when saved.
const wordFilter = new WordFilter();
// Word lists: the app's own (app folder, improved by updates) plus your
// additions and exceptions (user folder), merged here.
const blockFile = new ListFile(`${root}blocklist.txt`, { log, onChange: () => applyWords() });
const allowFile = new ListFile(`${root}allowlist.txt`, { log, onChange: () => applyWords() });
const myBlockFile = new ListFile(P.myBlocked, { log, onChange: () => applyWords() });
const myAllowFile = new ListFile(P.myAllowed, { log, onChange: () => applyWords() });
function applyWords() {
  // Without a blocklist the filter stays unloaded and every message fails
  // closed with check_error.
  if (!blockFile.loadedOnce) return log.warn("blocklist.txt not found: nothing will be spoken until it exists");
  wordFilter.setLists([...blockFile.entries, ...myBlockFile.entries], [...allowFile.entries, ...myAllowFile.entries]);
  nameCache.clear();
}
// What the control page shows each chatter will be called; cleared when a
// list, a nickname or the config changes.
const nameCache = new Map();
blockFile.load();
allowFile.load();
myBlockFile.load();
myAllowFile.load();
applyWords();

// Regulars: nicknames and "never say this name", saved in data/regulars.json.
const regulars = new Regulars({ path: `${dataDir}/regulars.json`, log });
const moderator = new Moderator({ config, wordFilter, regulars, log });
const blockedUsersFile = new ListFile(P.blockedUsers, { log, onChange: (e) => moderator.setBlockedUsers(e) });
const allowedUsersFile = new ListFile(P.allowedUsers, { log, onChange: (e) => moderator.setAllowedUsers(e) });
moderator.setBlockedUsers(blockedUsersFile.load());
moderator.setAllowedUsers(allowedUsersFile.load());
const lists = [blockFile, allowFile, myBlockFile, myAllowFile, blockedUsersFile, allowedUsersFile];

// Marker word files, one per language that names one (for Roman text).
let markerFiles = [];
function loadMarkers() {
  for (const f of markerFiles) f.close();
  markerFiles = [];
  moderator.clearMarkers();
  for (const lang of config.languages) {
    if (!lang.markers) continue;
    // A copy in the user folder (a language you added, or your edits) wins.
    const own = join(dataDir, lang.markers);
    const file = new ListFile(existsSync(own) ? own : `${root}${lang.markers}`, { log, onChange: (e) => moderator.setMarkers(lang.code, parseMarkers(e)) });
    moderator.setMarkers(lang.code, parseMarkers(file.load()));
    if (!file.loadedOnce) log.warn(`${lang.markers} (markers for ${lang.code}) not found`);
    file.watch();
    markerFiles.push(file);
  }
}
loadMarkers();

const clock = new ServerClock();
const quota = new QuotaTracker({ path: `${dataDir}/quota.json`, dailyLimit: config.chat.dailyQuota, warnAt: config.chat.quotaWarnPercent / 100, log });
const tts = new EdgeTts({ clock, log, cacheEntries: config.tts.cacheEntries, idleCloseMs: config.tts.idleCloseSec * 1000 });
const engine = new Engine({
  config, moderator, tts, clock, log,
  blockLog: new JsonLog(`${logsDir}/blocked.jsonl`, { log }),
  latencyLog: new JsonLog(`${logsDir}/latency.jsonl`, { log }),
});

// Connection events only: state, error detail, counts. Never chat text or
// usernames. Capped at 1 MB (one older copy kept).
const chatLog = new JsonLog(`${logsDir}/chat.jsonl`, { log, maxBytes: 1024 * 1024 });
// Tests only: CHAT_TTS_YOUTUBE_BASE points chat at a local mock of the
// YouTube API. Loopback addresses only, so the key can never go elsewhere.
const MOCK_BASE = /^http:\/\/127\.0\.0\.1:\d{2,5}\/[\w/]*$/.test(process.env.CHAT_TTS_YOUTUBE_BASE ?? "") ? process.env.CHAT_TTS_YOUTUBE_BASE : null;
if (MOCK_BASE) log.info(`using a mock YouTube API at ${MOCK_BASE}`);
let chat = null;
function startChat() {
  chat?.stop("replaced");
  chat?.removeAllListeners();
  const env = readEnv(P.env); // read on every connect, never printed
  chat = new YouTubeChat({
    apiKey: env.YOUTUBE_API_KEY,
    videoUrl: session.videoUrl,
    reconnectDelaySec: config.chat.reconnectDelaySec,
    quietDelaySec: config.chat.quietDelaySec,
    quietAfterSec: config.chat.quietAfterSec,
    ...(MOCK_BASE ? { base: MOCK_BASE } : {}),
    method: config.chat.method,
    listMinIntervalSec: config.chat.listMinIntervalSec,
    quota, clock, log,
    startedAt: Date.now(), // anything published before this is history
  });
  chat.on("message", (m) => onChatMessage({ ...m, receivedAt: clock.now() }));
  chat.on("deleted", (e) => engine.removeMessage(e.id, "deleted_on_youtube"));
  chat.on("banned", (e) => engine.removeUser(e.userId, "banned_on_youtube"));
  let lastStatus = "";
  chat.on("status", (s) => {
    // Logged on change only; "live" repeats on every reconnect and is
    // counted, not logged each time.
    // A pace change (active or quiet chat) is logged too.
    const sig = `${s.state}|${s.detail}|${s.pace}`;
    if (sig !== lastStatus) {
      lastStatus = sig;
      chatLog.write(chatEvent(s));
      if (s.state !== "live") log.info(`chat: ${s.state}${s.detail ? ` (${s.detail})` : ""}`);
    }
    pushState();
  });
  chat.start();
}
const chatActive = () => !!chat?.running && ["live", "connecting", "waiting", "reconnecting"].includes(chat.status.state);

function disconnect(reason) {
  finder.stop();
  chat?.stop(reason);
  if (session.connected) { session = { ...session, connected: false }; saveSession(); }
}

// Finds the live video on youtube.channelId when OBS starts streaming, or
// when "Find my stream" is pressed. The uploads playlist ID is cached.
const channelCachePath = `${dataDir}/channel.json`;
const finder = new StreamFinder({
  getApiKey: () => readEnv(P.env).YOUTUBE_API_KEY,
  channelId: config.youtube.channelId,
  quota, clock, log,
  intervalMs: config.youtube.findIntervalSec * 1000,
  timeoutMs: config.youtube.findMinutes * 60000,
  uploadsCache: {
    get: () => { const c = readJson(channelCachePath); return c?.channelId === config.youtube.channelId && Date.now() - (c.savedAt ?? 0) < MAX_AGE_DAYS * 86400000 ? c.uploads : null; },
    set: (uploads) => { try { writeJsonAtomic(channelCachePath, { channelId: config.youtube.channelId, uploads, savedAt: Date.now() }); } catch { /* cache only */ } },
  },
});
finder.on("found", (id) => {
  log.info(`found the live stream: ${id}`);
  session = { videoUrl: `https://www.youtube.com/watch?v=${id}`, connected: true, source: "auto" };
  saveSession();
  startChat();
});
finder.on("status", (s) => { if (s.state !== "searching") log.info(`stream finder: ${s.state}${s.detail ? ` (${s.detail})` : ""}`); pushState(); });

// OBS streaming state, written by the OBS script to data/obs.json.
let obsStreaming = false;
function onObsState(o, { startup = false } = {}) {
  if (!o) return;
  if (o.exiting && startedBy === "obs" && o.obsPid === obsPid) return shutdown("OBS is closing");
  // The OBS script restarts the app this way (for example after a port change).
  if (o.stopPid === process.pid && o.obsPid === obsPid) return shutdown("the OBS script asked for a restart");
  const streaming = !!o.streaming && pidAlive(o.obsPid);
  if (!startup && streaming === obsStreaming) return;
  obsStreaming = streaming;
  pushState();
  if (fakeMode || startup) return;
  if (streaming) {
    log.info("OBS started streaming");
    if (chatActive()) log.info("chat is already connected; keeping it");
    else if (config.youtube.autoConnect) finder.start();
  } else {
    log.info("OBS stopped streaming; disconnecting chat");
    disconnect("OBS stopped streaming");
  }
}

function onChatMessage(m) {
  regulars.seen(m.userId, m.user);
  engine.onChat(m);
}

let fake = null;
if (fakeMode) fake = new FakeChat({ onMessage: (m) => onChatMessage(m), clock, mode: demo ? "showcase" : fakeMode, prefix: config.ttsOnly.prefix, log });

const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
// Said after the name ("Chat TTS test says, ..."), so they do not repeat it.
const TEST_PHRASES = ["namaste, aawaz aa rahi hai?", "test number two, sab theek hai.", "test three, hello from the overlay."];
let testCount = 0;
const NAME_TEST = "hello bro, this is a test";

// Who a Regulars form means: a channel ID, someone in chat now (by name or
// @handle), a saved regular's @handle, or else a channel URL or @handle
// looked up once on YouTube (1 quota unit).
async function resolveWho(input) {
  const s = String(input ?? "").trim();
  if (!s || s.length > 200) return { error: "enter who: a channel URL, an @handle or a channel ID, or pick someone from Recent chatters" };
  if (USER_ID.test(s)) {
    const c = engine.chatters.get(s);
    const r = regulars.get(s);
    return { channelId: s, name: c?.name ?? r?.name ?? "", handle: r?.handle ?? "" };
  }
  const c = engine.chatters.byName(s);
  if (c) return { channelId: c.channelId, name: c.name };
  const r = regulars.byHandle(s.replace(/^(https?:\/\/)?(www\.|m\.)?youtube\.com\//i, ""));
  if (r) return { channelId: r.channelId, name: r.name ?? "", handle: r.handle };
  const ref = parseChannelRef(s);
  if (ref.kind === "bad") return { error: ref.detail };
  try {
    const ch = await lookupChannel(ref, { apiKey: readEnv(P.env).YOUTUBE_API_KEY, quota });
    return { ...ch, looked: ref.kind !== "id" };
  } catch (e) {
    return { error: e.message };
  }
}

function regularsChanged(channelId) {
  nameCache.clear();
  return engine.refreshNames(channelId);
}

// Setup, settings, updates, demo, housekeeping

// Where Chat TTS runs from, and whether that is a poor place for it.
const INSTALL_FOLDER = installFolder(root);
const FOLDER_WARNING = folderWarning(INSTALL_FOLDER);
if (FOLDER_WARNING) log.warn(FOLDER_WARNING.message);

function needsSetup() { return !demo && !readSetup(P.setup).done; }

let updates = null;
function updateInfo() {
  const u = updates?.status;
  return u?.available ? { latest: u.latest, url: u.url } : null;
}

let lastKeyCheck = null; // { ok, code, error, at } from this run, never the key
function setupState() {
  const s = readSetup(P.setup);
  let raw = {};
  try { raw = readUserConfig(configPath); } catch { /* shown as invalid by the config loader */ }
  return {
    done: !!s.done,
    agreedAt: s.agreedAt ?? null,
    migratedFrom: s.migratedFrom ? true : false,
    keySaved: keySaved(P.env),
    keyCheckedAt: s.keyCheckedAt ?? null,
    lastKeyCheck,
    channelId: config.youtube.channelId,
    languages: config.languages.map((l) => ({ code: l.code, voice: l.voice, default: !!l.default })),
    presets: LANGUAGE_PRESETS.map(({ code, name, scripts, voice, canBeMain }) => ({ code, name, scripts, voice, canBeMain: !!canBeMain })),
    limitsPreset: presetOfConfig(),
    settings: {
      namesMode: config.names.mode,
      ttsOnly: config.ttsOnly.enabled,
      prefix: config.ttsOnly.prefix,
      whoCanTrigger: config.whoCanTrigger,
      speed: config.speed,
      volume: config.volume,
      maxChars: config.maxChars,
      maxSpeechSec: config.maxSpeechSec,
      autoConnect: config.youtube.autoConnect,
      updatesCheck: config.updates.check,
    },
    userFolder: friendlyPath(dataDir),
    appFolder: friendlyPath(INSTALL_FOLDER),
    folderWarning: FOLDER_WARNING,
    configIsCustom: Object.keys(raw).some((k) => !k.startsWith("_")),
  };
}

// Paths shown on pages use %APPDATA% and the like instead of the user's
// folder name (also keeps screenshots and screen shares free of it).
function friendlyPath(p) {
  for (const v of ["APPDATA", "LOCALAPPDATA", "TEMP", "USERPROFILE"]) {
    const base = process.env[v];
    if (base && p.toLowerCase().startsWith(base.toLowerCase())) return `%${v}%${p.slice(base.length)}`;
  }
  return p;
}

function presetOfConfig() { return presetOf(limitValues(config)); }

function seedDemo() {
  // Invented regulars for screenshots; setup is marked done.
  if (!existsSync(P.setup)) writeJsonAtomic(P.setup, { done: true, agreedAt: new Date().toISOString(), demo: true });
  if (!existsSync(P.regulars)) {
    writeJsonAtomic(P.regulars, { regulars: [
      { channelId: "UCmember0000000000001", name: "AaravMember", nickname: "Aarav bhai", addedAt: Date.now(), nameSeenAt: Date.now() },
      { channelId: "UCviewer0000000000002", name: "Priya101", nickname: "Priya didi", addedAt: Date.now(), nameSeenAt: Date.now() },
      { channelId: "UCviewer0000000000006", name: "Kiran105", neverSay: true, addedAt: Date.now(), nameSeenAt: Date.now() },
    ] });
  }
}

function startHousekeeping() {
  const tidy = () => {
    const n = pruneAll({ logs: ["blocked.jsonl", "latency.jsonl", "chat.jsonl"].map((f) => join(logsDir, f)), regulars, log });
    if (n) log.info(`removed ${n} item(s) older than ${MAX_AGE_DAYS} days (YouTube data is kept at most ${MAX_AGE_DAYS} days)`);
  };
  tidy();
  setInterval(tidy, 24 * 3600 * 1000).unref();
  if (!fakeMode && config.updates.check) {
    updates = new UpdateChecker({ repo: config.updates.repo, current: VERSION, cachePath: join(dataDir, "update.json"), log });
    updates.on("status", () => { setAppStatus(appState.state, appState.detail); pushState(); });
    updates.start();
  }
}

const SAMPLE_VOICE = /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z]+Neural$/;
// A voice sample for the Setup and Settings pages, played in the page.
async function sample(b) {
  const voice = String(b.voice ?? "");
  if (!SAMPLE_VOICE.test(voice)) return { error: "pick a voice" };
  const text = presetByCode(String(b.lang ?? ""))?.sample ?? LANGUAGE_PRESETS[0].sample;
  const spoken = moderator.prepareSpeech(text, String(b.lang ?? "hi"), voice);
  const r = await tts.synth(spoken, voice, config.speed);
  return { audio: r.audio };
}

async function ensureVoices() {
  if (!engine.liveVoices) {
    try { engine.liveVoices = await tts.listVoices(); } catch { /* shown as an empty list */ }
  }
  return engine.liveVoices ?? [];
}

const savedConfig = (patch) => {
  const r = patchUserConfig(configPath, patch);
  if (r.ok) setTimeout(pushState, 600); // the file watcher reloads it
  return r;
};

const safeName = (s) => typeof s === "string" && s.length > 0 && s.length <= 100 && !/[\r\n#]/.test(s);

async function control(b) {
  const id = String(b.id ?? "");
  switch (b.action) {
    case "pause": engine.pause(); break;
    case "resume": engine.resume(); break;
    case "skip": engine.skip(); break;
    case "clear": engine.clear(); break;
    case "stop": engine.stopAll("stopped"); break;
    case "approval": engine.setApproval(!!b.on); break;
    case "approve": return { ok: engine.approve(id) };
    case "reject": return { ok: engine.reject(id) };
    case "remove": engine.removeMessage(id, "removed"); break;
    case "mute": {
      const minutes = Math.min(1440, Math.max(1, Number(b.minutes) || 15));
      if (!safeName(b.userId)) return { ok: false, error: "enter a channel ID or display name" };
      engine.mute(String(b.userId), minutes, String(b.name ?? b.userId).slice(0, 100));
      break;
    }
    case "unmute": engine.unmute(String(b.userId ?? "")); break;
    case "block": {
      const who = CHANNEL_ID.test(b.userId ?? "") ? b.userId : b.name;
      if (!safeName(who)) return { ok: false, error: "nothing to block" };
      blockedUsersFile.append(who);
      engine.removeUser(String(b.userId ?? ""), "user_blocked");
      break;
    }
    case "addword": {
      const w = String(b.word ?? "").trim();
      if (!w || w.length > 60 || /[\r\n#]/.test(w)) return { ok: false, error: "a word is 1 to 60 characters, without # or line breaks" };
      myBlockFile.append(w);
      log.info("added a word to my-blocked-words.txt");
      break;
    }
    case "connect": {
      if (fakeMode) return { ok: false, error: "running with fake chat; restart with npm start for YouTube" };
      if (!parseVideoId(b.url)) return { ok: false, error: "that is not a YouTube video URL" };
      finder.stop();
      session = { videoUrl: String(b.url).trim(), connected: true, source: "manual" };
      saveSession();
      startChat();
      break;
    }
    case "test": {
      // One message through the normal path (moderation, voice, queue,
      // overlay), as the channel owner so rate limits do not block repeats.
      const phrase = TEST_PHRASES[testCount++ % TEST_PHRASES.length];
      const text = config.ttsOnly.enabled ? `${config.ttsOnly.prefix} ${phrase}` : phrase;
      const r = engine.onChat(makeMessage({ userId: "UCchattts-test", user: "Chat TTS test", isOwner: true }, text, clock.now(), `test-${Date.now()}`));
      pushState();
      return r.ok ? { ok: true, text: phrase } : { ok: false, error: `test message skipped: ${r.reason}` };
    }
    case "regular_save": {
      const nickname = String(b.nickname ?? "").trim();
      if (!validNickname(nickname)) return { ok: false, error: `a nickname is 1 to ${NICKNAME_MAX} characters on one line` };
      const who = await resolveWho(b.who);
      if (who.error) return { ok: false, error: who.error };
      // Saving a nickname also lifts "never say this name".
      const saved = regulars.upsert({ channelId: who.channelId, name: who.name || undefined, handle: who.handle || undefined, nickname, neverSay: false });
      const requeued = regularsChanged(who.channelId);
      if (who.looked) log.info("looked up a channel for the Regulars list (1 quota unit)");
      pushState();
      return { ok: true, regular: saved, requeued };
    }
    case "regular_delete": {
      if (!USER_ID.test(b.channelId ?? "")) return { ok: false, error: "no such regular" };
      regulars.remove(b.channelId);
      regularsChanged(b.channelId);
      break;
    }
    case "never_say": {
      if (!USER_ID.test(b.userId ?? "")) return { ok: false, error: "that chatter has no channel ID" };
      const on = b.on !== false;
      const name = String(b.name ?? engine.chatters.get(b.userId)?.name ?? "").slice(0, 100);
      regulars.upsert({ channelId: b.userId, name: name || undefined, neverSay: on });
      const requeued = regularsChanged(b.userId);
      pushState();
      return { ok: true, requeued };
    }
    case "name_test": {
      const nick = String(b.nickname ?? "").trim();
      if (nick && !validNickname(nick)) return { ok: false, error: `a nickname is 1 to ${NICKNAME_MAX} characters on one line` };
      const who = String(b.who ?? "").trim().slice(0, 200);
      let userId = "";
      let user = "";
      if (USER_ID.test(who)) {
        userId = who;
        user = engine.chatters.get(who)?.name ?? regulars.get(who)?.name ?? "";
      } else if (who) {
        // Someone in chat now, a saved regular, or else the text is tried as
        // a YouTube name, to hear how it would be cleaned.
        const c = engine.chatters.byName(who) ?? regulars.byHandle(who);
        if (c) { userId = c.channelId; user = c.name ?? ""; } else user = who;
      }
      if (!user && !userId && !nick) return { ok: false, error: "enter a name, nickname or channel to test" };
      const item = engine.sayTest({ userId, user, message: NAME_TEST, nickname: nick || null });
      pushState();
      return { ok: true, text: item.text, overlay: engine.overlays > 0 };
    }
    case "limits": {
      const values = b.preset !== undefined ? PRESETS[b.preset] : cleanLimits(b.values);
      if (!values) return { ok: false, error: "unknown preset" };
      const next = withLimits(config, values);
      const errs = validate(next);
      if (errs.length) return { ok: false, error: errs.join("; ") };
      limitsSaved = { base: limitValues(fileConfig), values: limitValues(next) };
      try { writeJsonAtomic(limitsPath, limitsSaved); } catch (e) { log.warn(`could not save limits.json: ${e.message}`); }
      config = next;
      engine.configure(config);
      log.info(`limits set on the control page${b.preset ? ` (${b.preset} stream)` : ""}`);
      break;
    }
    case "limits_reset":
      dropLimits();
      config = fileConfig;
      engine.configure(config);
      log.info("limits back to config.json");
      break;
    case "agree":
      writeSetup(P.setup, { agreedAt: new Date().toISOString() });
      break;
    case "key_check": {
      // A new key (saved only if it works), or the saved one. The key is
      // never sent back or logged.
      const given = String(b.key ?? "").trim();
      const key = given || readEnv(P.env).YOUTUBE_API_KEY || "";
      const r = await checkKey(key, { quota });
      lastKeyCheck = { ok: r.ok, code: r.code ?? null, error: r.error ?? null, at: Date.now() };
      if (r.ok) {
        if (given) saveKey(P.env, given);
        writeSetup(P.setup, { keyCheckedAt: new Date().toISOString() });
        log.info(given ? "API key checked and saved" : "API key checked");
      }
      pushState();
      return r.ok ? { ok: true, saved: !!given } : { ok: false, error: r.error, code: r.code };
    }
    case "key_remove":
      saveKey(P.env, "");
      lastKeyCheck = null;
      log.info("API key removed");
      break;
    case "channel_lookup": {
      const ref = parseChannelRef(String(b.ref ?? "").slice(0, 200));
      if (ref.kind === "bad") return { ok: false, error: ref.detail };
      try {
        const ch = await lookupChannel(ref.kind === "id" ? { kind: "lookup-id", value: ref.value } : ref, { apiKey: readEnv(P.env).YOUTUBE_API_KEY, quota });
        return { ok: true, channelId: ch.channelId, name: ch.name, handle: ch.handle };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }
    case "channel_save": {
      if (b.channelId !== "" && !CHANNEL_ID.test(b.channelId ?? "")) return { ok: false, error: "that is not a channel ID" };
      return savedConfig({ youtube: { channelId: b.channelId } });
    }
    case "voices": {
      const live = await ensureVoices();
      return { ok: true, byLanguage: Object.fromEntries(LANGUAGE_PRESETS.map((p) => [p.code, voicesFor(p.code, live)])) };
    }
    case "languages_save": {
      const built = buildLanguages({ main: b.main, extras: Array.isArray(b.extras) ? b.extras : [], voices: b.voices && typeof b.voices === "object" ? b.voices : {} });
      if (built.error) return { ok: false, error: built.error };
      return savedConfig({ languages: built.languages });
    }
    case "stream_size": {
      const values = PRESETS[b.preset];
      if (!values) return { ok: false, error: "pick small or busy" };
      return savedConfig(values);
    }
    case "settings_save": {
      // Only these settings; each checked by the config validator.
      const v = b.values ?? {};
      const patch = {};
      if (v.namesMode !== undefined) patch.names = { mode: v.namesMode };
      if (v.ttsOnly !== undefined || v.prefix !== undefined) patch.ttsOnly = { ...(v.ttsOnly !== undefined ? { enabled: !!v.ttsOnly } : {}), ...(v.prefix !== undefined ? { prefix: String(v.prefix) } : {}) };
      if (v.whoCanTrigger !== undefined) patch.whoCanTrigger = v.whoCanTrigger;
      for (const k of ["speed", "volume", "maxChars", "maxSpeechSec"]) if (v[k] !== undefined) patch[k] = Number(v[k]);
      if (v.autoConnect !== undefined) patch.youtube = { autoConnect: !!v.autoConnect };
      if (v.updatesCheck !== undefined) patch.updates = { check: !!v.updatesCheck };
      return savedConfig(patch);
    }
    case "setup_done": {
      const s = readSetup(P.setup);
      if (!s.agreedAt) return { ok: false, error: "agree to the privacy notice and terms first" };
      writeSetup(P.setup, { done: true, doneAt: new Date().toISOString(), version: VERSION });
      setAppStatus(appState.state, appState.detail);
      break;
    }
    case "settings_export":
      return { ok: true, data: exportSettings({ configPath, paths: P, regulars, version: VERSION }) };
    case "settings_import": {
      const c = checkImport(b.data);
      if (!c.ok) return c;
      const r = applyImport(c.data, { configPath, paths: P, regulars, templates: TEMPLATES });
      regularsChanged("");
      log.info("settings imported (the files they replaced are in backups\\)");
      setTimeout(pushState, 600);
      return { ok: true, backup: r.backup };
    }
    case "findstream":
      if (fakeMode) return { ok: false, error: "running with fake chat" };
      if (!CHANNEL_ID.test(config.youtube.channelId)) return { ok: false, error: "set youtube.channelId in config.json first" };
      finder.start();
      break;
    case "disconnect": disconnect("disconnected from the control page"); break;
    case "reconnect":
      if (fakeMode) return { ok: false, error: "running with fake chat" };
      if (!session.videoUrl) return { ok: false, error: "enter a video URL first" };
      session = { ...session, connected: true };
      saveSession();
      startChat();
      break;
    default: return { ok: false, error: "unknown action" };
  }
  pushState();
  return { ok: true };
}

// What a chatter would be called right now, for the control page.
function sayAs(channelId, name) {
  const key = `${channelId}\u0000${name}`;
  let v = nameCache.get(key);
  if (!v) {
    const c = chooseName({ msg: { userId: channelId, user: name }, mode: config.names.mode, regulars, wordFilter, maxChars: config.names.maxChars });
    v = { as: c.name ?? (c.source === "someone" ? "Someone" : ""), source: c.source, reason: c.reason ?? "" };
    if (nameCache.size > 2000) nameCache.clear();
    nameCache.set(key, v);
  }
  return v;
}

function namesState() {
  return {
    mode: config.names.mode,
    regulars: regulars.list().map((r) => ({ ...r, count: engine.chatters.get(r.channelId)?.count ?? 0 })),
    chatters: engine.chatters.top(40).map((c) => {
      const r = regulars.get(c.channelId);
      return { channelId: c.channelId, name: c.name, count: c.count, nickname: r?.nickname ?? "", neverSay: !!r?.neverSay, ...sayAs(c.channelId, c.name) };
    }),
  };
}

const hub = {
  state: () => ({
    app: { version: VERSION, pid: process.pid, uptimeSec: Math.round((Date.now() - startedAt) / 1000), startedBy, obsPid, stopsWithObs: startedBy === "obs" && !!obsPid, obsStreaming, port: config.port, state: appState.state },
    engine: engine.snapshot(),
    chat: chat?.status ?? { quota: quota.status },
    quota: quota.status,
    finder: { ...finder.status, channelSet: CHANNEL_ID.test(config.youtube.channelId) },
    names: namesState(),
    limits: { values: limitValues(config), from: limitsSaved ? "control" : "config", preset: presetOf(limitValues(config)) },
    session: { connected: !!session.connected, source: session.source ?? null },
    fake: !!fakeMode,
    demo,
    setup: setupState(),
    update: updateInfo(),
    videoUrl: session.videoUrl ?? "",
  }),
  health: () => ({ app: "obs-chat-tts", version: VERSION, pid: process.pid, startedBy, dataDir }),
  sample: (b) => sample(b),
  volume: () => config.volume,
  audioFor: (id) => engine.audioFor(id),
  overlayConnected: () => engine.overlayConnected(),
  overlayDisconnected: () => engine.overlayDisconnected(),
  overlay: (b) => {
    const id = String(b.id ?? "");
    if (b.type === "playing") engine.onPlaying(id);
    else if (b.type === "ended") engine.finish(id);
    else if (b.type === "error") engine.finish(id, String(b.message ?? "error").slice(0, 200));
    else if (b.type === "visibility") engine.setVisible(!!b.visible);
    return { ok: true };
  },
  control,
};

const web = createServer({ port: config.port, token, publicDir: `${root}public`, hub, log });

// Control page updates: at most 4 a second, and only while a page is open.
let pushTimer = null;
function pushState() {
  if (pushTimer || web.clients.control.size === 0) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (web.clients.control.size) web.broadcast("control", { type: "state", state: hub.state() });
  }, 250);
}
engine.on("state", pushState);
engine.on("overlay", (msg) => web.broadcast("overlay", msg));

// Only one copy: if the port is ours already, this copy leaves quietly; if
// another program holds it, say so and exit with a code the OBS script does
// not retry.
try {
  await web.listen();
} catch (e) {
  if (e.code !== "EADDRINUSE") throw e;
  const other = await fetch(`http://127.0.0.1:${config.port}/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json()).catch(() => null);
  // Another Chat TTS copy with different data (an older install, or a second
  // folder): never run both. It is reported and not retried.
  const sameData = other?.app === "obs-chat-tts" && String(other.dataDir ?? "").toLowerCase() === dataDir.toLowerCase();
  // ("yt-chat-tts" is how copies from before the ZIP release answer.)
  if ((other?.app === "obs-chat-tts" || other?.app === "yt-chat-tts") && !sameData) {
    const where = other.dataDir ? `with its data in ${other.dataDir}` : "from an older install";
    log.warn(`another copy of Chat TTS (${where}, pid ${other.pid}) is already running on port ${config.port}; close it first`);
    setAppStatus("another_copy", `another copy of Chat TTS is already running (${where}); close it first, or remove its script from OBS`);
    process.exit(EXIT.PORT_IN_USE);
  }
  if (sameData) {
    log.info(`Chat TTS is already running (pid ${other.pid}); this copy exits`);
    process.exit(EXIT.OK);
  }
  log.warn(`port ${config.port} is used by another program; change "port" in config.json and the OBS browser source URL`);
  setAppStatus("port_in_use", `port ${config.port} is used by another program`);
  process.exit(EXIT.PORT_IN_USE);
}

writeJsonAtomic(pidPath, { pid: process.pid, startedAt, startedBy, port: config.port, obsPid, appDir: root });
setAppStatus("ready");
for (const l of lists) l.watch();
const stopWatchingConfig = watchConfig(configPath, (c) => {
  fileConfig = c;
  c = effectiveConfig(c);
  const languagesChanged = JSON.stringify(c.languages) !== JSON.stringify(config.languages);
  config = c;
  nameCache.clear();
  engine.configure(c);
  if (languagesChanged) loadMarkers();
  quota.dailyLimit = c.chat.dailyQuota;
  quota.warnAt = c.chat.quotaWarnPercent / 100;
  if (finder.channelId !== c.youtube.channelId) { finder.channelId = c.youtube.channelId; finder.uploads = null; }
  finder.intervalMs = c.youtube.findIntervalSec * 1000;
  finder.timeoutMs = c.youtube.findMinutes * 60000;
}, log);
const stopWatchingObs = onFileChange(obsPath, () => onObsState(readJson(obsPath)), 300);
const stopObsWatchdog = startedBy === "obs" && obsPid ? watchObs(obsPid, () => shutdown("OBS has closed")) : () => {};

log.info(`control page: http://127.0.0.1:${config.port}/control`);
if (needsSetup()) log.info(`first run: finish setup at http://127.0.0.1:${config.port}/setup`);
log.info(`user folder: ${dataDir}`);
startHousekeeping();
log.info(`OBS browser source: http://127.0.0.1:${config.port}/overlay`);
log.info(`started by ${startedBy}${startedBy === "obs" ? `, stops when OBS (pid ${obsPid}) closes` : ""}`);

// Edge's live voice list decides whether a pa-IN voice can be used.
async function refreshVoices() {
  try {
    engine.liveVoices = await tts.listVoices();
    const pa = engine.liveVoices.filter((v) => v.startsWith("pa-"));
    log.info(`Edge voices: ${engine.liveVoices.length}, Punjabi (pa-IN): ${pa.length ? pa.join(", ") : "none, Gurmukhi is converted to Devanagari"}`);
  } catch (e) {
    log.warn(`could not read the Edge voice list (${e.message}); trying again in a minute`);
    setTimeout(refreshVoices, 60000).unref();
  }
}
refreshVoices();
setInterval(refreshVoices, 6 * 3600 * 1000).unref();

// What to connect to now: a restart after a crash mid-stream goes back to the
// same video; a stream already running is searched for; a manual URL is kept.
if (fakeMode) {
  log.info(`fake chat mode: ${fakeMode}`);
  fake.start();
} else {
  const obs = readJson(obsPath);
  onObsState(obs, { startup: true });
  const plan = decideStartup({ obs, session, obsAlive: pidAlive(obs?.obsPid) });
  log.info(plan.reason);
  if (plan.action === "reconnect" || plan.action === "manual") startChat();
  else if (plan.action === "find" && config.youtube.autoConnect) finder.start();
}

async function shutdown(reason = "shutting down") {
  if (closing) return;
  closing = true;
  log.info(`stopping: ${reason}`);
  fake?.stop();
  finder.stop();
  chat?.stop("app closed");
  stopWatchingConfig();
  stopWatchingObs();
  stopObsWatchdog();
  for (const l of [...lists, ...markerFiles]) l.close();
  engine.close();
  setAppStatus("stopped", reason);
  try { if (readJson(pidPath)?.pid === process.pid) unlinkSync(pidPath); } catch { /* already gone */ }
  await Promise.race([web.close(), new Promise((r) => setTimeout(r, 1000))]);
  process.exit(EXIT.OK);
}
process.on("SIGINT", () => shutdown("Ctrl+C"));
process.on("SIGTERM", () => shutdown("terminated"));
