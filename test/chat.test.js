import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { JsonArrayStream } from "../src/chat/jsonstream.js";
import { ServerClock } from "../src/chat/clock.js";
import { QuotaTracker, pacificDay } from "../src/chat/quota.js";
import { YouTubeChat, parseVideoId, classifyError, toEvent } from "../src/chat/youtube.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Waits until cond() is true (or the time is up), so slow machines do not fail.
async function until(cond, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(20);
}
const KEY = `AIza${"x".repeat(35)}`;

test("incremental parser: every split point, escapes and multibyte characters", () => {
  const items = [{ a: 1, s: 'quote " and } brace' }, { b: [1, { c: "नमस्ते ਵੀਰੇ 😂" }] }, { nextPageToken: "t", items: [] }];
  const bytes = Buffer.from(`[${items.map((i) => JSON.stringify(i)).join(",\n")}]`);
  for (let cut = 1; cut < bytes.length; cut++) {
    const got = [];
    const p = new JsonArrayStream((x) => got.push(x));
    p.push(bytes.subarray(0, cut));
    p.push(bytes.subarray(cut));
    p.end();
    assert.deepEqual(got, items, `split at ${cut}`);
  }
});

test("incremental parser: elements are delivered before the stream ends", () => {
  const got = [];
  const p = new JsonArrayStream((x) => got.push(x));
  p.push('[{"n":1},');
  assert.equal(got.length, 1);
  p.push('{"n":2}');
  assert.equal(got.length, 2);
  p.push("]");
  p.end();
  const single = [];
  const q = new JsonArrayStream((x) => single.push(x));
  q.push('{"error":{"code":403}}');
  q.end();
  assert.equal(single[0].error.code, 403);
});

test("clock: offset from Date headers, robust to delayed streaming headers", () => {
  const c = new ServerClock();
  const local = 1_000_000_000_000;
  // Server 30 s ahead; quick response.
  c.sample(new Date(local + 30000).toUTCString(), local - 100, local);
  assert.ok(Math.abs(c.offsetMs - 30000) <= 600, `offset ${c.offsetMs}`);
  // A streaming response whose headers were held back 8 s: the stamp is tied
  // to when the headers arrived, so it does not pull the estimate off.
  const c2 = new ServerClock();
  c2.sample(new Date(local + 8000).toUTCString(), local, local + 8000);
  assert.ok(Math.abs(c2.offsetMs) <= 650, `offset ${c2.offsetMs}`);
});

test("quota: counts per Pacific day, warns once at 80%, stops at the limit", () => {
  let now = Date.UTC(2026, 11, 23, 7, 59); // 23:59 Pacific on Dec 22
  const warnings = [];
  const q = new QuotaTracker({ dailyLimit: 100, warnAt: 0.8, now: () => now, log: { warn: (m) => warnings.push(m) } });
  assert.equal(q.day, "2026-12-22");
  q.spend(75);
  assert.equal(warnings.length, 0);
  q.spend(5);
  assert.equal(warnings.length, 1);
  q.spend(5);
  assert.equal(warnings.length, 1);
  assert.equal(q.canSpend(15), true);
  assert.equal(q.canSpend(16), false);
  now += 2 * 60000; // past midnight Pacific
  assert.equal(q.canSpend(100), true);
  assert.equal(q.status.used, 0);
  assert.equal(pacificDay(Date.UTC(2026, 6, 1, 6, 59)), "2026-06-30"); // daylight time
});

test("video URL parsing and error classification", () => {
  assert.equal(parseVideoId("https://www.youtube.com/watch?v=k0GEj6r44RI&t=3"), "k0GEj6r44RI");
  assert.equal(parseVideoId("https://youtu.be/k0GEj6r44RI"), "k0GEj6r44RI");
  assert.equal(parseVideoId("https://youtube.com/live/k0GEj6r44RI?si=x"), "k0GEj6r44RI");
  assert.equal(parseVideoId("k0GEj6r44RI"), "k0GEj6r44RI");
  assert.equal(parseVideoId("https://evil.com/watch?v=k0GEj6r44RI"), null);
  assert.equal(classifyError(403, [{ error: { errors: [{ reason: "quotaExceeded" }] } }]).state, "quota");
  assert.equal(classifyError(403, { error: { errors: [{ reason: "liveChatEnded" }] } }).state, "ended");
  assert.equal(classifyError(400, { error: { details: [{ reason: "API_KEY_INVALID" }], message: "bad key" } }).state, "key");
  assert.equal(classifyError(503, {}).action, "retry");
  assert.equal(classifyError(404, {}).action, "fallback");
  assert.equal(toEvent({ id: "d", snippet: { type: "messageDeletedEvent", messageDeletedDetails: { deletedMessageId: "x" } } }).id, "x");
});

// A local stand-in for the YouTube Data API.
function mockApi(behaviour) {
  const log = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    log.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), key: req.headers["x-goog-api-key"], rawUrl: req.url, at: Date.now() });
    const skew = behaviour.skewMs ?? 0;
    res.setHeader("Date", new Date(Date.now() + skew).toUTCString());
    res.setHeader("Content-Type", "application/json");
    const serverNow = Date.now() + skew;
    await behaviour.handle(url, res, { serverNow, call: log.length });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, log, base: `http://127.0.0.1:${server.address().port}/youtube/v3` })));
}

