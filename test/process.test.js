// Runs the real app as a separate process, in a temporary data folder on a
// free port, so the real data folder and a running app are never touched.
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
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

async function setup(over = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ttsapp"));
  const port = await freePort();
  // Defaults plus a free port; no update checks or auto-connect in tests.
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port, youtube: { autoConnect: false }, updates: { check: false }, ...over }));
  return { dir, port, config: join(dir, "config.json") };
}

function startApp({ dir, config }, extra = [], env = {}) {
  const p = spawn(process.execPath, [join(root, "src/main.js"), `--config=${config}`, `--data-dir=${dir}`, ...extra], { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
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

test("starts, writes status.json and app.pid atomically, answers /health", async (t) => {
  const env = await setup();
  const app = startApp(env);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid), app.out);
  const pidFile = readJson(join(env.dir, "app.pid"));
  assert.equal(pidFile.pid, app.pid);
  assert.equal(pidFile.startedBy, "hand");
  const health = await (await fetch(`http://127.0.0.1:${env.port}/health`)).json();
  assert.deepEqual(health, { app: "obs-chat-tts", version: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, pid: app.pid, startedBy: "hand", dataDir: env.dir });
});

test("only one copy: a second one exits quietly and the first keeps running", async (t) => {
  const env = await setup();
  const first = startApp(env);
  t.after(() => first.kill());
  assert.ok(await ready(env.dir, first.pid));
  const second = startApp(env);
  assert.equal(await second.exited, 0);
  assert.match(second.out, /already running/);
  assert.ok(alive(first.pid));
  assert.equal(readJson(join(env.dir, "status.json")).pid, first.pid, "the first copy's status is not overwritten");
});

test("port used by another program: exit code 3 and a clear status", async (t) => {
  const env = await setup();
  const squatter = http.createServer((req, res) => res.end("not chat tts"));
  await new Promise((r) => squatter.listen(env.port, "127.0.0.1", r));
  t.after(() => squatter.close());
  const app = startApp(env);
  assert.equal(await app.exited, 3);
  const s = readJson(join(env.dir, "status.json"));
  assert.equal(s.state, "port_in_use");
  assert.match(s.detail, new RegExp(String(env.port)));
});

test("started by OBS: exits when the OBS process is gone (also after a force-close)", async (t) => {
  const env = await setup();
  const fakeObs = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => fakeObs.kill());
  const app = startApp(env, ["--started-by=obs", `--obs-pid=${fakeObs.pid}`]);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid), app.out);
  fakeObs.kill("SIGKILL");
  const t0 = Date.now();
  assert.equal(await app.exited, 0);
  assert.ok(Date.now() - t0 < 5000, "within 5 s");
  assert.ok(!existsSync(join(env.dir, "app.pid")), "app.pid removed");
  assert.equal(readJson(join(env.dir, "status.json")).state, "stopped");
  assert.match(readFileSync(join(env.dir, "logs", "app.log"), "utf8"), /OBS has closed/);
});

test("started by hand: keeps running when OBS closes", async (t) => {
  const env = await setup();
  const fakeObs = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const app = startApp(env, [`--obs-pid=${fakeObs.pid}`]);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid));
  fakeObs.kill("SIGKILL");
  writeJsonAtomic(join(env.dir, "obs.json"), { obsPid: fakeObs.pid, streaming: false, exiting: true });
  await sleep(3500);
  assert.ok(alive(app.pid));
});

test("OBS closing normally: the obs.json exit signal stops an OBS-started app", async (t) => {
  const env = await setup();
  const fakeObs = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => fakeObs.kill());
  const app = startApp(env, ["--started-by=obs", `--obs-pid=${fakeObs.pid}`]);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid));
  writeJsonAtomic(join(env.dir, "obs.json"), { obsPid: fakeObs.pid, streaming: false, exiting: true });
  assert.equal(await app.exited, 0);
  assert.match(readFileSync(join(env.dir, "logs", "app.log"), "utf8"), /OBS is closing/);
});

test("restart after a crash mid-stream: reconnects to the same video", async (t) => {
  const env = await setup();
  const fakeObs = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => fakeObs.kill());
  writeJsonAtomic(join(env.dir, "obs.json"), { obsPid: fakeObs.pid, streaming: true });
  writeJsonAtomic(join(env.dir, "session.json"), { videoUrl: "https://www.youtube.com/watch?v=xxxxxxxxxxx", connected: true, source: "auto" });
  const app = startApp(env, ["--started-by=obs", `--obs-pid=${fakeObs.pid}`]);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid));
  assert.ok(await until(() => /reconnecting to the same video/.test(app.out), 3000), app.out);
});

