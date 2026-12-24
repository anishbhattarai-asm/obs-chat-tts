import { test } from "node:test";
import assert from "node:assert/strict";
import { EdgeTts, xmlEscape, buildSsml, rateFor, mp3DurationSec, parseBinaryFrame } from "../src/tts/edge.js";

test("SSML: chat text is escaped; speed becomes a rate", () => {
  assert.equal(xmlEscape(`<b>&"'`), "&lt;b&gt;&amp;&quot;&apos;");
  const s = buildSsml(`</prosody><voice name="x">hi`, "hi-IN-MadhurNeural", 1.1);
  assert.ok(s.includes("&lt;/prosody&gt;&lt;voice name=&quot;x&quot;&gt;hi"));
  assert.ok(s.includes('xml:lang="hi-IN"') && s.includes('rate="+10%"'));
  assert.equal(rateFor(1), "+0%");
  assert.equal(rateFor(0.9), "-10%");
  assert.equal(mp3DurationSec(48000), 8);
});

test("binary frame parsing", () => {
  const head = Buffer.from("X-RequestId:abc\r\nPath:audio\r\n");
  const buf = Buffer.concat([Buffer.from([0, head.length]), head, Buffer.from([1, 2, 3])]);
  const f = parseBinaryFrame(buf);
  assert.ok(f.headers.includes("Path:audio"));
  assert.deepEqual([...f.audio], [1, 2, 3]);
});

function fakeSocket(mode) {
  mode.requests ??= 0;
  const instances = [];
  class FakeWS {
    constructor(url, opts) {
      this.url = url;
      this.opts = opts;
      this.sent = [];
      instances.push(this);
      setTimeout(() => (mode.fail ? this.onerror?.() : this.onopen?.()), 1);
    }
    send(data) {
      this.sent.push(data);
      const id = /X-RequestId:(\w+)/.exec(data)?.[1];
      if (!id || !data.includes("Path:ssml")) return;
      mode.requests++;
      // Like Edge: a connection that has had too many requests goes quiet.
      if (mode.stallAfter && this.sent.filter((s) => s.includes("Path:ssml")).length > mode.stallAfter) return;
      setTimeout(() => {
        if (!mode.silent) {
          const head = Buffer.from(`X-RequestId:${id}\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n`);
          const frame = Buffer.concat([Buffer.from([0, head.length]), head, Buffer.alloc(6000, 7)]);
          this.onmessage?.({ data: frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.length) });
        }
        this.onmessage?.({ data: `X-RequestId:${id}\r\nContent-Type:application/json\r\nPath:turn.end\r\n\r\n{}` });
      }, 2);
    }
    close() { this.onclose?.(); }
  }
  return { FakeWS, instances };
}

const clock = { now: () => Date.now(), sample() {}, offsetMs: 0 };
const fetchImpl = async () => ({ headers: { get: () => new Date().toUTCString() } });

test("synthesis over a reused connection (when allowed), with an LRU cache", async () => {
  const mode = {};
  const { FakeWS, instances } = fakeSocket(mode);
  const tts = new EdgeTts({ clock, fetchImpl, WebSocketImpl: FakeWS, log: { warn() {} }, maxUsesPerConnection: 3 });
  const a = await tts.synth("bhai kya kar raha hai", "hi-IN-MadhurNeural", 1.1);
  assert.equal(a.audio.length, 6000);
  assert.equal(a.durationSec, 1);
  assert.ok(instances[0].url.startsWith("wss://api.msedgeservices.com/") && instances[0].url.includes("Sec-MS-GEC="));
  assert.match(instances[0].opts.headers.Cookie, /^MUID=[0-9A-F]{32}$/);
  assert.equal(instances[0].opts.headers.Origin, "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold");
  await tts.synth("stream mast hai", "hi-IN-MadhurNeural", 1.1);
  assert.equal(instances.length, 1, "second request reuses the socket");
  const c = await tts.synth("bhai kya kar raha hai", "hi-IN-MadhurNeural", 1.1);
  assert.equal(c.cached, true);
  assert.equal(instances[0].sent.filter((s) => s.includes("Path:ssml")).length, 2);
  tts.close();
});

test("no audio: reported at once, no retry and no backoff", async () => {
  const { FakeWS } = fakeSocket({ silent: true });
  const tts = new EdgeTts({ clock, fetchImpl, WebSocketImpl: FakeWS, log: { warn() {} } });
  await assert.rejects(tts.synth("x", "en-IN-NeerjaNeural", 1), { code: "no_audio" });
  assert.equal(tts.backoffMs(), 0);
  tts.close();
});

