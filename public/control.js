// Control page. All chat text is inserted with textContent, never as HTML.
"use strict";
const token = document.querySelector('meta[name="tts-token"]').content;
const $ = (id) => document.getElementById(id);

function el(tag, props = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "text") n.textContent = v;
    else if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of children) if (c) n.append(c);
  return n;
}

// onError: where to show a refusal (default: the line under the URL box).
async function control(body, onError = alertLine) {
  const res = await fetch("/api/control", { method: "POST", headers: { "Content-Type": "application/json", "X-TTS-Token": token }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!out.ok && out.error) onError(out.error);
  return out;
}

const btn = (text, onclick, cls = "quiet") => el("button", { type: "button", class: cls, text, onclick });

function alertLine(text) {
  $("chat-detail").textContent = text;
}

function chip(label, value, tone = "") {
  return el("span", { class: `chip ${tone}` }, [el("b", { text: label }), document.createTextNode(` ${value}`)]);
}

const ms = (x) => (x == null ? "-" : `${(x / 1000).toFixed(1)} s`);

function itemRow(i, buttons) {
  return el("li", {}, [
    el("span", { class: "who", text: i.user || i.userId || "?" }),
    el("span", { class: "msg", text: i.text }),
    el("span", { class: "meta", text: `${i.lang ?? ""} ${i.ageSec != null ? `${i.ageSec} s` : ""} ${i.state ?? ""}` }),
    el("span", { class: "btns" }, buttons),
  ]);
}

const muteBtn = (i) => el("button", { type: "button", class: "quiet", text: "Mute 15 min", onclick: () => control({ action: "mute", userId: i.userId, name: i.user, minutes: 15 }) });
// Hidden when the app is an older copy without names (its state has none).
let namesAvailable = false;
const neverSayBtn = (i) => (namesAvailable && i.userId && i.nameSource !== "someone" ? btn("Never say name", () => control({ action: "never_say", userId: i.userId, name: i.user, on: true }, noteReg)) : null);

// Regulars and names. The form is never redrawn, so typing is kept; the two
// lists are redrawn only when their data or the search text changes.
let namesSig = "";
let lastNames = null;
function noteReg(text) { $("reg-note").textContent = text; }
const MODE_TEXT = {
  all: "Names are said before each message: a regular's nickname, otherwise their YouTube name, cleaned. A name that fails the word filter is said as \"Someone\".",
  regulars: "Only regulars' nicknames are said; everyone else is read without a name (names.mode in config.json).",
  off: "Names are off (names.mode in config.json).",
};
const SAID = { nickname: "nickname", youtube: "YouTube name", someone: "said as Someone", none: "no name said" };

function editRegular(r) {
  $("reg-who").value = r.channelId;
  $("reg-nick").value = r.nickname ?? "";
  $("reg-nick").focus();
  noteReg(`Editing ${r.name || r.channelId}. Type the nickname, then Save, or Test to hear it first.`);
}

async function nameTest(body) {
  const r = await control({ action: "name_test", ...body }, noteReg);
  if (r.ok) noteReg(r.overlay ? `Playing: ${r.text}` : `Queued: ${r.text}. No OBS page is connected, so it plays when one connects (within 20 s).`);
}

// Limits: the inputs are filled from the app only when its values change
// and nothing in the form is being edited.
let limitsSig = "";
function noteLimits(text) { $("limits-note").textContent = text; }
const LIMIT_FIELDS = [
  ["lim-interval", (v) => v.perUser.minIntervalSec, (v, x) => { v.perUser.minIntervalSec = x; }],
  ["lim-max", (v) => v.perUser.maxPerWindow, (v, x) => { v.perUser.maxPerWindow = x; }],
  ["lim-window", (v) => v.perUser.windowMin, (v, x) => { v.perUser.windowMin = x; }],
  ["lim-dup", (v) => v.duplicates.windowSec, (v, x) => { v.duplicates.windowSec = x; }],
  ["lim-global", (v) => v.global.maxPerMinute, (v, x) => { v.global.maxPerMinute = x; }],
  ["lim-queue", (v) => v.queue.maxSize, (v, x) => { v.queue.maxSize = x; }],
  ["lim-reg-sec", (v) => v.perUser.regulars.minIntervalSec, (v, x) => { v.perUser.regulars.minIntervalSec = x; }],
];

function renderLimits(l) {
  $("limits-panel").hidden = !l;
  if (!l) return;
  $("limits-from").textContent = `In use: ${l.preset === "small" ? "Small stream" : l.preset === "busy" ? "Busy stream" : "your own values"}, ${l.from === "control" ? "set here" : "from config.json"}`;
  $("preset-small").className = l.preset === "small" ? "" : "quiet";
  $("preset-busy").className = l.preset === "busy" ? "" : "quiet";
  const sig = JSON.stringify(l.values);
  if (sig === limitsSig || $("limits-form").contains(document.activeElement)) return;
  limitsSig = sig;
  for (const [id, get] of LIMIT_FIELDS) $(id).value = get(l.values);
  $("lim-reg").checked = !!l.values.perUser.regulars.enabled;
}

function readLimits() {
  const v = { perUser: { regulars: {} }, duplicates: {}, global: {}, queue: {} };
  for (const [id, , set] of LIMIT_FIELDS) set(v, Number($(id).value));
  v.perUser.regulars.enabled = $("lim-reg").checked;
  return v;
}

function renderNames(n) {
  $("names-panel").hidden = !n;
  if (!n) return;
  const q = $("reg-search").value.trim().toLowerCase();
  const sig = JSON.stringify([n, q]);
  if (sig === namesSig) return;
  namesSig = sig;
  lastNames = n;
  $("names-mode").textContent = MODE_TEXT[n.mode] ?? "";
  const match = (...xs) => !q || xs.some((x) => String(x ?? "").toLowerCase().includes(q));
  const regs = n.regulars.filter((r) => match(r.name, r.handle, r.nickname, r.channelId));
  $("reg-count").textContent = `(${n.regulars.length})`;
  $("regulars").replaceChildren(...regs.map((r) => el("li", {}, [
    el("span", { class: "who", text: r.name || r.handle || r.channelId, title: r.channelId }),
    el("span", { class: "msg", text: r.neverSay ? "Someone (never say)" : r.nickname, title: r.neverSay ? "This name is never said; messages start with \"Someone\"" : "Nickname said before their messages" }),
    el("span", { class: "meta", text: r.count ? `${r.count} msg` : "" }),
    el("span", { class: "btns" }, [
      btn("Edit", () => editRegular(r)),
      btn("Test", () => nameTest({ who: r.channelId })),
      btn(r.neverSay ? "Allow name" : "Never say", () => control({ action: "never_say", userId: r.channelId, name: r.name, on: !r.neverSay }, noteReg)),
      btn("Delete", () => control({ action: "regular_delete", channelId: r.channelId }, noteReg).then((x) => x.ok && noteReg(`Deleted ${r.name || r.channelId}`))),
    ]),
  ])));
  if (!regs.length) $("regulars").append(el("li", { class: "empty", text: n.regulars.length ? "No match" : "None yet. Add one above, or press Nickname next to a recent chatter." }));
  const chs = n.chatters.filter((c) => match(c.name, c.nickname, c.as, c.channelId));
  $("chatters").replaceChildren(...chs.map((c) => el("li", {}, [
    el("span", { class: "who", text: c.name, title: c.channelId }),
    el("span", { class: "msg", text: c.source === "none" ? "(no name)" : c.source === "nickname" ? `${c.as} (nickname)` : c.as, title: c.reason || SAID[c.source] }),
    el("span", { class: "meta", text: `${c.count} msg` }),
    el("span", { class: "btns" }, [
      btn(c.nickname ? "Edit" : "Nickname", () => editRegular({ channelId: c.channelId, name: c.name, nickname: c.nickname })),
      btn("Test", () => nameTest({ who: c.channelId })),
      btn(c.neverSay ? "Allow name" : "Never say", () => control({ action: "never_say", userId: c.channelId, name: c.name, on: !c.neverSay }, noteReg)),
    ]),
  ])));
  if (!chs.length) $("chatters").append(el("li", { class: "empty", text: n.chatters.length ? "No match" : "Nobody has chatted since the app started" }));
}

const mins = (sec) => (sec < 120 ? `${sec} s` : sec < 7200 ? `${Math.round(sec / 60)} min` : `${(sec / 3600).toFixed(1)} h`);
const videoId = (url) => (String(url).match(/[?&]v=([\w-]{11})|youtu\.be\/([\w-]{11})|\/live\/([\w-]{11})/) ?? []).slice(1).find(Boolean) ?? "";

// Today's quota: use so far, units per hour now, and how long it lasts.
// While chat is live the rate comes from the current checking pace (it
// follows quiet and active chat at once); otherwise from the last 15 minutes.
function quotaDetail(q, chat = {}) {
  const parts = [`${q.percent}% of today's units used${q.warning ? " (above the warning level)" : ""}`];
  const rate = chat.state === "live" && chat.perHour ? chat.perHour : q.perHour;
  const hoursLeft = rate ? Math.round((Math.max(0, q.limit - q.used) / rate) * 10) / 10 : null;
  if (rate) {
    parts.push(`${rate} units per hour ${chat.state === "live" ? "at the current pace" : "lately"}`);
    parts.push(q.resetInHours != null && hoursLeft >= q.resetInHours ? `enough until the daily reset in ${q.resetInHours} h` : `about ${hoursLeft} h left at this rate (reset in ${q.resetInHours} h)`);
  } else if (q.resetInHours != null) {
    parts.push(`resets in ${q.resetInHours} h (midnight Pacific time)`);
  }
  return parts.join("; ");
}

// One row per part: what it is doing now, in words, and the detail.
function statusRows(s) {
  const e = s.engine;
  const chat = s.chat ?? {};
  const f = s.finder ?? {};
  const app = s.app ?? {};
  const q = s.quota ?? chat.quota ?? {};
  const chatTone = { live: "good", reconnecting: "warn", waiting: "warn", quota: "bad", ended: "bad", key: "bad", error: "bad" }[chat.state] ?? "";
  let chatText = s.fake ? "fake chat" : chat.state && chat.state !== "stopped" ? chat.state : f.state === "searching" ? "looking for your stream" : "not connected";
  let chatDetail = chat.detail || "";
  if (!s.fake && s.videoUrl && s.session?.connected) chatDetail = `video ${videoId(s.videoUrl)} (${s.session.source === "auto" ? "found automatically" : "from the URL box"})${chatDetail ? `; ${chatDetail}` : ""}`;
  // How often chat is checked: shorter while active, longer when quiet.
  if (chat.state === "live" && chat.waitSec) chatDetail += `; checking every ${chat.waitSec} s (${chat.pace === "quiet" ? "chat quiet for a while, saving quota" : "chat active"})`;
  if (f.state === "searching") chatDetail = `searching your channel, ${f.detail}`;
  else if (f.state === "not_found" || f.state === "error") chatDetail = f.detail;
  if (!f.channelSet && !s.fake) chatDetail = `${chatDetail ? `${chatDetail}; ` : ""}set your channel on the Settings page to connect by itself`;
  return [
    ["App", app.state === "ready" ? "running" : app.state ?? "running", "good",
      `${app.startedBy === "obs" ? "started by OBS, stops when OBS closes" : "started by hand, keeps running when OBS closes"}; up ${mins(app.uptimeSec ?? 0)}; OBS ${app.obsStreaming ? "is streaming" : "not streaming"}`],
    ["Chat", chatText, f.state === "not_found" || f.state === "error" ? "bad" : f.state === "searching" ? "warn" : chatTone, chatDetail],
    ["Voice", e.tts.state === "error" ? "problem" : e.tts.state === "idle" ? "ready" : "working", e.tts.state === "error" ? "bad" : "good",
      `${e.tts.endpoint ?? ""} endpoint; ${e.tts.requests} requests, ${e.tts.cacheHits} from cache${e.tts.state === "error" ? `; ${e.tts.detail}` : ""}`],
    ["Overlay", e.overlays ? (e.hidden ? "hidden in OBS" : e.paused ? "paused" : "connected") : "not connected", e.overlays && !e.hidden && !e.paused ? "good" : "warn",
      e.overlays ? `${e.overlays} page${e.overlays > 1 ? "s" : ""} connected; delay median ${ms(e.latency.medianMs)}, worst ${ms(e.latency.worstMs)}` : "add the Browser Source in OBS, or open /overlay"],
    ["Quota", q.limit ? `${q.used} of ${q.limit}` : "-", q.warning ? "warn" : "good", q.limit ? quotaDetail(q, chat) : ""],
  ];
}

// Finish setup, or a newer version (never installed by itself).
function renderBanner(s) {
  const parts = [];
  if (s.setup?.folderWarning) parts.push(el("p", { class: "warn", text: s.setup.folderWarning.message }));
  if (s.setup && !s.setup.done && !s.demo) parts.push(el("p", { class: "warn" }, [document.createTextNode("Setup is not finished. "), el("a", { href: "/setup", text: "Open the setup page" })]));
  if (s.update?.latest) parts.push(el("p", {}, [document.createTextNode(`Chat TTS ${s.update.latest} is available (you have ${s.app.version}). Close OBS, then replace the ChatTTS folder with the new one; your settings are kept. `), el("a", { href: s.update.url, target: "_blank", rel: "noopener noreferrer", text: "Release page" })]));
  $("banner").replaceChildren(...parts);
  $("banner").hidden = !parts.length;
}

function render(s) {
  namesAvailable = !!s.names;
  const chat = s.chat ?? {};
  $("status").replaceChildren(...statusRows(s).flatMap(([label, text, tone, detail]) => [
    el("dt", { text: label }),
    el("dd", {}, [el("span", { class: `pill ${tone}`, text }), el("span", { class: "meta", text: detail })]),
  ]));
  $("chips").replaceChildren(...[
    chip("State", s.engine.hidden ? "hidden in OBS" : s.engine.paused ? "paused" : "playing", s.engine.hidden || s.engine.paused ? "warn" : "good"),
    chip("Delay", `median ${ms(s.engine.latency.medianMs)}, worst ${ms(s.engine.latency.worstMs)}`),
    s.demo ? chip("Demo", "invented chatters", "demo") : null,
    s.app?.version ? chip("Version", s.app.version) : null,
  ].filter(Boolean));
  renderBanner(s);
  const detail = [chat.detail, s.engine.tts.state === "error" ? `TTS: ${s.engine.tts.detail}` : ""].filter(Boolean).join(" | ");
  $("chat-detail").textContent = detail;
  if (document.activeElement !== $("url") && s.videoUrl !== undefined) $("url").value = s.videoUrl || "";

  const e = s.engine;
  $("pause-btn").textContent = e.paused ? "Resume" : "Pause";
  $("pause-btn").dataset.action = e.paused ? "resume" : "pause";
  $("approval").checked = !!e.approvalMode;
  $("now").textContent = e.current ? `Now: ${e.current.user}: ${e.current.text}` : "Nothing playing";
  $("queue").replaceChildren(...e.queue.map((i) => itemRow(i, [el("button", { type: "button", class: "quiet", text: "Remove", onclick: () => control({ action: "remove", id: i.id }) }), muteBtn(i), neverSayBtn(i)])));
  if (!e.queue.length) $("queue").append(el("li", { class: "empty", text: "Empty" }));
  $("pending-wrap").hidden = !e.approvalMode && !e.pending.length;
  $("pending").replaceChildren(...e.pending.map((i) => itemRow(i, [
    el("button", { type: "button", text: "Approve", onclick: () => control({ action: "approve", id: i.id }) }),
    el("button", { type: "button", class: "quiet", text: "Reject", onclick: () => control({ action: "reject", id: i.id }) }),
    muteBtn(i),
  ])));
  $("mutes").replaceChildren(...e.mutes.map((m) => el("li", {}, [
    el("span", { class: "who", text: m.name || m.userId }),
    el("span", { class: "meta", text: `${Math.ceil(m.secondsLeft / 60)} min left (${m.by})` }),
    el("button", { type: "button", class: "quiet", text: "Unmute", onclick: () => control({ action: "unmute", userId: m.userId }) }),
  ])));
  $("blocked").replaceChildren(...e.recentBlocked.map((b) => el("li", {}, [
    el("span", { class: "reason", text: b.reason }),
    el("span", { class: "who", text: b.user || "" }),
    el("span", { class: "msg", text: b.text || "" }),
    el("span", { class: "meta", text: b.detail || "" }),
    b.userId ? muteBtn(b) : null,
  ])));
  $("spoken").replaceChildren(...e.recentSpoken.map((x) => el("li", {}, [el("span", { class: "who", text: x.user }), el("span", { class: "msg", text: x.text })])));
  renderNames(s.names);
  renderLimits(s.limits);
  const counts = [["received", e.stats.received], ["accepted", e.stats.accepted], ["spoken", e.stats.spoken], ...Object.entries(e.stats.reasons).sort((a, b) => b[1] - a[1])];
  $("stats").replaceChildren(...counts.flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { text: String(v) })]));
}

