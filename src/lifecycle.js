// Start-up options, the decision what to connect to at start, and the OBS
// watchdog. Kept free of side effects where possible so it can be tested.
import { join } from "node:path";
import { tmpdir } from "node:os";
import { defaultDataDir } from "./paths.js";

// Exit codes the OBS script understands.
export const EXIT = { OK: 0, CRASH: 1, PORT_IN_USE: 3 };

// The user folder is --data-dir, else CHAT_TTS_HOME, else %APPDATA%\ChatTTS.
// --demo: fake chat with invented chatters, in a temporary user folder.
// --port: set by the OBS script; wins over config.json.
export function parseArgs(argv, root, env = process.env) {
  const get = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const demo = argv.includes("--demo");
  const fakeArg = argv.find((a) => a === "--fake" || a.startsWith("--fake="));
  const given = get("data-dir")?.replace(/^"|"$/g, "").replace(/[\\/]+$/, "");
  const dataDir = given || (demo ? join(tmpdir(), "ChatTTS-demo") : defaultDataDir(env));
  const obsPid = Number(get("obs-pid"));
  const port = Number(get("port"));
  return {
    fakeMode: demo ? "demo" : fakeArg ? fakeArg.split("=")[1] || "demo" : null,
    demo,
    configPath: get("config") ?? join(dataDir, "config.json"),
    startedBy: get("started-by") === "obs" ? "obs" : "hand",
    obsPid: Number.isInteger(obsPid) && obsPid > 0 ? obsPid : null,
    dataDir,
    logsDir: join(dataDir, "logs"),
    port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null,
  };
}

// Is a process with this ID running? (EPERM means it exists but is not ours.)
export function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

// What to do at start-up:
//   reconnect  OBS is streaming and we were connected: same video again
//              (this is the restart after a crash mid-stream)
//   find       OBS is streaming but we have no video yet: look for it
//   manual     a URL entered on the control page is still connected
//   none       wait for the user or for OBS to start streaming
export function decideStartup({ obs, session, obsAlive }) {
  const streaming = !!(obs?.streaming && obsAlive);
  const connected = !!(session?.connected && session?.videoUrl);
  if (streaming && connected) return { action: "reconnect", reason: "OBS is streaming; reconnecting to the same video" };
  if (streaming) return { action: "find", reason: "OBS is streaming; looking for the live video" };
  if (connected && session.source !== "auto") return { action: "manual", reason: "reconnecting to the URL from the control page" };
  return { action: "none", reason: "waiting for a URL or for OBS to start streaming" };
}

// Calls onGone once the OBS process has exited. Checking is cheap (no
// process is spawned): one kill(pid, 0) every 2 s.
export function watchObs(pid, onGone, intervalMs = 2000) {
  const t = setInterval(() => {
    if (!pidAlive(pid)) {
      clearInterval(t);
      onGone();
    }
  }, intervalMs);
  return () => clearInterval(t);
}
