// Builds the Windows x64 release ZIP:
//   ChatTTS/chat-tts.lua            the OBS script (add it in Tools > Scripts)
//   ChatTTS/app/...                 the app, its pages, word lists, packages
//   ChatTTS/node/node.exe, LICENSE  the official Node.js build (verified)
//   ChatTTS/README.txt, LICENSE, THIRD-PARTY-NOTICES.txt, CHANGELOG.md
// Every file is scanned for keys, personal paths and data before zipping,
// and the finished ZIP is read back and scanned again; any finding stops the
// build. Output: dist/obs-chat-tts-<version>-windows-x64.zip and .sha256.
//   node scripts/build.mjs [--no-node]   (--no-node: tests only, no node.exe)
import { readFileSync, readdirSync, statSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { makeZip, readZip } from "../src/util/zip.js";
import { scan, loadPrivatePatterns } from "./scan.mjs";

export const root = fileURLToPath(new URL("..", import.meta.url));
const TOP = "ChatTTS";

function walk(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, base));
    else out.push(relative(base, p).replace(/\\/g, "/"));
  }
  return out;
}

// The production packages, exactly as package-lock.json lists them.
function packageDirs() {
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  return Object.entries(lock.packages).filter(([k, v]) => k.startsWith("node_modules/") && !v.dev).map(([k, v]) => ({ dir: k, version: v.version, license: v.license }));
}

function thirdPartyNotices(nodeLicense) {
  const parts = [
    "Third-party software in Chat TTS",
    "",
    "Chat TTS itself is under the MIT licence (LICENSE). It includes the software below, each under its own licence.",
    "",
    "Node.js (node/node.exe): see node/LICENSE for the Node.js licence and the licences of the libraries built into it.",
    "",
  ];
  for (const p of packageDirs()) {
    const dir = join(root, p.dir);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const licFile = readdirSync(dir).find((f) => /^(licen[sc]e|copying)(\.(md|txt))?$/i.test(f));
    parts.push("=".repeat(1) + ` ${pkg.name} ${pkg.version} (${pkg.license ?? p.license ?? "see package"})`);
    if (pkg.homepage || pkg.repository) parts.push(`  ${pkg.homepage ?? (typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url)}`);
    parts.push("");
    parts.push(licFile ? readFileSync(join(dir, licFile), "utf8").trim() : `Licensed under ${pkg.license}. Author: ${typeof pkg.author === "string" ? pkg.author : pkg.author?.name ?? "see the package"}. No licence file is included in the published package.`);
    parts.push("", "");
  }
  if (!nodeLicense) parts.push("(Built without node.exe for testing.)");
  return parts.join("\n");
}

export function readmeTxt(version) {
  return `Chat TTS ${version} for OBS (Windows)
Reads your YouTube live chat aloud in OBS.
${/-/.test(version) ? `
THIS IS A BETA: a test version. Please report problems at
https://github.com/anishbhattarai-asm/obs-chat-tts/issues
` : ""}
INSTALL (about 5 minutes)
1. Move this ChatTTS folder to your own user folder:
   C:\\Users\\<your name>\\ChatTTS  (type %USERPROFILE% in Explorer's address bar).
   Not Downloads, not inside the ZIP, and not Documents or Desktop if
   OneDrive syncs them.
2. In OBS: Tools > Scripts > + and pick chat-tts.lua from this folder.
3. In the script's settings press "Add or update the browser source".
4. The setup page opens in your browser: follow the steps (API key,
   channel, languages). Or press "Open control page".

CAN'T HEAR IT?
Press "Test voice" on the control page and watch the "Chat TTS audio" meter
in OBS's Audio Mixer. If it moves, your viewers hear it. To hear it yourself:
- OBS: Edit > Advanced Audio Properties > "Chat TTS audio" > Audio Monitoring:
  tick Enable (older OBS: choose "Monitor and Output").
- OBS: Settings > Audio > Advanced > Monitoring Device: your headphones.

UPDATE
Close OBS, replace this ChatTTS folder with the new one, open OBS.
Your key and settings are kept in %APPDATA%\\ChatTTS.

UNINSTALL
In OBS remove chat-tts.lua (Tools > Scripts > select it > -) and delete the
"Chat TTS audio" browser source. Close OBS, delete this folder. To remove
your settings and key too, delete %APPDATA%\\ChatTTS.

Full guide, troubleshooting and privacy notice:
https://github.com/anishbhattarai-asm/obs-chat-tts

Chat TTS is not affiliated with YouTube, Google, Microsoft or OBS.
`;
}

