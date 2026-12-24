// Gets the official Node.js build for the release ZIP and proves it is
// genuine: the download must match the SHA-256 pinned in
// build/node-version.json AND the one in nodejs.org's SHASUMS256.txt; when
// gpg is available, SHASUMS256.txt's signature is checked against Node's
// release keys too. Files are kept in build/cache/ (git-ignored).
//   node scripts/fetch-node.mjs     prints the folder with node.exe and LICENSE
import { existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readZip } from "../src/util/zip.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const pin = JSON.parse(readFileSync(join(root, "build", "node-version.json"), "utf8"));
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

async function download(url) {
  const res = await fetch(url, { headers: { "User-Agent": "obs-chat-tts-build" } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function gpgVerify(dir, asc, keys) {
  const which = spawnSync("gpg", ["--version"], { encoding: "utf8" });
  if (which.status !== 0) return "gpg not available; checked by SHA-256 only";
  const home = mkdtempSync(join(tmpdir(), "node-gpg-"));
  // Git for Windows' gpg is an MSYS program (its home shows as /c/...): it
  // needs /c/forward/slash paths. A native gpg takes Windows paths.
  const msys = /Home:\s*\//.test(which.stdout);
  const p = (x) => (msys ? x.replace(/^([A-Za-z]):/, (m, d) => `/${d.toLowerCase()}`).replace(/\\/g, "/") : x);
  try {
    for (const k of keys) spawnSync("gpg", ["--homedir", p(home), "--batch", "--quiet", "--import", p(k)]);
    const v = spawnSync("gpg", ["--homedir", p(home), "--batch", "--status-fd", "1", "--verify", p(join(dir, asc))], { encoding: "utf8" });
    if (!/\[GNUPG:\] GOODSIG/.test(v.stdout) || !/\[GNUPG:\] VALIDSIG/.test(v.stdout)) throw new Error(`SHASUMS256.txt signature check failed:\n${v.stdout}${v.stderr}`);
    const fpr = v.stdout.match(/VALIDSIG ([0-9A-F]{40})/)?.[1];
    if (!pin.releaseKeys.includes(fpr)) throw new Error(`SHASUMS256.txt is signed by ${fpr}, which is not in build/node-version.json releaseKeys`);
    return `signature good (key ${fpr})`;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export async function fetchNode({ log = console.log } = {}) {
  const v = pin.version;
  const name = `node-${v}-win-x64`;
  const dir = join(root, "build", "cache", name);
  const out = join(dir, "extract");
  if (existsSync(join(out, "node.exe")) && sha256(readFileSync(join(out, "node.exe"))) === readFileSync(join(out, "node.exe.sha256"), "utf8").trim()) return out;
  mkdirSync(out, { recursive: true });
  const base = `https://nodejs.org/dist/${v}`;
  const zipPath = join(dir, `${name}.zip`);
  if (!existsSync(zipPath)) {
    log(`downloading ${base}/${name}.zip`);
    writeFileSync(zipPath, await download(`${base}/${name}.zip`));
  }
  writeFileSync(join(dir, "SHASUMS256.txt.asc"), await download(`${base}/SHASUMS256.txt.asc`));
  const zip = readFileSync(zipPath);
  const actual = sha256(zip);
  if (actual !== pin.sha256) throw new Error(`${name}.zip does not match the pinned SHA-256 (got ${actual})`);
  const asc = readFileSync(join(dir, "SHASUMS256.txt.asc"), "utf8");
  if (!asc.includes(`${pin.sha256}  ${name}.zip`)) throw new Error(`nodejs.org's SHASUMS256.txt does not list the pinned SHA-256 for ${name}.zip`);
  const keys = [];
  for (const fpr of pin.releaseKeys) {
    const kp = join(dir, `${fpr}.asc`);
    if (!existsSync(kp)) {
      try { writeFileSync(kp, await download(`https://raw.githubusercontent.com/nodejs/release-keys/main/keys/${fpr}.asc`)); } catch { continue; }
    }
    keys.push(kp);
  }
  const sig = gpgVerify(dir, "SHASUMS256.txt.asc", keys);
  log(`${name}.zip: SHA-256 matches the pin and nodejs.org; ${sig}`);
  for (const e of readZip(zip)) {
    if (e.name === `${name}/node.exe`) writeFileSync(join(out, "node.exe"), e.data), writeFileSync(join(out, "node.exe.sha256"), sha256(e.data));
    if (e.name === `${name}/LICENSE`) writeFileSync(join(out, "LICENSE"), e.data);
  }
  if (!existsSync(join(out, "node.exe")) || !existsSync(join(out, "LICENSE"))) throw new Error("node.exe or LICENSE not found in the Node ZIP");
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  fetchNode().then((d) => console.log(d), (e) => { console.error(e.message); process.exit(1); });
}
