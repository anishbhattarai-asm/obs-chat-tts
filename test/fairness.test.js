// Normal chatters must not be blocked unfairly: only spoken or waiting
// messages count for duplicates and rate limits, and only offensive words,
// links and phone numbers count toward an automatic mute.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/engine.js";
import { Regulars } from "../src/names.js";
import { DEFAULTS, upgradeLegacy, validate } from "../src/config.js";
import { PRESETS, limitValues, cleanLimits, withLimits, presetOf } from "../src/limits.js";
import { makeModerator, msg, silentLog, testConfig } from "./helpers.js";

const T = "!tts ";
const U = "UCinventedViewerRavi0001";
const S = 1000;
const tick = () => new Promise((r) => setImmediate(r));

// An engine with a stand-in voice and a stand-in OBS page that plays every
// clip at once. now() is set by the test.
function rig(over = {}) {
  const clock = { t: 0, now() { return this.t; } };
  const moderator = makeModerator(over);
  const tts = { status: {}, synth: async () => ({ audio: Buffer.from("mp3"), durationSec: 2, totalMs: 1 }) };
  const e = new Engine({ config: testConfig(over), moderator, tts, clock, log: silentLog });
  e.overlayConnected();
  e.on("overlay", (m) => {
    if (m.type !== "play") return;
    setImmediate(() => { e.onPlaying(m.id); e.finish(m.id); });
  });
  // Sends a message at time t (seconds) and lets it play if it was accepted.
  const send = async (t, text, user = U) => {
    clock.t = t * S;
    const r = e.onChat({ ...msg(T + text, { userId: user, user: "@ravi_invented" }), publishedAt: clock.t, receivedAt: clock.t });
    for (let i = 0; i < 6; i++) await tick();
    return r.ok ? "spoken_or_queued" : r.reason;
  };
  const spoken = () => e.recentSpoken.map((x) => x.text.replace(/^.* says, /, ""));
  return { e, clock, moderator, send, spoken };
}

test("the exact case: A spoken, two rate-limited, then gg bro again after the limit: spoken", async () => {
  const { e, send, spoken } = rig();
  try {
    assert.equal(await send(0, "message A"), "spoken_or_queued");
    assert.equal(await send(4, "next game kab hai"), "user_rate_limit");
    assert.equal(await send(7, "gg bro"), "user_rate_limit");
    assert.equal(await send(12, "gg bro"), "spoken_or_queued", "the rate-limited gg bro must not make this a duplicate");
    assert.deepEqual(spoken(), ["gg bro", "message A"]);
  } finally {
    e.close();
  }
});

test("the same case with the busy limits and the times from the real stream", async () => {
  const { e, send, spoken } = rig(PRESETS.busy);
  try {
    assert.equal(await send(0, "message A"), "spoken_or_queued");
    assert.equal(await send(16, "next game kab hai"), "user_rate_limit");
    assert.equal(await send(38, "kal live aaoge kya"), "spoken_or_queued");
    assert.equal(await send(60, "gg bro"), "user_rate_limit");
    assert.equal(await send(99, "gg bro"), "spoken_or_queued");
    assert.deepEqual(spoken(), ["gg bro", "kal live aaoge kya", "message A"]);
  } finally {
    e.close();
  }
});

test("spoken messages still count: same text from the same person is allowed again after 60 s", async () => {
  const { e, send } = rig();
  try {
    assert.equal(await send(0, "stream bahut mast hai"), "spoken_or_queued");
    assert.equal(await send(30, "stream bahut mast hai"), "duplicate_self");
    assert.equal(await send(35, "stream bahut mast hai", "UCsomeoneElse0000000001"), "duplicate_other");
    assert.equal(await send(61, "stream bahut mast hai"), "spoken_or_queued");
  } finally {
    e.close();
  }
});

test("a message dropped from a full queue: the retry is not a duplicate and not rate-limited", async () => {
  const { e, clock, moderator } = rig({ queue: { maxSize: 1, maxAgeSec: 20 } });
  try {
    e.pause();
    const at = (t, text, user) => { clock.t = t * S; return e.onChat({ ...msg(T + text, { userId: user }), publishedAt: clock.t }); };
    assert.ok(at(0, "first try", U).ok);
    assert.ok(at(1, "something else", "UCother0000000000000001").ok);
    assert.equal(e.stats.reasons.queue_full_dropped, 1);
    const retry = at(2, "first try", U);
    assert.ok(retry.ok, `retry was ${retry.reason}`);
    assert.equal(moderator.rates.users.get(U).length, 1, "only the waiting message holds a place");
  } finally {
    e.close();
  }
});

test("a message that expired or failed in the voice gives its place back", async () => {
  const { e, clock } = rig();
  try {
    e.pause();
    clock.t = 0;
    assert.ok(e.onChat({ ...msg(`${T}hello there`, { userId: U }), publishedAt: 0 }).ok);
    clock.t = 25 * S;
    e.sweep();
    assert.equal(e.stats.reasons.expired, 1);
    const again = e.onChat({ ...msg(`${T}hello there`, { userId: U }), publishedAt: clock.t });
    assert.ok(again.ok, `retry was ${again.reason}`);
  } finally {
    e.close();
  }
});

