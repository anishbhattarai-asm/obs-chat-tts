// Proves the chat transport: fetch + incremental parsing of streamList.
//   node scripts/check-chat.js              Google's real streaming endpoint,
//                                           no key needed (it answers 403)
//   node scripts/check-chat.js <video URL>  live test with YOUTUBE_API_KEY
//                                           from .env (uses about 20 to 40 units)
import { JsonArrayStream } from "../src/chat/jsonstream.js";
import { ServerClock } from "../src/chat/clock.js";
import { QuotaTracker } from "../src/chat/quota.js";
import { YouTubeChat } from "../src/chat/youtube.js";
import { readEnv } from "../src/util/env.js";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { defaultDataDir } from "../src/paths.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const video = process.argv[2];

if (!video) {
  // Part 1: real bytes from Google's streamList endpoint through the parser.
  const sent = Date.now();
  const res = await fetch("https://youtube.googleapis.com/youtube/v3/liveChat/messages/stream?liveChatId=check&part=snippet");
  const clock = new ServerClock();
  clock.sample(res.headers.get("date"), sent, Date.now());
  let chunks = 0;
  const items = [];
  const parser = new JsonArrayStream((el) => items.push({ el, atChunk: chunks }));
  for await (const chunk of res.body) { chunks++; parser.push(chunk); }
  parser.end();
  console.log(`HTTP ${res.status}, content-type ${res.headers.get("content-type")}`);
  console.log(`body arrived in ${chunks} chunk(s); parser produced ${items.length} element(s)`);
  for (const { el, atChunk } of items) console.log(`  element after chunk ${atChunk}: ${el.error ? `error ${el.error.code} ${el.error.status} reason=${el.error.errors?.[0]?.reason}` : Object.keys(el).join(",")}`);
  console.log(`clock offset from Date header: ${clock.offsetMs.toFixed(0)} ms`);
  process.exit(0);
}

// Part 2: live chat with the real key.
// The key from your user folder (%APPDATA%\ChatTTS\.env).
const env = readEnv(join(defaultDataDir(), ".env"));
const quota = new QuotaTracker({ path: join(defaultDataDir(), "quota.json") });
const clock = new ServerClock();
const before = quota.status.used;
const chat = new YouTubeChat({ apiKey: env.YOUTUBE_API_KEY, videoUrl: video, quota, clock, reconnectDelaySec: 5 });
const t0 = Date.now();
chat.on("status", (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)} s] status ${s.state} ${s.detail} (method ${s.method}, connects ${s.connects})`));
const delays = [];
chat.on("message", (m) => { delays.push(clock.now() - m.publishedAt); });
chat.start();
await new Promise((r) => setTimeout(r, Number(process.argv[3] ?? 45) * 1000));
chat.stop("check finished");
const s = chat.status;
delays.sort((a, b) => a - b);
if (delays.length) console.log(`chat delivery delay (publishedAt to arrival): median ${delays[delays.length >> 1].toFixed(0)} ms, worst ${delays[delays.length - 1].toFixed(0)} ms over ${delays.length} messages`);
console.log(`connections ${s.connects}, messages ${s.received}, history discarded ${s.discardedHistory}, duplicate IDs ${s.duplicates}, method ${s.method}`);
console.log(`clock samples (ms): ${clock.samples.map((x) => x.toFixed(0)).join(", ")}`);
console.log(`quota used by this check: ${quota.status.used - before} units (today ${quota.status.used}/${quota.status.limit}); clock offset ${clock.offsetMs.toFixed(0)} ms`);
process.exit(0);
