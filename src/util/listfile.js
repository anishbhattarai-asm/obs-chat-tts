// Plain text list files (blocklist.txt, allowlist.txt, users lists):
// one entry per line, "#" starts a comment. Reloaded when the file changes
// (Windows notifies the app; nothing is polled).
import { readFileSync, existsSync, appendFileSync } from "node:fs";
import { onFileChange } from "./watch.js";

export function parseList(text) {
  return text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|\s)#.*$/, "").trim())
    .filter(Boolean);
}

export class ListFile {
  constructor(path, { log = console, onChange = () => {} } = {}) {
    this.path = path;
    this.log = log;
    this.onChange = onChange;
    this.entries = [];
    this.loadedOnce = false;
  }

  load() {
    if (!existsSync(this.path)) {
      // Never silently drop a list we already had: a missing blocklist would
      // otherwise turn the filter off.
      if (this.loadedOnce) this.log.warn(`${this.path} is missing, keeping the last loaded entries`);
      return this.entries;
    }
    try {
      this.entries = parseList(readFileSync(this.path, "utf8"));
      this.loadedOnce = true;
    } catch (e) {
      this.log.warn(`could not read ${this.path}, keeping the last loaded entries: ${e.message}`);
    }
    return this.entries;
  }

  watch() {
    this.unwatch = onFileChange(this.path, () => {
      this.load();
      this.log.info(`${this.path} reloaded (${this.entries.length} entries)`);
      this.onChange(this.entries);
    });
    return this;
  }

  // Appends one entry. The value must already be validated by the caller.
  append(line) {
    let prefix = "";
    if (existsSync(this.path)) {
      const cur = readFileSync(this.path, "utf8");
      if (cur.length && !cur.endsWith("\n")) prefix = "\n";
    }
    appendFileSync(this.path, `${prefix}${line}\n`, "utf8");
    this.load();
    this.onChange(this.entries);
  }

  close() {
    this.unwatch?.();
  }
}
