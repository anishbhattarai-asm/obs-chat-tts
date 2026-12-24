// Microsoft Edge online voices (the free "Read aloud" service), called
// directly from Node over the built-in WebSocket. No API key or account.
//
// Two endpoints, chosen by measurement on 2026-12-23 (same texts, interleaved):
//   primary   api.msedgeservices.com with the classic SHA-256 token:
//             34 of 34 requests succeeded
//   fallback  speech.platform.bing.com with msedge-tts 2.1.1's v2 token:
//             21 of 34 (it accepts the connection, then often drops the
//             request after turn.start). Used only if the primary refuses the
//             handshake; its token code is loaded from msedge-tts on demand.
// Each request gets its own connection; the next one is opened in advance.
// A failed handshake re-syncs the clock from Microsoft's Date header and
// backs off exponentially: never a tight retry loop.
import { randomUUID, randomBytes, createHash } from "node:crypto";

const TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const ua = (v) => `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36 Edg/${v}.0.0.0`;
export const VOICES_URL = `https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=${TOKEN}`;
const FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const BYTES_PER_SEC = 48000 / 8;

const windowsTicks = (ms) => { const t = Math.floor(ms / 1000) + 11644473600; return (t - (t % 300)) * 10000000; };

export const ENDPOINTS = [
  {
    name: "msedgeservices",
    url: "wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1",
    tokenParam: "Ocp-Apim-Subscription-Key",
    version: "1-159.0.4402.55",
    userAgent: ua(159),
    token: async (ms) => createHash("sha256").update(`${windowsTicks(ms)}${TOKEN}`).digest("hex").toUpperCase(),
  },
  {
    name: "bing",
    url: "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1",
    tokenParam: "TrustedClientToken",
    version: "2-143.0.3650.96",
    userAgent: ua(143),
    token: async (ms) => (await import("msedge-tts/dist/SecMsGec.js")).hashSecMsGecV2(`${windowsTicks(ms)}${TOKEN}`),
  },
];

const hex = () => randomUUID().replace(/-/g, "");

// The timestamp format Edge itself sends.
function edgeTimestamp(d = new Date()) {
  const [wd, day, mon, year, time] = d.toUTCString().replace(",", "").split(" ");
  return `${wd} ${mon} ${day} ${year} ${time} GMT+0000 (Coordinated Universal Time)`;
}

export function xmlEscape(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
}

// Speed 1.1 becomes rate="+10%". On the primary endpoint "+0%", "-10%" and
// "-20%" also worked (3 of 3 each).
export function rateFor(speed) {
  const pct = Math.round((speed - 1) * 100);
  return `${pct >= 0 ? "+" : ""}${pct}%`;
}

export function buildSsml(text, voice, speed) {
  const lang = voice.split("-").slice(0, 2).join("-");
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${lang}"><voice name="${voice}"><prosody pitch="+0Hz" rate="${rateFor(speed)}" volume="+0%">${xmlEscape(text)}</prosody></voice></speak>`;
}

// 48 kbit/s constant bitrate, so length follows from size without decoding.
export function mp3DurationSec(bytes) {
  return bytes / BYTES_PER_SEC;
}

// Binary frames: 2-byte big-endian header length, headers, then audio.
export function parseBinaryFrame(buf) {
  if (buf.length < 2) return null;
  const len = buf.readUInt16BE(0);
  const headers = buf.subarray(2, 2 + len).toString("utf8");
  return { headers, audio: buf.subarray(2 + len) };
}

function headerValue(headers, name) {
  const m = headers.match(new RegExp(`^${name}:\\s*(.+?)\\s*$`, "mi"));
  return m ? m[1] : null;
}

