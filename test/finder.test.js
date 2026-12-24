import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { StreamFinder, pickLive } from "../src/chat/finder.js";
import { QuotaTracker } from "../src/chat/quota.js";
import { parseArgs, decideStartup } from "../src/lifecycle.js";

const KEY = `AIza${"y".repeat(35)}`;
const CH = "UCinventedChannel0000001";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vid = (id, live, started) => ({ id, snippet: { liveBroadcastContent: live }, liveStreamingDetails: live === "live" ? { activeLiveChatId: `chat-${id}`, actualStartTime: started } : {} });

test("several live streams: the newest actualStartTime wins; upcoming and ended are ignored", () => {
  const items = [vid("old", "live", "2026-12-23T10:00:00Z"), vid("new", "live", "2026-12-23T12:00:00Z"), vid("soon", "upcoming"), vid("done", "none")];
  assert.equal(pickLive(items).id, "new");
  assert.equal(pickLive([vid("soon", "upcoming")]), null);
  assert.equal(pickLive([{ id: "nochat", snippet: { liveBroadcastContent: "live" }, liveStreamingDetails: {} }]), null);
});

function mock(handler) {
  const log = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    log.push(url.pathname.split("/").pop());
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Date", new Date().toUTCString());
    handler(url, res, log.length);
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, log, base: `http://127.0.0.1:${server.address().port}/youtube/v3` })));
}

const finderFor = (base, extra = {}) => new StreamFinder({ getApiKey: () => KEY, channelId: CH, quota: new QuotaTracker({ dailyLimit: 10000, log: { warn() {} } }), base, intervalMs: 40, timeoutMs: 400, log: { warn() {} }, ...extra });

test("finder: channels.list once, then playlistItems + videos until the stream goes live", async (t) => {
  let tries = 0;
  const api = await mock((url, res) => {
    const p = url.pathname.split("/").pop();
    if (p === "channels") return res.end(JSON.stringify({ items: [{ contentDetails: { relatedPlaylists: { uploads: "UUinventedUploadsList001" } } }] }));
    if (p === "playlistItems") { tries++; assert.equal(url.searchParams.get("playlistId"), "UUinventedUploadsList001"); return res.end(JSON.stringify({ items: [{ contentDetails: { videoId: "abc" } }] })); }
    if (p === "videos") return res.end(JSON.stringify({ items: [vid("abc", tries >= 3 ? "live" : "upcoming", "2026-12-23T12:00:00Z")] }));
  });
  t.after(() => api.server.close());
  let saved = null;
  const f = finderFor(api.base, { uploadsCache: { get: () => null, set: (u) => { saved = u; } } });
  const found = new Promise((r) => f.on("found", r));
  f.start();
  assert.equal(await found, "abc");
  assert.equal(api.log.filter((p) => p === "channels").length, 1);
  assert.equal(saved, "UUinventedUploadsList001", "uploads playlist cached");
  assert.equal(f.quota.status.used, 1 + 2 * 3);
});

test("finder: a cached uploads playlist skips channels.list", async (t) => {
  const api = await mock((url, res) => {
    const p = url.pathname.split("/").pop();
    if (p === "playlistItems") return res.end(JSON.stringify({ items: [{ contentDetails: { videoId: "abc" } }] }));
    if (p === "videos") return res.end(JSON.stringify({ items: [vid("abc", "live", "2026-12-23T12:00:00Z")] }));
    res.end("{}");
  });
  t.after(() => api.server.close());
  const f = finderFor(api.base, { uploadsCache: { get: () => "UUinventedUploadsList001", set() {} } });
  const found = new Promise((r) => f.on("found", r));
  f.start();
  await found;
  assert.ok(!api.log.includes("channels"));
});

