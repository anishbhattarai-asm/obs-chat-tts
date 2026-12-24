// Setup (/setup, step by step) and Settings (/settings, everything at once).
// Text from the app is always inserted with textContent, never as HTML.
// The API key is sent once to be checked and saved; the app never sends it back.
"use strict";
const token = document.querySelector('meta[name="tts-token"]').content;
const $ = (id) => document.getElementById(id);
const wizard = location.pathname === "/setup";
const STEPS = ["welcome", "key", "channel", "languages", "stream", "check"];
const STEP_NAMES = { welcome: "Welcome", key: "API key", channel: "Channel", languages: "Languages", stream: "Stream size", check: "Final check" };
let step = 0;
let state = null;
let voices = null;
let langDirty = false;
let sampleOk = false;
let moreDirty = false;

function el(tag, props = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "text") n.textContent = v;
    else if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children) if (c) n.append(c);
  return n;
}

async function control(body) {
  try {
    const res = await fetch("/api/control", { method: "POST", headers: { "Content-Type": "application/json", "X-TTS-Token": token }, body: JSON.stringify(body) });
    return await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  } catch (e) {
    return { ok: false, error: "Chat TTS is not running. Open OBS (or start Chat TTS), then reload this page." };
  }
}

function note(id, text, tone = "") {
  const n = $(id);
  n.textContent = text;
  n.className = `detail ${tone}`;
}

// Layout

document.body.classList.add(wizard ? "wizard" : "settings-mode");
$("page-title").textContent = wizard ? "Chat TTS setup" : "Chat TTS settings";
document.title = $("page-title").textContent;
if (wizard) $("link-settings").hidden = true;

function showStep() {
  if (!wizard) return;
  for (const s of document.querySelectorAll(".step")) s.hidden = s.dataset.step !== STEPS[step];
  $("steps").replaceChildren(...STEPS.map((k, i) => el("span", { class: `step-chip${i === step ? " on" : i < step ? " done" : ""}`, text: `${i + 1}. ${STEP_NAMES[k]}` })));
  $("back").hidden = step === 0;
  $("next").textContent = step === STEPS.length - 1 ? "Finish" : "Next";
  $("step-label").textContent = `Step ${step + 1} of ${STEPS.length}`;
  if (STEPS[step] === "languages") loadVoices();
  window.scrollTo(0, 0);
}

$("back").addEventListener("click", () => { if (step > 0) { step--; showStep(); } });
$("next").addEventListener("click", async () => {
  const s = state?.setup;
  if (STEPS[step] === "welcome" && !s?.agreedAt) return note("agree-note", "Please read the notice and tick the box to continue.", "bad");
  if (STEPS[step] === "languages" && langDirty) {
    const r = await saveLanguages();
    if (!r.ok) return;
  }
  if (step < STEPS.length - 1) { step++; showStep(); return; }
  const r = await control({ action: "setup_done" });
  if (!r.ok) return note("check-note", r.error ?? "Could not finish setup.", "bad");
  location.href = "/control";
});

// Welcome

$("agree").addEventListener("change", async (ev) => {
  if (!ev.target.checked) return;
  const r = await control({ action: "agree" });
  note("agree-note", r.ok ? "Thank you." : r.error ?? "Could not save.", r.ok ? "good" : "bad");
});

// API key

$("key-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const key = $("key").value.trim();
  if (!key) return note("key-note", "Paste your API key first.", "bad");
  note("key-note", "Checking with Google...");
  const r = await control({ action: "key_check", key });
  $("key").value = ""; // the page does not keep the key
  note("key-note", r.ok ? "The key works and is saved." : r.error, r.ok ? "good" : "bad");
});
$("key-recheck").addEventListener("click", async () => {
  note("key-note", "Checking with Google...");
  const r = await control({ action: "key_check" });
  note("key-note", r.ok ? "The saved key works." : r.error, r.ok ? "good" : "bad");
});
$("key-remove").addEventListener("click", async () => {
  const r = await control({ action: "key_remove" });
  note("key-note", r.ok ? "The key was removed from this PC." : r.error, r.ok ? "" : "bad");
});