class LruCache {
  constructor(max) { this.max = max; this.map = new Map(); }
  get(k) { const v = this.map.get(k); if (v) { this.map.delete(k); this.map.set(k, v); } return v; }
  set(k, v) {
    if (this.max <= 0) return;
    this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
}

export class TtsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export class EdgeTts {
  // Measured 2026-12-23: reusing one connection for several requests made
  // Edge stall (turn.start, then no audio, then a dropped socket), while
  // requests on their own fresh connections succeeded even back to back.
  // So each request gets its own connection, and the next one is opened in
  // advance (prewarm) so the 0.8 s handshake is not on the path. An unused
  // connection worked after 30 s but was dropped by Edge at 35 s, so spares
  // older than 25 s are replaced.
  constructor({ clock, log = console, cacheEntries = 50, idleCloseMs = 60000, connectTimeoutMs = 8000, synthTimeoutMs = 12000, maxUsesPerConnection = 1, stallMs = 1000, freshStallMs = 2500, spareMaxAgeMs = 25000, WebSocketImpl = globalThis.WebSocket, fetchImpl = globalThis.fetch, endpoints = ENDPOINTS } = {}) {
    Object.assign(this, { clock, log, idleCloseMs, connectTimeoutMs, synthTimeoutMs, maxUsesPerConnection, stallMs, freshStallMs, spareMaxAgeMs, WebSocketImpl, fetchImpl, endpoints });
    this.endpointIndex = 0;
    this.primaryRetryAt = 0;
    this.primaryRetryMs = 30000;
    this.retryPauseMs = 500;
    this.wsUses = 0;
    this.cache = new LruCache(cacheEntries);
    this.ws = null;
    this.chain = Promise.resolve();
    this.failures = 0;
    this.blockedUntil = 0;
    this.status = { state: "idle", detail: "", failures: 0, requests: 0, cacheHits: 0, endpoint: "msedgeservices" };
  }

  configure({ cacheEntries, idleCloseMs }) {
    this.cache.max = cacheEntries;
    this.idleCloseMs = idleCloseMs;
  }

  backoffMs() {
    return Math.max(0, this.blockedUntil - Date.now());
  }

  // After a failed handshake, re-read the time from Microsoft's own server.
  async resyncClock() {
    try {
      const sent = Date.now();
      const res = await this.fetchImpl(VOICES_URL, { method: "HEAD" });
      this.clock.sample(res.headers.get("date"), sent, Date.now());
    } catch { /* offline; the backoff covers it */ }
  }

  // Tries the current endpoint three times (pauses of 0.5 and 1 s), then the
  // other one. Measured: about 1 app start in 5, the primary refused the
  // first two handshakes, then worked again.
  // After a switch to the fallback, the primary is tried again 30 seconds
  // later, so a short outage does not leave the app on the weaker endpoint.
  async connect() {
    if (this.endpointIndex !== 0 && Date.now() >= this.primaryRetryAt) this.endpointIndex = 0;
    let lastError;
    const order = [this.endpointIndex, this.endpointIndex, this.endpointIndex, ...this.endpoints.map((_, i) => i).filter((i) => i !== this.endpointIndex)];
    for (let k = 0; k < order.length; k++) {
      const i = order[k];
      if (k === 1 || k === 2) await new Promise((r) => setTimeout(r, this.retryPauseMs * k));
      try {
        const ws = await this.connectTo(this.endpoints[i]);
        if (i !== this.endpointIndex) {
          this.log.warn(`tts: switched to the ${this.endpoints[i].name} endpoint (${this.endpoints[this.endpointIndex].name}: ${lastError?.message}${lastError?.detail ? `, ${lastError.detail}` : ""})`);
          if (i !== 0) this.primaryRetryAt = Date.now() + this.primaryRetryMs;
        }
        this.endpointIndex = i;
        this.status.endpoint = this.endpoints[i].name;
        return ws;
      } catch (e) {
        if (process.env.TTS_DEBUG) this.log.info(`tts debug: handshake to ${this.endpoints[i].name} failed: ${e.message}${e.detail ? ` (${e.detail})` : ""}`);
        lastError = e;
      }
    }
    throw lastError;
  }

