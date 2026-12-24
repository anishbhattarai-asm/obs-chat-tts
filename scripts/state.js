// Prints the running app's counts, latency and chat status.
//   node scripts/state.js [port]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { defaultDataDir } from "../src/paths.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.argv[2] ?? 8787);
const token = readFileSync(join(defaultDataDir(), "token.txt"), "utf8").trim();
const res = await fetch(`http://127.0.0.1:${port}/events/control?token=${token}`);
let text = "";
for await (const c of res.body) {
  text += new TextDecoder().decode(c);
  if (/data: \{"type":"state".*\n\n/s.test(text)) break;
}
const s = JSON.parse(text.split("\n").find((l) => l.startsWith('data: {"type":"state"')).slice(6)).state;
const e = s.engine;
const sec = (ms) => (ms == null ? "-" : `${(ms / 1000).toFixed(2)} s`);
console.log(`chat: ${s.fake ? "fake" : `${s.chat.state ?? "idle"} ${s.chat.detail ?? ""}`} | quota ${s.chat.quota ? `${s.chat.quota.used}/${s.chat.quota.limit}` : "-"} | messages in ${s.chat.received ?? "-"}, history discarded ${s.chat.discardedHistory ?? "-"}`);
console.log(`received ${e.stats.received}, passed moderation ${e.stats.accepted}, spoken ${e.stats.spoken}`);
console.log(`delay from publishedAt to playback start: median ${sec(e.latency.medianMs)}, worst ${sec(e.latency.worstMs)} over ${e.latency.count}`);
console.log(`  clips that did not wait behind another clip: median ${sec(e.latency.noWaitMedianMs)}, worst ${sec(e.latency.noWaitWorstMs)} over ${e.latency.noWaitCount}`);
console.log(`tts: ${e.tts.state}, requests ${e.tts.requests}, cache hits ${e.tts.cacheHits}`);
console.log(`skipped: ${Object.entries(e.stats.reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ")}`);
process.exit(0);