test("finder: gives up after the time limit and says so; Find my stream starts again", async (t) => {
  const api = await mock((url, res) => {
    const p = url.pathname.split("/").pop();
    if (p === "channels") return res.end(JSON.stringify({ items: [{ contentDetails: { relatedPlaylists: { uploads: "UUx" } } }] }));
    if (p === "playlistItems") return res.end(JSON.stringify({ items: [{ contentDetails: { videoId: "abc" } }] }));
    res.end(JSON.stringify({ items: [vid("abc", "none")] }));
  });
  t.after(() => api.server.close());
  const f = finderFor(api.base);
  f.start();
  for (let i = 0; i < 50 && f.status.state === "searching"; i++) await sleep(20);
  assert.equal(f.status.state, "not_found");
  assert.match(f.status.detail, /unlisted/);
  const calls = api.log.length;
  await sleep(150);
  assert.equal(api.log.length, calls, "no calls after giving up");
  f.start();
  await sleep(60);
  assert.ok(api.log.length > calls, "a new search runs");
  f.stop();
});

test("finder: quota exhausted stops at once", async (t) => {
  const api = await mock((url, res) => { res.statusCode = 403; res.end(JSON.stringify({ error: { code: 403, message: "quota", errors: [{ reason: "quotaExceeded" }] } })); });
  t.after(() => api.server.close());
  const f = finderFor(api.base);
  f.start();
  await sleep(150);
  assert.equal(f.status.state, "error");
  assert.equal(api.log.length, 1);
});

test("finder: refuses to run without a channel ID or key, with no calls", () => {
  const f = finderFor("http://127.0.0.1:9", { channelId: "" });
  f.start();
  assert.equal(f.status.state, "error");
  const g = finderFor("http://127.0.0.1:9", { getApiKey: () => "your_key_here" });
  g.start();
  assert.equal(g.status.state, "error");
});

test("start-up decision", () => {
  const s = { videoUrl: "https://www.youtube.com/watch?v=abcdefghijk", connected: true, source: "auto" };
  assert.equal(decideStartup({ obs: { streaming: true }, session: s, obsAlive: true }).action, "reconnect");
  assert.equal(decideStartup({ obs: { streaming: true }, session: {}, obsAlive: true }).action, "find");
  assert.equal(decideStartup({ obs: { streaming: true }, session: s, obsAlive: false }).action, "none", "OBS gone: its old stream state is ignored");
  assert.equal(decideStartup({ obs: null, session: { ...s, source: "manual" }, obsAlive: false }).action, "manual");
  assert.equal(decideStartup({ obs: null, session: s, obsAlive: false }).action, "none", "an auto-found video is not reused when OBS is not streaming");
  assert.equal(decideStartup({ obs: null, session: { ...s, connected: false }, obsAlive: false }).action, "none");
});

test("command-line options", () => {
  const a = parseArgs(["--started-by=obs", "--obs-pid=1234", "--data-dir=C:\\tmp\\d\\"], "C:/app/");
  assert.deepEqual([a.startedBy, a.obsPid, a.dataDir, a.logsDir, a.configPath], ["obs", 1234, "C:\\tmp\\d", "C:\\tmp\\d\\logs", "C:\\tmp\\d\\config.json"]);
  // The user folder: %APPDATA%\ChatTTS by default, CHAT_TTS_HOME if set.
  const b = parseArgs([], "C:/app/", { APPDATA: "C:\\Users\\Test User\\AppData\\Roaming" });
  assert.deepEqual([b.startedBy, b.obsPid, b.dataDir, b.configPath, b.port], ["hand", null, "C:\\Users\\Test User\\AppData\\Roaming\\ChatTTS", "C:\\Users\\Test User\\AppData\\Roaming\\ChatTTS\\config.json", null]);
  assert.equal(parseArgs([], "C:/app/", { CHAT_TTS_HOME: "D:\\Portable\\ChatTTS\\", APPDATA: "x" }).dataDir, "D:\\Portable\\ChatTTS");
  assert.equal(parseArgs(["--port=8790"], "C:/app/", {}).port, 8790);
  assert.equal(parseArgs(["--port=80"], "C:/app/", {}).port, null, "ports below 1024 are refused");
  const d = parseArgs(["--demo"], "C:/app/", { APPDATA: "x" });
  assert.equal(d.demo, true);
  assert.ok(d.dataDir.endsWith("ChatTTS-demo"), "demo mode never uses the real user folder");
});
