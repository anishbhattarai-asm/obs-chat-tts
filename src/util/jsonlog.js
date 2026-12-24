// Append-only JSON lines log with a size cap (one rotated copy kept).
import { appendFileSync, mkdirSync, statSync, renameSync, existsSync } from "node:fs";
import { dirname } from "node:path";

export class JsonLog {
  constructor(path, { maxBytes = 5 * 1024 * 1024, log = console } = {}) {
    this.path = path;
    this.maxBytes = maxBytes;
    this.log = log;
    if (path) mkdirSync(dirname(path), { recursive: true });
  }

  write(record) {
    if (!this.path) return;
    try {
      if (existsSync(this.path) && statSync(this.path).size > this.maxBytes) renameSync(this.path, `${this.path}.1`);
      appendFileSync(this.path, `${JSON.stringify({ t: new Date().toISOString(), ...record })}\n`, "utf8");
    } catch (e) {
      this.log.warn(`could not write ${this.path}: ${e.message}`);
    }
  }
}
