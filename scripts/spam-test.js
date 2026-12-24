// End-to-end spam test: starts the app with the 200-message fake chat,
// plays everything through the silent stand-in player with real Edge
// voices, then prints what was spoken and why the rest was skipped.
//   node scripts/spam-test.js
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runPlayer } from "./fake-player.js";

const root = fileURLToPath(new URL("..", import.meta.url));
// Its own port and data folder, so it can never reach a copy of the app
// that is running for a real stream.
const port = 8797;
if (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false)) {
  console.log(`port ${port} is in use; the spam test needs it free`);
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), "chat-tts-spam-"));
const configPath = join(dir, "config.json");
writeFileSync(configPath, JSON.stringify({ port, updates: { check: false } }));
const app = spawn(process.execPath, [`${root}src/main.js`, "--fake=spam", `--config=${configPath}`, `--data-dir=${dir}`], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
const cleanup = () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp folder */ } };
app.stderr.on("data", (d) => process.stderr.write(d));
let appLog = "";
app.stdout.on("data", (d) => { appLog += d; });
console.log(`app started (pid ${app.pid})`);

await new Promise((r) => setTimeout(r, 1500));
const played = [];
const ac = new AbortController();
runPlayer({ port, dataDir: dir, signal: ac.signal, onEvent: (e) => played.push(e) }).catch(() => {});

// 30 s of messages plus time for the queue to drain.
await new Promise((r) => setTimeout(r, 30000 + 25000));

const token = readFileSync(`${dir}/token.txt`, "utf8").trim();
const res = await fetch(`http://127.0.0.1:${port}/events/control?token=${token}`);
let text = "";
for await (const c of res.body) { text += new TextDecoder().decode(c); if (text.includes("\n\n") && text.includes('"type":"state"')) break; }
const state = JSON.parse(text.split("\n").find((l) => l.startsWith("data: ") && l.includes('"state"')).slice(6)).state;
ac.abort();
app.kill();
setTimeout(cleanup, 500);

const e = state.engine;
const fmt = (ms) => (ms == null ? "-" : `${(ms / 1000).toFixed(2)} s`);
console.log(`\nmessages received: ${e.stats.received}`);
console.log(`passed moderation: ${e.stats.accepted}`);
console.log(`spoken: ${e.stats.spoken} (stand-in player confirmed ${played.length}, all valid MP3: ${played.every((p) => p.isMp3)})`);
console.log(`delay from sent to playback start: median ${fmt(e.latency.medianMs)}, worst ${fmt(e.latency.worstMs)} over ${e.latency.count}`);
console.log("\nwhy the others were not spoken:");
for (const [k, v] of Object.entries(e.stats.reasons).sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(20)} ${v}`);
const accounted = e.stats.spoken + Object.entries(e.stats.reasons).filter(([k]) => k !== "auto_mute").reduce((a, [, v]) => a + v, 0);
console.log(`\naccounted for: ${accounted} of ${e.stats.received} (auto_mute is an event, not a message)`);
setTimeout(() => { cleanup(); process.exit(0); }, 800);
