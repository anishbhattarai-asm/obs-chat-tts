import { test } from "node:test";
import assert from "node:assert/strict";
import { makeModerator, msg, realFilter, testConfig } from "./helpers.js";
import { estimateSpeechSec } from "../src/moderation/moderator.js";

const T = "!tts ";
// The default languages with romanToDevanagari switched per language.
const langs = (hi, pa) => testConfig().languages.map((l) => ({ ...l, romanToDevanagari: l.code === "hi" ? hi : pa }));

test("!tts-only mode is on by default and strips the prefix", () => {
  const m = makeModerator();
  assert.equal(m.check(msg("bhai kya kar raha hai"), 0).reason, "no_prefix");
  assert.equal(m.check(msg("!ttsbhai"), 0).reason, "no_prefix");
  const r = m.check(msg(`${T}bhai kya kar raha hai`), 0);
  assert.ok(r.ok);
  assert.equal(r.item.message, "bhai kya kar raha hai");
  const off = makeModerator({ ttsOnly: { enabled: false, prefix: "!tts" } });
  assert.ok(off.check(msg("bhai kya kar raha hai"), 0).ok);
});

test("who can trigger: everyone, members, mods, allowlist (owner always)", () => {
  const cases = { everyone: [true, true, true, true], members: [true, true, true, false], mods: [true, true, false, false] };
  const users = [{ isOwner: true }, { isModerator: true }, { isMember: true }, {}];
  for (const [mode, expect] of Object.entries(cases)) {
    users.forEach((u, i) => {
      const r = makeModerator({ whoCanTrigger: mode }).check(msg(`${T}hello there`, u), 0);
      assert.equal(r.ok, expect[i], `${mode} user ${i}`);
    });
  }
  const a = makeModerator({ whoCanTrigger: "allowlist" }, { allowedUsers: ["UCfriend", "FriendName"] });
  assert.ok(a.check(msg(`${T}hello from id`, { userId: "UCfriend" }), 0).ok);
  assert.ok(a.check(msg(`${T}greetings by name`, { user: "friendname" }), 0).ok);
  assert.equal(a.check(msg(`${T}a stranger`), 0).reason, "not_permitted");
  assert.ok(a.check(msg(`${T}owner speaking`, { isOwner: true }), 0).ok);
});

test("per-user blocklist and mutes", () => {
  const m = makeModerator({}, { blockedUsers: ["UCbad", "TrollName"] });
  assert.equal(m.check(msg(`${T}hi`, { userId: "UCbad" }), 0).reason, "user_blocked");
  assert.equal(m.check(msg(`${T}hi`, { user: "trollname" }), 0).reason, "user_blocked");
  assert.ok(m.check(msg(`${T}hi`, { userId: "UCbad", isOwner: true }), 0).ok); // owner cannot be blocked
  m.mutes.mute("UCm", 10000, { by: "manual" });
  assert.equal(m.check(msg(`${T}hi`, { userId: "UCm" }), 5000).reason, "user_muted");
  m.mutes.mute("name:someone", 10000, { by: "manual" });
  assert.equal(m.check(msg(`${T}hi again`, { user: "Someone" }), 5000).reason, "user_muted");
});

test("an offensive username no longer skips a clean message: it is said as Someone", () => {
  const m = makeModerator();
  const bad = m.check(msg(`${T}nice stream`, { user: "ChutiyaGamer99" }), 0);
  assert.equal(bad.ok, true);
  assert.equal(bad.item.text, "Someone says, nice stream");
  const r = m.check(msg(`${T}good game`, { user: "Priya" }), 0);
  assert.equal(r.item.text, "Priya says, good game");
  assert.equal(r.item.message, "good game");
});

test("links, emails, phones, emoji-only, symbol-only, blocked words", () => {
  const m = makeModerator();
  const reason = (t) => m.check(msg(T + t), 0).reason;
  assert.equal(reason("check www.x.com"), "link");
  assert.equal(reason("mail a@b.com"), "email");
  assert.equal(reason("call 9841234567"), "phone");
  assert.equal(reason("😂😂"), "emoji_only");
  assert.equal(reason("!!!"), "symbol_only");
  assert.equal(reason("f u c k"), "blocked_word");
  assert.equal(reason("ਫੁੱਦੀ"), "blocked_word");
});

test("max 100 characters and 20 words; long speech skipped", () => {
  const m = makeModerator({ duplicates: { windowSec: 0, similarity: 0.85 }, perUser: { minIntervalSec: 0, maxPerWindow: 1000, windowMin: 10 }, global: { maxPerMinute: 120 } });
  // 102 characters, 17 distinct words (repeated words would be collapsed first)
  assert.equal(m.check(msg(T + "bhai ye wala match bahut intense tha aur mujhe laga aap jeetoge lekin last zone gadbad hogaya yaar bro"), 0).reason, "too_long_chars");
  assert.equal(m.check(msg(T + Array.from({ length: 21 }, (_, i) => `w${i}`).join(" ")), 0).reason, "too_long_words");
  assert.ok(m.check(msg(T + "x".repeat(60)), 0).ok);
  assert.ok(estimateSpeechSec("x".repeat(100), 1.1) > 8);
});

