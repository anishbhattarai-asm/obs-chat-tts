// Calls back when a file changes, using one directory watcher per folder
// (Windows notifies us; nothing is polled). Changes are debounced, because
// editors often write a file in several steps. If the folder cannot be
// watched, it falls back to polling the file every 2 s.
import { watch, watchFile, unwatchFile, statSync } from "node:fs";
import { dirname, basename } from "node:path";

const dirs = new Map(); // dir -> { watcher, files: Map(name -> Set(callback)) }

function mtime(path) {
  try { return statSync(path).mtimeMs; } catch { return 0; }
}

export function onFileChange(path, callback, debounceMs = 250) {
  const dir = dirname(path);
  const name = basename(path).toLowerCase();
  let last = mtime(path);
  let timer = null;
  const fire = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const now = mtime(path);
      if (now === last) return;
      last = now;
      callback();
    }, debounceMs);
  };

  let entry = dirs.get(dir);
  if (!entry) {
    try {
      const watcher = watch(dir, { persistent: false }, (_event, file) => {
        const set = file ? entry.files.get(String(file).toLowerCase()) : null;
        if (set) for (const cb of set) cb();
        else if (!file) for (const s of entry.files.values()) for (const cb of s) cb();
      });
      entry = { watcher, files: new Map() };
      dirs.set(dir, entry);
    } catch {
      const poll = (cur, prev) => { if (cur.mtimeMs !== prev.mtimeMs) fire(); };
      watchFile(path, { interval: 2000 }, poll);
      return () => unwatchFile(path, poll);
    }
  }
  if (!entry.files.has(name)) entry.files.set(name, new Set());
  entry.files.get(name).add(fire);
  return () => {
    clearTimeout(timer);
    entry.files.get(name)?.delete(fire);
  };
}
