// The release behaviour of the real app, run as a separate process in a
// temporary user folder on a free port (the real user folder and a running
// app are never touched).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import http from "node:http";
import { root } from "./helpers.js";
import { writeJsonAtomic, readJson } from "../src/util/atomic.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// An invented key, put together at run time so no key-shaped text is in the file.
const INVENTED_KEY = ["AIza", "InventedKeyForTheTest", "0".repeat(14)].join("");
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

async function setup(over = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ttsrel"));
  const port = await freePort();
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port, youtube: { autoConnect: false }, updates: { check: false }, ...over }));
  return { dir, port, config: join(dir, "config.json") };
}

function startApp({ dir, config }, extra = []) {
  const p = spawn(process.execPath, [join(root, "src/main.js"), `--config=${config}`, `--data-dir=${dir}`, ...extra], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  p.out = "";
  p.stdout.on("data", (d) => { p.out += d; });
  p.stderr.on("data", (d) => { p.out += d; });
  p.exited = new Promise((r) => p.on("exit", (code) => r(code)));
  return p;
}

async function until(cond, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return true; await sleep(50); }
  return false;
}
const ready = (dir, pid) => until(() => { const s = readJson(join(dir, "status.json")); return s?.state === "ready" && (!pid || s.pid === pid); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const control = (env, body, extra = {}, path = "/api/control", port = env.port) => {
  const token = readFileSync(join(env.dir, "token.txt"), "utf8").trim();
  return fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "Content-Type": "application/json", "X-TTS-Token": token, ...extra }, body: JSON.stringify(body) });
};
const call = async (env, body) => (await control(env, body)).json();
async function stateOf(env) {
  const token = readFileSync(join(env.dir, "token.txt"), "utf8").trim();
  const res = await fetch(`http://127.0.0.1:${env.port}/events/control?token=${token}`);
  let text = "";
  for await (const c of res.body) { text += new TextDecoder().decode(c); if (/data: \{"type":"state".*\n\n/s.test(text)) break; }
  return JSON.parse(text.split("\n").find((l) => l.startsWith('data: {"type":"state"')).slice(6)).state;
}

test("never two copies: an older install on the port is reported, not retried", async (t) => {
  const env = await setup();
  const old = http.createServer((req, res) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ app: "yt-chat-tts", pid: 4242, startedBy: "obs" })); });
  await new Promise((r) => old.listen(env.port, "127.0.0.1", r));
  t.after(() => old.close());
  const app = startApp(env, ["--started-by=obs"]);
  t.after(() => app.kill());
  assert.equal(await app.exited, 3, app.out);
  const s = readJson(join(env.dir, "status.json"));
  assert.equal(s.state, "another_copy");
  assert.match(s.detail, /older install/);
});

test("never two copies: a new copy with a different user folder is refused too", async (t) => {
  const a = await setup();
  const first = startApp(a);
  t.after(() => first.kill());
  assert.ok(await ready(a.dir, first.pid), first.out);
  const b = await setup({ port: a.port });
  const second = startApp(b);
  t.after(() => second.kill());
  assert.equal(await second.exited, 3);
  assert.equal(readJson(join(b.dir, "status.json")).state, "another_copy");
  assert.ok(alive(first.pid), "the first copy keeps running");
});

test("the port from the OBS script wins over config.json; first run seeds the user folder", async (t) => {
  const env = await setup();
  const port = await freePort();
  const app = startApp(env, [`--port=${port}`]);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid), app.out);
  const status = readJson(join(env.dir, "status.json"));
  assert.equal(status.port, port);
  assert.equal(status.needsSetup, true);
  assert.equal((await (await fetch(`http://127.0.0.1:${port}/health`)).json()).app, "obs-chat-tts");
  for (const f of ["my-blocked-words.txt", "my-allowed-words.txt", "blocked-users.txt", "allowed-users.txt"]) assert.ok(existsSync(join(env.dir, f)), f);
});

test("the OBS script can ask the app to exit (restart after a port change)", async (t) => {
  const env = await setup();
  const fakeObs = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => fakeObs.kill());
  const app = startApp(env, ["--started-by=obs", `--obs-pid=${fakeObs.pid}`]);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid));
  writeJsonAtomic(join(env.dir, "obs.json"), { obsPid: fakeObs.pid, streaming: false, exiting: false, stopPid: app.pid + 1 });
  await sleep(1200);
  assert.ok(alive(app.pid), "a different pid in stopPid is ignored");
  writeJsonAtomic(join(env.dir, "obs.json"), { obsPid: fakeObs.pid, streaming: false, exiting: false, stopPid: app.pid });
  assert.equal(await app.exited, 0);
});