test("handshake failure (Edge 403): clock re-sync and exponential backoff, never a tight loop", async () => {
  const mode = { fail: true };
  const { FakeWS, instances } = fakeSocket(mode);
  let clockChecks = 0;
  const tts = new EdgeTts({ clock, fetchImpl: async () => { clockChecks++; return { headers: { get: () => new Date().toUTCString() } }; }, WebSocketImpl: FakeWS, log: { warn() {} } });
  tts.retryPauseMs = 1;
  await assert.rejects(tts.synth("a", "hi-IN-MadhurNeural", 1), { code: "connect" });
  assert.equal(clockChecks, 1);
  const first = tts.backoffMs();
  assert.ok(first > 900 && first <= 1000);
  // The primary three times, then the fallback. Calls during the backoff
  // fail at once without opening sockets.
  assert.equal(instances.length, 4);
  for (let i = 0; i < 20; i++) await assert.rejects(tts.synth(`b${i}`, "hi-IN-MadhurNeural", 1), { code: "backoff" });
  assert.equal(instances.length, 4);
  tts.blockedUntil = 0;
  await assert.rejects(tts.synth("c", "hi-IN-MadhurNeural", 1), { code: "connect" });
  assert.ok(tts.backoffMs() > 1900, "the second failure doubles the wait");
  mode.fail = false;
  tts.blockedUntil = 0;
  assert.equal((await tts.synth("d", "hi-IN-MadhurNeural", 1)).audio.length, 6000);
  assert.equal(tts.failures, 0);
  tts.close();
});

test("a connection serves at most 3 requests; a stalled reused one is replaced at once", async () => {
  const mode = { stallAfter: 2 };
  const { FakeWS, instances } = fakeSocket(mode);
  const tts = new EdgeTts({ clock, fetchImpl, WebSocketImpl: FakeWS, log: { warn() {} }, stallMs: 50, maxUsesPerConnection: 3 });
  for (let i = 0; i < 7; i++) {
    const r = await tts.synth(`line ${i}`, "hi-IN-MadhurNeural", 1.1);
    assert.equal(r.audio.length, 6000);
  }
  // 2 answered per socket here (stallAfter 2), the 3rd stalls and is retried fresh.
  assert.ok(instances.length >= 3);
  assert.equal(tts.failures, 0, "stalls on reused sockets are not failures");
  assert.equal(tts.backoffMs(), 0);
  tts.close();
  const m2 = {};
  const s2 = fakeSocket(m2);
  const t2 = new EdgeTts({ clock, fetchImpl, WebSocketImpl: s2.FakeWS, log: { warn() {} }, maxUsesPerConnection: 3 });
  for (let i = 0; i < 7; i++) await t2.synth(`other ${i}`, "hi-IN-MadhurNeural", 1.1);
  assert.equal(s2.instances.length, 3, "7 requests at 3 per connection use 3 connections");
  t2.close();
});

test("default: one request per connection, the next one opened in advance", async () => {
  const m = {};
  const { FakeWS, instances } = fakeSocket(m);
  const tts = new EdgeTts({ clock, fetchImpl, WebSocketImpl: FakeWS, log: { warn() {} } });
  for (let i = 0; i < 4; i++) {
    const r = await tts.synth(`clip ${i}`, "hi-IN-MadhurNeural", 1.1);
    assert.equal(r.audio.length, 6000);
    await new Promise((res) => setTimeout(res, 10)); // let the prewarm open
  }
  // Every connection carried at most one request; one spare is open.
  for (const ws of instances) assert.ok(ws.sent.filter((s) => s.includes("Path:ssml")).length <= 1);
  assert.equal(instances.length, 5);
  assert.ok(tts.ws, "a prewarmed connection is waiting");
  tts.close();
});

test("falls back to the second endpoint when the first refuses the handshake", async () => {
  const instances = [];
  class WS {
    constructor(url) { this.url = url; this.sent = []; instances.push(this); setTimeout(() => (url.includes("msedgeservices") ? this.onerror?.() : this.onopen?.()), 1); }
    send(d) {
      this.sent.push(d);
      const id = /X-RequestId:(\w+)/.exec(d)?.[1];
      if (!id) return;
      const head = Buffer.from(`X-RequestId:${id}\r\nPath:audio\r\n`);
      const f = Buffer.concat([Buffer.from([0, head.length]), head, Buffer.alloc(600, 1)]);
      setTimeout(() => { this.onmessage?.({ data: f.buffer.slice(f.byteOffset, f.byteOffset + f.length) }); this.onmessage?.({ data: `X-RequestId:${id}\r\nPath:turn.end\r\n\r\n{}` }); }, 1);
    }
    close() {}
  }
  const warnings = [];
  const tts = new EdgeTts({ clock, fetchImpl, WebSocketImpl: WS, log: { warn: (m) => warnings.push(m) } });
  tts.retryPauseMs = 1;
  const r = await tts.synth("hello", "hi-IN-MadhurNeural", 1.1);
  assert.equal(r.audio.length, 600);
  assert.ok(instances.some((w) => w.url.startsWith("wss://speech.platform.bing.com/")));
  assert.match(warnings.join(" "), /switched to the bing endpoint/);
  // Five minutes later the primary is tried first again.
  tts.primaryRetryAt = Date.now() - 1;
  const before = instances.length;
  await tts.synth("hello again", "hi-IN-MadhurNeural", 1.1);
  assert.ok(instances.slice(before).some((w) => w.url.includes("msedgeservices")), "primary tried again");
  tts.close();
});
