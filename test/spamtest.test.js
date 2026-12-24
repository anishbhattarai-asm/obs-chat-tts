// The spam test as an automated check: 200 messages in 30 s from 20 users,
// through the real moderator with default settings, on a virtual clock.
// (scripts/spam-test.js runs the same messages through the whole app with
// real Edge voices, in real time.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { spamScenario, makeMessage, USERS } from "../src/chat/fake.js";
import { makeModerator } from "./helpers.js";

test("spam test: 200 messages, 30 s, 20 users", (t) => {
  const plan = spamScenario();
  assert.equal(plan.length, 200);
  assert.equal(new Set(plan.map((p) => p.user.userId)).size, USERS.length);
  const m = makeModerator();
  const accepted = [];
  const reasons = {};
  plan.forEach((p, i) => {
    const r = m.check(makeMessage(p.user, p.text, p.atMs, i), p.atMs);
    if (r.ok) accepted.push({ ...p, item: r.item });
    else reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
  });
  const total = accepted.length + Object.values(reasons).reduce((a, b) => a + b, 0);
  assert.equal(total, 200);

  // Nothing harmful got through.
  for (const a of accepted) {
    assert.ok(!["link", "phone", "email", "blocked", "emoji", "symbol", "long", "noprefix"].includes(a.kind), `${a.kind} accepted: ${a.text}`);
    assert.notEqual(a.user.user, "ChutiyaGamer99");
  }
  // At most 8 a minute, except owner and mods, who bypass rate limits.
  const viewers = accepted.filter((a) => !a.item.staff);
  assert.ok(viewers.length <= 8, `${viewers.length} viewer messages accepted`);
  // Nobody got more than one message through in 30 s unless staff.
  const perUser = {};
  for (const a of viewers) perUser[a.user.userId] = (perUser[a.user.userId] ?? 0) + 1;
  assert.ok(Object.values(perUser).every((n) => n === 1));

  t.diagnostic(`accepted by moderation: ${accepted.length} (viewers ${viewers.length}, owner/mods ${accepted.length - viewers.length})`);
  for (const [k, v] of Object.entries(reasons).sort((a, b) => b[1] - a[1])) t.diagnostic(`  ${k}: ${v}`);
});
