// Tracks YouTube Data API quota units per Pacific day (Google resets quota at
// midnight Pacific time), saved to disk so restarts keep the count.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

export function pacificDay(ms = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
}

export class QuotaTracker {
  constructor({ path = null, dailyLimit = 10000, warnAt = 0.8, now = Date.now, log = console } = {}) {
    // Spending in the last hour, for units per hour (memory only).
    this.recent = [];
    this.trackingSince = now();
    this.path = path;
    this.dailyLimit = dailyLimit;
    this.warnAt = warnAt;
    this.now = now;
    this.log = log;
    this.day = pacificDay(now());
    this.used = 0;
    this.warned = false;
    if (path && existsSync(path)) {
      try {
        const d = JSON.parse(readFileSync(path, "utf8"));
        if (d.day === this.day) { this.used = d.used; this.warned = !!d.warned; }
      } catch { /* a corrupt file just restarts the count */ }
    }
  }

  rollover() {
    const day = pacificDay(this.now());
    if (day !== this.day) { this.day = day; this.used = 0; this.warned = false; }
  }

  // True if spending `units` stays within the daily budget.
  canSpend(units) {
    this.rollover();
    return this.used + units <= this.dailyLimit;
  }

  spend(units) {
    this.rollover();
    this.used += units;
    this.recent.push({ at: this.now(), units });
    if (!this.warned && this.used >= this.warnAt * this.dailyLimit) {
      this.warned = true;
      this.log.warn(`YouTube API quota at ${Math.round((this.used / this.dailyLimit) * 100)}% of today's ${this.dailyLimit} units`);
    }
    this.save();
  }

  save() {
    if (!this.path) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileSync(this.path, JSON.stringify({ day: this.day, used: this.used, warned: this.warned }));
    } catch (e) {
      this.log.warn(`could not save quota count: ${e.message}`);
    }
  }

  // Units per hour over the last 15 minutes (or since the app started, if
  // that is shorter, but at least one minute).
  ratePerHour() {
    const now = this.now();
    this.recent = this.recent.filter((r) => now - r.at <= 3600000);
    const windowMs = 15 * 60000;
    const units = this.recent.filter((r) => now - r.at <= windowMs).reduce((a, r) => a + r.units, 0);
    if (!units) return 0;
    const span = Math.max(60000, Math.min(windowMs, now - this.trackingSince));
    return Math.round((units * 3600000) / span);
  }

  // Hours until Google's daily reset (midnight Pacific time).
  hoursToReset() {
    const now = this.now();
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(now).filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
    const passed = parts.hour * 3600 + parts.minute * 60 + parts.second;
    return Math.round(((24 * 3600 - passed) / 3600) * 10) / 10;
  }

  get status() {
    this.rollover();
    const rate = this.ratePerHour();
    const left = Math.max(0, this.dailyLimit - this.used);
    return {
      day: this.day,
      used: this.used,
      limit: this.dailyLimit,
      percent: Math.round((this.used / this.dailyLimit) * 1000) / 10,
      warning: this.used >= this.warnAt * this.dailyLimit,
      perHour: rate,
      hoursLeft: rate ? Math.round((left / rate) * 10) / 10 : null,
      resetInHours: this.hoursToReset(),
    };
  }
}
