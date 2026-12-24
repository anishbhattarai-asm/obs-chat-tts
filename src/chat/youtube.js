// YouTube live chat through the official Data API v3.
//   videos.list (1 unit) finds activeLiveChatId.
//   liveChatMessages.streamList (5 units per connection) delivers messages
//   as they arrive; the server closes it after about 10 s and we reopen it,
//   always resuming with nextPageToken, so no message is ever skipped.
//   The wait before reopening adapts to save quota: 5 s while chat is
//   active (a message in the last 3 minutes), 15 s once it has been quiet
//   for 3 minutes, and back to 5 s as soon as a message arrives.
//   liveChatMessages.list (5 units per call) is the fallback, respecting
//   pollingIntervalMillis and a minimum interval that keeps the same budget.
// The first call returns recent history: anything published before the app
// started is discarded, and message IDs are de-duplicated.
// Quota exhaustion, a finished stream, or a rejected key stop all calls; the
// control page shows why and offers a manual reconnect.
import { EventEmitter } from "node:events";
import { JsonArrayStream } from "./jsonstream.js";
import { redact } from "../util/env.js";

const BASE = "https://youtube.googleapis.com/youtube/v3";
const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
});

export function parseVideoId(input) {
  const s = String(input ?? "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  let u;
  try { u = new URL(s); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, "");
  const ok = (id) => (/^[A-Za-z0-9_-]{11}$/.test(id ?? "") ? id : null);
  if (host === "youtu.be") return ok(u.pathname.slice(1, 12));
  if (host === "youtube.com") {
    if (u.searchParams.get("v")) return ok(u.searchParams.get("v"));
    const m = u.pathname.match(/^\/(?:live|shorts|embed)\/([A-Za-z0-9_-]{11})/);
    if (m) return m[1];
  }
  return null;
}

// Turns an API item into what the app uses, or null for events we ignore.
export function toEvent(item) {
  const s = item?.snippet ?? {};
  const a = item?.authorDetails ?? {};
  let text = null;
  switch (s.type) {
    case "textMessageEvent": text = s.textMessageDetails?.messageText ?? s.displayMessage; break;
    case "superChatEvent": text = s.superChatDetails?.userComment; break;
    case "memberMilestoneChatEvent": text = s.memberMilestoneChatDetails?.userComment; break;
    case "messageDeletedEvent": return { kind: "deleted", id: s.messageDeletedDetails?.deletedMessageId };
    case "userBannedEvent": return { kind: "banned", userId: s.userBannedDetails?.bannedUserDetails?.channelId };
    default: return null;
  }
  if (!text) return null;
  return {
    kind: "message",
    id: item.id,
    userId: a.channelId ?? s.authorChannelId ?? "",
    user: a.displayName ?? "",
    text,
    publishedAt: Date.parse(s.publishedAt),
    isOwner: !!a.isChatOwner,
    isModerator: !!a.isChatModerator,
    isMember: !!a.isChatSponsor,
    source: "youtube",
  };
}

// One line for logs/chat.jsonl: an explicit allowlist of connection fields,
// so chat text and usernames can never end up in that log.
export function chatEvent(s) {
  return {
    state: s.state,
    detail: s.detail || undefined,
    method: s.method,
    connects: s.connects,
    received: s.received,
    discardedHistory: s.discardedHistory,
    quotaUsed: s.quota?.used,
    pace: s.pace,
    waitSec: s.waitSec,
  };
}

// Decides what to do with an API error. stop: never call again on our own.
export function classifyError(status, body) {
  const err = Array.isArray(body) ? body[0]?.error : body?.error;
  const reasons = [...(err?.errors ?? []).map((e) => e.reason), ...(err?.details ?? []).map((d) => d.reason)].filter(Boolean);
  const message = err?.message ?? `HTTP ${status}`;
  const has = (re) => reasons.some((r) => re.test(r));
  if (has(/quotaExceeded|dailyLimitExceeded|RATE_LIMIT_EXCEEDED/i) || /quota/i.test(message)) return { action: "stop", state: "quota", detail: "YouTube API daily quota is used up. Calls stopped until it resets at midnight Pacific time." };
  if (has(/liveChatEnded/)) return { action: "stop", state: "ended", detail: "The live chat has ended." };
  if (has(/liveChatDisabled/)) return { action: "stop", state: "ended", detail: "Live chat is disabled for this stream." };
  if (has(/liveChatNotFound/)) return { action: "stop", state: "ended", detail: "Live chat not found (the stream may be over)." };
  if (has(/API_KEY_INVALID|keyInvalid|API_KEY_SERVICE_BLOCKED|SERVICE_DISABLED|accessNotConfigured/)) return { action: "stop", state: "key", detail: `API key rejected: ${message}` };
  if (status === 404) return { action: "fallback", state: "error", detail: message };
  if (status === 429 || status >= 500) return { action: "retry", state: "error", detail: message };
  return { action: "stop", state: "error", detail: message };
}

export class YouTubeChat extends EventEmitter {
  // reconnectDelaySec: the wait while chat is active; quietDelaySec: the
  // wait once no message arrived for quietAfterSec.
  constructor({ apiKey, videoUrl, reconnectDelaySec = 5, quietDelaySec = 15, quietAfterSec = 180, method = "auto", listMinIntervalSec = 15, waitingRetrySec = 30, quota, clock, log = console, fetchImpl = globalThis.fetch, base = BASE, startedAt = Date.now(), now = Date.now }) {
    super();
    Object.assign(this, { apiKey, videoUrl, reconnectDelaySec, quietDelaySec, quietAfterSec, listMinIntervalSec, waitingRetrySec, quota, clock, log, fetchImpl, base, now });
    this.method = method === "list" ? "list" : "stream";
    this.allowFallback = method === "auto";
    this.startedAtLocal = startedAt;
    this.seen = new Set();
    this.seenOrder = [];
    this.status = { state: "idle", detail: "", method: this.method, connects: 0, received: 0, discardedHistory: 0, duplicates: 0, lastConnectAt: null, waitSec: reconnectDelaySec, pace: "active", lastMessageAt: null };
  }

  setStatus(state, detail = "") {
    this.status = { ...this.status, state, detail: redact(detail, this.apiKey), method: this.method, quota: this.quota.status };
    this.emit("status", this.status);
  }

  start() {
    if (this.running) return;
    if (!this.apiKey || !/^AIza[0-9A-Za-z_-]{35}$/.test(this.apiKey)) {
      this.setStatus("key", "YOUTUBE_API_KEY in .env is missing or does not look like a Google API key (39 characters starting with AIza).");
      return;
    }
    this.videoId = parseVideoId(this.videoUrl);
    if (!this.videoId) {
      this.setStatus("error", "youtubeUrl in config.json is not a YouTube video URL or ID.");
      return;
    }
    this.running = true;
    // A new connection starts as "active": the first quiet period counts from here.
    this.lastActivityAt = this.now();
    this.abort = new AbortController();
    this.loop().catch((e) => this.halt("error", `chat stopped after an unexpected error: ${e.message}`));
  }

  stop(detail = "stopped") {
    this.running = false;
    this.abort?.abort();
    this.setStatus("stopped", detail);
  }

  halt(state, detail) {
    this.running = false;
    this.abort?.abort();
    this.setStatus(state, detail);
    this.log.warn(`chat: ${redact(detail, this.apiKey)}`);
  }

  // Manual reconnect from the control page, after a stop.
  restart() {
    this.stop("restarting");
    this.liveChatId = null;
    this.pageToken = null;
    this.start();
  }

  startServerTime() {
    return this.startedAtLocal + this.clock.offsetMs;
  }

  async request(path, params, units) {
    if (!this.quota.canSpend(units)) {
      const e = new Error("quota budget");
      e.verdict = { action: "stop", state: "quota", detail: `Daily quota budget (${this.quota.dailyLimit} units) reached. Calls stopped until midnight Pacific time.` };
      throw e;
    }
    const url = `${this.base}/${path}?${new URLSearchParams(params)}`;
    const sentAt = Date.now();
    // The key goes in a header, never in the URL, so it cannot end up in logs.
    const res = await this.fetchImpl(url, { headers: { "X-Goog-Api-Key": this.apiKey, Accept: "application/json" }, signal: this.abort.signal });
    this.quota.spend(units);
    this.clock.sample(res.headers.get("date"), sentAt, Date.now());
    return res;
  }

  async findChat() {
    const res = await this.request("videos", { part: "liveStreamingDetails", id: this.videoId }, 1);
    const body = await res.json().catch(() => null);
    if (!res.ok) return classifyError(res.status, body);
    const lsd = body?.items?.[0]?.liveStreamingDetails;
    if (!body?.items?.length) return { action: "stop", state: "error", detail: "Video not found." };
    if (!lsd) return { action: "stop", state: "error", detail: "This video is not a live stream." };
    if (lsd.activeLiveChatId) { this.liveChatId = lsd.activeLiveChatId; return { action: "ok" }; }
    if (lsd.actualEndTime) return { action: "stop", state: "ended", detail: "The stream has ended." };
    if (lsd.actualStartTime) return { action: "stop", state: "ended", detail: "The stream is live but its chat is turned off." };
    return { action: "wait", state: "waiting", detail: "The stream has not started yet; checking again every 30 s." };
  }

  handlePage(page) {
    if (page?.error) { this.pageError = classifyError(page.error.code ?? 500, page); return; }
    if (page?.nextPageToken) this.pageToken = page.nextPageToken;
    if (page?.pollingIntervalMillis) this.pollMs = page.pollingIntervalMillis;
    for (const item of page?.items ?? []) {
      if (!item?.id) continue;
      if (this.seen.has(item.id)) { this.status.duplicates++; continue; }
      this.seen.add(item.id);
      this.seenOrder.push(item.id);
      if (this.seenOrder.length > 5000) this.seen.delete(this.seenOrder.shift());
      const ev = toEvent(item);
      if (!ev) continue;
      if (ev.kind === "message") {
        if (!(ev.publishedAt >= this.startServerTime())) { this.status.discardedHistory++; continue; }
        this.status.received++;
        this.lastActivityAt = this.now();
        this.status.lastMessageAt = this.lastActivityAt;
        this.emit("message", ev);
      } else {
        this.emit(ev.kind, ev);
      }
    }
    if (page?.offlineAt) this.pageError = { action: "stop", state: "ended", detail: "The stream went offline." };
  }

  async streamOnce() {
    const params = { liveChatId: this.liveChatId, part: "snippet,authorDetails", maxResults: "200" };
    if (this.pageToken) params.pageToken = this.pageToken;
    // Timed from the request: Google may hold the response headers back.
    const openedAt = this.now();
    const res = await this.request("liveChat/messages/stream", params, 5);
    if (!res.ok) return classifyError(res.status, await res.json().catch(() => null));
    this.status.connects++;
    this.status.lastConnectAt = Date.now();
    this.setStatus("live", "");
    this.pageError = null;
    const parser = new JsonArrayStream((page) => this.handlePage(page));
    for await (const chunk of res.body) parser.push(chunk);
    parser.end();
    // How long Google keeps a connection open (about 10 s), for the
    // units-per-hour estimate.
    this.openTimes = [...(this.openTimes ?? []), this.now() - openedAt].slice(-10);
    if (parser.items === 0) return { action: "fallback", state: "error", detail: "streamList returned no data" };
    return this.pageError ?? { action: "reconnect" };
  }

  async pollOnce() {
    const params = { liveChatId: this.liveChatId, part: "snippet,authorDetails", maxResults: "200" };
    if (this.pageToken) params.pageToken = this.pageToken;
    const res = await this.request("liveChat/messages", params, 5);
    const body = await res.json().catch(() => null);
    if (!res.ok) return classifyError(res.status, body);
    this.status.connects++;
    this.setStatus("live", "");
    this.pageError = null;
    this.handlePage(body);
    return this.pageError ?? { action: "reconnect", delayMs: Math.max(this.pollMs ?? 5000, this.listMinIntervalSec * 1000) };
  }

  // The wait before the next connection: short while chat is active, longer
  // once it has been quiet. minMs: a minimum set by the API (list method).
  nextWait(minMs = 0) {
    const quiet = this.now() - (this.lastActivityAt ?? this.now()) >= this.quietAfterSec * 1000;
    return { ms: Math.max(minMs, (quiet ? this.quietDelaySec : this.reconnectDelaySec) * 1000), quiet };
  }

  async loop() {
    let failures = 0;
    const base = this.reconnectDelaySec * 1000;
    while (this.running) {
      let verdict;
      try {
        if (!this.liveChatId) {
          this.setStatus("connecting", "looking up the live chat");
          verdict = await this.findChat();
          if (verdict.action === "ok") continue;
        } else {
          verdict = this.method === "stream" ? await this.streamOnce() : await this.pollOnce();
        }
      } catch (e) {
        if (!this.running) return;
        verdict = e.verdict ?? { action: "retry", network: true, state: "error", detail: `network: ${e.message}` };
      }
      if (!this.running) return;
      switch (verdict.action) {
        case "reconnect": {
          failures = 0;
          const w = this.nextWait(verdict.delayMs ?? 0);
          const pace = w.quiet ? "quiet" : "active";
          // Units per hour at this pace: 5 per connection, one connection per
          // (time open + wait).
          const openMs = this.method === "stream" && this.openTimes?.length ? this.openTimes.reduce((a, b) => a + b, 0) / this.openTimes.length : 0;
          const perHour = Math.round((3600000 / (openMs + w.ms)) * 5);
          const changed = Math.abs(perHour - (this.status.perHour ?? 0)) > (this.status.perHour ?? 0) * 0.05;
          if (pace !== this.status.pace || w.ms / 1000 !== this.status.waitSec || changed) {
            if (pace === "quiet" && this.status.pace !== "quiet") this.log.info?.(`chat: quiet for ${Math.round(this.quietAfterSec / 60)} min, checking every ${w.ms / 1000} s to save quota`);
            this.status = { ...this.status, pace, waitSec: w.ms / 1000, perHour };
            this.emit("status", this.status);
          }
          await sleep(w.ms, this.abort.signal);
          break;
        }
        case "wait":
          this.setStatus(verdict.state, verdict.detail);
          await sleep(this.waitingRetrySec * 1000, this.abort.signal);
          break;
        case "fallback":
          if (this.allowFallback && this.method === "stream") {
            this.log.warn(`chat: streamList unusable (${redact(verdict.detail, this.apiKey)}), switching to liveChatMessages.list`);
            this.method = "list";
            break;
          }
          return this.halt(verdict.state, verdict.detail);
        case "retry": {
          failures++;
          // No answer at all (home internet hiccup): keep the fixed delay for
          // the first 6 tries, since nothing is spent. An error answer from
          // Google costs quota, so those waits grow: 5, 10, 20 s, up to 60 s.
          const delay = verdict.network && failures <= 6 ? base : Math.min(60000, base * 2 ** (Math.max(0, failures - (verdict.network ? 6 : 1))));
          this.setStatus("reconnecting", `${verdict.detail}; retrying in ${Math.round(delay / 1000)} s`);
          await sleep(delay, this.abort.signal);
          break;
        }
        default:
          return this.halt(verdict.state, verdict.detail);
      }
    }
  }
}
