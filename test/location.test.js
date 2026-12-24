// Where Chat TTS is installed: warnings for folders that get cleaned up or
// synced, none for the recommended C:\Users\<name>\ChatTTS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { folderWarning, installFolder, RECOMMENDED } from "../src/location.js";

const kind = (p, env = {}) => folderWarning(p, env)?.kind ?? null;

test("OneDrive folders get a warning, personal and work, by name or by Windows' own setting", () => {
  assert.equal(kind("C:\\Users\\Ravi\\OneDrive\\Documents\\ChatTTS"), "onedrive");
  assert.equal(kind("C:\\Users\\Ravi\\OneDrive - Contoso Ltd\\Desktop\\ChatTTS"), "onedrive");
  assert.equal(kind("c:/users/ravi/onedrive/ChatTTS"), "onedrive");
  assert.equal(kind("D:\\Sync\\Docs\\ChatTTS", { OneDrive: "D:\\Sync" }), "onedrive", "a OneDrive folder moved elsewhere is found through %OneDrive%");
  assert.equal(kind("D:\\Sync\\Docs\\ChatTTS", { OneDriveCommercial: "D:\\Sync\\" }), "onedrive");
  assert.equal(kind("D:\\Synced\\ChatTTS", { OneDrive: "D:\\Sync" }), null, "only that folder, not names that start the same");
});

test("Downloads, temporary folders and ZIPs opened without unzipping get a warning", () => {
  assert.equal(kind("C:\\Users\\Ravi\\Downloads\\ChatTTS"), "downloads");
  assert.equal(kind("C:\\Users\\Ravi\\AppData\\Local\\Temp\\ChatTTS"), "temp");
  assert.equal(kind("C:\\Users\\Ravi\\AppData\\Local\\Temp\\Temp1_obs-chat-tts-1.0.0-windows-x64.zip\\ChatTTS"), "zip");
});

test("the recommended folder and other ordinary places get no warning", () => {
  for (const p of ["C:\\Users\\Ravi\\ChatTTS", "C:\\Users\\Ravi Kumar\\ChatTTS", "C:\\Users\\रवि\\ChatTTS", "D:\\Streaming\\ChatTTS", "C:\\Users\\Ravi\\Documents\\ChatTTS"]) assert.equal(kind(p), null, p);
});

test("every warning says where to move it", () => {
  for (const p of ["C:\\Users\\R\\OneDrive\\ChatTTS", "C:\\Users\\R\\Downloads\\ChatTTS", "C:\\Temp\\ChatTTS", "C:\\x.zip\\ChatTTS"]) {
    assert.ok(folderWarning(p, {}).message.includes(RECOMMENDED), p);
  }
  assert.equal(RECOMMENDED, "C:\\Users\\<your name>\\ChatTTS");
});

test("the install folder is ChatTTS in the ZIP layout, the app folder in a source checkout", () => {
  const top = mkdtempSync(join(tmpdir(), "chattts-loc-"));
  const zipLayout = join(top, "ChatTTS");
  mkdirSync(join(zipLayout, "app", "src"), { recursive: true });
  mkdirSync(join(zipLayout, "node"));
  writeFileSync(join(zipLayout, "chat-tts.lua"), "-- script");
  assert.equal(installFolder(join(zipLayout, "app")), zipLayout);
  const checkout = join(top, "checkout");
  mkdirSync(join(checkout, "src"), { recursive: true });
  assert.equal(installFolder(checkout), checkout);
});
