// The OBS script's own helpers, run in OBS's LuaJIT (scripts/lua-check.ps1).
// Needs OBS installed; skipped elsewhere (for example on GitHub's machines).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root } from "./helpers.js";

const DLL = "C:\\Program Files\\obs-studio\\bin\\64bit\\lua51.dll";

test("OBS script helpers in OBS's own LuaJIT: FFI, UTF-16 files, folder warnings", { skip: !existsSync(DLL) && "OBS is not installed here" }, () => {
  const top = mkdtempSync(join(tmpdir(), "chattts-lua-"));
  const dir = join(top, "परीक्षण folder");
  mkdirSync(dir);
  try {
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(root, "scripts", "lua-check.ps1"), "-Script", join(root, "obs", "chat-tts.lua"), "-TestDir", dir], { encoding: "utf8" });
    const lines = out.split(/\r?\n/).filter((l) => /^(PASS|FAIL|SKIP) /.test(l));
    assert.ok(lines.length >= 20, out);
    const failed = lines.filter((l) => !l.startsWith("PASS"));
    assert.deepEqual(failed, [], out);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});