test("repeated letters and words are collapsed before speaking", () => {
  const r = makeModerator().check(msg(`${T}heyyyyyy lol lol lol lol`), 0);
  assert.equal(r.item.message, "heyy lol");
});

test("duplicates: same user, other users, near duplicates", () => {
  const m = makeModerator();
  assert.ok(m.check(msg(`${T}SUBSCRIBE TO MY CHANNEL`, { userId: "UCa" }), 0).ok);
  assert.equal(m.check(msg(`${T}subscribe to my channel!!`, { userId: "UCb" }), 1000).reason, "duplicate_other");
  assert.equal(m.check(msg(`${T}subscribe to my chanel`, { userId: "UCa" }), 2000).reason, "duplicate_self");
});

test("rate limits: owner and mods bypass them, but not the word filter", () => {
  const m = makeModerator();
  assert.ok(m.check(msg(`${T}first message`, { userId: "UCu" }), 0).ok);
  assert.equal(m.check(msg(`${T}second message`, { userId: "UCu" }), 1000).reason, "user_rate_limit");
  assert.ok(m.check(msg(`${T}mod one`, { userId: "UCmod", isModerator: true }), 0).ok);
  assert.ok(m.check(msg(`${T}mod two`, { userId: "UCmod", isModerator: true }), 1000).ok);
  assert.equal(m.check(msg(`${T}mod says chutiya`, { userId: "UCmod", isModerator: true }), 2000).reason, "blocked_word");
  assert.equal(m.check(msg(`${T}owner links www.x.com`, { isOwner: true }), 0).reason, "link");
});

test("global limit: over 8 a minute is skipped, not queued", () => {
  const m = makeModerator();
  let ok = 0;
  const reasons = [];
  for (let i = 0; i < 12; i++) {
    const lines = ["bhai kya kar raha hai", "stream mast hai", "next match kab", "hello from Delhi", "headshot op", "camp mat kar", "rush karo", "gun konsi hai", "sub kar diya", "love from Kathmandu", "kal live aaoge", "ye map mast"];
    const r = m.check(msg(`${T}${lines[i]}`, { userId: `UCg${i}` }), i * 100);
    if (r.ok) ok++; else reasons.push(r.reason);
  }
  assert.equal(ok, 8);
  assert.deepEqual(reasons, ["global_rate_limit", "global_rate_limit", "global_rate_limit", "global_rate_limit"]);
});

test("strikes: 3 blocked messages in 10 min mute the user for 15 min", () => {
  const m = makeModerator();
  const u = { userId: "UCspam" };
  m.check(msg(`${T}www.a.com`, u), 0);
  m.check(msg(`${T}fuck`, u), 1000);
  const third = m.check(msg(`${T}call 9841234567`, u), 2000);
  assert.equal(third.mutedUntil, 2000 + 15 * 60000);
  assert.equal(m.check(msg(`${T}a normal message`, u), 3000).reason, "user_muted");
  assert.ok(m.check(msg(`${T}a normal message now`, u), 2000 + 15 * 60000 + 1).ok);
});

test("fails closed: an error in any check means the message is not spoken", () => {
  const broken = { check: () => { throw new Error("boom"); } };
  const r = makeModerator({}, { wordFilter: broken }).check(msg(`${T}hello`), 0);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "check_error");
  assert.match(r.detail, /boom/);
});

test("every script version is checked before speaking", () => {
  // A word that is only caught in its Devanagari spoken form.
  const wf = realFilter();
  wf.setLists(["ख़राब", "बुरा"], []);
  const conv = makeModerator({ languages: langs(true, true) }, { wordFilter: wf });
  assert.equal(conv.check(msg(`${T}ye bura hai`), 0).reason, "blocked_word");
  // Gurmukhi is converted for the Hindi voice, and the converted text is checked too.
  const g = makeModerator({}, { wordFilter: wf });
  assert.equal(g.check(msg(`${T}ਬੁਰਾ`), 0).reason, "blocked_word");
});

test("Punjabi: Gurmukhi converted to Devanagari for Madhur; Roman as typed unless configured", () => {
  const m = makeModerator();
  const g = m.check(msg(`${T}ਕੀ ਹਾਲ ਹੈ ਵੀਰੇ`), 0).item;
  assert.equal(g.lang, "pa");
  assert.equal(g.message, "की हाल है वीरे");
  assert.equal(g.voice, "hi-IN-MadhurNeural");
  const r = m.check(msg(`${T}veere tusi vadiya khed rahe ho`), 0).item;
  assert.equal(r.lang, "pa");
  assert.equal(r.message, "veere tusi vadiya khed rahe ho");
  const c = makeModerator({ languages: langs(false, true) }).check(msg(`${T}veere tusi vadiya khed rahe ho`), 0).item;
  assert.equal(c.message, "वीरे तुसीं वधिया खेड रहे हो");
});
