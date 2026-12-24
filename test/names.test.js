// Names said before messages: nicknames, cleaned YouTube names, "Someone".
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanName, chooseName, Regulars, Chatters, pickScript, validNickname } from "../src/names.js";
import { parseChannelRef, lookupChannel } from "../src/chat/channel.js";
import { Engine } from "../src/engine.js";
import { makeModerator, msg, realFilter, silentLog, testConfig } from "./helpers.js";

const T = "!tts ";
const X = "UCxxxxxxxxxxxxxxxxxxxxx1";
// Each check 2 minutes after the last, so duplicate and rate limits stay out of the way.
let clock = 0;
const later = () => (clock += 120000);

function regs(entries = []) {
  const r = new Regulars({ log: silentLog });
  for (const e of entries) r.upsert(e);
  return r;
}

function withRegulars(entries, over = {}) {
  const m = makeModerator(over);
  m.regulars = regs(entries);
  return m;
}

test("the four examples", () => {
  const m = withRegulars([{ channelId: X, name: "X", nickname: "Y" }]);
  assert.equal(m.check(msg(`${T}hello bro`, { userId: X, user: "X" }), later()).item.text, "Y says, hello bro");
  assert.equal(m.check(msg(`${T}hello bro`, { user: "@ravi_gamer_4821" }), later()).item.text, "ravi gamer says, hello bro");
  const bad = m.check(msg(`${T}hello bro`, { user: "ChutiyaGamer99" }), later());
  assert.equal(bad.ok, true, "an offensive name no longer skips a clean message");
  assert.equal(bad.item.text, "Someone says, hello bro");
  assert.equal(bad.item.nameSource, "someone");
  assert.equal(m.check(msg(`${T}भाई क्या हाल है`, { userId: X, user: "X" }), later()).item.text, "Y ने कहा, भाई क्या हाल है");
});

test("Hindi message from an offensive name: किसी ने कहा", () => {
  const m = makeModerator();
  assert.equal(m.check(msg(`${T}भाई क्या हाल है`, { user: "@bhosdike_420" }), later()).item.text, "किसी ने कहा, भाई क्या हाल है");
});

test("an offensive message is still blocked, whatever the name", () => {
  const m = withRegulars([{ channelId: X, nickname: "Y" }]);
  assert.equal(m.check(msg(`${T}bhai tu chutiya hai`, { userId: X, user: "X" }), later()).reason, "blocked_word");
  assert.equal(m.check(msg(`${T}bhai tu chutiya hai`, { user: "ChutiyaGamer99" }), later()).reason, "blocked_word");
});

test("Punjabi in Gurmukhi: the words around it are converted for the Hindi voice too", () => {
  const m = withRegulars([{ channelId: X, nickname: "Y" }]);
  const r = m.check(msg(`${T}ਕੀ ਹਾਲ ਹੈ ਵੀਰੇ`, { userId: X, user: "X" }), later());
  assert.ok(r.ok, r.reason);
  assert.ok(r.item.text.startsWith("Y ने"), r.item.text);
  assert.ok(!/[\u0A00-\u0A7F]/.test(r.item.text), "no Gurmukhi left for the Hindi voice");
});

test("names are cleaned, but kept close to the original", () => {
  const cases = [
    ["@ravi_gamer_4821", "ravi gamer"],
    ["RaviGamer", "Ravi Gamer"],
    ["\u{1D4E1}\u{1D4EA}\u{1D4FF}\u{1D4F2} \u{1F525}\u{1F525}", "Ravi"],
    ["@Simran.Kaur", "Simran Kaur"],
    ["rahul123", "rahul"],
    ["Priya", "Priya"],
    ["Gamer 99", "Gamer 99"],
    ["@राहुल_शर्मा_2024", "राहुल शर्मा"],
    ["Ravi Kumar Sharma Official Channel", "Ravi Kumar Sharma"],
    ["@user-xk9fw2lq1z", ""],
    ["\u{1F525}\u{1F525}\u{1F525}", ""],
    ["___", ""],
  ];
  for (const [raw, want] of cases) assert.equal(cleanName(raw), want, raw);
  for (const [raw] of cases) assert.ok([...cleanName(raw)].length <= 20, raw);
});

