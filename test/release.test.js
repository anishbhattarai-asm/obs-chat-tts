// The release: package scan, ZIP, user folder, setup (key check, settings,
// export and import, languages), update check, retention and migration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { scan, loadPrivatePatterns } from "../scripts/scan.mjs";
import { collectFiles, root as buildRoot } from "../scripts/build.mjs";
import { makeZip, readZip } from "../src/util/zip.js";
import { userPaths, seedUserFolder, TEMPLATES } from "../src/paths.js";
import { checkKey, saveKey, keySaved, patchUserConfig, readUserConfig, exportSettings, checkImport, applyImport } from "../src/setup.js";
import { buildLanguages, voicesFor } from "../src/languages.js";
import { UpdateChecker, compareVersions, isPrerelease, pickLatest } from "../src/updates.js";
import { pruneJsonl } from "../src/retention.js";
import { Regulars } from "../src/names.js";
import { migrate } from "../src/migrate.js";
import { readEnv } from "../src/util/env.js";
import { silentLog } from "./helpers.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const FAKE_KEY = `AIza${"S".repeat(35)}`;
const files = (name, text) => [{ name, data: Buffer.from(text) }];

test("package scan: the app files are clean; keys, paths, emails, data files and private values are caught", () => {
  const version = JSON.parse(readFileSync(join(buildRoot, "package.json"), "utf8")).version;
  assert.deepEqual(scan(collectFiles({ version })), [], "the shipped files contain nothing personal");
  assert.equal(scan(files("ChatTTS/app/src/x.js", `const k = "${FAKE_KEY}";`))[0].rule, "Google API key");
  assert.equal(scan(files("ChatTTS/app/src/x.js", "C:\\Users\\Someone\\yt\\data"))[0].rule, "personal Windows path");
  assert.equal(scan(files("ChatTTS/app/src/x.js", "path C:/Users/Ram/AppData"))[0].rule, "personal Windows path");
  assert.equal(scan(files("ChatTTS/app/src/x.js", "id UCabcdefghijklmnopqrstuv here"))[0].rule, "YouTube channel ID");
  assert.equal(scan(files("ChatTTS/app/README.txt", "mail me at someone@gmail.com"))[0].rule, "email address");
  assert.deepEqual(scan(files("ChatTTS/app/node_modules/x/LICENSE", "(c) Author <author@gmail.com>")), [], "third-party licences may name their authors");
  for (const bad of ["ChatTTS/app/.env", "ChatTTS/app/data/regulars.json", "ChatTTS/app/logs/blocked.jsonl", "ChatTTS/app/config.json", "ChatTTS/token.txt"]) assert.equal(scan(files(bad, "x"))[0].rule, "forbidden file", bad);
  assert.equal(scan(files("ChatTTS/app/src/x.js", "hello MySecretHandle"), { privatePatterns: ["mysecrethandle"] })[0].rule, "private value");
  const exe = [{ name: "ChatTTS/node/node.exe", data: Buffer.concat([Buffer.alloc(100), Buffer.from("MySecretHandle", "utf16le")]) }];
  assert.equal(scan(exe, { privatePatterns: ["MySecretHandle"] })[0].rule, "private value", "binaries are searched for private values in UTF-16 too");
  const found = scan(files("ChatTTS/app/src/x.js", `"${FAKE_KEY}"`))[0];
  assert.ok(!found.detail.includes(FAKE_KEY), "findings never print the whole value");
});

test("private list: a channel ID also covers its uploads playlist and bare ID", () => {
  const dir = tmp("chattts-priv-");
  const list = join(dir, ".private-patterns.txt");
  writeFileSync(list, "# comment\nUCinventedChannelId00001\nsomeHandle\n");
  const p = loadPrivatePatterns(list);
  for (const v of ["UCinventedChannelId00001", "UUinventedChannelId00001", "inventedChannelId00001", "someHandle"]) assert.ok(p.includes(v), v);
  assert.equal(p.length, 4);
  const found = scan(files("app/src/x.js", "const playlist = \"UUinventedChannelId00001\";"), { privatePatterns: p });
  assert.ok(found.some((f) => f.rule === "private value"), "the uploads playlist form is caught");
  assert.deepEqual(loadPrivatePatterns(join(dir, "missing.txt")), []);
});

