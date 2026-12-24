// Small JSON files shared with the OBS script (status.json, obs.json,
// app.pid, session.json): written to a temp file, then renamed over the old
// one, so a reader never sees half a file.
import { writeFileSync, renameSync, readFileSync, unlinkSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  // Windows refuses the rename while another program has the file open for
  // a moment (the OBS script reading it), so try a few times.
  for (let i = 0; ; i++) {
    try {
      renameSync(tmp, path);
      return true;
    } catch (e) {
      if (i >= 9 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
        try { unlinkSync(tmp); } catch { /* already gone */ }
        throw e;
      }
      sleepSync(20);
    }
  }
}

export function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}