const item = (id, publishedAt, text = "hello", author = {}) => ({ id, snippet: { type: "textMessageEvent", publishedAt: new Date(publishedAt).toISOString(), textMessageDetails: { messageText: text } }, authorDetails: { channelId: `UC${id}`, displayName: `N${id}`, isChatModerator: false, ...author } });

function makeChat(base, extra = {}) {
  const quota = new QuotaTracker({ dailyLimit: 10000, log: { warn() {} } });
  const clock = new ServerClock();
  const chat = new YouTubeChat({ apiKey: KEY, videoUrl: "k0GEj6r44RI", base, quota, clock, reconnectDelaySec: 0.05, listMinIntervalSec: 0.05, log: { warn() {} }, startedAt: Date.now(), ...extra });
  const got = [];
  chat.on("message", (m) => got.push(m));
  return { chat, got, quota, clock };
}

test("streamList: history discarded (with clock skew), IDs de-duplicated, resumed with nextPageToken, stops at stream end", async (t) => {
  const api = await mockApi({
    skewMs: 30000, // the PC clock is 30 s behind Google
    async handle(url, res, { serverNow }) {
      if (url.pathname.endsWith("/videos")) return res.end(JSON.stringify({ items: [{ liveStreamingDetails: { activeLiveChatId: "CHAT1", actualStartTime: "x" } }] }));
      if (!url.pathname.endsWith("/stream")) return res.end("{}");
      if (!url.searchParams.get("pageToken")) {
        // Messages within the Date header's 1 s resolution of the start time
        // could go either way, so "new" ones here are 1.5 s after it.
        // History: 10 s before "now" on Google's clock, which is 20 s in the
        // future on the PC clock. Without skew correction it would look new.
        res.write("[");
        res.write(JSON.stringify({ nextPageToken: "P1", items: [item("h1", serverNow - 10000), item("h2", serverNow - 60000)] }));
        await sleep(30);
        res.write(",\n" + JSON.stringify({ nextPageToken: "P2", items: [item("n1", serverNow + 1500, "fresh one"), item("n1", serverNow + 1500, "fresh one")] }));
        return res.end("]");
      }
      if (url.searchParams.get("pageToken") === "P2") {
        res.write("[" + JSON.stringify({ nextPageToken: "P3", items: [item("n1", serverNow + 1500), item("n2", serverNow + 1600, "second")] }));
        return res.end("]");
      }
      res.end("[" + JSON.stringify({ nextPageToken: "P4", items: [], offlineAt: new Date(serverNow).toISOString() }) + "]");
    },
  });
  t.after(() => api.server.close());
  const { chat, got, quota } = makeChat(api.base);
  t.after(() => chat.stop());
  chat.start();
  await until(() => chat.status.state === "ended");
  assert.deepEqual(got.map((m) => m.id), ["n1", "n2"]);
  assert.equal(chat.status.discardedHistory, 2);
  assert.ok(chat.status.duplicates >= 2);
  assert.equal(chat.status.state, "ended");
  assert.deepEqual(api.log.filter((l) => l.path.endsWith("/stream")).map((l) => l.query.pageToken ?? null), [null, "P2", "P3"]);
  assert.ok(api.log.every((l) => l.key === KEY && !l.rawUrl.includes(KEY)), "the key goes in a header, never in the URL");
  assert.equal(quota.status.used, 1 + 5 * 3);
  const calls = api.log.length;
  await sleep(200);
  assert.equal(api.log.length, calls, "no calls after the stream ended");
});

test("quota exhausted: stops calling and reports it", async (t) => {
  const api = await mockApi({
    async handle(url, res) {
      if (url.pathname.endsWith("/videos")) return res.end(JSON.stringify({ items: [{ liveStreamingDetails: { activeLiveChatId: "C" } }] }));
      res.statusCode = 403;
      res.end(JSON.stringify([{ error: { code: 403, message: "The request cannot be completed because you have exceeded your quota.", errors: [{ reason: "quotaExceeded" }] } }]));
    },
  });
  t.after(() => api.server.close());
  const { chat } = makeChat(api.base);
  chat.start();
  await until(() => chat.status.state === "quota");
  assert.equal(chat.status.state, "quota");
  const calls = api.log.length;
  await sleep(300);
  assert.equal(api.log.length, calls);
  assert.equal(calls, 2);
});

test("own budget reached: stops before Google refuses", async (t) => {
  const api = await mockApi({ async handle(url, res) { res.end(JSON.stringify({ items: [{ liveStreamingDetails: { activeLiveChatId: "C" } }] })); } });
  t.after(() => api.server.close());
  const { chat, quota } = makeChat(api.base);
  quota.used = 9998;
  chat.start();
  await until(() => chat.status.state === "quota");
  assert.equal(chat.status.state, "quota");
  assert.equal(api.log.length, 1); // videos.list (1 unit) fitted, streamList (5) did not
});