test("the built ZIP (when present) has the right layout and passes the scan", (t) => {
  const dist = join(buildRoot, "dist");
  // This version's ZIP only (betas included), never a leftover older one.
  const version = JSON.parse(readFileSync(join(buildRoot, "package.json"), "utf8")).version;
  const name = existsSync(join(dist, `obs-chat-tts-${version}-windows-x64.zip`)) && `obs-chat-tts-${version}-windows-x64.zip`;
  if (!name) return t.skip("no release ZIP built yet (node scripts/build.mjs)");
  const buf = readFileSync(join(dist, name));
  const sum = readFileSync(join(dist, `${name}.sha256`), "utf8").split(/\s+/)[0];
  assert.equal(createHash("sha256").update(buf).digest("hex"), sum, "the .sha256 file matches");
  const entries = readZip(buf);
  const names = new Set(entries.map((e) => e.name));
  for (const n of ["ChatTTS/chat-tts.lua", "ChatTTS/app/src/main.js", "ChatTTS/app/blocklist.txt", "ChatTTS/node/node.exe", "ChatTTS/node/LICENSE", "ChatTTS/LICENSE", "ChatTTS/THIRD-PARTY-NOTICES.txt", "ChatTTS/README.txt", "ChatTTS/app/node_modules/msedge-tts/package.json"]) assert.ok(names.has(n), n);
  assert.ok(entries.every((e) => e.name.startsWith("ChatTTS/")), "one top folder");
  assert.ok(![...names].some((n) => /^ChatTTS\/app\/(test|scripts|voicetest|build|dist)\//.test(n)), "no tests, dev scripts or build files");
  assert.deepEqual(scan(entries), []);
});

test("ZIP writer and reader: UTF-8 names, deflate and stored entries", () => {
  const entries = [{ name: "ChatTTS/परीक्षण folder/a.txt", data: Buffer.from("x".repeat(5000)) }, { name: "ChatTTS/b.bin", data: Buffer.from([1, 2, 3]) }];
  const back = readZip(makeZip(entries));
  assert.deepEqual(back.map((e) => e.name), entries.map((e) => e.name));
  assert.deepEqual(back.map((e) => e.data.toString("hex")), entries.map((e) => e.data.toString("hex")));
});

test("user folder: first run creates the files once and never overwrites them", () => {
  const dir = tmp("chattts-user-");
  const p = userPaths(dir);
  seedUserFolder(p);
  for (const f of [p.config, p.myBlocked, p.myAllowed, p.blockedUsers, p.allowedUsers]) assert.ok(existsSync(f), f);
  assert.ok(existsSync(p.logs));
  writeFileSync(p.myBlocked, "mine\n");
  seedUserFolder(p);
  assert.equal(readFileSync(p.myBlocked, "utf8"), "mine\n");
  assert.deepEqual(readUserConfig(p.config), { _comment: JSON.parse(TEMPLATES.config)._comment });
});

function reply(status, body) {
  return async (url, opts) => {
    reply.last = { url, key: opts.headers["X-Goog-Api-Key"] };
    return new Response(JSON.stringify(body), { status });
  };
}

test("API key check: plain answers for each problem; the key stays out of URLs and messages", async () => {
  assert.equal((await checkKey(FAKE_KEY, { fetchImpl: reply(200, { items: [] }) })).ok, true);
  assert.ok(!reply.last.url.includes(FAKE_KEY));
  assert.equal(reply.last.key, FAKE_KEY);
  const cases = [
    [400, { error: { message: "API key not valid. Please pass a valid API key.", errors: [{ reason: "badRequest" }], details: [{ reason: "API_KEY_INVALID" }] } }, "invalid"],
    [403, { error: { message: "YouTube Data API v3 has not been used in project 1 before or it is disabled.", errors: [{ reason: "accessNotConfigured" }] } }, "api_off"],
    [403, { error: { message: "Requests to this API youtube method are blocked.", details: [{ reason: "API_KEY_SERVICE_BLOCKED" }] } }, "api_restricted"],
    [403, { error: { message: "Requests from referer <empty> are blocked.", details: [{ reason: "API_KEY_HTTP_REFERRER_BLOCKED" }] } }, "app_restricted"],
    [403, { error: { message: "quota", errors: [{ reason: "quotaExceeded" }] } }, "quota"],
  ];
  for (const [status, body, code] of cases) {
    const r = await checkKey(FAKE_KEY, { fetchImpl: reply(status, body) });
    assert.equal(r.ok, false);
    assert.equal(r.code, code, JSON.stringify(body));
    assert.ok(r.error.length > 20 && !r.error.includes(FAKE_KEY));
  }
  const net = await checkKey(FAKE_KEY, { fetchImpl: async () => { throw new Error(`connect failed for ${FAKE_KEY}`); } });
  assert.equal(net.code, "network");
  assert.ok(!net.error.includes(FAKE_KEY), "the key is hidden even if an error message contains it");
  assert.equal((await checkKey("has spaces in it", { fetchImpl: reply(200, {}) })).code, "shape");
  assert.equal((await checkKey("", { fetchImpl: reply(200, {}) })).code, "missing");
});

test("the key is saved in .env, other lines kept, and can be removed", () => {
  const dir = tmp("chattts-env-");
  const env = join(dir, ".env");
  writeFileSync(env, "OTHER=1\nYOUTUBE_API_KEY=old\n");
  saveKey(env, FAKE_KEY);
  assert.deepEqual(readEnv(env), { OTHER: "1", YOUTUBE_API_KEY: FAKE_KEY });
  assert.ok(keySaved(env));
  saveKey(env, "");
  assert.deepEqual(readEnv(env), { OTHER: "1" });
  assert.ok(!keySaved(env));
});

test("settings changes are validated before config.json is written", () => {
  const dir = tmp("chattts-cfg-");
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ _comment: "x", speed: 1.2 }));
  assert.equal(patchUserConfig(path, { volume: 50, names: { mode: "off" } }).ok, true);
  assert.deepEqual(readUserConfig(path), { _comment: "x", speed: 1.2, volume: 50, names: { mode: "off" } });
  const bad = patchUserConfig(path, { speed: 9 });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /speed/);
  assert.equal(readUserConfig(path).speed, 1.2, "a bad change writes nothing");
  assert.equal(patchUserConfig(path, { speed: null }).ok, true);
  assert.equal(readUserConfig(path).speed, undefined, "null goes back to the default");
});

