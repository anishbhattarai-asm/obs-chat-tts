// Moves the data of an older Chat TTS folder (from before the ZIP release)
// into the user folder (%APPDATA%\ChatTTS). The old folder is only read,
// never changed. A ZIP backup of everything that is copied is made first.
//
//   node src/migrate.js --from "C:\path\to\old\chat-tts" [--to <user folder>] [--dry-run]
//
// Word lists: entries you added to the old lists go to your own files
// (my-blocked-words.txt, my-allowed-words.txt); entries you removed from the
// shipped blocklist become exceptions, so they stay unblocked; the app's
// lists themselves keep coming from the app folder, so updates improve them.
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync, copyFileSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseList } from "./util/listfile.js";
import { makeZip } from "./util/zip.js";
import { userPaths, seedUserFolder, defaultDataDir, TEMPLATES } from "./paths.js";
import { upgradeLegacy } from "./config.js";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const norm = (s) => s.trim().toLowerCase();

function listDiff(oldPath, shippedPath) {
  const old = existsSync(oldPath) ? parseList(readFileSync(oldPath, "utf8")) : null;
  const shipped = existsSync(shippedPath) ? parseList(readFileSync(shippedPath, "utf8")) : [];
  if (!old) return { added: [], removed: [] };
  const o = new Set(old.map(norm));
  const s = new Set(shipped.map(norm));
  return { added: old.filter((e) => !s.has(norm(e))), removed: shipped.filter((e) => !o.has(norm(e))) };
}

function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else out.push(p);
  }
  return out;
}

// Returns { steps, backup } describing (and, unless dryRun, doing) the move.
export function migrate({ from, to = defaultDataDir(), shippedRoot = appRoot, dryRun = false, now = new Date() }) {
  const src = resolve(from);
  if (!existsSync(join(src, "src", "main.js"))) throw new Error(`${src} does not look like a Chat TTS folder (no src\\main.js)`);
  const p = userPaths(to);
  const existing = ["regulars.json", ".env"].filter((f) => existsSync(join(to, f)));
  if (existing.length) throw new Error(`${to} already has ${existing.join(" and ")}; not overwriting it. Move that folder aside first if you really want to migrate again.`);

  const steps = [];
  const copies = []; // [from, to]
  const writes = []; // [path, text]

  if (existsSync(join(src, ".env"))) copies.push([join(src, ".env"), p.env]), steps.push("API key (.env)");
  if (existsSync(join(src, "config.json"))) {
    const raw = upgradeLegacy(JSON.parse(readFileSync(join(src, "config.json"), "utf8").replace(/^\uFEFF/, "")));
    writes.push([p.config, `${JSON.stringify(raw, null, 2)}\n`]);
    steps.push("settings (config.json)");
  }
  const data = join(src, "data");
  for (const f of ["regulars.json", "limits.json", "quota.json", "channel.json", "token.txt"]) {
    if (existsSync(join(data, f))) copies.push([join(data, f), join(to, f)]), steps.push(`data\\${f}`);
  }
  // Logs from both places the old app used (logs\ by hand, data\logs\ from OBS).
  for (const [dir, prefix] of [[join(data, "logs"), ""], [join(src, "logs"), "by-hand-"]]) {
    for (const f of filesUnder(dir)) {
      if (!/\.(jsonl|log)(\.1)?$/.test(f)) continue;
      copies.push([f, join(p.logs, prefix + relative(dir, f).replace(/[\\/]/g, "-"))]);
    }
  }
  if (copies.some(([a]) => a.includes(`${"logs"}`))) steps.push("logs");

  const block = listDiff(join(src, "blocklist.txt"), join(shippedRoot, "blocklist.txt"));
  const allow = listDiff(join(src, "allowlist.txt"), join(shippedRoot, "allowlist.txt"));
  const myBlocked = block.added;
  const myAllowed = [...allow.added, ...block.removed.map((e) => `${e}   # removed from the app's list in your old copy`)];
  writes.push([p.myBlocked, `${TEMPLATES.myBlocked}${myBlocked.map((e) => `${e}\n`).join("")}`]);
  writes.push([p.myAllowed, `${TEMPLATES.myAllowed}${myAllowed.map((e) => `${e}\n`).join("")}`]);
  steps.push(`word lists: ${myBlocked.length} of your own blocked words, ${myAllowed.length} exceptions${allow.removed.length ? ` (${allow.removed.length} removed allowlist entries cannot be carried over)` : ""}`);
  for (const [name, key] of [["blocked-users.txt", "blockedUsers"], ["allowed-users.txt", "allowedUsers"]]) {
    const entries = existsSync(join(src, name)) ? parseList(readFileSync(join(src, name), "utf8")) : [];
    writes.push([p[key], `${TEMPLATES[key]}${entries.map((e) => `${e}\n`).join("")}`]);
    if (entries.length) steps.push(`${name}: ${entries.length} entries`);
  }
  // Marker files you changed are kept in the user folder, which wins over the app's copy.
  // Line endings (CRLF or LF) do not count as an edit.
  const text = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n").trimEnd();
  for (const f of readdirSync(src).filter((n) => /-markers\.txt$/.test(n))) {
    const shipped = join(shippedRoot, f);
    if (!existsSync(shipped) || text(shipped) !== text(join(src, f))) copies.push([join(src, f), join(to, f)]), steps.push(`${f} (your edited copy)`);
  }

  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const backup = join(p.backups, `old-copy-before-migration-${stamp}.zip`);
  if (dryRun) return { steps, backup, copies: copies.length, writes: writes.length, dryRun: true };

  // Backup first: every file that is read from the old folder.
  const entries = [];
  const seen = new Set();
  const addFile = (f) => {
    if (seen.has(f) || !existsSync(f)) return;
    seen.add(f);
    entries.push({ name: relative(src, f), data: readFileSync(f) });
  };
  for (const [a] of copies) addFile(a);
  for (const f of ["config.json", "blocklist.txt", "allowlist.txt", "blocked-users.txt", "allowed-users.txt"]) addFile(join(src, f));
  mkdirSync(p.backups, { recursive: true });
  writeFileSync(backup, makeZip(entries, { date: now }), { flag: "wx" });

  mkdirSync(to, { recursive: true });
  mkdirSync(p.logs, { recursive: true });
  for (const [a, b] of copies) copyFileSync(a, b);
  for (const [path, text] of writes) writeFileSync(path, text, "utf8");
  seedUserFolder(p);
  // The Setup page opens once more, with everything filled in, to agree to
  // the privacy notice and check the result.
  writeFileSync(join(to, "setup.json"), `${JSON.stringify({ migratedFrom: src, migratedAt: now.toISOString() }, null, 2)}\n`);
  return { steps, backup, copies: copies.length, writes: writes.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const get = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const from = get("from");
  if (!from) {
    console.log('usage: node src/migrate.js --from="C:\\path\\to\\old\\folder" [--to="user folder"] [--dry-run]');
    process.exit(2);
  }
  try {
    const r = migrate({ from, to: get("to") ?? defaultDataDir(), dryRun: process.argv.includes("--dry-run") });
    console.log(r.dryRun ? "Dry run, nothing written. Would move:" : "Moved:");
    for (const s of r.steps) console.log(`  ${s}`);
    console.log(`${r.dryRun ? "Backup would be" : "Backup"}: ${r.backup}`);
    console.log("The old folder was not changed.");
  } catch (e) {
    console.log(`Not migrated: ${e.message}`);
    process.exit(1);
  }
}