test("setup over HTTP: agree, settings, languages, stream size, done; the key is never sent back", async (t) => {
  const env = await setup();
  const app = startApp(env);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid), app.out);
  let s = await stateOf(env);
  assert.deepEqual([s.setup.done, s.setup.keySaved, s.setup.agreedAt], [false, false, null]);
  assert.equal((await call(env, { action: "setup_done" })).ok, false, "cannot finish without agreeing");
  assert.equal((await call(env, { action: "agree" })).ok, true);
  const bad = await call(env, { action: "key_check", key: "not a key" });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /does not look like an API key/);
  assert.equal((await call(env, { action: "settings_save", values: { namesMode: "regulars", speed: 1.2, volume: 70 } })).ok, true);
  assert.equal((await call(env, { action: "settings_save", values: { speed: 7 } })).ok, false);
  assert.equal((await call(env, { action: "languages_save", main: "hi", extras: ["pa", "bn"] })).ok, true);
  assert.match((await call(env, { action: "languages_save", main: "hi", extras: ["mr"] })).error, /Devanagari/);
  assert.equal((await call(env, { action: "stream_size", preset: "busy" })).ok, true);
  assert.ok(await until(async () => (await stateOf(env)).setup.limitsPreset === "busy", 5000), "the config file change is picked up");
  s = await stateOf(env);
  assert.deepEqual(s.setup.languages.map((l) => l.code), ["hi", "pa", "bn"]);
  assert.equal(s.setup.settings.namesMode, "regulars");
  assert.equal((await call(env, { action: "setup_done" })).ok, true);
  assert.ok(await until(() => readJson(join(env.dir, "status.json")).needsSetup === false, 3000));
  writeFileSync(join(env.dir, ".env"), `YOUTUBE_API_KEY=${INVENTED_KEY}\n`);
  s = await stateOf(env);
  assert.equal(s.setup.keySaved, true);
  const exp = await call(env, { action: "settings_export" });
  assert.ok(!(JSON.stringify(s) + JSON.stringify(exp)).includes(INVENTED_KEY), "the key is in no page state and no export");
  const sample = await (await control(env, { voice: "<bad>" }, {}, "/api/sample")).json();
  assert.equal(sample.ok, false, "voice samples only for voice-shaped names");
});

test("word lists: the app's list stays as shipped; your additions go to the user folder", async (t) => {
  const env = await setup();
  const app = startApp(env);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid), app.out);
  const shipped = readFileSync(join(root, "blocklist.txt"), "utf8");
  assert.equal((await call(env, { action: "addword", word: "inventedbadword" })).ok, true);
  assert.equal(readFileSync(join(root, "blocklist.txt"), "utf8"), shipped, "the app folder is never written");
  assert.match(readFileSync(join(env.dir, "my-blocked-words.txt"), "utf8"), /^inventedbadword$/m);
});

test("requests from another website are refused; the setup page links YouTube's Terms", async (t) => {
  const env = await setup();
  const app = startApp(env);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid), app.out);
  assert.equal((await control(env, { action: "pause" }, { "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await control(env, { action: "pause" }, { "Sec-Fetch-Site": "same-site" })).status, 403);
  assert.equal((await control(env, { action: "pause" }, { "Sec-Fetch-Site": "same-origin" })).status, 200);
  for (const page of ["/setup", "/settings"]) {
    const r = await fetch(`http://127.0.0.1:${env.port}${page}`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-security-policy"), /script-src 'self'/);
    const html = await r.text();
    assert.match(html, /https:\/\/www\.youtube\.com\/t\/terms/);
    assert.match(html, /https:\/\/www\.google\.com\/policies\/privacy/);
  }
});

test("Test voice: the name is said once, not repeated in the phrase", async (t) => {
  const env = await setup();
  const app = startApp(env);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid), app.out);
  for (let i = 0; i < 3; i++) {
    const r = await call(env, { action: "test" });
    assert.equal(r.ok, true);
    assert.ok(!/chat tts test/i.test(r.text), `phrase without the name: ${r.text}`);
  }
  const s = await stateOf(env);
  const texts = s.engine.queue.map((q) => q.text);
  assert.ok(texts.length >= 1, "test messages are waiting (no OBS page connected)");
  for (const text of texts) {
    assert.match(text, /^Chat TTS test says, /);
    assert.equal(text.match(/chat tts test/gi).length, 1, `the name once: ${text}`);
  }
});

test("the setup page knows where Chat TTS runs from", async (t) => {
  const env = await setup();
  const app = startApp(env);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid), app.out);
  const s = await stateOf(env);
  assert.equal(typeof s.setup.appFolder, "string");
  assert.ok(s.setup.appFolder.length > 3);
  assert.equal(s.setup.folderWarning, null, "a source checkout in an ordinary folder gets no warning");
});