test("a blocked message does not use up or restart the rate limit", () => {
  const m = makeModerator();
  assert.ok(m.check(msg(`${T}first`, { userId: U }), 0).ok);
  assert.equal(m.check(msg(`${T}check www.x.com`, { userId: U }), 11 * S).reason, "link");
  assert.equal(m.check(msg(`${T}bhai tu chutiya hai`, { userId: U }), 12 * S).reason, "blocked_word");
  assert.ok(m.check(msg(`${T}second`, { userId: U }), 13 * S).ok, "blocked messages did not count");
  assert.equal(m.check(msg(`${T}third`, { userId: U }), 15 * S).reason, "user_rate_limit");
  assert.equal(m.check(msg(`${T}third`, { userId: U }), 18 * S).reason, "user_rate_limit", "a rate-limited try does not restart the wait");
  assert.ok(m.check(msg(`${T}third`, { userId: U }), 23 * S).ok);
});

test("strikes: rate limits, duplicates, a full queue and long messages never lead to a mute", () => {
  const m = makeModerator();
  const long = "bahut lamba message ".repeat(8);
  let t = 0;
  for (let i = 0; i < 12; i++) {
    const r = m.check(msg(`${T}${i % 3 ? "same text again" : long}`, { userId: U }), (t += 2) * S);
    assert.equal(r.mutedUntil, undefined, `muted after ${r.reason}`);
  }
  assert.equal(m.mutes.isMuted(U, t * S), null);
  // Offensive words, links and phone numbers do.
  const V = "UCbadwords0000000000001";
  m.check(msg(`${T}bhai tu chutiya hai`, { userId: V }), 100 * S);
  m.check(msg(`${T}check www.x.com`, { userId: V }), 101 * S);
  const third = m.check(msg(`${T}call 9841234567`, { userId: V }), 102 * S);
  assert.ok(third.mutedUntil, "three strikes mute");
});

test("older configs: strike reasons that no longer count are dropped", () => {
  const up = upgradeLegacy({ strikes: { reasons: ["blocked_word", "link", "phone", "email", "duplicate_self", "too_long_chars", "too_long_words"] } });
  assert.deepEqual(up.strikes.reasons, ["blocked_word", "link", "phone"]);
  assert.deepEqual(DEFAULTS.strikes.reasons, ["blocked_word", "link", "phone"]);
  assert.ok(validate({ ...structuredClone(DEFAULTS), strikes: { ...DEFAULTS.strikes, reasons: ["duplicate_self"] } }).some((e) => e.startsWith("strikes.reasons")));
});

test("defaults are the small stream limits; busy is the old values", () => {
  assert.equal(presetOf(limitValues(DEFAULTS)), "small");
  assert.deepEqual(DEFAULTS.perUser, { minIntervalSec: 10, maxPerWindow: 20, windowMin: 10, regulars: { enabled: false, minIntervalSec: 5 } });
  assert.equal(DEFAULTS.duplicates.windowSec, 60);
  assert.equal(DEFAULTS.global.maxPerMinute, 8);
  assert.equal(DEFAULTS.queue.maxSize, 3);
  const busy = withLimits(DEFAULTS, PRESETS.busy);
  assert.equal(presetOf(limitValues(busy)), "busy");
  assert.equal(busy.perUser.minIntervalSec, 30);
  assert.equal(busy.perUser.maxPerWindow, 5);
  assert.equal(busy.perUser.regulars.enabled, false, "presets leave the regulars setting alone");
  assert.deepEqual(validate(busy), []);
});

test("limits from the control page: only known keys, and bad numbers are refused", () => {
  const c = cleanLimits({ perUser: { minIntervalSec: "15", hack: 1 }, port: 80, queue: { maxSize: "abc" } });
  assert.equal(c.perUser.minIntervalSec, 15);
  assert.equal(c.perUser.hack, undefined);
  assert.equal(c.port, undefined);
  const next = withLimits(DEFAULTS, c);
  assert.equal(next.port, DEFAULTS.port);
  assert.ok(validate(next).some((e) => e.startsWith("queue.maxSize")));
});

test("nicknamed regulars: optional 5 s limit, off by default", () => {
  const regs = new Regulars({ log: silentLog });
  regs.upsert({ channelId: U, nickname: "Inmaya" });
  const off = makeModerator();
  off.regulars = regs;
  assert.ok(off.check(msg(`${T}one`, { userId: U }), 0).ok);
  assert.equal(off.check(msg(`${T}two`, { userId: U }), 6 * S).reason, "user_rate_limit");
  const on = makeModerator({ perUser: { ...DEFAULTS.perUser, regulars: { enabled: true, minIntervalSec: 5 } } });
  on.regulars = regs;
  assert.ok(on.check(msg(`${T}one`, { userId: U }), 0).ok);
  assert.ok(on.check(msg(`${T}two`, { userId: U }), 6 * S).ok, "a nicknamed regular may send again after 5 s");
  const N = "UCnotARegular0000000001";
  assert.ok(on.check(msg(`${T}one more`, { userId: N }), 0).ok);
  assert.equal(on.check(msg(`${T}two more`, { userId: N }), 6 * S).reason, "user_rate_limit", "others keep the 10 s limit");
});