// [{ name, data }] for everything in the ZIP.
export function collectFiles({ nodeDir = null, version }) {
  const files = [];
  const add = (name, data) => files.push({ name: `${TOP}/${name}`, data: Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8") });
  add("chat-tts.lua", readFileSync(join(root, "obs", "chat-tts.lua")));
  for (const dir of ["src", "public"]) for (const f of walk(join(root, dir))) add(`app/${dir}/${f}`, readFileSync(join(root, dir, f)));
  for (const f of ["blocklist.txt", "allowlist.txt", "punjabi-markers.txt", "package.json"]) add(`app/${f}`, readFileSync(join(root, f)));
  for (const p of packageDirs()) {
    for (const f of walk(join(root, p.dir))) add(`app/${p.dir}/${f}`, readFileSync(join(root, p.dir, f)));
  }
  if (nodeDir) {
    add("node/node.exe", readFileSync(join(nodeDir, "node.exe")));
    add("node/LICENSE", readFileSync(join(nodeDir, "LICENSE")));
  }
  add("LICENSE", readFileSync(join(root, "LICENSE")));
  add("CHANGELOG.md", readFileSync(join(root, "CHANGELOG.md")));
  add("THIRD-PARTY-NOTICES.txt", thirdPartyNotices(!!nodeDir));
  add("README.txt", readmeTxt(version).replace(/\n/g, "\r\n"));
  return files;
}

function fail(findings, where) {
  console.error(`\nBUILD STOPPED: ${findings.length} finding(s) in ${where}:`);
  for (const f of findings.slice(0, 50)) console.error(`  ${f.file}: ${f.rule} (${f.detail})`);
  process.exit(1);
}

async function main() {
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const withNode = !process.argv.includes("--no-node");
  let nodeDir = null;
  if (withNode) {
    const { fetchNode } = await import("./fetch-node.mjs");
    nodeDir = await fetchNode();
  }
  const privatePatterns = loadPrivatePatterns(join(root, ".private-patterns.txt"));
  const files = collectFiles({ nodeDir, version });
  const staged = scan(files, { privatePatterns });
  if (staged.length) fail(staged, "the staged files");
  const zip = makeZip(files);
  const name = `obs-chat-tts-${version}-windows-x64${withNode ? "" : "-NO-NODE-test-only"}.zip`;
  mkdirSync(join(root, "dist"), { recursive: true });
  const out = join(root, "dist", name);
  writeFileSync(out, zip);
  // The finished ZIP, read back: the same scan must pass on what ships.
  const back = readZip(readFileSync(out));
  if (back.length !== files.length) fail([{ file: name, rule: "ZIP", detail: `${back.length} entries, expected ${files.length}` }], "the ZIP");
  const shipped = scan(back, { privatePatterns });
  if (shipped.length) fail(shipped, "the finished ZIP");
  const hash = createHash("sha256").update(zip).digest("hex");
  writeFileSync(`${out}.sha256`, `${hash}  ${name}\n`);
  console.log(`built dist/${name}`);
  console.log(`  ${files.length} files, ${(zip.length / 1048576).toFixed(1)} MB; scan clean (${privatePatterns.length} private values checked)`);
  console.log(`  SHA-256 ${hash}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e.stack ?? e); process.exit(1); });
