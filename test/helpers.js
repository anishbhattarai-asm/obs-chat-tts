// Shared setup for tests: the real lists and config shipped with the app.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseList } from "../src/util/listfile.js";
import { WordFilter } from "../src/moderation/wordfilter.js";
import { Moderator } from "../src/moderation/moderator.js";
import { parseMarkers } from "../src/moderation/language.js";
import { DEFAULTS } from "../src/config.js";

export const root = fileURLToPath(new URL("..", import.meta.url));
export const readList = (name) => parseList(readFileSync(`${root}${name}`, "utf8"));

export function realFilter(extraAllow = []) {
  const wf = new WordFilter();
  wf.setLists(readList("blocklist.txt"), [...readList("allowlist.txt"), ...extraAllow]);
  return wf;
}

export function testConfig(over = {}) {
  const c = structuredClone(DEFAULTS);
  for (const [k, v] of Object.entries(over)) c[k] = v && typeof v === "object" && !Array.isArray(v) ? { ...c[k], ...v } : v;
  return c;
}

export const silentLog = { info() {}, warn() {} };

export function makeModerator(over = {}, opts = {}) {
  return new Moderator({
    config: testConfig(over),
    wordFilter: opts.wordFilter ?? realFilter(),
    markers: new Map([["pa", parseMarkers(readList("punjabi-markers.txt"))]]),
    blockedUsers: opts.blockedUsers ?? [],
    allowedUsers: opts.allowedUsers ?? [],
    log: silentLog,
  });
}

let n = 0;
export function msg(text, extra = {}) {
  n++;
  return { id: `m${n}`, userId: extra.userId ?? `UCuser${n}`, user: extra.user ?? `Viewer${n}`, text, publishedAt: extra.publishedAt ?? 0, ...extra };
}