  async connectTo(ep) {
    const url = `${ep.url}?${ep.tokenParam}=${TOKEN}&Sec-MS-GEC=${await ep.token(this.clock.now())}&Sec-MS-GEC-Version=${ep.version}&ConnectionId=${hex()}`;
    const headers = { "User-Agent": ep.userAgent, Origin: ORIGIN, Pragma: "no-cache", "Cache-Control": "no-cache", "Accept-Language": "en-US,en;q=0.9", Cookie: `MUID=${randomBytes(16).toString("hex").toUpperCase()}` };
    return new Promise((resolve, reject) => {
      const ws = new this.WebSocketImpl(url, { headers });
      ws.binaryType = "arraybuffer";
      const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new TtsError("connect", "connection timed out")); }, this.connectTimeoutMs);
      ws.onopen = () => {
        clearTimeout(timer);
        ws.openedAt = Date.now();
        ws.send(`X-Timestamp:${edgeTimestamp()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"${FORMAT}"}}}}`);
        resolve(ws);
      };
      ws.onerror = (ev) => { clearTimeout(timer); const err = new TtsError("connect", "handshake failed (Edge may have answered 403)"); err.detail = ev?.message ?? ev?.error?.message ?? ""; reject(err); };
      ws.onclose = () => { if (this.ws === ws) this.ws = null; };
    });
  }

  scheduleIdleClose() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(), this.idleCloseMs);
    this.idleTimer.unref?.();
  }

  close() {
    clearTimeout(this.idleTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = null; ws.onerror = null; try { ws.close(); } catch {} }
  }

  // One request on an open socket.
  request(ws, text, voice, speed, stallMs) {
    return new Promise((resolve, reject) => {
      const id = hex();
      const chunks = [];
      const t0 = performance.now();
      let first = null;
      const timer = setTimeout(() => done(new TtsError("timeout", "no answer from Edge in time")), this.synthTimeoutMs);
      const stall = setTimeout(() => done(new TtsError("stall", "Edge stopped answering on this connection")), stallMs);
      const done = (err) => {
        clearTimeout(timer);
        clearTimeout(stall);
        ws.onmessage = null;
        ws.onclose = () => { if (this.ws === ws) this.ws = null; };
        if (err) return reject(err);
        const audio = Buffer.concat(chunks);
        if (!audio.length) return reject(new TtsError("no_audio", `Edge returned no audio for ${voice}`));
        resolve({ audio, firstByteMs: first, totalMs: performance.now() - t0 });
      };
      ws.onmessage = (m) => {
        if (typeof m.data === "string") {
          if (headerValue(m.data, "X-RequestId") === id && /Path:turn\.end/i.test(m.data)) done();
          return;
        }
        const frame = parseBinaryFrame(Buffer.from(m.data));
        if (!frame || headerValue(frame.headers, "X-RequestId") !== id || !/Path:audio/i.test(frame.headers)) return;
        if (frame.audio.length) {
          if (first === null) { first = performance.now() - t0; clearTimeout(stall); }
          chunks.push(Buffer.from(frame.audio));
        }
      };
      ws.onclose = () => { if (this.ws === ws) this.ws = null; done(new TtsError("closed", "connection closed before the audio finished")); };
      ws.send(`X-RequestId:${id}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${edgeTimestamp()}Z\r\nPath:ssml\r\n\r\n${buildSsml(text, voice, speed)}`);
    });
  }

  // Opens a connection in the background, so the next request does not wait
  // for the TLS and WebSocket handshake (about 0.8 s).
  prewarm() {
    if (this.ws || this.connecting || this.backoffMs() > 0) return;
    this.connecting = this.connect()
      .then((ws) => { if (!this.ws) { this.ws = ws; this.wsUses = 0; this.scheduleIdleClose(); } else { try { ws.close(); } catch {} } })
      .catch(() => {})
      .finally(() => { this.connecting = null; });
  }

  async attempt(text, voice, speed) {
    const wait = this.backoffMs();
    if (wait > 0) throw new TtsError("backoff", `Edge TTS paused for ${Math.ceil(wait / 1000)} s after errors`);
    if (this.connecting) await this.connecting;
    if (this.ws && this.wsUses >= this.maxUsesPerConnection) this.close();
    // Edge drops a connection that has had no request for about 35 s
    // (measured), so an older unused spare is replaced rather than risked.
    if (this.ws && this.wsUses === 0 && Date.now() - (this.ws.openedAt ?? 0) > this.spareMaxAgeMs) this.close();
    let reused = !!this.ws;
    // Edge sometimes drops even a new connection, so up to two fresh ones are
    // tried before anything counts as a failure.
    for (let tryNo = 1; tryNo <= 3; tryNo++) {
      const tStart = Date.now();
      try {
        if (!this.ws) { this.ws = await this.connect(); this.wsUses = 0; reused = false; }
        const age = Date.now() - (this.ws.openedAt ?? Date.now());
        // The first request on any connection, even a prewarmed one, is slower.
        const r = await this.request(this.ws, text, voice, speed, this.wsUses > 0 ? this.stallMs : this.freshStallMs);
        if (process.env.TTS_DEBUG) this.log.info(`tts debug: try ${tryNo} ok, connection age ${age} ms, uses before ${this.wsUses}, ${Date.now() - tStart} ms`);
        this.wsUses++;
        this.failures = 0;
        this.status = { ...this.status, state: "ok", detail: "", failures: 0 };
        // Retire the connection and have the next one ready.
        if (this.wsUses >= this.maxUsesPerConnection) { this.close(); this.prewarm(); }
        return { ...r, coldStart: !reused };
      } catch (e) {
        if (process.env.TTS_DEBUG) this.log.info(`tts debug: try ${tryNo} FAILED ${e.code}, connection age ${this.ws?.openedAt ? Date.now() - this.ws.openedAt : "none"} ms, uses before ${this.wsUses}, ${Date.now() - tStart} ms, text ${JSON.stringify(text)}`);
        this.close();
        if (e.code === "no_audio") throw e; // the same text would fail again
        if (tryNo < 3 && e.code !== "connect") { reused = false; continue; }
        this.failures++;
        if (e.code === "connect") await this.resyncClock();
        const delay = Math.min(60000, 1000 * 2 ** (this.failures - 1));
        this.blockedUntil = Date.now() + delay;
        this.status = { ...this.status, state: "error", detail: `${e.message}; next try in ${Math.round(delay / 1000)} s`, failures: this.failures };
        this.log.warn(`tts: ${e.message}; backing off ${Math.round(delay / 1000)} s`);
        throw e;
      }
    }
    throw new TtsError("closed", "unreachable");
  }

  // Requests run one at a time on the shared connection.
  synth(text, voice, speed) {
    const key = `${voice}|${speed}|${text}`;
    const hit = this.cache.get(key);
    if (hit) { this.status.cacheHits++; return Promise.resolve({ ...hit, cached: true, firstByteMs: 0, totalMs: 0 }); }
    const run = this.chain.then(async () => {
      this.status.requests++;
      const r = await this.attempt(text, voice, speed);
      const out = { audio: r.audio, durationSec: mp3DurationSec(r.audio.length) };
      this.cache.set(key, out);
      this.scheduleIdleClose();
      return { ...out, cached: false, firstByteMs: r.firstByteMs, totalMs: r.totalMs, coldStart: r.coldStart };
    });
    this.chain = run.catch(() => {});
    return run;
  }

  async listVoices() {
    const res = await this.fetchImpl(VOICES_URL, { headers: { "User-Agent": ua(143) } });
    if (!res.ok) throw new Error(`voice list HTTP ${res.status}`);
    return (await res.json()).map((v) => v.ShortName);
  }
}