test("nothing speakable left, or never say: Someone", () => {
  const m = withRegulars([{ channelId: X, name: "X", neverSay: true }]);
  assert.equal(m.check(msg(`${T}hello bro`, { user: "\u{1F525}\u{1F525}" }), later()).item.text, "Someone says, hello bro");
  assert.equal(m.check(msg(`${T}hello there`, { userId: X, user: "Perfectly Fine" }), later()).item.text, "Someone says, hello there");
});

test("modes: regulars only, and off", () => {
  const entries = [{ channelId: X, nickname: "Y" }];
  const reg = withRegulars(entries, { names: { ...testConfig().names, mode: "regulars" } });
  assert.equal(reg.check(msg(`${T}hello bro`, { userId: X }), later()).item.text, "Y says, hello bro");
  assert.equal(reg.check(msg(`${T}hello bro`, { user: "Priya" }), later()).item.text, "hello bro");
  const off = withRegulars(entries, { names: { ...testConfig().names, mode: "off" } });
  assert.equal(off.check(msg(`${T}hello bro`, { userId: X }), later()).item.text, "hello bro");
  assert.equal(off.check(msg(`${T}hello bro`, { user: "ChutiyaGamer99" }), later()).item.text, "hello bro");
});

test("chooseName checks the raw, cleaned and converted name", () => {
  const wf = realFilter();
  assert.equal(chooseName({ msg: { user: "xx_fucker_xx" }, mode: "all", regulars: regs(), wordFilter: wf }).source, "someone");
  assert.equal(chooseName({ msg: { user: "Gandhi_Fan" }, mode: "all", regulars: regs(), wordFilter: wf }).name, "Gandhi Fan");
  assert.equal(chooseName({ msg: { user: "Priya" }, mode: "all", regulars: regs(), wordFilter: wf, nickname: "Pri" }).name, "Pri");
});

test("the template follows the message's writing system", () => {
  const say = testConfig().names.say;
  assert.equal(pickScript("hello bro", say), "Latin");
  assert.equal(pickScript("भाई क्या हाल है", say), "Devanagari");
  assert.equal(pickScript("ਕੀ ਹਾਲ ਹੈ", say), "Gurmukhi");
  assert.equal(pickScript("வணக்கம்", say), "Latin", "a script with no entry falls back to Latin");
});

test("nicknames: one line, 1 to 30 characters", () => {
  assert.ok(validNickname("Y"));
  assert.ok(validNickname("राहुल भाई"));
  assert.ok(!validNickname(""));
  assert.ok(!validNickname("   "));
  assert.ok(!validNickname("a".repeat(31)));
  assert.ok(!validNickname("two\nlines"));
});

