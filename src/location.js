// Is the ChatTTS folder somewhere it can stay? A ZIP opened without
// unzipping, Downloads or a temporary folder get cleaned up; a OneDrive
// folder is uploaded and its files can become online-only placeholders.
// The app still runs; the setup page, control page and OBS script say so.
// The recommended place is the user's own folder: C:\Users\<name>\ChatTTS.
import { dirname, join, resolve } from "node:path";
import { existsSync } from "node:fs";

export const RECOMMENDED = "C:\\Users\\<your name>\\ChatTTS";

// The ChatTTS folder for an app folder: its parent in the ZIP layout
// (ChatTTS\app\src), else the app folder itself (a source checkout).
export function installFolder(appRoot) {
  const root = resolve(appRoot);
  const parent = dirname(root);
  return existsSync(join(parent, "chat-tts.lua")) && existsSync(join(parent, "node")) ? parent : root;
}

// Returns { kind, message } or null.
export function folderWarning(folder, env = process.env) {
  const p = `${String(folder).replace(/\//g, "\\").toLowerCase()}\\`;
  const under = (base) => base && p.startsWith(`${base.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase()}\\`);
  const move = `Move the ChatTTS folder to ${RECOMMENDED}, then remove the script in OBS (Tools > Scripts) and add it again from there.`;
  if (/\.zip\\/.test(p)) return { kind: "zip", message: `Chat TTS is running from inside a ZIP file. Unzip the whole ChatTTS folder first. ${move}` };
  if (/\\downloads\\/.test(p)) return { kind: "downloads", message: `Chat TTS is running from your Downloads folder, which is easy to clean up by mistake. ${move}` };
  if (/\\onedrive[^\\]*\\/.test(p) || under(env.OneDrive) || under(env.OneDriveConsumer) || under(env.OneDriveCommercial)) {
    return { kind: "onedrive", message: `Chat TTS is in a OneDrive folder: OneDrive uploads it and can turn its files into online-only placeholders, which can stop it from starting. ${move}` };
  }
  if (/\\(temp|tmp)\\/.test(p)) return { kind: "temp", message: `Chat TTS is running from a temporary folder. ${move}` };
  return null;
}