test("export has no API key; import checks the file and backs up what it replaces", () => {
  const dir = tmp("chattts-exp-");
  const p = userPaths(dir);
  seedUserFolder(p);
  writeFileSync(p.env, `YOUTUBE_API_KEY=${FAKE_KEY}\n`);
  writeFileSync(p.config, JSON.stringify({ speed: 1.3, port: 8790, youtube: { channelId: "UCinventedChannel0000001" } }));
  writeFileSync(p.myBlocked, `${TEMPLATES.myBlocked}mybadword\n`);
  const regs = new Regulars({ path: p.regulars, log: silentLog });
  regs.upsert({ channelId: "UCinventedViewer00000001", name: "@viewer", nickname: "Bhai" });
  const data = exportSettings({ configPath: p.config, paths: p, regulars: regs, version: "1.0.0" });
  const text = JSON.stringify(data);
  assert.ok(!text.includes(FAKE_KEY) && !text.includes("YOUTUBE_API_KEY"), "no key");
  assert.equal(data.config.port, undefined, "a port is per PC");
  assert.ok(!text.includes("@viewer"), "YouTube names are not exported, only nicknames");
  assert.deepEqual(data.myBlockedWords, ["mybadword"]);
  assert.equal(checkImport({ format: "something else" }).ok, false);
  assert.equal(checkImport({ ...data, config: { speed: 99 } }).ok, false);
  assert.equal(checkImport({ ...data, myBlockedWords: ["two\nlines"] }).ok, false);

  const dir2 = tmp("chattts-imp-");
  const p2 = userPaths(dir2);
  seedUserFolder(p2);
  writeFileSync(p2.config, JSON.stringify({ port: 9000, volume: 10 }));
  const regs2 = new Regulars({ path: p2.regulars, log: silentLog });
  const c = checkImport(JSON.parse(JSON.stringify(data)));
  assert.equal(c.ok, true, c.error);
  const r = applyImport(c.data, { configPath: p2.config, paths: p2, regulars: regs2, templates: TEMPLATES });
  assert.deepEqual(readUserConfig(p2.config), { speed: 1.3, youtube: { channelId: "UCinventedChannel0000001" }, port: 9000 }, "this PC's port is kept");
  assert.equal(regs2.get("UCinventedViewer00000001").nickname, "Bhai");
  assert.match(readFileSync(p2.myBlocked, "utf8"), /^mybadword$/m);
  assert.ok(existsSync(join(r.backup, "config.json")), "the replaced config.json was backed up");
  assert.ok(!existsSync(p2.env), "no key appears from an import");
});

