// Minimal .env reader (KEY=value lines). Values are returned, never printed.
import { readFileSync, existsSync } from "node:fs";

export function readEnv(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

// Replaces any occurrence of the secret in a string, for safe logging.
export function redact(text, secret) {
  const s = String(text ?? "");
  return secret ? s.split(secret).join("[key hidden]") : s;
}