// Channel

let found = null;
$("channel-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const ref = $("channel").value.trim();
  if (!ref) return note("channel-note", "Paste your channel link or @handle.", "bad");
  $("channel-found").hidden = true;
  note("channel-note", "Looking up the channel...");
  const r = await control({ action: "channel_lookup", ref });
  if (!r.ok) return note("channel-note", r.error, "bad");
  found = r;
  $("channel-name").textContent = `Found: ${r.name || "(no name)"}${r.handle ? ` (${r.handle})` : ""}.`;
  $("channel-found").hidden = false;
  note("channel-note", "");
});
$("channel-confirm").addEventListener("click", async () => {
  if (!found) return;
  const r = await control({ action: "channel_save", channelId: found.channelId });
  note("channel-note", r.ok ? `Saved: ${found.name || found.channelId}.` : r.error, r.ok ? "good" : "bad");
  if (r.ok) $("channel-found").hidden = true;
});

// Languages and voices

async function loadVoices() {
  if (voices) return;
  const r = await control({ action: "voices" });
  voices = r.ok ? r.byLanguage : {};
  langDirty = false;
  renderLanguages(true);
}

function chosen() {
  const main = $("main-lang").value;
  const extras = [...document.querySelectorAll("#extra-langs input:checked")].map((i) => i.value).filter((c) => c !== main);
  const v = {};
  for (const s of document.querySelectorAll("#voice-rows select")) v[s.dataset.code] = s.value;
  return { main, extras, voices: v };
}

function renderLanguages(fromState) {
  const s = state?.setup;
  if (!s || !voices) return;
  const presets = s.presets;
  let main, extras, voiceOf;
  if (fromState) {
    main = (s.languages.find((l) => l.default) ?? s.languages[0])?.code ?? "hi";
    extras = s.languages.filter((l) => !l.default).map((l) => l.code);
    voiceOf = Object.fromEntries(s.languages.map((l) => [l.code, l.voice]));
  } else {
    const c = chosen();
    main = c.main;
    extras = c.extras;
    voiceOf = c.voices;
  }
  $("main-lang").replaceChildren(...presets.filter((p) => p.canBeMain).map((p) => el("option", { value: p.code, text: p.name, selected: p.code === main })));
  // Only languages with their own writing system can be added; one that
  // shares a script with a language already on is greyed out.
  const byCode = Object.fromEntries(presets.map((p) => [p.code, p]));
  const taken = (code) => [main, ...extras].filter((c) => c !== code).flatMap((c) => byCode[c]?.scripts ?? []);
  $("extra-langs").replaceChildren(...presets.filter((p) => p.code !== main && p.scripts.length).map((p) => {
    const clash = !extras.includes(p.code) && p.scripts.some((x) => taken(p.code).includes(x));
    return el("label", { class: `toggle${clash ? " off" : ""}`, title: clash ? `${p.name} is written in ${p.scripts.join(", ")}, like a language that is already on` : "" }, [
      el("input", { type: "checkbox", value: p.code, checked: extras.includes(p.code), disabled: clash, onchange: () => { langDirty = true; renderLanguages(false); } }),
      document.createTextNode(` ${p.name}`),
    ]);
  }));
  const active = [main, ...extras.filter((c) => c !== main)];
  $("voice-rows").replaceChildren(...active.map((code) => {
    const p = presets.find((x) => x.code === code);
    const list = voices[code]?.length ? voices[code] : [p.voice];
    const current = voiceOf[code] && list.includes(voiceOf[code]) ? voiceOf[code] : p.voice;
    const select = el("select", { "data-code": code, "aria-label": `Voice for ${p.name}`, onchange: () => { langDirty = true; } }, list.map((v) => el("option", { value: v, text: v.replace(/Neural$/, ""), selected: v === current })));
    return el("div", { class: "row" }, [el("span", { class: "voice-name", text: p.name }), select, el("button", { type: "button", class: "quiet", text: "Test", onclick: () => playSample(code, select.value) })]);
  }));
}