test("languages: scripts may not clash; Punjabi falls back to the Hindi voices", () => {
  const ok = buildLanguages({ main: "hi", extras: ["pa", "ta"] });
  assert.deepEqual(ok.languages.map((l) => [l.code, !!l.default]), [["hi", true], ["pa", false], ["ta", false]]);
  assert.equal(ok.languages[1].markers, "punjabi-markers.txt");
  assert.match(buildLanguages({ main: "hi", extras: ["ne"] }).error, /Devanagari/);
  assert.match(buildLanguages({ main: "pa" }).error, /main language/);
  assert.equal(buildLanguages({ main: "en", voices: { en: "en-US-GuyNeural" } }).languages[0].voice, "en-US-GuyNeural");
  assert.equal(buildLanguages({ main: "en", voices: { en: "<script>" } }).languages[0].voice, "en-IN-PrabhatNeural", "only voice-shaped names are accepted");
  const live = ["hi-IN-MadhurNeural", "hi-IN-SwaraNeural", "en-IN-NeerjaNeural", "ta-IN-PallaviNeural"];
  assert.deepEqual(voicesFor("pa", live), ["hi-IN-MadhurNeural", "hi-IN-SwaraNeural"]);
  assert.deepEqual(voicesFor("ta", live), ["ta-IN-PallaviNeural"]);
});

test("update check: once a day, only real release pages, never installs", async () => {
  assert.equal(compareVersions("1.2.0", "1.1.9"), 1);
  assert.equal(compareVersions("v1.0.0", "1.0.0"), 0);
  assert.equal(compareVersions("1.0.0-beta.1", "1.0.0"), -1);
  const dir = tmp("chattts-upd-");
  let calls = 0;
  let now = 1_000_000;
  const fetchImpl = async (url, opts) => {
    calls++;
    assert.equal(url, "https://api.github.com/repos/owner/obs-chat-tts/releases?per_page=30");
    assert.match(opts.headers["User-Agent"], /^obs-chat-tts\/1\.0\.0$/, "no personal data in the request");
    return new Response(JSON.stringify([{ tag_name: "v1.1.0", html_url: "https://github.com/owner/obs-chat-tts/releases/tag/v1.1.0" }]), { status: 200 });
  };
  const u = new UpdateChecker({ repo: "owner/obs-chat-tts", current: "1.0.0", cachePath: join(dir, "update.json"), fetchImpl, log: silentLog, now: () => now });
  const s = await u.check();
  assert.deepEqual([s.available, s.latest, s.url], [true, "1.1.0", "https://github.com/owner/obs-chat-tts/releases/tag/v1.1.0"]);
  const again = new UpdateChecker({ repo: "owner/obs-chat-tts", current: "1.0.0", cachePath: join(dir, "update.json"), fetchImpl, log: silentLog, now: () => now + 3600000 });
  assert.equal(again.due(), false, "not again within a day");
  assert.equal(again.status.available, true, "the result is remembered");
  now += 25 * 3600000;
  assert.equal(new UpdateChecker({ repo: "owner/obs-chat-tts", current: "1.0.0", cachePath: join(dir, "update.json"), fetchImpl, log: silentLog, now: () => now }).due(), true);
  const odd = new UpdateChecker({ repo: "owner/obs-chat-tts", current: "1.0.0", fetchImpl: async () => new Response(JSON.stringify([{ tag_name: "v9.9.9", html_url: "https://evil.example/download" }]), { status: 200 }), log: silentLog });
  assert.equal((await odd.check()).available, false, "a release page outside the repo is ignored");
  const none = new UpdateChecker({ repo: "owner/obs-chat-tts", current: "1.0.0", fetchImpl: async () => new Response("{}", { status: 404 }), log: silentLog });
  assert.equal((await none.check()).available, false);
  assert.equal(calls, 1);
});

