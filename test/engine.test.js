import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/engine.js";
import { SpeechQueue } from "../src/queue.js";
import { makeModerator, testConfig, silentLog } from "./helpers.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LINES = ["bhai kya kar raha hai", "stream mast hai", "next match kab", "hello from Delhi", "headshot op", "camp mat kar", "rush karo", "gun konsi hai"];

class FakeTts {
  constructor({ delayMs = 20, seconds = 0.15, failVoices = [] } = {}) {
    Object.assign(this, { delayMs, seconds, failVoices });
    this.calls = [];
    this.status = { state: "ok" };
  }
  configure() {}
  close() {}
  backoffMs() { return 0; }
  async synth(text, voice) {
    this.calls.push({ text, voice, at: Date.now() });
    await sleep(this.delayMs);
    if (this.failVoices.includes(voice)) { const e = new Error(`${voice} failed`); e.code = "no_audio"; throw e; }
    const seconds = typeof this.seconds === "function" ? this.seconds(text) : this.seconds;
    return { audio: Buffer.alloc(Math.round(seconds * 6000)), durationSec: seconds, totalMs: this.delayMs, cached: false };
  }
}

function setup({ cfg = {}, tts = new FakeTts(), overlay = true } = {}) {
  const config = testConfig({ ttsOnly: { enabled: false, prefix: "!tts" }, ...cfg });
  const moderator = makeModerator(config);
  const clock = { now: () => Date.now(), offsetMs: 0 };
  const blocked = [];
  const engine = new Engine({ config, moderator, tts, clock, log: silentLog, blockLog: { write: (r) => blocked.push(r) } });
  const plays = [];
  // A pretend OBS page: starts at once, ends after the clip's duration.
  engine.on("overlay", (m) => {
    if (m.type !== "play") return;
    plays.push({ id: m.id, at: Date.now() });
    setTimeout(() => engine.onPlaying(m.id), 2);
    const dur = engine.current?.durationSec ?? 0.1;
    setTimeout(() => engine.finish(m.id), dur * 1000);
  });
  if (overlay) engine.overlayConnected();
  let n = 0;
  const say = (text, extra = {}) => engine.onChat({ id: `e${++n}`, userId: `UCe${n}`, user: `U${n}`, text, publishedAt: Date.now(), ...extra });
  return { engine, tts, blocked, plays, say, config };
}

test("queue: holds 3, oldest dropped; 20 s after publishedAt is too late", () => {
  const q = new SpeechQueue({ maxSize: 3, maxAgeMs: 20000 });
  for (let i = 0; i < 3; i++) assert.deepEqual(q.add({ id: i, publishedAt: 0 }), []);
  assert.equal(q.add({ id: 3, publishedAt: 0 })[0].id, 0);
  assert.equal(q.dropExpired(20000).length, 0);
  assert.equal(q.dropExpired(20001).length, 3);
});

test("speaks in order, preparing the next clip while the current one plays", async () => {
  const { engine, tts, plays, say } = setup();
  say(LINES[0]);
  say(LINES[1]);
  await sleep(60);
  // While clip 1 plays (150 ms), clip 2 has already been synthesised.
  assert.equal(plays.length, 1);
  assert.equal(tts.calls.length, 2);
  assert.equal(engine.queue.peek()?.state, "ready");
  await sleep(400);
  assert.equal(plays.length, 2);
  assert.equal(engine.stats.spoken, 2);
  assert.equal(engine.latencyStats().count, 2);
  assert.ok(engine.latencyStats().medianMs < 1000);
  engine.close();
});

test("queue of 3 under load: the oldest waiting message is dropped", async () => {
  const { engine, blocked, say } = setup({ tts: new FakeTts({ delayMs: 5, seconds: 1 }) });
  for (let i = 0; i < 5; i++) say(LINES[i]);
  await sleep(30);
  assert.ok(engine.queue.size <= 3);
  assert.ok(blocked.some((b) => b.reason === "queue_full_dropped"));
  engine.close();
});

test("a late arrival keeps its 20 s from arriving; anything 40 s past sending is dropped", async () => {
  const { engine, blocked } = setup({ overlay: false });
  // Sent 19.5 s ago but only just received (a long wait between checks).
  engine.onChat({ id: "late", userId: "UClate", user: "Late", text: "late message here", publishedAt: Date.now() - 19500 });
  // Sent 39.5 s ago: past the 40 s limit within a second.
  engine.onChat({ id: "old", userId: "UCold", user: "Old", text: "very old message", publishedAt: Date.now() - 39500 });
  await sleep(1300); // the sweeper runs every second
  assert.deepEqual(engine.queue.items.map((i) => i.id), ["late"]);
  const old = blocked.find((b) => b.id === "old");
  assert.equal(old?.reason, "expired");
  assert.match(old.detail, /40 s after it was sent/);
  engine.close();
});

test("OBS source hidden: stop, clear, pause; shown again: resume", async () => {
  const { engine, tts, blocked, plays, say } = setup({ tts: new FakeTts({ seconds: 1 }) });
  say(LINES[0]);
  say(LINES[1]);
  await sleep(50);
  assert.ok(engine.current);
  const stops = [];
  engine.on("overlay", (m) => m.type === "stop" && stops.push(m));
  engine.setVisible(false);
  assert.equal(engine.current, null);
  assert.equal(engine.queue.size, 0);
  assert.equal(stops.length, 1);
  assert.ok(blocked.some((b) => b.reason === "source_hidden"));
  const callsBefore = tts.calls.length;
  say(LINES[2]);
  await sleep(50);
  assert.equal(tts.calls.length, callsBefore, "nothing is synthesised while hidden");
  engine.setVisible(true);
  await sleep(60);
  assert.equal(plays.at(-1).id, engine.current?.id);
  engine.close();
});

