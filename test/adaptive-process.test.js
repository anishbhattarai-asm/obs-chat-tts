// The real app against a local mock of the YouTube API (no real key, no
// quota): chat checks speed up and slow down, and the control page gets the
// wait, the units per hour and the hours left.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import http from "node:http";
import { root } from "./helpers.js";
import { readJson } from "../src/util/atomic.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
async function until(cond, ms) { const end = Date.now() + ms; while (Date.now() < end) { const v = await cond(); if (v) return v; await sleep(200); } return null; }

test("app with a mock YouTube API: wait 1 s while active, 3 s after 10 s of quiet, figures on the control page", { timeout: 60000 }, async (t) => {
  const messages = [];
  const calls = [];
  const yt = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    res.setHeader("Date", new Date().toUTCString());
    res.setHeader("Content-Type", "application/json");
    calls.push({ path: url.pathname, at: Date.now(), key: req.headers["x-goog-api-key"] });
    if (url.pathname.endsWith("/videos")) return res.end(JSON.stringify({ items: [{ liveStreamingDetails: { activeLiveChatId: "CHAT1", actualStartTime: "x" } }] }));
    const from = Number(url.searchParams.get("pageToken") ?? messages.length);
    res.end(`[${JSON.stringify({ nextPageToken: String(messages.length), items: messages.slice(from) })}]`);
  });
  await new Promise((r) => yt.listen(0, "127.0.0.1", r));
  t.after(() => yt.close());
  const add = (id) => messages.push({ id, snippet: { type: "textMessageEvent", publishedAt: new Date(Date.now() + 1500).toISOString(), textMessageDetails: { messageText: `!tts hello ${id}` } }, authorDetails: { channelId: `UCmockviewer${id}`, displayName: `Viewer ${id}` } });

  const dir = mkdtempSync(join(tmpdir(), "ttsadapt"));
  const port = await freePort();
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port, updates: { check: false }, youtube: { autoConnect: false }, chat: { reconnectDelaySec: 1, quietDelaySec: 3, quietAfterSec: 10 } }));
  writeFileSync(join(dir, ".env"), `YOUTUBE_API_KEY=AIza${"M".repeat(35)}\n`); // invented: only the mock sees it
  const app = spawn(process.execPath, [join(root, "src/main.js"), `--data-dir=${dir}`], { cwd: root, env: { ...process.env, CHAT_TTS_YOUTUBE_BASE: `http://127.0.0.1:${yt.address().port}/youtube/v3` }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  app.stdout.on("data", (d) => { out += d; });
  t.after(() => app.kill());
  assert.ok(await until(() => readJson(join(dir, "status.json"))?.state === "ready", 15000), out);
  const token = readFileSync(join(dir, "token.txt"), "utf8").trim();
  const call = (body) => fetch(`http://127.0.0.1:${port}/api/control`, { method: "POST", headers: { "Content-Type": "application/json", "X-TTS-Token": token }, body: JSON.stringify(body) }).then((r) => r.json());
  async function state() {
    const res = await fetch(`http://127.0.0.1:${port}/events/control?token=${token}`);
    let text = "";
    for await (const c of res.body) { text += new TextDecoder().decode(c); if (/data: \{"type":"state".*\n\n/s.test(text)) break; }
    return JSON.parse(text.split("\n").find((l) => l.startsWith('data: {"type":"state"')).slice(6)).state;
  }
  assert.equal((await call({ action: "connect", url: "https://www.youtube.com/watch?v=k0GEj6r44RI" })).ok, true);
  assert.ok(await until(async () => (await state()).chat.state === "live", 10000), "connected to the mock");
  add("1");
  const s1 = await until(async () => { const s = await state(); return s.chat.received >= 1 ? s : null; }, 8000);
  assert.ok(s1, "a message arrived");
  assert.deepEqual([s1.chat.pace, s1.chat.waitSec], ["active", 1]);
  const quiet = await until(async () => { const s = await state(); return s.chat.pace === "quiet" ? s : null; }, 20000);
  assert.ok(quiet, "quiet after 10 s without messages");
  assert.equal(quiet.chat.waitSec, 3);
  assert.ok(quiet.quota.perHour > 0 && quiet.quota.hoursLeft > 0 && quiet.quota.resetInHours > 0, JSON.stringify(quiet.quota));
  add("2");
  const again = await until(async () => { const s = await state(); return s.chat.received >= 2 && s.chat.pace === "active" ? s : null; }, 10000);
  assert.ok(again, "back to active after a message");
  assert.equal(again.chat.waitSec, 1);
  assert.ok(quiet.chat.perHour < again.chat.perHour, `units per hour follow the pace: quiet ${quiet.chat.perHour}, active ${again.chat.perHour}`);
  // A mock connection closes almost at once: about 5 units per 3 s wait.
  assert.ok(quiet.chat.perHour <= 6000 && quiet.chat.perHour > 3000, `quiet estimate ${quiet.chat.perHour}`);
  assert.ok(calls.every((c) => c.key === `AIza${"M".repeat(35)}`), "every call went to the mock with the invented key");
  const log = readFileSync(join(dir, "logs", "chat.jsonl"), "utf8");
  assert.match(log, /"pace":"quiet","waitSec":3/, "the pace change is in the connection log");
  assert.ok(!log.includes("hello"), "no chat text in the connection log");
});

test("the mock API override accepts loopback addresses only", { timeout: 30000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ttsadapt"));
  const port = await freePort();
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port, updates: { check: false }, youtube: { autoConnect: false } }));
  const app = spawn(process.execPath, [join(root, "src/main.js"), `--data-dir=${dir}`], { cwd: root, env: { ...process.env, CHAT_TTS_YOUTUBE_BASE: "http://evil.example:8080/youtube/v3" }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  app.stdout.on("data", (d) => { out += d; });
  t.after(() => app.kill());
  assert.ok(await until(() => readJson(join(dir, "status.json"))?.state === "ready", 15000), out);
  assert.ok(!out.includes("mock YouTube API"), "a non-loopback address is ignored");
});
