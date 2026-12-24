import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import http from "node:http";
import { createServer } from "../src/server.js";
import { root } from "./helpers.js";

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

function request(port, { method = "GET", path = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let data = "";
      res.on("data", (c) => { data += c; if (res.headers["content-type"]?.startsWith("text/event-stream")) { res.destroy(); resolve({ status: res.statusCode, headers: res.headers, body: data }); } });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

const TOKEN = "0123456789abcdef0123456789abcdef";

async function start() {
  const port = await freePort();
  const calls = [];
  const hub = {
    state: () => ({ engine: {}, chat: {} }), volume: () => 80, audioFor: (id) => (id === "clip1" ? Buffer.from("ID3fake") : null),
    overlayConnected() {}, overlayDisconnected() {},
    overlay: (b) => { calls.push(["overlay", b]); return { ok: true }; },
    control: (b) => { calls.push(["control", b]); return { ok: true }; },
  };
  const web = createServer({ port, token: TOKEN, publicDir: `${root}public`, hub, log: { warn() {} } });
  const addr = await web.listen();
  return { port, web, calls, addr };
}

test("listens on 127.0.0.1 only", async () => {
  const { web, addr } = await start();
  assert.equal(addr.address, "127.0.0.1");
  await web.close();
});

test("pages: token injected, strict CSP, no framing", async () => {
  const { port, web } = await start();
  const r = await request(port, { path: "/control" });
  assert.equal(r.status, 200);
  assert.ok(r.body.includes(TOKEN));
  assert.match(r.headers["content-security-policy"], /default-src 'none'; script-src 'self'/);
  assert.match(r.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  await web.close();
});

test("rejects foreign Host headers (DNS rebinding)", async () => {
  const { port, web } = await start();
  assert.equal((await request(port, { path: "/control", headers: { Host: "evil.example:80" } })).status, 403);
  await web.close();
});

test("writes need our origin, JSON, and the token", async () => {
  const { port, web, calls } = await start();
  const json = { "Content-Type": "application/json" };
  const body = JSON.stringify({ action: "pause" });
  assert.equal((await request(port, { method: "POST", path: "/api/control", headers: json, body })).status, 403, "no token");
  assert.equal((await request(port, { method: "POST", path: "/api/control", headers: { ...json, "X-TTS-Token": "wrong" }, body })).status, 403, "bad token");
  assert.equal((await request(port, { method: "POST", path: "/api/control", headers: { ...json, "X-TTS-Token": TOKEN, Origin: "https://evil.example" }, body })).status, 403, "foreign origin");
  assert.equal((await request(port, { method: "POST", path: "/api/control", headers: { "Content-Type": "text/plain", "X-TTS-Token": TOKEN }, body })).status, 415, "form posts are refused");
  assert.equal(calls.length, 0);
  const ok = await request(port, { method: "POST", path: "/api/control", headers: { ...json, "X-TTS-Token": TOKEN, Origin: `http://127.0.0.1:${port}` }, body });
  assert.equal(ok.status, 200);
  assert.deepEqual(calls, [["control", { action: "pause" }]]);
  await web.close();
});

test("event streams and audio need the token; audio is served unmodified", async () => {
  const { port, web } = await start();
  assert.equal((await request(port, { path: "/events/overlay" })).status, 403);
  const sse = await request(port, { path: `/events/overlay?token=${TOKEN}` });
  assert.equal(sse.status, 200);
  assert.equal((await request(port, { path: "/audio/clip1" })).status, 403);
  const a = await request(port, { path: `/audio/clip1?token=${TOKEN}` });
  assert.equal(a.headers["content-type"], "audio/mpeg");
  assert.equal(a.body, "ID3fake");
  assert.equal((await request(port, { path: `/audio/nope?token=${TOKEN}` })).status, 404);
  await web.close();
});

test("oversized bodies are refused", async () => {
  const { port, web } = await start();
  const r = await request(port, { method: "POST", path: "/api/control", headers: { "Content-Type": "application/json", "X-TTS-Token": TOKEN }, body: JSON.stringify({ word: "x".repeat(70000) }) }).catch(() => ({ status: 0 }));
  assert.notEqual(r.status, 200);
  await web.close();
});

test("the overlay allows OBS's injected custom CSS; the control page stays strict", async () => {
  const { port, web } = await start();
  const o = await request(port, { path: "/overlay" });
  assert.match(o.headers["content-security-policy"], /style-src 'self' 'unsafe-inline'/);
  assert.match(o.headers["content-security-policy"], /script-src 'self';/);
  const c = await request(port, { path: "/control" });
  assert.doesNotMatch(c.headers["content-security-policy"], /unsafe-inline/);
  await web.close();
});
