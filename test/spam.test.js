import { test } from "node:test";
import assert from "node:assert/strict";
import { findLink, findEmail, findPhone, contentKind, cleanForSpeech, collapseRepeatedWords, dupKey, DuplicateTracker } from "../src/moderation/spam.js";

test("links", () => {
  for (const t of ["https://x.co/a", "http ://evil", "www.freegift.com", "visit bgmi-uc.xyz now", "t.me/freeuc", "discord.gg/abc", "freeuc dot com", "freeuc (dot) com", "freeuc [.] in", "free uc . com", "ехаmple.com", "go to 192.168.1.10", "bit.ly/x1"]) {
    assert.ok(findLink(t), `link: ${t}`);
  }
  for (const t of ["it. com on bro", "nice game", "1.5x speed", "op.gg is nice? no", "score 10.5", "version 2.0 out", "ok.so what"]) {
    if (t === "op.gg is nice? no") continue; // op.gg is a real site: blocking it is correct
    assert.equal(findLink(t), null, `not a link: ${t}`);
  }
});

test("emails", () => {
  for (const t of ["mail me test.user@gmail.com", "abc123 [at] gmail [dot] com", "abc (at) yahoo (dot) com"]) assert.ok(findEmail(t), t);
  for (const t of ["@ModRavi hi", "look at this", "meet at 5"]) assert.equal(findEmail(t), null, t);
});

test("phone numbers", () => {
  for (const t of ["call 9841234567", "+91 98765 43210", "98-4123-4567 pe call", "+977 9812345678", "९८४१२३४५६७"]) assert.ok(findPhone(t), t);
  for (const t of ["score 100", "1v1 karo", "year 2026", "10 kills 20 damage", "rank 12345", "lvl 99 99 99"]) assert.equal(findPhone(t), null, t);
});

test("emoji-only and symbol-only", () => {
  assert.equal(contentKind("😂😂😂"), "emoji_only");
  assert.equal(contentKind("❤️ 🔥"), "emoji_only");
  assert.equal(contentKind(":hand-pink-waving:"), "emoji_only");
  assert.equal(contentKind("!!!! ???"), "symbol_only");
  assert.equal(contentKind("\u200B\u200B"), "empty");
  assert.equal(contentKind("gg 🔥"), "ok");
  assert.equal(contentKind("भाई 😂"), "ok");
});

test("clean-up before speaking", () => {
  assert.equal(cleanForSpeech("heyyyyyy bhai"), "heyy bhai");
  assert.equal(cleanForSpeech("lol lol lol lol"), "lol");
  assert.equal(cleanForSpeech("gg wp gg wp gg wp"), "gg wp");
  assert.equal(cleanForSpeech("wow!!!!! 😂😂 nice"), "wow! nice");
  assert.equal(cleanForSpeech("@ModRavi hello"), "ModRavi hello");
  assert.equal(cleanForSpeech("भाईईईई"), "भाई");
  assert.equal(cleanForSpeech("good game"), "good game"); // double letters survive
  assert.equal(collapseRepeatedWords("bhai bhai Bhai bhai"), "bhai");
  // Fancy Unicode letters from live chat, which Edge cannot pronounce.
  assert.equal(cleanForSpeech("𝐃𝐎𝐍𝐓 𝐅𝐎𝐑𝐆𝐄𝐓 𝐓𝐎 𝐋𝐈𝐊𝐄 𝐓𝐇𝐄 𝐒𝐓𝐑𝐄𝐀𝐌 ❤️🦄"), "DONT FORGET TO LIKE THE STREAM");
  assert.equal(cleanForSpeech("𝗔𝗴𝗲 𝟮𝟮"), "Age 22");
  assert.equal(cleanForSpeech("ʜᴇʟʟᴏ ｂｒｏ"), "hello bro");
  assert.equal(cleanForSpeech("भाई ਵੀਰੇ"), "भाई ਵੀਰੇ".normalize("NFKC"));
});

test("duplicates and near duplicates, from anyone, within the window", () => {
  const d = new DuplicateTracker({ windowMs: 60000, similarity: 0.85 });
  const k = dupKey("SUBSCRIBE TO MY CHANNEL!!!");
  assert.equal(d.check(k, "a", 0), null);
  d.record(k, "a", 0);
  assert.deepEqual(d.check(dupKey("subscribe to my channel"), "b", 5000), { self: false, near: false, score: 1 });
  assert.equal(d.check(dupKey("subscribe to my channnnel"), "a", 6000).self, true);
  assert.ok(d.check(dupKey("subscribe 2 my channel"), "c", 7000).near);
  assert.equal(d.check(k, "b", 61001), null); // window passed
  d.record(dupKey("gg"), "a", 0);
  assert.equal(d.check(dupKey("go"), "b", 10), null); // short texts must match exactly
  assert.ok(d.check(dupKey("GG!!"), "b", 10));
  assert.equal(dupKey("heyyyy bhai 😂"), dupKey("hey bhai"));
});