$("main-lang").addEventListener("change", () => { langDirty = true; renderLanguages(false); });

async function saveLanguages() {
  const r = await control({ action: "languages_save", ...chosen() });
  note("langs-note", r.ok ? "Languages saved." : r.error, r.ok ? "good" : "bad");
  if (r.ok) langDirty = false;
  return r;
}
$("langs-save").addEventListener("click", saveLanguages);

async function playSample(lang, voice) {
  note("langs-note", "Making a sample...");
  try {
    const res = await fetch("/api/sample", { method: "POST", headers: { "Content-Type": "application/json", "X-TTS-Token": token }, body: JSON.stringify({ lang, voice }) });
    if (!(res.headers.get("content-type") ?? "").startsWith("audio/")) {
      const j = await res.json().catch(() => ({}));
      return note("langs-note", `No sample: ${j.error ?? `HTTP ${res.status}`}`, "bad");
    }
    const url = URL.createObjectURL(await res.blob());
    const audio = new Audio(url);
    audio.addEventListener("ended", () => URL.revokeObjectURL(url));
    await audio.play();
    sampleOk = true;
    note("langs-note", "Playing the sample here in the browser (not on stream).", "good");
  } catch (e) {
    note("langs-note", `Could not play the sample: ${e.message}`, "bad");
  }
}

// Stream size

for (const r of document.querySelectorAll('input[name="size"]')) {
  r.addEventListener("change", async () => {
    const x = await control({ action: "stream_size", preset: r.value });
    note("size-note", x.ok ? `${r.value === "small" ? "Small" : "Busy"} stream limits saved.` : x.error, x.ok ? "good" : "bad");
  });
}

// Final check

// The voice goes into the stream whether or not you hear it yourself.
const HEAR_TIP = [
  "Viewers hear the voice once the Audio Mixer meter of \"Chat TTS audio\" moves. To hear it on your own headphones or speakers too:",
  "In OBS, open Edit, Advanced Audio Properties. For \"Chat TTS audio\", tick Enable under Audio Monitoring (older OBS versions: choose Monitor and Output, not Monitor Only, which would take the voice off your stream).",
  "In OBS Settings, Audio, Advanced, set Monitoring Device to the headphones or speakers you listen on (Default only works if Windows' default device is the one you wear).",
];

function checkRows(s) {
  const e = s.engine;
  const st = s.setup;
  const rows = [
    [!st.folderWarning, "Folder", st.folderWarning ? st.folderWarning.message : `Chat TTS runs from ${st.appFolder}.`],
    [s.app.startedBy === "obs", "OBS script", s.app.startedBy === "obs" ? "Chat TTS was started by the OBS script." : "In OBS open Tools, Scripts, press + and pick chat-tts.lua from your ChatTTS folder (best kept in C:\\Users\\<your name>\\ChatTTS)."],
    [e.overlays > 0 && !e.hidden, "Browser source", e.overlays > 0 ? (e.hidden ? "The browser source is hidden in OBS; make it visible." : "The browser source in OBS is connected.") : "In Tools, Scripts, select chat-tts.lua and press \"Add or update the browser source\"."],
    [sampleOk || (e.tts.requests > 0 && e.tts.state !== "error"), "Voice", e.tts.state === "error" ? `The voice service had a problem: ${e.tts.detail}` : sampleOk || e.tts.requests > 0 ? "The voice works." : "Press Test next to a voice, or play a test message through OBS below."],
    [st.keySaved && st.lastKeyCheck?.ok !== false && !!st.channelId, "Chat", !st.keySaved ? "No API key yet (step 2)." : st.lastKeyCheck?.ok === false ? "The key did not work; check it again (step 2)." : !st.channelId ? "No channel yet (step 3). You can still paste a stream link on the control page." : "Key and channel are set: chat connects when you go live."],
    [null, "Hearing it yourself", HEAR_TIP],
  ];
  return rows.map(([ok, name, text]) => el("li", {}, [el("span", { class: `pill ${ok === null ? "" : ok ? "good" : "warn"}`, text: ok === null ? "check" : ok ? "ready" : "to do" }), el("b", { text: name }), Array.isArray(text) ? el("span", { class: "meta" }, [el("span", { text: text[0] }), el("ol", { class: "tip" }, text.slice(1).map((t) => el("li", { text: t })))]) : el("span", { class: "meta", text })]));
}