test("no internet at start (simulated with an unreachable proxy): starts and keeps running", async (t) => {
  const env = await setup();
  const app = startApp(env, [], { NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost" });
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid), app.out);
  assert.ok(await until(() => /could not read the Edge voice list/.test(app.out), 8000), "the voice list fails without internet");
  await sleep(1500);
  assert.ok(alive(app.pid), "still running");
  const control = await fetch(`http://127.0.0.1:${env.port}/control`);
  assert.equal(control.status, 200, "the control page works offline");
});

test("atomic writes: a reader never sees half a file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ttsatomic"));
  const path = join(dir, "obs.json");
  let bad = 0;
  for (let i = 0; i < 400; i++) {
    writeJsonAtomic(path, { obsPid: i, streaming: i % 2 === 0, pad: "x".repeat(2000) });
    const r = readJson(path);
    if (!r || r.obsPid !== i) bad++;
  }
  assert.equal(bad, 0);
});

test("Test voice: one message goes through moderation into the queue", async (t) => {
  const env = await setup();
  const app = startApp(env);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid), app.out);
  const token = readFileSync(join(env.dir, "token.txt"), "utf8").trim();
  const post = (body) => fetch(`http://127.0.0.1:${env.port}/api/control`, { method: "POST", headers: { "Content-Type": "application/json", "X-TTS-Token": token }, body: JSON.stringify(body) }).then((r) => r.json());
  const r1 = await post({ action: "test" });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  const r2 = await post({ action: "test" });
  assert.equal(r2.ok, true, "a second test right away is not blocked as a duplicate");
});

test("limits: presets from the control page are saved; a hand edit of config.json wins", async (t) => {
  const env = await setup();
  const app = startApp(env);
  t.after(() => app.kill());
  assert.ok(await ready(env.dir, app.pid), app.out);
  const token = readFileSync(join(env.dir, "token.txt"), "utf8").trim();
  const base = `http://127.0.0.1:${env.port}`;
  const post = (body) => fetch(`${base}/api/control`, { method: "POST", headers: { "Content-Type": "application/json", "X-TTS-Token": token }, body: JSON.stringify(body) }).then((r) => r.json());
  const limits = async () => {
    const res = await fetch(`${base}/events/control?token=${token}`);
    let text = "";
    for await (const c of res.body) { text += new TextDecoder().decode(c); if (/data: \{"type":"state".*\n\n/s.test(text)) break; }
    return JSON.parse(text.split("\n").find((l) => l.startsWith('data: {"type":"state"')).slice(6)).state.limits;
  };
  assert.deepEqual(await limits().then((l) => [l.preset, l.from]), ["small", "config"]);
  assert.equal((await post({ action: "limits", preset: "busy" })).ok, true);
  let l = await limits();
  assert.deepEqual([l.preset, l.from, l.values.perUser.minIntervalSec], ["busy", "control", 30]);
  assert.equal(readJson(join(env.dir, "limits.json")).values.perUser.maxPerWindow, 5);
  const bad = await post({ action: "limits", values: { queue: { maxSize: 0 } } });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /queue\.maxSize/);
  assert.equal((await post({ action: "limits", values: { perUser: { minIntervalSec: 12, regulars: { enabled: true } } } })).ok, true);
  l = await limits();
  assert.deepEqual([l.preset, l.values.perUser.minIntervalSec, l.values.perUser.regulars.enabled], [null, 12, true]);
  // Restarting keeps the control page's limits.
  app.kill();
  await app.exited;
  const again = startApp(env);
  t.after(() => again.kill());
  assert.ok(await ready(env.dir, again.pid), again.out);
  assert.equal((await limits()).values.perUser.minIntervalSec, 12);
  // Editing the limits in config.json by hand wins over the control page.
  const cfg = JSON.parse(readFileSync(env.config, "utf8"));
  writeFileSync(env.config, JSON.stringify({ ...cfg, perUser: { ...cfg.perUser, minIntervalSec: 20 } }));
  assert.ok(await until(async () => (await limits()).values.perUser.minIntervalSec === 20), "config.json edit applied");
  l = await limits();
  assert.equal(l.from, "config");
  assert.equal(existsSync(join(env.dir, "limits.json")), false);
  assert.equal((await post({ action: "limits", preset: "small" })).ok, true);
  assert.equal((await post({ action: "limits_reset" })).ok, true);
  assert.deepEqual(await limits().then((x) => [x.from, x.values.perUser.minIntervalSec]), ["config", 20]);
});