test("regulars are saved and loaded again; an empty entry is removed", () => {
  const dir = mkdtempSync(join(tmpdir(), "regulars-"));
  try {
    const path = join(dir, "regulars.json");
    const a = new Regulars({ path, log: silentLog });
    a.upsert({ channelId: X, name: "X", nickname: "Y" });
    a.upsert({ channelId: "UCyyyyyyyyyyyyyyyyyyyyy2", name: "Z", neverSay: true });
    const b = new Regulars({ path, log: silentLog });
    assert.equal(b.get(X).nickname, "Y");
    assert.equal(b.get("UCyyyyyyyyyyyyyyyyyyyyy2").neverSay, true);
    assert.equal(b.upsert({ channelId: "UCyyyyyyyyyyyyyyyyyyyyy2", neverSay: false }), null);
    assert.equal(new Regulars({ path, log: silentLog }).get("UCyyyyyyyyyyyyyyyyyyyyy2"), null);
    b.seen(X, "@x_new_name");
    assert.equal(new Regulars({ path, log: silentLog }).get(X).name, "@x_new_name");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recent chatters: message counts, test messages ignored", () => {
  const c = new Chatters();
  for (let i = 0; i < 3; i++) c.seen({ id: `m${i}`, userId: X, user: "@x" });
  c.seen({ id: "m9", userId: "UCzzzzzzzzzzzzzzzzzzzzz3", user: "@z" });
  c.seen({ id: "test-1", userId: X, user: "@x" });
  assert.deepEqual(c.top().map((x) => [x.name, x.count]), [["@x", 3], ["@z", 1]]);
  assert.equal(c.byName("x").channelId, X);
});

test("channel references: URL, @handle, ID", () => {
  assert.deepEqual(parseChannelRef("https://www.youtube.com/@ravi_gamer"), { kind: "handle", value: "@ravi_gamer" });
  assert.deepEqual(parseChannelRef("youtube.com/@ravi_gamer/videos"), { kind: "handle", value: "@ravi_gamer" });
  assert.deepEqual(parseChannelRef("@ravi_gamer"), { kind: "handle", value: "@ravi_gamer" });
  assert.deepEqual(parseChannelRef(`https://www.youtube.com/channel/${X}`), { kind: "id", value: X });
  assert.deepEqual(parseChannelRef(X), { kind: "id", value: X });
  assert.deepEqual(parseChannelRef("https://m.youtube.com/user/OldName"), { kind: "username", value: "OldName" });
  assert.equal(parseChannelRef("https://www.youtube.com/c/Custom").kind, "bad");
  assert.equal(parseChannelRef("https://evil.example/@ravi").kind, "bad");
  assert.equal(parseChannelRef("just a name").kind, "bad");
});

test("channel lookup: one call, key in a header, 1 quota unit", async () => {
  const calls = [];
  let spent = 0;
  const quota = { canSpend: () => true, spend: (u) => { spent += u; } };
  const fetchImpl = async (url, opts) => {
    calls.push({ url, key: opts.headers["X-Goog-Api-Key"] });
    return new Response(JSON.stringify({ items: [{ id: X, snippet: { title: "Ravi", customUrl: "@ravi_gamer" } }] }), { status: 200 });
  };
  const r = await lookupChannel({ kind: "handle", value: "@ravi_gamer" }, { apiKey: "KEY123", quota, fetchImpl });
  assert.deepEqual(r, { channelId: X, name: "Ravi", handle: "@ravi_gamer" });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.includes("forHandle=%40ravi_gamer"));
  assert.ok(!calls[0].url.includes("KEY123"), "the key is never in the URL");
  assert.equal(calls[0].key, "KEY123");
  assert.equal(spent, 1);
  const none = async () => new Response(JSON.stringify({ items: [] }), { status: 200 });
  await assert.rejects(lookupChannel({ kind: "handle", value: "@nobody_here" }, { apiKey: "KEY123", quota, fetchImpl: none }), /no channel found/);
  await assert.rejects(lookupChannel({ kind: "handle", value: "@x_y_z" }, { apiKey: "", quota, fetchImpl }), /No API key is saved/);
});

function engineWith(moderator) {
  const synths = [];
  const tts = {
    status: {},
    synth: async (text) => { synths.push(text); return { audio: Buffer.from("x"), durationSec: 9, totalMs: 1 }; },
  };
  const clock = { now: () => 1000 };
  const e = new Engine({ config: testConfig({ queue: { maxSize: 3, maxAgeSec: 3600 } }), moderator, tts, clock, log: silentLog });
  return { e, synths };
}

test("a new nickname or never say reaches waiting messages at once", async () => {
  const m = withRegulars([]);
  const { e, synths } = engineWith(m);
  try {
    e.pausedByUser = true; // keep it in the queue
    e.onChat({ ...msg(`${T}hello bro`, { userId: X, user: "@ravi_gamer_4821" }), publishedAt: 1000 });
    assert.equal(e.queue.items[0].text, "ravi gamer says, hello bro");
    m.regulars.upsert({ channelId: X, nickname: "Ravi bhai" });
    assert.equal(e.refreshNames(X), 1);
    assert.equal(e.queue.items[0].text, "Ravi bhai says, hello bro");
    m.regulars.upsert({ channelId: X, nickname: "", neverSay: true });
    e.refreshNames(X);
    assert.equal(e.queue.items[0].text, "Someone says, hello bro");
    e.resume();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(synths, ["Someone says, hello bro"], "only the latest text is made into audio");
    assert.equal(e.queue.items[0].state, "ready", "9 s audio passes: the name does not count against the 8 s limit");
  } finally {
    e.close();
  }
});

test("Test speaks a typed nickname without moderation or saving", () => {
  const m = withRegulars([]);
  const { e } = engineWith(m);
  try {
    e.pausedByUser = true;
    const item = e.sayTest({ userId: X, user: "X", message: "hello bro, this is a test", nickname: "Y" });
    assert.equal(item.text, "Y says, hello bro, this is a test");
    assert.equal(m.regulars.get(X), null);
  } finally {
    e.close();
  }
});