test("streamList unavailable: falls back to list, respecting pollingIntervalMillis", async (t) => {
  const api = await mockApi({
    async handle(url, res, { serverNow, call }) {
      if (url.pathname.endsWith("/videos")) return res.end(JSON.stringify({ items: [{ liveStreamingDetails: { activeLiveChatId: "C" } }] }));
      if (url.pathname.endsWith("/stream")) { res.statusCode = 404; return res.end(JSON.stringify({ error: { code: 404, message: "Not Found" } })); }
      res.end(JSON.stringify({ nextPageToken: `L${call}`, pollingIntervalMillis: 150, items: call > 3 ? [item(`L${call}`, serverNow)] : [] }));
    },
  });
  t.after(() => api.server.close());
  const { chat, got } = makeChat(api.base);
  chat.start();
  await until(() => got.length >= 1);
  await sleep(300);
  chat.stop();
  assert.equal(chat.status.method, "list");
  const lists = api.log.filter((l) => l.path.endsWith("/liveChat/messages"));
  // Never faster than pollingIntervalMillis (150 ms) allows.
  const listTimes = api.log.filter((l) => l.path.endsWith("/liveChat/messages")).map((l) => l.at);
  for (let i = 1; i < listTimes.length; i++) assert.ok(listTimes[i] - listTimes[i - 1] >= 140, `gap ${listTimes[i] - listTimes[i - 1]} ms`);
  assert.ok(lists.length >= 3);
  assert.ok(got.length >= 1);
});

test("network errors: retried with growing delays, not in a tight loop", async (t) => {
  const api = await mockApi({
    async handle(url, res) {
      if (url.pathname.endsWith("/videos")) return res.end(JSON.stringify({ items: [{ liveStreamingDetails: { activeLiveChatId: "C" } }] }));
      res.statusCode = 503;
      res.end(JSON.stringify({ error: { code: 503, message: "backend error" } }));
    },
  });
  t.after(() => api.server.close());
  const { chat } = makeChat(api.base, { reconnectDelaySec: 0.1 });
  chat.start();
  await sleep(1000);
  chat.stop();
  const times = api.log.filter((l) => l.path.endsWith("/stream")).map((l) => l.at);
  // Delays 0.1, 0.2, 0.4 s: a handful of attempts in a second, each gap
  // longer than the one before, never hundreds.
  assert.ok(times.length >= 2 && times.length <= 5, `attempts ${times.length}`);
  for (let i = 2; i < times.length; i++) assert.ok(times[i] - times[i - 1] > (times[i - 1] - times[i - 2]) * 1.5, "delays grow");
});

test("a stream that is live with chat turned off is reported, not polled", async (t) => {
  const api = await mockApi({ async handle(url, res) { res.end(JSON.stringify({ items: [{ liveStreamingDetails: { actualStartTime: "2026-12-22T00:00:00Z" } }] })); } });
  t.after(() => api.server.close());
  const { chat } = makeChat(api.base);
  chat.start();
  await until(() => chat.status.state === "ended");
  assert.equal(chat.status.state, "ended");
  assert.match(chat.status.detail, /chat is turned off/);
  assert.equal(api.log.length, 1);
});

test("a missing or malformed key is reported without any network call", () => {
  const { chat } = makeChat("http://127.0.0.1:9/none", { apiKey: "your_key_here" });
  chat.start();
  assert.equal(chat.status.state, "key");
  assert.ok(!chat.status.detail.includes("your_key_here"));
});

test("chat log lines carry connection fields only, never chat text or usernames", async () => {
  const { chatEvent } = await import("../src/chat/youtube.js");
  const line = chatEvent({ state: "live", detail: "", method: "stream", connects: 3, received: 7, discardedHistory: 2, quota: { used: 40 }, pace: "quiet", waitSec: 15, lastMessage: { text: "secret words", user: "SomeViewer" }, user: "x", text: "y" });
  assert.deepEqual(Object.keys(line).sort(), ["connects", "detail", "discardedHistory", "method", "pace", "quotaUsed", "received", "state", "waitSec"]);
  assert.ok(!JSON.stringify(line).includes("secret") && !JSON.stringify(line).includes("SomeViewer"));
});

test("no answer at all (network down): retries at the fixed delay, not growing", async (t) => {
  let calls = 0;
  const times = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname.endsWith("/videos")) { res.setHeader("Content-Type", "application/json"); return res.end(JSON.stringify({ items: [{ liveStreamingDetails: { activeLiveChatId: "C" } }] })); }
    calls++;
    times.push(Date.now());
    req.socket.destroy(); // like a dropped connection: no HTTP answer
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const { chat, quota } = makeChat(`http://127.0.0.1:${server.address().port}/youtube/v3`, { reconnectDelaySec: 0.1 });
  t.after(() => chat.stop());
  chat.start();
  await sleep(800);
  chat.stop();
  assert.ok(calls >= 5, `attempts ${calls}`);
  for (let i = 2; i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    assert.ok(gap >= 80 && gap < 300, `gap ${gap} ms stays near the 100 ms fixed delay`);
  }
  assert.equal(quota.status.used, 1, "failed connections spend no quota");
});
