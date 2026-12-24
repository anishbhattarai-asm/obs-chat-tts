// Adaptive chat checking (mock YouTube API only): a short wait while chat is
// active, a longer one when quiet, never a skipped message; the queue's time
// limits counted from arrival; quota per hour and hours left.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { ServerClock } from "../src/chat/clock.js";
import { QuotaTracker } from "../src/chat/quota.js";
import { YouTubeChat } from "../src/chat/youtube.js";
import { SpeechQueue } from "../src/queue.js";
import { DEFAULTS, validate } from "../src/config.js";

const KEY = `AIza${"x".repeat(35)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A mock chat that keeps every message in order; a page token is the index
// of the next message, so a client that resumes correctly misses nothing.
function mockChat() {
  const messages = [];
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    res.setHeader("Date", new Date().toUTCString());
    res.setHeader("Content-Type", "application/json");
    if (url.pathname.endsWith("/videos")) return res.end(JSON.stringify({ items: [{ liveStreamingDetails: { activeLiveChatId: "CHAT1", actualStartTime: "x" } }] }));
    const from = Number(url.searchParams.get("pageToken") ?? messages.length);
    calls.push({ at: Date.now(), token: url.searchParams.get("pageToken"), from });
    const items = messages.slice(from);
    res.end(`[${JSON.stringify({ nextPageToken: String(messages.length), items })}]`);
  });
  const add = (id) => messages.push({ id, snippet: { type: "textMessageEvent", publishedAt: new Date(Date.now() + 1500).toISOString(), textMessageDetails: { messageText: `message ${id}` } }, authorDetails: { channelId: `UC${id}`, displayName: `N${id}` } });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, add, calls, base: `http://127.0.0.1:${server.address().port}/youtube/v3` })));
}

function client(base) {
  const quota = new QuotaTracker({ dailyLimit: 10000, log: { warn() {} } });
  const chat = new YouTubeChat({ apiKey: KEY, videoUrl: "k0GEj6r44RI", base, quota, clock: new ServerClock(), reconnectDelaySec: 0.05, quietDelaySec: 0.4, quietAfterSec: 0.3, log: { warn() {}, info() {} }, startedAt: Date.now() });
  const got = [];
  const paces = [];
  chat.on("message", (m) => got.push(m.id));
  chat.on("status", (s) => { if (paces.at(-1)?.pace !== s.pace) paces.push({ pace: s.pace, waitSec: s.waitSec, perHour: s.perHour, at: Date.now() }); });
  return { chat, got, paces, quota };
}

test("active chat: short wait; quiet: longer wait; a message brings the short wait back", async (t) => {
  const api = await mockChat();
  t.after(() => api.server.close());
  const { chat, got, paces } = client(api.base);
  t.after(() => chat.stop());
  chat.start();
  await sleep(60);
  api.add("a1");
  await sleep(150);
  api.add("a2");
  await sleep(1300); // quiet for well over 0.3 s
  const quietSince = paces.find((p) => p.pace === "quiet")?.at;
  api.add("b1"); // arrives during a long wait
  await sleep(600);
  chat.stop();

  const stream = api.calls;
  const gaps = stream.slice(1).map((c, i) => ({ at: c.at, gap: c.at - stream[i].at }));
  assert.ok(quietSince, `the client went quiet (paces: ${JSON.stringify(paces.map((p) => p.pace))})`);
  const before = gaps.filter((g) => g.at < quietSince);
  const during = gaps.filter((g) => g.at > quietSince + 50 && g.at < quietSince + 1000);
  assert.ok(before.length >= 3 && before.every((g) => g.gap < 250), `short waits while active: ${before.map((g) => g.gap)}`);
  assert.ok(during.length >= 1 && during.every((g) => g.gap >= 350), `long waits while quiet: ${during.map((g) => g.gap)}`);
  const backToActive = paces.findLast((p) => p.pace === "active");
  assert.ok(backToActive && backToActive.at > quietSince, "back to active after a message");
  assert.equal(backToActive.waitSec, 0.05);
  const after = gaps.filter((g) => g.at > backToActive.at + 30);
  assert.ok(after.length >= 2 && after.every((g) => g.gap < 250), `short waits again: ${after.map((g) => g.gap)}`);
  assert.equal(paces.find((p) => p.pace === "quiet").waitSec, 0.4);
  const quietRate = paces.find((p) => p.pace === "quiet").perHour;
  assert.ok(quietRate > 0 && quietRate < backToActive.perHour, `units per hour follow the pace: quiet ${quietRate}, active ${backToActive.perHour}`);
  // Never skipped: every message once, in order, each call resuming where the last ended.
  assert.deepEqual(got, ["a1", "a2", "b1"]);
  for (let i = 1; i < stream.length; i++) assert.ok(stream[i].token !== null, `call ${i + 1} resumed with a page token`);
});

