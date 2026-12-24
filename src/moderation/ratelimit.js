// Per-user and global rate limits, strikes that lead to an automatic mute,
// and manual mutes. All times are milliseconds on the corrected clock.
// Only accepted messages use up a person's rate limit, and one that is
// dropped before it is spoken gives that place back (release). The global
// limit is a fixed budget per minute and is not given back, so a burst
// cannot keep refilling the queue and push out messages before they play.

// The only reasons that count toward an automatic mute: offensive words,
// links and phone numbers. Never rate limits, duplicates, a full queue or
// length.
export const STRIKE_REASONS = ["blocked_word", "link", "phone"];

export class RateLimiter {
  constructor(cfg) { this.users = new Map(); this.global = []; this.configure(cfg); }

  configure(cfg) {
    this.minIntervalMs = cfg.perUser.minIntervalSec * 1000;
    this.windowMs = cfg.perUser.windowMin * 60000;
    this.maxPerWindow = cfg.perUser.maxPerWindow;
    this.globalPerMinute = cfg.global.maxPerMinute;
  }

  // minIntervalMs: a shorter gap for this user (nicknamed regulars).
  checkUser(userId, now, minIntervalMs = this.minIntervalMs) {
    const times = (this.users.get(userId) ?? []).filter((t) => now - t < this.windowMs);
    this.users.set(userId, times);
    const last = times[times.length - 1];
    if (last !== undefined && now - last < minIntervalMs) {
      return { reason: "user_rate_limit", detail: `1 per ${minIntervalMs / 1000} s (wait ${Math.ceil((minIntervalMs - (now - last)) / 1000)} s)` };
    }
    if (times.length >= this.maxPerWindow) {
      return { reason: "user_rate_limit", detail: `max ${this.maxPerWindow} per ${this.windowMs / 60000} min` };
    }
    return null;
  }

  checkGlobal(now) {
    this.global = this.global.filter((t) => now - t < 60000);
    if (this.global.length >= this.globalPerMinute) return { reason: "global_rate_limit", detail: `max ${this.globalPerMinute} spoken per minute` };
    return null;
  }

  record(userId, now) {
    const times = this.users.get(userId) ?? [];
    times.push(now);
    this.users.set(userId, times);
    this.global.push(now);
    if (this.users.size > 5000) this.users.delete(this.users.keys().next().value);
  }

  // An accepted message was dropped before it was spoken: give the person
  // back their place.
  release(userId, at) {
    const times = this.users.get(userId);
    const i = times?.lastIndexOf(at) ?? -1;
    if (i !== -1) times.splice(i, 1);
  }
}

export class Mutes {
  constructor() { this.map = new Map(); }

  mute(userId, untilMs, info = {}) { this.map.set(userId, { until: untilMs, ...info }); }
  unmute(userId) { return this.map.delete(userId); }

  isMuted(userId, now) {
    const m = this.map.get(userId);
    if (!m) return null;
    if (m.until <= now) { this.map.delete(userId); return null; }
    return m;
  }

  list(now) {
    return [...this.map.entries()].filter(([, m]) => m.until > now).map(([userId, m]) => ({ userId, ...m, secondsLeft: Math.ceil((m.until - now) / 1000) }));
  }
}

// N blocked messages within the window mute the user for muteMs.
export class Strikes {
  constructor(cfg) { this.map = new Map(); this.configure(cfg); }

  configure(cfg) {
    this.count = cfg.strikes.count;
    this.windowMs = cfg.strikes.windowMin * 60000;
    this.muteMs = cfg.strikes.muteMin * 60000;
    this.reasons = new Set(cfg.strikes.reasons.filter((r) => STRIKE_REASONS.includes(r)));
  }

  // Returns the mute end time if this strike triggers a mute.
  add(userId, reason, now) {
    if (!this.reasons.has(reason)) return null;
    const times = (this.map.get(userId) ?? []).filter((t) => now - t < this.windowMs);
    times.push(now);
    if (times.length >= this.count) { this.map.delete(userId); return now + this.muteMs; }
    this.map.set(userId, times);
    return null;
  }
}
