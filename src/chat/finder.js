// Finds the channel's current live stream with cheap calls (no search.list):
//   channels.list once (1 unit) for the uploads playlist, then per try
//   playlistItems.list (1 unit) + videos.list (1 unit) for the newest uploads.
// Checked 2026-12-23: 3 of 3 live public streams were at position 1 of their
// uploads playlist; an unlisted stream was not there, so the manual URL box
// stays for unlisted streams.
import { EventEmitter } from "node:events";
import { classifyError } from "./youtube.js";
import { redact } from "../util/env.js";

const BASE = "https://youtube.googleapis.com/youtube/v3";

// From videos.list items: the live ones with a chat, newest start first.
export function pickLive(items) {
  return items
    .filter((v) => v?.snippet?.liveBroadcastContent === "live" && v?.liveStreamingDetails?.activeLiveChatId)
    .sort((a, b) => Date.parse(b.liveStreamingDetails.actualStartTime ?? 0) - Date.parse(a.liveStreamingDetails.actualStartTime ?? 0))[0] ?? null;
}

export class StreamFinder extends EventEmitter {
  constructor({ getApiKey, channelId, quota, clock, fetchImpl = globalThis.fetch, base = BASE, intervalMs = 10000, timeoutMs = 180000, uploadsCache = null, log = console }) {
    super();
    Object.assign(this, { getApiKey, channelId, quota, clock, fetchImpl, base, intervalMs, timeoutMs, uploadsCache, log });
    this.uploads = null;
    this.status = { state: "idle", detail: "", attempts: 0 };
  }

  setStatus(state, detail = "") {
    this.status = { ...this.status, state, detail: redact(detail, this.apiKey) };
    this.emit("status", this.status);
  }

  async call(path, params, units) {
    if (!this.quota.canSpend(units)) {
      const e = new Error("quota");
      e.verdict = { action: "stop", detail: "daily quota budget reached" };
      throw e;
    }
    const sent = Date.now();
    const res = await this.fetchImpl(`${this.base}/${path}?${new URLSearchParams(params)}`, { headers: { "X-Goog-Api-Key": this.apiKey, Accept: "application/json" }, signal: this.abort.signal });
    this.quota.spend(units);
    this.clock?.sample(res.headers.get("date"), sent, Date.now());
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const e = new Error(body?.error?.message ?? `HTTP ${res.status}`);
      e.verdict = classifyError(res.status, body);
      throw e;
    }
    return body;
  }

  // One look. Returns the live video ID or null.
  async once() {
    if (!this.uploads) this.uploads = this.uploadsCache?.get() ?? null;
    if (!this.uploads) {
      const ch = await this.call("channels", { part: "contentDetails", id: this.channelId }, 1);
      this.uploads = ch?.items?.[0]?.contentDetails?.relatedPlaylists?.uploads ?? null;
      if (!this.uploads) {
        const e = new Error("channel not found");
        e.verdict = { action: "stop", detail: `channel ${this.channelId} not found; check youtube.channelId in config.json` };
        throw e;
      }
      this.uploadsCache?.set(this.uploads);
    }
    const pl = await this.call("playlistItems", { part: "contentDetails", playlistId: this.uploads, maxResults: "10" }, 1);
    const ids = (pl?.items ?? []).map((i) => i?.contentDetails?.videoId).filter(Boolean);
    if (!ids.length) return null;
    const v = await this.call("videos", { part: "snippet,liveStreamingDetails", id: ids.join(",") }, 1);
    return pickLive(v?.items ?? [])?.id ?? null;
  }

  // Tries every intervalMs for up to timeoutMs; emits "found" with the ID.
  start() {
    this.stop();
    this.apiKey = this.getApiKey();
    if (!/^AIza[0-9A-Za-z_-]{35}$/.test(this.apiKey ?? "")) return this.setStatus("error", "YOUTUBE_API_KEY in .env is missing or malformed");
    if (!/^UC[A-Za-z0-9_-]{22}$/.test(this.channelId ?? "")) return this.setStatus("error", "youtube.channelId in config.json is not set");
    this.abort = new AbortController();
    const signal = this.abort.signal;
    const deadline = Date.now() + this.timeoutMs;
    this.status = { state: "searching", detail: "", attempts: 0 };
    const run = async () => {
      while (!signal.aborted) {
        this.status.attempts++;
        this.setStatus("searching", `try ${this.status.attempts}`);
        try {
          const id = await this.once();
          if (signal.aborted) return;
          if (id) { this.setStatus("found", id); this.emit("found", id); return; }
        } catch (e) {
          if (signal.aborted) return;
          if (e.verdict?.action === "stop") return this.setStatus("error", e.verdict.detail ?? e.message);
          this.log.warn(`stream finder: ${redact(e.message, this.apiKey)}`);
        }
        if (Date.now() + this.intervalMs > deadline) {
          return this.setStatus("not_found", `no live stream found on the channel after ${Math.round(this.timeoutMs / 60000)} min; unlisted streams need the URL box`);
        }
        await new Promise((r) => { const t = setTimeout(r, this.intervalMs); signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });
      }
    };
    run();
  }

  stop() {
    this.abort?.abort();
    if (this.status.state === "searching") this.setStatus("idle", "stopped");
  }
}
