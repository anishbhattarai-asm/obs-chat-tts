// Keeps data that came from the YouTube API no longer than 30 days (YouTube
// API Services Developer Policies): log lines with chat text, names or IDs
// are removed after 30 days, and so are regulars' stored YouTube names that
// were not seen again. Your own data (nicknames, settings) is kept.
import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { writeFileAtomic } from "./setup.js";

export const MAX_AGE_DAYS = 30;
const DAY = 24 * 3600 * 1000;

// Rewrites a JSON lines log without lines older than maxAgeDays ("t" field).
// The rotated copy (.1) is deleted once it is entirely older than that.
export function pruneJsonl(path, { maxAgeDays = MAX_AGE_DAYS, now = Date.now() } = {}) {
  const cutoff = now - maxAgeDays * DAY;
  let removed = 0;
  if (existsSync(path)) {
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
    const keep = lines.filter((l) => {
      try {
        const t = Date.parse(JSON.parse(l).t);
        return !Number.isFinite(t) || t >= cutoff;
      } catch {
        return false; // a broken line is dropped
      }
    });
    removed = lines.length - keep.length;
    if (removed) writeFileAtomic(path, keep.length ? `${keep.join("\n")}\n` : "");
  }
  const old = `${path}.1`;
  if (existsSync(old) && statSync(old).mtimeMs < cutoff) {
    unlinkSync(old);
    removed++;
  }
  return removed;
}

export function pruneAll({ logs = [], regulars = null, maxAgeDays = MAX_AGE_DAYS, now = Date.now(), log = console }) {
  let n = 0;
  for (const p of logs) {
    try { n += pruneJsonl(p, { maxAgeDays, now }); } catch (e) { log.warn(`could not tidy ${p}: ${e.message}`); }
  }
  if (regulars) n += regulars.forgetOldNames(maxAgeDays * DAY, now);
  return n;
}
