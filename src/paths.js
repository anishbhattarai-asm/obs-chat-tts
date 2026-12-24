// Where things live.
//   App folder: the code, pages and the word lists that ship with the app.
//     Replaced as a whole on update.
//   User folder (%APPDATA%\ChatTTS unless --data-dir or CHAT_TTS_HOME says
//     otherwise): the API key, settings, nicknames, your own word list
//     additions and exceptions, and logs. Kept on update.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function defaultDataDir(env = process.env) {
  if (env.CHAT_TTS_HOME) return env.CHAT_TTS_HOME.replace(/[\\/]+$/, "");
  return join(env.APPDATA || join(homedir(), "AppData", "Roaming"), "ChatTTS");
}

export function userPaths(dataDir) {
  return {
    dataDir,
    config: join(dataDir, "config.json"),
    env: join(dataDir, ".env"),
    logs: join(dataDir, "logs"),
    setup: join(dataDir, "setup.json"),
    backups: join(dataDir, "backups"),
    myBlocked: join(dataDir, "my-blocked-words.txt"),
    myAllowed: join(dataDir, "my-allowed-words.txt"),
    blockedUsers: join(dataDir, "blocked-users.txt"),
    allowedUsers: join(dataDir, "allowed-users.txt"),
    regulars: join(dataDir, "regulars.json"),
  };
}

export const TEMPLATES = {
  myBlocked: `# Your own blocked words. They are added to the list that comes with the app
# (app\\blocklist.txt), which updates improve. One entry per line:
#   word      the whole word only
#   word*     words that start with it
#   *word     words that end with it
#   two words a phrase
# The control page's "Block a word" adds lines here. Saved changes apply at once.
`,
  myAllowed: `# Your own exceptions: words that must never be blocked, even when the app's
# list or yours would block them (for example a place name). Same syntax as
# my-blocked-words.txt. Saved changes apply at once.
`,
  blockedUsers: `# Users who can never trigger TTS. One YouTube channel ID (UC...) or display
# name per line; "#" starts a comment. Channel IDs are safer because display
# names can change. The "Block" buttons on the control page add lines here.
`,
  allowedUsers: `# Used only when "Who can trigger" is "allowlist": these users (plus the
# channel owner) may trigger TTS. One channel ID (UC...) or display name per
# line; "#" starts a comment.
`,
  config: `{
  "_comment": "Your Chat TTS settings. The Setup and Settings pages write this file; anything not listed here uses the app's default. See the README for every option."
}
`,
};

// Creates the user folder and the files a new user should find there.
// Existing files are never touched.
export function seedUserFolder(p, { configPath = p.config } = {}) {
  mkdirSync(p.logs, { recursive: true });
  const files = [[p.myBlocked, TEMPLATES.myBlocked], [p.myAllowed, TEMPLATES.myAllowed], [p.blockedUsers, TEMPLATES.blockedUsers], [p.allowedUsers, TEMPLATES.allowedUsers], [configPath, TEMPLATES.config]];
  for (const [path, text] of files) if (!existsSync(path)) writeFileSync(path, text, { encoding: "utf8", flag: "wx" });
}
