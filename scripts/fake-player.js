// A stand-in for the OBS page, for tests: connects like the browser source,
// fetches each MP3, reports "playing" at once and "ended" after the clip's
// real length. It makes no sound.
//   node scripts/fake-player.js [port]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defaultDataDir } from "../src/paths.js";

const root = fileURLToPath(new URL("..", import.meta.url));

export async function runPlayer({ port = 8787, dataDir = defaultDataDir(), onEvent = () => {}, signal } = {}) {
  const token = readFileSync(`${dataDir}/token.txt`, "utf8").trim();
  const base = `http://127.0.0.1:${port}`;
  const post = (body) => fetch(`${base}/api/overlay`, { method: "POST", headers: { "Content-Type": "application/json", "X-TTS-Token": token }, body: JSON.stringify(body) });
  const res = await fetch(`${base}/events/overlay?token=${token}`, { signal });
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) !== -1) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const line = block.split("\n").find((l) => l.startsWith("data: "));
      if (!line) continue;
      const m = JSON.parse(line.slice(6));
      if (m.type !== "play") continue;
      const t0 = Date.now();
      const audio = Buffer.from(await (await fetch(`${base}/audio/${encodeURIComponent(m.id)}?token=${token}`)).arrayBuffer());
      const isMp3 = audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0;
      const seconds = audio.length / 6000;
      await post({ type: "playing", id: m.id });
      onEvent({ id: m.id, bytes: audio.length, seconds, isMp3, fetchMs: Date.now() - t0 });
      setTimeout(() => post({ type: "ended", id: m.id }), seconds * 1000);
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runPlayer({ port: Number(process.argv[2] ?? 8787), onEvent: (e) => console.log(`played ${e.id}: ${e.seconds.toFixed(2)} s, valid MP3 ${e.isMp3}`) });
}