test("messages that arrive during a long wait are all delivered on the next check", async (t) => {
  const api = await mockChat();
  t.after(() => api.server.close());
  const { chat, got } = client(api.base);
  t.after(() => chat.stop());
  chat.start();
  await sleep(700); // quiet: now waiting 0.4 s between checks
  for (let i = 1; i <= 30; i++) api.add(`m${i}`);
  await sleep(700);
  chat.stop();
  assert.deepEqual(got, Array.from({ length: 30 }, (_, i) => `m${i + 1}`));
});

test("queue: a message that arrived late still gets its 20 s, but nothing older than 40 s since sent is read", () => {
  const q = new SpeechQueue({ maxSize: 5, maxAgeMs: 20000, maxSinceSentMs: 40000 });
  q.add({ id: "late", publishedAt: 0, receivedAt: 14000 }); // sent at 0, picked up 14 s later after a long wait
  q.add({ id: "prompt", publishedAt: 0, receivedAt: 1000 });
  q.add({ id: "very-late", publishedAt: 0, receivedAt: 30000 });
  assert.deepEqual(q.dropExpired(30000).map((i) => [i.id, i.expiredBy]), [["prompt", "received"]], "the old rule would also have dropped the late one at 20 s");
  assert.deepEqual(q.items.map((i) => i.id), ["late", "very-late"]);
  assert.deepEqual(q.dropExpired(34100).map((i) => [i.id, i.expiredBy]), [["late", "received"]]);
  assert.deepEqual(q.dropExpired(40100).map((i) => [i.id, i.expiredBy]), [["very-late", "sent"]], "40 s since sent, though only 10 s since it arrived");
  const old = new SpeechQueue({ maxSize: 5, maxAgeMs: 20000 });
  old.add({ id: "x", publishedAt: 0 });
  assert.equal(old.dropExpired(20001).length, 1, "items without an arrival time use the send time");
});

test("config: the since-sent limit may not be shorter than the arrival limit", () => {
  assert.deepEqual(validate(DEFAULTS), []);
  assert.equal(DEFAULTS.queue.maxSinceSentSec, 40);
  assert.deepEqual([DEFAULTS.chat.reconnectDelaySec, DEFAULTS.chat.quietDelaySec, DEFAULTS.chat.quietAfterSec], [5, 15, 180]);
  const bad = structuredClone(DEFAULTS);
  bad.queue.maxSinceSentSec = 10;
  assert.ok(validate(bad).some((e) => e.includes("maxSinceSentSec")));
});

test("quota: units per hour from recent use, hours left at that rate, hours to the daily reset", () => {
  let now = Date.UTC(2026, 11, 24, 20, 0, 0); // 12:00 Pacific
  const q = new QuotaTracker({ dailyLimit: 10000, now: () => now, log: { warn() {} } });
  assert.equal(q.status.perHour, 0);
  assert.equal(q.status.hoursLeft, null);
  assert.equal(q.status.resetInHours, 12);
  // Active chat: about 10 s connected plus a 5 s wait, 5 units each time.
  for (let i = 0; i < 80; i++) { q.spend(5); now += 15000; }
  assert.equal(q.status.perHour, 1200);
  assert.equal(q.status.hoursLeft, Math.round(((10000 - 400) / 1200) * 10) / 10);
  // Quiet chat: 10 s plus 15 s; the last 15 minutes count.
  for (let i = 0; i < 40; i++) { q.spend(5); now += 25000; }
  assert.equal(q.status.perHour, 720);
  now += 16 * 60000; // nothing spent for 16 minutes
  assert.equal(q.status.perHour, 0);
});