test("update check: betas and GitHub's pre-release flag", async () => {
  // Semantic versioning order, including the beta numbering used for releases.
  assert.equal(compareVersions("1.0.0-beta.2", "1.0.0-beta.1"), 1);
  assert.equal(compareVersions("1.0.0-beta.10", "1.0.0-beta.9"), 1, "numbers, not text");
  assert.equal(compareVersions("1.0.0-rc.1", "1.0.0-beta.5"), 1);
  assert.equal(compareVersions("1.0.0", "1.0.0-rc.1"), 1);
  assert.equal(compareVersions("v1.0.0-beta.1", "1.0.0-beta.1"), 0);
  assert.equal(isPrerelease("1.0.0-beta.1"), true);
  assert.equal(isPrerelease("1.0.0"), false);
  const page = (t) => `https://github.com/owner/obs-chat-tts/releases/tag/${t}`;
  const rel = (t, extra = {}) => ({ tag_name: t, html_url: page(t), prerelease: /-/.test(t), ...extra });
  const list = [rel("v1.0.0-beta.2"), rel("v1.0.0-beta.1"), rel("v1.0.0-beta.3", { draft: true }), rel("not-a-version"), rel("v0.9.0")];
  const opts = { repo: "owner/obs-chat-tts" };
  assert.deepEqual(pickLatest(list, { ...opts, current: "1.0.0-beta.1" }), { latest: "1.0.0-beta.2", url: page("v1.0.0-beta.2") }, "a beta hears about newer betas; drafts are skipped");
  assert.deepEqual(pickLatest(list, { ...opts, current: "0.9.0" }), { latest: "0.9.0", url: page("v0.9.0") }, "a stable version ignores betas");
  assert.deepEqual(pickLatest([...list, rel("v1.0.0")], { ...opts, current: "1.0.0-beta.2" }).latest, "1.0.0", "a beta hears about the stable release");
  assert.deepEqual(pickLatest([], { ...opts, current: "1.0.0-beta.1" }), { latest: null, url: null });
  assert.deepEqual(pickLatest({ message: "odd" }, { ...opts, current: "1.0.0-beta.1" }), { latest: null, url: null }, "a non-list answer is ignored");

  // The case GitHub's "latest release" endpoint gets wrong: only pre-releases exist.
  const warnings = [];
  const log = { ...silentLog, warn: (m) => warnings.push(m) };
  const only = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
  const same = new UpdateChecker({ ...opts, current: "1.0.0-beta.1", fetchImpl: only([rel("v1.0.0-beta.1")]), log });
  assert.deepEqual(await same.check().then((s) => [s.available, s.latest]), [false, "1.0.0-beta.1"], "the newest release is this one: no update");
  const newer = new UpdateChecker({ ...opts, current: "1.0.0-beta.1", fetchImpl: only([rel("v1.0.0-beta.2"), rel("v1.0.0-beta.1")]), log });
  assert.deepEqual(await newer.check().then((s) => [s.available, s.latest]), [true, "1.0.0-beta.2"]);
  const empty = new UpdateChecker({ ...opts, current: "1.0.0-beta.1", fetchImpl: only([]), log });
  assert.equal((await empty.check()).available, false, "no releases at all");
  const priv = new UpdateChecker({ ...opts, current: "1.0.0-beta.1", fetchImpl: only({ message: "Not Found" }, 404), log });
  assert.equal((await priv.check()).available, false, "a repository that is not public yet answers 404");
  assert.deepEqual(warnings, [], "none of these is an error");

  // A remembered answer from another version is not reused after an update.
  const dir = tmp("chattts-upd2-");
  await new UpdateChecker({ ...opts, current: "1.0.0-beta.1", cachePath: join(dir, "update.json"), fetchImpl: only([rel("v1.0.0-beta.2")]), log }).check();
  const updated = new UpdateChecker({ ...opts, current: "1.0.0-beta.2", cachePath: join(dir, "update.json"), fetchImpl: only([]), log });
  assert.equal(updated.due(), true);
  assert.equal(updated.status.available, false);
});

test("retention: log lines and regulars' YouTube names older than 30 days are removed", () => {
  const dir = tmp("chattts-ret-");
  const log = join(dir, "blocked.jsonl");
  const now = Date.parse("2026-12-24T00:00:00Z");
  const day = 86400000;
  writeFileSync(log, [40, 31, 29, 1].map((d) => JSON.stringify({ t: new Date(now - d * day).toISOString(), user: `u${d}` })).join("\n") + "\n");
  assert.equal(pruneJsonl(log, { now }), 2);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l).user), ["u29", "u1"]);
  const regs = new Regulars({ log: silentLog });
  regs.upsert({ channelId: "UCinventedViewer00000001", name: "@old", handle: "@old", nickname: "Old friend" });
  regs.upsert({ channelId: "UCinventedViewer00000002", name: "@new", nickname: "New friend" });
  regs.get("UCinventedViewer00000001").nameSeenAt = now - 31 * day;
  regs.get("UCinventedViewer00000002").nameSeenAt = now - 2 * day;
  assert.equal(regs.forgetOldNames(30 * day, now), 1);
  assert.deepEqual(regs.get("UCinventedViewer00000001"), { ...regs.get("UCinventedViewer00000001"), nickname: "Old friend" });
  assert.equal(regs.get("UCinventedViewer00000001").name, undefined);
  assert.equal(regs.get("UCinventedViewer00000002").name, "@new");
});

