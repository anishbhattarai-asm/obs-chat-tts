import { test } from "node:test";
import assert from "node:assert/strict";
import { RateLimiter, Strikes, Mutes } from "../src/moderation/ratelimit.js";
import { testConfig } from "./helpers.js";
import { PRESETS } from "../src/limits.js";

test("default (small stream): 1 per 10 s and at most 20 per 10 min", () => {
  const r = new RateLimiter(testConfig());
  r.record("u", 0);
  assert.equal(r.checkUser("u", 9999).reason, "user_rate_limit");
  assert.equal(r.checkUser("u", 10000), null);
  for (let i = 1; i < 20; i++) r.record("u", i * 10000);
  assert.match(r.checkUser("u", 20 * 10000).detail, /max 20/);
});

test("released places: the person gets theirs back, the global budget does not", () => {
  const r = new RateLimiter(testConfig());
  r.record("u", 0);
  r.release("u", 0);
  assert.equal(r.checkUser("u", 1000), null);
  for (let i = 0; i < 8; i++) { r.record(`v${i}`, i); r.release(`v${i}`, i); }
  assert.equal(r.checkGlobal(100).reason, "global_rate_limit");
});

test("busy stream: 1 per 30 s and at most 5 per 10 min", () => {
  const r = new RateLimiter(testConfig(PRESETS.busy));
  r.record("u", 0);
  assert.equal(r.checkUser("u", 29999).reason, "user_rate_limit");
  assert.equal(r.checkUser("u", 30000), null);
  for (let i = 1; i < 5; i++) r.record("u", i * 30000);
  assert.match(r.checkUser("u", 5 * 30000).detail, /max 5/);
  assert.equal(r.checkUser("u", 600001), null); // the first one aged out
  assert.equal(r.checkUser("other", 1), null);
});

test("global: 8 per minute", () => {
  const r = new RateLimiter(testConfig());
  for (let i = 0; i < 8; i++) r.record(`u${i}`, i * 1000);
  assert.equal(r.checkGlobal(8000).reason, "global_rate_limit");
  assert.equal(r.checkGlobal(60001), null);
});

test("3 blocked messages in 10 min mute for 15 min; other reasons do not count", () => {
  const s = new Strikes(testConfig());
  assert.equal(s.add("u", "user_rate_limit", 0), null); // not a strike reason
  assert.equal(s.add("u", "emoji_only", 0), null);
  assert.equal(s.add("u", "blocked_word", 0), null);
  assert.equal(s.add("u", "link", 1000), null);
  assert.equal(s.add("u", "blocked_word", 2000), 2000 + 15 * 60000);
  assert.equal(s.add("v", "link", 0), null);
  assert.equal(s.add("v", "link", 1), null);
  assert.equal(s.add("v", "link", 600002), null); // the first two aged out
});

test("mutes expire", () => {
  const m = new Mutes();
  m.mute("u", 1000, { by: "manual" });
  assert.ok(m.isMuted("u", 999));
  assert.equal(m.isMuted("u", 1000), null);
  assert.equal(m.list(0).length, 0);
});
