// Finds things that must never ship: API keys, personal paths, channel IDs,
// email addresses, user data files. Used by the build (on the staged files
// and again on the finished ZIP) and by the tests.
//
// Your own exact values (channel ID, handle, names) can go in a file named
// .private-patterns.txt (one per line, git-ignored), so the public
// repository never has to contain them.
import { existsSync, readFileSync } from "node:fs";

const TEXT = /\.(js|mjs|cjs|lua|json|txt|md|html|css|ts|map|yml|yaml)$/i;
const FORBIDDEN_FILES = [
  [/(^|\/)\.env$/i, "an .env file (API key)"],
  [/(^|\/)(data|logs|backups)\//i, "a data, logs or backups folder"],
  [/(^|\/)(regulars|limits|session|quota|channel|setup|update|status|obs)\.json$/i, "a user data file"],
  [/(^|\/)(token\.txt|app\.pid)$/i, "a user data file"],
  [/\.jsonl(\.1)?$/i, "a log file"],
  [/(^|\/)\.private-patterns\.txt$/i, "the private patterns list"],
  [/(^|\/)config\.json$/i, "a config.json (user settings belong in %APPDATA%\\ChatTTS)"],
];
const RULES = [
  { name: "Google API key", re: /AIza[0-9A-Za-z_-]{35}/g, everywhere: true },
  { name: "personal Windows path", re: /[A-Za-z]:(\\\\|\\|\/)+Users(\\\\|\\|\/)+(?!Public\b|Default\b|<|%|\{)[^\\/\s"'`<>*]+/gi, everywhere: true },
  { name: "YouTube channel ID", re: /(?<![\w-])UC[A-Za-z0-9_-]{22}(?![\w-])/g },
  { name: "email address", re: /[A-Za-z0-9._%+-]+@(?!example\.)[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g },
];
// Third-party code and Node's own files are checked for keys, paths and
// private values only (their licences contain authors' emails).
const THIRD_PARTY = (name) => /(^|\/)node_modules\//.test(name) || /(^|\/)node\//.test(name) || /THIRD-PARTY-NOTICES/i.test(name);

// A channel ID (UC...) on the list also covers the channel's uploads
// playlist (the same ID with UU) and the bare 22-letter part.
export function loadPrivatePatterns(path) {
  if (!path || !existsSync(path)) return [];
  const list = readFileSync(path, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && l.length >= 4);
  const out = [];
  for (const p of list) {
    const id = p.match(/^U[CU]([A-Za-z0-9_-]{22})$/);
    for (const v of id ? [p, `UC${id[1]}`, `UU${id[1]}`, id[1]] : [p]) if (!out.includes(v)) out.push(v);
  }
  return out;
}

// files: [{ name, data: Buffer }]. Returns a list of findings (empty = clean).
// Values are never printed in full.
export function scan(files, { privatePatterns = [] } = {}) {
  const findings = [];
  const show = (v) => (v.length <= 8 ? `${v.slice(0, 2)}...` : `${v.slice(0, 4)}...${v.slice(-2)} (${v.length} chars)`);
  const lowered = privatePatterns.map((p) => p.toLowerCase());
  for (const f of files) {
    const name = f.name.replace(/\\/g, "/");
    for (const [re, what] of FORBIDDEN_FILES) if (re.test(name)) findings.push({ file: name, rule: "forbidden file", detail: what });
    const binary = !TEXT.test(name);
    if (binary) {
      // Large binaries (node.exe): only the private values are looked for.
      for (const p of privatePatterns) {
        if (f.data.includes(Buffer.from(p, "utf8")) || f.data.includes(Buffer.from(p, "utf16le"))) findings.push({ file: name, rule: "private value", detail: show(p) });
      }
      continue;
    }
    const text = f.data.toString("utf8");
    const third = THIRD_PARTY(name);
    for (const r of RULES) {
      if (third && !r.everywhere) continue;
      for (const m of text.matchAll(r.re)) findings.push({ file: name, rule: r.name, detail: show(m[0]) });
    }
    const low = text.toLowerCase();
    lowered.forEach((p, i) => { if (low.includes(p)) findings.push({ file: name, rule: "private value", detail: show(privatePatterns[i]) }); });
  }
  return findings;
}