test("stop button: silence, empty queue, paused until resumed", async () => {
  const { engine, say, plays } = setup({ tts: new FakeTts({ seconds: 1 }) });
  say(LINES[0]);
  say(LINES[1]);
  await sleep(50);
  engine.stopAll();
  assert.equal(engine.current, null);
  assert.equal(engine.queue.size, 0);
  assert.equal(engine.pausedByUser, true);
  const n = plays.length;
  say(LINES[2]);
  await sleep(60);
  assert.equal(plays.length, n);
  engine.resume();
  await sleep(60);
  assert.equal(plays.length, n + 1);
  engine.close();
});

test("fallback: Swara is used when Madhur fails", async () => {
  const { engine, tts, say } = setup({ tts: new FakeTts({ failVoices: ["hi-IN-MadhurNeural"] }) });
  say(LINES[0]);
  await sleep(80);
  assert.deepEqual(tts.calls.map((c) => c.voice), ["hi-IN-MadhurNeural", "hi-IN-SwaraNeural"]);
  assert.equal(engine.current?.voice, "hi-IN-SwaraNeural");
  engine.close();
});

test("audio longer than 8 s is skipped after synthesis", async () => {
  const { engine, blocked, say, plays } = setup({ tts: new FakeTts({ seconds: 9 }) });
  say(LINES[0]);
  await sleep(60);
  assert.equal(plays.length, 0);
  assert.equal(blocked[0].reason, "too_long_speech");
  engine.close();
});

test("a message deleted on YouTube is removed before it plays", async () => {
  const { engine, blocked, say } = setup({ tts: new FakeTts({ seconds: 1 }) });
  say(LINES[0]);
  say(LINES[1], { id: "gone" });
  await sleep(10);
  engine.removeMessage("gone", "deleted_on_youtube");
  assert.ok(!engine.queue.items.some((i) => i.id === "gone"));
  assert.equal(blocked.find((b) => b.id === "gone")?.reason, "deleted_on_youtube");
  engine.close();
});

test("approval mode: waits for approval, then speaks", async () => {
  const { engine, plays, say } = setup();
  engine.setApproval(true);
  say(LINES[0], { id: "ask" });
  await sleep(40);
  assert.equal(plays.length, 0);
  assert.equal(engine.pending.length, 1);
  engine.approve("ask");
  await sleep(60);
  assert.equal(plays.length, 1);
  engine.close();
});

test("no OBS page connected: nothing is dispatched", async () => {
  const { engine, plays, say } = setup({ overlay: false });
  say(LINES[0]);
  await sleep(60);
  assert.equal(plays.length, 0);
  assert.equal(engine.queue.peek()?.state, "ready");
  engine.close();
});

test("latency log records YouTube delivery time separately", async () => {
  const lines = [];
  const config = testConfig({ ttsOnly: { enabled: false, prefix: "!tts" } });
  const engine = new Engine({ config, moderator: makeModerator(config), tts: new FakeTts(), clock: { now: () => Date.now(), offsetMs: 0 }, log: silentLog, latencyLog: { write: (r) => lines.push(r) } });
  engine.on("overlay", (m) => { if (m.type === "play") { setTimeout(() => engine.onPlaying(m.id), 2); setTimeout(() => engine.finish(m.id), 50); } });
  engine.overlayConnected();
  const now = Date.now();
  engine.onChat({ id: "d1", userId: "UCd", user: "D", text: "bhai kya kar raha hai", publishedAt: now - 2500, receivedAt: now - 400 });
  await sleep(150);
  assert.equal(lines.length, 1);
  assert.ok(Math.abs(lines[0].deliveryMs - 2100) < 50, `deliveryMs ${lines[0].deliveryMs}`);
  assert.ok(lines[0].delayMs >= 2500);
  engine.close();
});

test("voice choice: the language's voice if Edge offers it, else the default language's, else the fallback", () => {
  const config = testConfig({ languages: [
    { code: "hi", voice: "hi-IN-MadhurNeural", scripts: ["Devanagari"], default: true },
    { code: "pa", voice: "pa-IN-OjasNeural", scripts: ["Gurmukhi"] },
    { code: "ta", voice: "ta-IN-PallaviNeural", scripts: ["Tamil"] },
  ] });
  const engine = new Engine({ config, moderator: makeModerator(config), tts: new FakeTts(), clock: { now: () => Date.now(), offsetMs: 0 }, log: silentLog });
  assert.equal(engine.voiceFor("pa"), "pa-IN-OjasNeural", "list not known yet: try it");
  engine.liveVoices = ["hi-IN-MadhurNeural", "hi-IN-SwaraNeural", "ta-IN-PallaviNeural"];
  assert.equal(engine.voiceFor("pa"), "hi-IN-MadhurNeural", "no pa-IN voice offered: default language's voice");
  assert.equal(engine.voiceFor("ta"), "ta-IN-PallaviNeural");
  assert.equal(engine.voiceFor("xx"), "hi-IN-MadhurNeural", "unknown code: default");
  engine.liveVoices = ["hi-IN-SwaraNeural"];
  assert.equal(engine.voiceFor("ta"), "hi-IN-SwaraNeural", "nothing offered: fallback");
  engine.close();
});
