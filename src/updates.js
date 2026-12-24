// Says when a newer version exists on GitHub. At most one request a day to
// GitHub's public release list; nothing is downloaded or installed.
//
// GitHub's "latest release" endpoint ignores pre-releases, so the list is
// read instead: someone on a beta hears about newer betas and stable
// releases; someone on a stable version hears about stable releases only.
// No releases, or a repository that is not public, simply means "no update".
import { EventEmitter } from "node:events";
import { writeJsonAtomic, readJson } from "./util/atomic.js";

const DAY = 24 * 3600 * 1000;
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parse(v) {
  const m = String(v ?? "").trim().match(VERSION);
  return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] } : null;
}

export const isPrerelease = (v) => (parse(v)?.pre.length ?? 0) > 0;

// 1 if a is newer than b, -1 if older, 0 if the same (semantic versioning:
// 1.0.0-beta.1 < 1.0.0-beta.2 < 1.0.0-rc.1 < 1.0.0).
export function compareVersions(a, b) {
  const x = parse(a), y = parse(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] > y.n[i] ? 1 : -1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) > Number(q) ? 1 : -1;
    if (pn !== qn) return pn ? -1 : 1;
    return p > q ? 1 : -1;
  }
  return 0;
}

// The newest release this version should hear about, from GitHub's list.
export function pickLatest(releases, { repo, current }) {
  const wantPre = isPrerelease(current);
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    const tag = String(r?.tag_name ?? "");
    const page = String(r?.html_url ?? "");
    if (r?.draft || (r?.prerelease && !wantPre) || !parse(tag) || !page.startsWith(`https://github.com/${repo}/releases/`)) continue;
    if (!best || compareVersions(tag, best.tag) > 0) best = { tag, page };
  }
  return best ? { latest: best.tag.replace(/^v/, ""), url: best.page } : { latest: null, url: null };
}

export class UpdateChecker extends EventEmitter {
  constructor({ repo, current, cachePath = null, fetchImpl = fetch, log = console, intervalMs = DAY, now = Date.now }) {
    super();
    Object.assign(this, { repo, current, cachePath, fetchImpl, log, intervalMs, now });
    const c = cachePath ? readJson(cachePath) : null;
    this.cache = c?.repo === repo && c?.current === current ? c : null;
    this.status = this.make();
  }

  make() {
    const latest = this.cache?.latest ?? null;
    return {
      current: this.current,
      latest,
      url: this.cache?.url ?? null,
      available: !!latest && compareVersions(latest, this.current) > 0,
      checkedAt: this.cache?.checkedAt ?? null,
    };
  }

  due() { return !this.cache?.checkedAt || this.now() - this.cache.checkedAt >= this.intervalMs; }

  async check() {
    try {
      const res = await this.fetchImpl(`https://api.github.com/repos/${this.repo}/releases?per_page=30`, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": `obs-chat-tts/${this.current}` },
        signal: AbortSignal.timeout(10000),
      });
      let found = { latest: null, url: null };
      if (res.ok) found = pickLatest(await res.json(), { repo: this.repo, current: this.current });
      else if (res.status !== 404) throw new Error(`GitHub answered HTTP ${res.status}`);
      this.cache = { repo: this.repo, current: this.current, ...found, checkedAt: this.now() };
      if (this.cachePath) writeJsonAtomic(this.cachePath, this.cache);
      const before = this.status.available;
      this.status = this.make();
      if (this.status.available && !before) this.log.info(`a newer version is available: ${found.latest} (${found.url})`);
      this.emit("status", this.status);
    } catch (e) {
      this.log.warn(`update check failed: ${e.message}`);
    }
    return this.status;
  }

  // Checks now if a day has passed, then looks again every 6 hours whether
  // the day is up.
  start() {
    if (this.due()) this.check();
    this.timer = setInterval(() => { if (this.due()) this.check(); }, 6 * 3600 * 1000);
    this.timer.unref?.();
    return this;
  }

  stop() { clearInterval(this.timer); }
}