$("test-obs").addEventListener("click", async () => {
  const r = await control({ action: "test" });
  note("check-note", r.ok ? `Sent "${r.text}" to OBS. If the browser source is connected you should see its meter move in the Audio Mixer.` : r.error, r.ok ? "good" : "bad");
});

// More settings (Settings page)

const MORE = [["s-names", "namesMode", "value"], ["s-ttsonly", "ttsOnly", "checked"], ["s-prefix", "prefix", "value"], ["s-who", "whoCanTrigger", "value"], ["s-speed", "speed", "value"], ["s-volume", "volume", "value"], ["s-maxchars", "maxChars", "value"], ["s-maxsec", "maxSpeechSec", "value"], ["s-auto", "autoConnect", "checked"], ["s-updates", "updatesCheck", "checked"]];
$("more-form").addEventListener("input", () => { moreDirty = true; });
$("more-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const values = {};
  for (const [id, key, prop] of MORE) values[key] = prop === "checked" ? $(id).checked : $(id).value;
  const r = await control({ action: "settings_save", values });
  note("more-note", r.ok ? "Saved." : r.error, r.ok ? "good" : "bad");
  if (r.ok) moreDirty = false;
});

$("export").addEventListener("click", async () => {
  const r = await control({ action: "settings_export" });
  if (!r.ok) return note("backup-note", r.error ?? "Export failed.", "bad");
  const url = URL.createObjectURL(new Blob([JSON.stringify(r.data, null, 2)], { type: "application/json" }));
  const a = el("a", { href: url, download: `chat-tts-settings-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  note("backup-note", "Exported (without the API key).", "good");
});
$("import").addEventListener("change", async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = "";
  if (!file) return;
  if (file.size > 60000) return note("backup-note", "That file is too large to be a Chat TTS settings file.", "bad");
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    return note("backup-note", "That file is not a Chat TTS settings file.", "bad");
  }
  const r = await control({ action: "settings_import", data });
  note("backup-note", r.ok ? `Imported. Your previous files were copied to ${r.backup}.` : r.error, r.ok ? "good" : "bad");
});

// State from the app

function render(s) {
  state = s;
  const st = s.setup;
  if (!st) return;
  $("agree").checked = !!st.agreedAt;
  $("agree").disabled = !!st.agreedAt;
  $("key-saved").hidden = !st.keySaved;
  $("key").placeholder = st.keySaved ? "Paste a new key to replace the saved one" : "Paste your API key";
  if ($("channel-found").hidden && st.channelId && !$("channel-note").textContent) note("channel-note", `Saved channel: ${st.channelId}`);
  if (!langDirty && voices) renderLanguages(true);
  for (const r of document.querySelectorAll('input[name="size"]')) if (document.activeElement !== r) r.checked = r.value === st.limitsPreset;
  $("checklist").replaceChildren(...checkRows(s));
  if (!moreDirty && !$("more-form").contains(document.activeElement)) {
    for (const [id, key, prop] of MORE) $(id)[prop] = st.settings[key];
  }
  $("user-folder").textContent = st.userFolder;
}

const events = new EventSource(`/events/control?token=${encodeURIComponent(token)}`);
events.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.type === "state") render(m.state);
};
if (!wizard) loadVoices();
showStep();