document.addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-action]");
  if (b) control({ action: b.dataset.action });
});
$("approval").addEventListener("change", (ev) => control({ action: "approval", on: ev.target.checked }));
$("connect").addEventListener("submit", (ev) => { ev.preventDefault(); control({ action: "connect", url: $("url").value.trim() }); });
$("mute").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const who = $("mute-user").value.trim();
  if (who) control({ action: "mute", userId: who, name: who, minutes: Number($("mute-min").value) || 15 }).then(() => { $("mute-user").value = ""; });
});
$("word").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const w = $("word-text").value.trim();
  if (w) control({ action: "addword", word: w }).then((r) => { if (r.ok) $("word-text").value = ""; });
});

$("reg-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const who = $("reg-who").value.trim();
  const nickname = $("reg-nick").value.trim();
  noteReg(/^UC[\w-]{10,40}$/.test(who) || !who ? "Saving..." : "Looking up the channel...");
  control({ action: "regular_save", who, nickname }, noteReg).then((r) => {
    if (!r.ok) return;
    $("reg-who").value = "";
    $("reg-nick").value = "";
    noteReg(`Saved: ${r.regular?.name || r.regular?.channelId} says as ${r.regular?.nickname}${r.requeued ? `; ${r.requeued} waiting message(s) updated` : ""}`);
  });
});
$("reg-test").addEventListener("click", () => nameTest({ who: $("reg-who").value.trim(), nickname: $("reg-nick").value.trim() }));
$("reg-clear").addEventListener("click", () => { $("reg-who").value = ""; $("reg-nick").value = ""; noteReg(""); });
$("reg-search").addEventListener("input", () => lastNames && renderNames(lastNames));

const setLimits = (body, done) => control(body, noteLimits).then((r) => { if (r.ok) { limitsSig = ""; noteLimits(done); document.activeElement?.blur(); } });
$("preset-small").addEventListener("click", () => setLimits({ action: "limits", preset: "small" }, "Small stream limits in use."));
$("preset-busy").addEventListener("click", () => setLimits({ action: "limits", preset: "busy" }, "Busy stream limits in use."));
$("limits-reset").addEventListener("click", () => setLimits({ action: "limits_reset" }, "Using the limits in config.json."));
$("limits-form").addEventListener("submit", (ev) => { ev.preventDefault(); setLimits({ action: "limits", values: readLimits() }, "Limits saved."); });

const events = new EventSource(`/events/control?token=${encodeURIComponent(token)}`);
events.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.type === "state") render(m.state);
};