function oldCopy() {
  const src = tmp("chattts-old-");
  mkdirSync(join(src, "src"));
  writeFileSync(join(src, "src", "main.js"), "// old app\n");
  writeFileSync(join(src, ".env"), `YOUTUBE_API_KEY=${FAKE_KEY}\n`);
  writeFileSync(join(src, "config.json"), JSON.stringify({ readUsernames: false, usernameTemplate: "{user}: {message}", youtube: { channelId: "UCinventedChannel0000001" }, speed: 1.1 }));
  mkdirSync(join(src, "data", "logs"), { recursive: true });
  writeFileSync(join(src, "data", "regulars.json"), JSON.stringify({ regulars: [{ channelId: "UCinventedViewer00000001", nickname: "Bhai" }] }));
  writeFileSync(join(src, "data", "token.txt"), "a".repeat(32));
  writeFileSync(join(src, "data", "logs", "blocked.jsonl"), `${JSON.stringify({ t: new Date().toISOString(), reason: "link" })}\n`);
  // The old blocklist: the app's list, minus "lun", plus one word of the user's.
  const shipped = readFileSync(join(buildRoot, "blocklist.txt"), "utf8");
  writeFileSync(join(src, "blocklist.txt"), `${shipped}\nmynewword\n`);
  writeFileSync(join(src, "allowlist.txt"), `${readFileSync(join(buildRoot, "allowlist.txt"), "utf8")}\nmyplace\n`);
  writeFileSync(join(src, "blocked-users.txt"), "# header\nUCinventedTroll000000001\n");
  // The same markers file with other line endings: not an edit.
  const markers = readFileSync(join(buildRoot, "punjabi-markers.txt"), "utf8");
  writeFileSync(join(src, "punjabi-markers.txt"), markers.includes("\r\n") ? markers.replace(/\r\n/g, "\n") : markers.replace(/\n/g, "\r\n"));
  return src;
}

const treeHash = (dir) => {
  const h = createHash("sha256");
  const walk = (d) => { for (const n of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const p = join(d, n.name); if (n.isDirectory()) walk(p); else h.update(p).update(readFileSync(p)); } };
  walk(dir);
  return h.digest("hex");
};

test("migration: data copied into the user folder with a backup; the old folder is untouched", () => {
  const src = oldCopy();
  const to = join(tmp("chattts-new-"), "ChatTTS");
  const before = treeHash(src);
  const dry = migrate({ from: src, to, dryRun: true });
  assert.ok(dry.dryRun && !existsSync(to), "a dry run writes nothing");
  const r = migrate({ from: src, to });
  assert.equal(treeHash(src), before, "the old folder is unchanged");
  assert.equal(readEnv(join(to, ".env")).YOUTUBE_API_KEY, FAKE_KEY);
  const cfg = JSON.parse(readFileSync(join(to, "config.json"), "utf8"));
  assert.equal(cfg.youtube.channelId, "UCinventedChannel0000001");
  assert.equal(cfg.readUsernames, undefined, "old settings are upgraded");
  assert.equal(JSON.parse(readFileSync(join(to, "regulars.json"), "utf8")).regulars[0].nickname, "Bhai");
  assert.match(readFileSync(join(to, "my-blocked-words.txt"), "utf8"), /^mynewword$/m);
  assert.match(readFileSync(join(to, "my-allowed-words.txt"), "utf8"), /^myplace$/m);
  assert.match(readFileSync(join(to, "blocked-users.txt"), "utf8"), /^UCinventedTroll000000001$/m);
  assert.ok(existsSync(join(to, "logs", "blocked.jsonl")));
  assert.ok(!existsSync(join(to, "punjabi-markers.txt")), "a markers file that differs only in line endings is not copied");
  const backup = readZip(readFileSync(r.backup)).map((e) => e.name.replace(/\\/g, "/"));
  for (const n of [".env", "config.json", "data/regulars.json", "blocklist.txt"]) assert.ok(backup.includes(n), `backup has ${n}`);
  assert.throws(() => migrate({ from: src, to }), /not overwriting/, "never over existing data");
  assert.throws(() => migrate({ from: tmp("chattts-empty-"), to: join(tmp("x"), "y") }), /does not look like/);
  rmSync(src, { recursive: true, force: true });
});
