// Moderation, queue, audio preparation and playback, tied together.
// Timers live here; the queue and moderator are plain data and logic.
import { EventEmitter } from "node:events";
import { SpeechQueue } from "./queue.js";
import { Chatters } from "./names.js";

const RECENT = 60;

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export class Engine extends EventEmitter {
  constructor({ config, moderator, tts, clock, blockLog, latencyLog, log = console }) {
    super();
    Object.assign(this, { moderator, tts, clock, blockLog, latencyLog, log });
    this.queue = new SpeechQueue({ maxSize: config.queue.maxSize, maxAgeMs: config.queue.maxAgeSec * 1000, maxSinceSentMs: config.queue.maxSinceSentSec * 1000 });
    this.pending = [];
    this.current = null;
    this.pausedByUser = false;
    this.hidden = false;
    this.overlays = 0;
    this.synthBusy = false;
    this.recentBlocked = [];
    this.recentSpoken = [];
    this.stats = { received: 0, accepted: 0, spoken: 0, reasons: {} };
    this.delays = [];
    this.waits = [];
    this.liveVoices = null;
    this.chatters = new Chatters();
    this.configure(config);
    this.sweeper = setInterval(() => this.sweep(), 1000);
    this.sweeper.unref?.();
  }

  configure(config) {
    // The control page toggle wins until config.json's own value changes.
    if (this.cfg?.approvalMode !== config.approvalMode) this.approvalMode = config.approvalMode;
    this.cfg = config;
    this.queue.configure({ maxSize: config.queue.maxSize, maxAgeMs: config.queue.maxAgeSec * 1000, maxSinceSentMs: config.queue.maxSinceSentSec * 1000 });
    this.moderator.configure(config);
    this.tts.configure?.({ cacheEntries: config.tts.cacheEntries, idleCloseMs: config.tts.idleCloseSec * 1000 });
    this.emit("overlay", { type: "volume", volume: config.volume });
    this.changed();
  }

  // The language's voice, if Edge's live voice list offers it (when the list
  // is not known yet, it is tried anyway); otherwise the default language's
  // voice, then voices.fallback.
  voiceFor(lang) {
    const langs = this.cfg.languages;
    const def = langs.find((l) => l.default) ?? langs[0];
    const conf = langs.find((l) => l.code === lang) ?? def;
    const offered = (v) => !this.liveVoices || this.liveVoices.includes(v);
    if (offered(conf.voice)) return conf.voice;
    if (offered(def.voice)) return def.voice;
    return this.cfg.voices.fallback;
  }

  get playing() { return !this.pausedByUser && !this.hidden; }

  changed() {
    if (this.changePending) return;
    this.changePending = true;
    setImmediate(() => { this.changePending = false; this.emit("state"); });
  }

  block(msg, reason, detail = "", extra = {}) {
    this.stats.reasons[reason] = (this.stats.reasons[reason] ?? 0) + 1;
    // An accepted message that will not be spoken after all.
    if (msg.acceptedAt != null && !msg.released) {
      msg.released = true;
      this.moderator.release(msg);
    }
    const rec = { reason, detail, user: msg.user, userId: msg.userId, text: msg.original ?? msg.text, id: msg.id, ...extra };
    if (!this.cfg.log.skipReasons.includes(reason)) {
      this.blockLog?.write(rec);
      this.recentBlocked.unshift({ ...rec, at: Date.now() });
      if (this.recentBlocked.length > RECENT) this.recentBlocked.pop();
    }
    this.changed();
  }

  onChat(msg) {
    this.stats.received++;
    this.chatters.seen(msg);
    const now = this.clock.now();
    const r = this.moderator.check(msg, now, (lang) => this.voiceFor(lang));
    if (!r.ok) {
      this.block(msg, r.reason, r.detail);
      if (r.mutedUntil) {
        this.log.info(`auto-muted ${msg.user} for ${Math.round((r.mutedUntil - now) / 60000)} min after repeated blocks`);
        this.block(msg, "auto_mute", "3 blocked messages in 10 minutes");
      }
      return r;
    }
    this.stats.accepted++;
    r.item.receivedAt = msg.receivedAt ?? now;
    if (this.approvalMode) {
      this.pending.push({ ...r.item, waitingSince: now });
      while (this.pending.length > this.cfg.approval.maxPending) this.block(this.pending.shift(), "approval_overflow");
    } else {
      this.enqueue(r.item);
    }
    this.changed();
    return r;
  }

  enqueue(item) {
    for (const d of this.queue.add(item)) this.block(d, "queue_full_dropped", `queue holds ${this.cfg.queue.maxSize}`);
    if (this.playing) this.tts.prewarm?.();
    this.pump();
  }

  // Prepares audio ahead: the next item is synthesised while the current
  // one plays. Nothing is synthesised while paused or hidden.
  async pump() {
    this.dispatch();
    if (this.synthBusy || !this.playing) return;
    const item = this.queue.nextToSynth();
    if (!item) return;
    const wait = this.tts.backoffMs?.() ?? 0;
    if (wait > 0) {
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => this.pump(), wait + 50);
      return;
    }
    this.synthBusy = true;
    item.state = "synth";
    const text = item.text;
    try {
      let r;
      try {
        r = await this.tts.synth(item.text, item.voice, this.cfg.speed);
      } catch (e) {
        // A connection problem is not fixed by another voice: keep the item
        // and retry after the backoff (it still expires after 20 s).
        if (e.code !== "no_audio") { item.state = "new"; return; }
        // The voice could not read this text: try the fallback voice once.
        const fb = this.cfg.voices.fallback;
        if (item.voice === fb) throw e;
        this.log.warn(`tts: ${item.voice} gave no audio, trying fallback ${fb}`);
        item.voice = fb;
        r = await this.tts.synth(item.text, fb, this.cfg.speed);
      }
      if (!this.queue.has(item)) return; // cleared, skipped or expired meanwhile
      if (item.text !== text) { item.state = "new"; return; } // the name changed meanwhile
      // The name said before the message does not count against the limit.
      const limit = this.cfg.maxSpeechSec + (item.nameSec ?? 0);
      if (r.durationSec > limit) {
        this.queue.remove(item.id);
        this.block(item, "too_long_speech", `${r.durationSec.toFixed(1)} s audio > ${limit.toFixed(1)} s`);
        return;
      }
      Object.assign(item, { state: "ready", audio: r.audio, durationSec: r.durationSec, synthMs: r.totalMs, cached: r.cached, readyAt: this.clock.now() });
    } catch (e) {
      if (this.queue.remove(item.id)) this.block(item, "tts_failed", e.message);
    } finally {
      this.synthBusy = false;
      this.changed();
      setImmediate(() => this.pump());
    }
  }

  dispatch() {
    if (this.current || !this.playing || this.overlays === 0) return;
    this.sweep(false);
    const head = this.queue.peek();
    if (!head || head.state !== "ready") return;
    this.queue.shift();
    this.current = { ...head, dispatchedAt: this.clock.now() };
    this.emit("overlay", { type: "play", id: head.id, volume: this.cfg.volume });
    clearTimeout(this.safety);
    // If the page never reports back (closed mid-clip), move on anyway.
    this.safety = setTimeout(() => this.finish(head.id, "no report from the OBS page"), head.durationSec * 1000 + 5000);
    this.changed();
  }

  audioFor(id) {
    return this.current?.id === id ? this.current.audio : null;
  }

  // The page started audible playback: log the end to end delay.
  onPlaying(id) {
    if (this.current?.id !== id || this.current.startedAt) return;
    const now = this.clock.now();
    this.current.startedAt = now;
    const delay = now - this.current.publishedAt;
    this.delays.push(delay);
    if (this.delays.length > 1000) this.delays.shift();
    // Time spent ready but waiting for an earlier clip to finish.
    const waitMs = Math.max(0, this.current.dispatchedAt - Math.max(this.current.readyAt ?? 0, this.current.publishedAt));
    this.waits.push(waitMs);
    if (this.waits.length > 1000) this.waits.shift();
    // deliveryMs: from publishedAt until YouTube handed the message to the app.
    const deliveryMs = Math.max(0, Math.round(this.current.receivedAt - this.current.publishedAt));
    this.latencyLog?.write({ id, delayMs: Math.round(delay), deliveryMs, synthMs: Math.round(this.current.synthMs ?? 0), queueWaitMs: Math.round(waitMs), cached: !!this.current.cached, lang: this.current.lang, voice: this.current.voice });
    this.changed();
  }

  finish(id, problem = null) {
    if (!this.current || this.current.id !== id) return;
    clearTimeout(this.safety);
    const c = this.current;
    this.current = null;
    if (problem && !c.startedAt) this.block(c, "playback_failed", problem);
    else {
      this.stats.spoken++;
      this.recentSpoken.unshift({ id: c.id, user: c.user, userId: c.userId, text: c.text, lang: c.lang, voice: c.voice, nameSource: c.nameSource, nameReason: c.nameReason, at: Date.now() });
      if (this.recentSpoken.length > RECENT) this.recentSpoken.pop();
    }
    this.changed();
    this.pump();
  }

  sweep(notify = true) {
    const now = this.clock.now();
    for (const e of this.queue.dropExpired(now)) this.block(e, "expired", e.expiredBy === "sent" ? `more than ${this.cfg.queue.maxSinceSentSec} s after it was sent` : `not started within ${this.cfg.queue.maxAgeSec} s of arriving`);
    const maxWait = this.cfg.approval.maxAgeSec * 1000;
    const stale = this.pending.filter((p) => now - p.waitingSince > maxWait);
    if (stale.length) {
      this.pending = this.pending.filter((p) => now - p.waitingSince <= maxWait);
      for (const s of stale) this.block(s, "approval_expired");
    }
    if (notify && (stale.length || this.current)) this.changed();
  }

  // Controls
  stopCurrent(reason) {
    if (!this.current) return;
    const c = this.current;
    clearTimeout(this.safety);
    this.current = null;
    this.emit("overlay", { type: "stop" });
    if (!c.startedAt) this.block(c, reason);
  }

  pause() { this.pausedByUser = true; this.changed(); }
  resume() { this.pausedByUser = false; this.changed(); this.pump(); }
  skip() { this.stopCurrent("skipped"); this.changed(); this.pump(); }

  clear() {
    for (const i of this.queue.clear()) this.block(i, "cleared");
    this.changed();
  }

  // Stop button and OBS hide: silence now, empty the queue, pause.
  stopAll(reason = "stopped") {
    this.stopCurrent(reason);
    for (const i of this.queue.clear()) this.block(i, reason);
    this.pausedByUser = true;
    this.changed();
  }

  setVisible(visible) {
    if (!visible) {
      this.stopCurrent("source_hidden");
      for (const i of this.queue.clear()) this.block(i, "source_hidden");
      this.hidden = true;
    } else {
      this.hidden = false;
    }
    this.changed();
    this.pump();
  }

  setApproval(on) { this.approvalMode = !!on; this.changed(); }

  approve(id) {
    const i = this.pending.findIndex((p) => p.id === id);
    if (i === -1) return false;
    const [item] = this.pending.splice(i, 1);
    // Approval can take longer than the queue's time limits, so their
    // clocks start at approval.
    const now = this.clock.now();
    this.enqueue({ ...item, publishedAt: now, receivedAt: now });
    this.changed();
    return true;
  }

  reject(id) {
    const i = this.pending.findIndex((p) => p.id === id);
    if (i === -1) return false;
    this.block(this.pending.splice(i, 1)[0], "rejected");
    return true;
  }

  removeMessage(id, reason = "deleted_on_youtube") {
    if (this.current?.id === id) this.stopCurrent(reason);
    const q = this.queue.remove(id);
    if (q) this.block(q, reason);
    const p = this.pending.findIndex((x) => x.id === id);
    if (p !== -1) this.block(this.pending.splice(p, 1)[0], reason);
    this.changed();
  }

  removeUser(userId, reason) {
    if (this.current?.userId === userId) this.stopCurrent(reason);
    for (const i of this.queue.removeUser(userId)) this.block(i, reason);
    for (const p of this.pending.filter((x) => x.userId === userId)) this.block(p, reason);
    this.pending = this.pending.filter((x) => x.userId !== userId);
    this.changed();
  }

  // From a queue or log button userId is the channel ID; from the manual
  // form it may be a display name, which is then matched by name.
  mute(userId, minutes, name = "") {
    const byName = userId === name && !/^UC[A-Za-z0-9_-]{20,24}$/.test(userId);
    const key = byName ? `name:${userId.toLowerCase()}` : userId;
    this.moderator.mutes.mute(key, this.clock.now() + minutes * 60000, { by: "manual", name });
    if (byName) {
      const ids = new Set([...this.queue.items, ...this.pending, this.current].filter((i) => i && i.user?.toLowerCase() === userId.toLowerCase()).map((i) => i.userId));
      for (const id of ids) this.removeUser(id, "user_muted");
    } else {
      this.removeUser(userId, "user_muted");
    }
  }

  unmute(userId) { this.moderator.mutes.unmute(userId); this.changed(); }

  // A nickname or "never say this name" changed: messages from that person
  // that are waiting (not the one playing) get the new name at once, and
  // their audio is made again.
  refreshNames(userId) {
    let n = 0;
    for (const item of [...this.queue.items, ...this.pending]) {
      if (item.userId !== userId || item.message == null) continue;
      const next = this.moderator.withName(item);
      if (next.text === item.text) continue;
      Object.assign(item, next);
      if (item.state === "ready" || item.state === "synth") Object.assign(item, { state: "new", audio: null });
      n++;
    }
    this.changed();
    this.pump();
    return n;
  }

  // Test buttons: straight into the queue, no moderation (the streamer
  // pressed it), with the name exactly as chat would get it.
  sayTest({ userId = "", user = "", message, nickname = null }) {
    const now = this.clock.now();
    const def = this.cfg.languages.find((l) => l.default) ?? this.cfg.languages[0];
    const voice = this.voiceFor(def.code);
    const base = { userId, user, clean: message, message, lang: def.code, voice };
    const item = { id: `test-${now}-${Math.random().toString(36).slice(2, 6)}`, ...base, original: message, ...this.moderator.withName(base, { nickname }), publishedAt: now, receivedAt: now, staff: true };
    this.enqueue(item);
    this.changed();
    return item;
  }

  overlayConnected() { this.overlays++; this.changed(); this.pump(); }

  overlayDisconnected() {
    this.overlays = Math.max(0, this.overlays - 1);
    if (this.overlays === 0 && this.current) this.finish(this.current.id, "OBS page disconnected");
    this.changed();
  }

  latencyStats() {
    // Delay for clips that did not have to wait behind another one.
    const direct = this.delays.filter((_, i) => this.waits[i] < 100);
    return {
      count: this.delays.length,
      medianMs: median(this.delays),
      worstMs: this.delays.length ? Math.max(...this.delays) : null,
      lastMs: this.delays.at(-1) ?? null,
      noWaitCount: direct.length,
      noWaitMedianMs: median(direct),
      noWaitWorstMs: direct.length ? Math.max(...direct) : null,
    };
  }

  snapshot() {
    const now = this.clock.now();
    const view = (i) => ({ id: i.id, user: i.user, userId: i.userId, text: i.text, lang: i.lang, voice: i.voice, state: i.state, nameSource: i.nameSource, nameReason: i.nameReason, ageSec: Math.round((now - i.publishedAt) / 1000) });
    return {
      paused: this.pausedByUser,
      hidden: this.hidden,
      approvalMode: this.approvalMode,
      overlays: this.overlays,
      current: this.current ? view(this.current) : null,
      queue: this.queue.items.map(view),
      pending: this.pending.map((p) => ({ ...view(p), ageSec: Math.round((now - p.waitingSince) / 1000) })),
      recentBlocked: this.recentBlocked.slice(0, 40),
      recentSpoken: this.recentSpoken.slice(0, 20),
      mutes: this.moderator.mutes.list(now),
      stats: this.stats,
      latency: this.latencyStats(),
      tts: this.tts.status,
    };
  }

  close() {
    clearInterval(this.sweeper);
    clearTimeout(this.safety);
    clearTimeout(this.retryTimer);
    this.tts.close?.();
  }
}
