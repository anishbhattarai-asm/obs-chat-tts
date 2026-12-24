// Audio-only OBS page: plays each MP3 the server announces, reports when
// it starts and ends, and follows the OBS source's visibility.
"use strict";
const token = document.querySelector('meta[name="tts-token"]').content;
const params = new URLSearchParams(location.search);
// ?volume=0 to 100 overrides the configured volume (used for silent tests).
const forcedVolume = params.has("volume") ? Math.min(100, Math.max(0, Number(params.get("volume")))) / 100 : null;
const audio = new Audio();
const unlock = document.getElementById("unlock");
let volume = 0.8;
let currentId = null;

function post(body) {
  return fetch("/api/overlay", { method: "POST", headers: { "Content-Type": "application/json", "X-TTS-Token": token }, body: JSON.stringify(body) }).catch(() => {});
}

function stop() {
  currentId = null;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
}

function report(type, message) {
  const id = currentId;
  if (!id) return;
  if (type !== "playing") currentId = null;
  post({ type, id, message });
}

audio.addEventListener("playing", () => report("playing"));
audio.addEventListener("ended", () => report("ended"));
audio.addEventListener("error", () => report("error", "the audio could not be played"));

unlock.addEventListener("click", () => {
  unlock.hidden = true;
  if (audio.src) audio.play().catch(() => {});
});

const events = new EventSource(`/events/overlay?token=${encodeURIComponent(token)}`);
events.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.type === "volume") {
    volume = forcedVolume ?? m.volume / 100;
    audio.volume = volume;
  } else if (m.type === "play") {
    stop();
    currentId = m.id;
    audio.volume = forcedVolume ?? m.volume / 100;
    audio.src = `/audio/${encodeURIComponent(m.id)}?token=${encodeURIComponent(token)}`;
    // play() starts as soon as enough of the file has arrived to be playable.
    audio.play().catch((err) => {
      if (err && err.name === "NotAllowedError") unlock.hidden = false;
      report("error", String(err && err.name));
    });
  } else if (m.type === "stop") {
    stop();
  }
};

// OBS Browser Source event. Hiding the source (for example with an OBS
// hotkey) stops speech, clears the queue and pauses until it is shown again.
window.addEventListener("obsSourceVisibleChanged", (e) => {
  const visible = !!(e.detail && e.detail.visible);
  if (!visible) stop();
  post({ type: "visibility", visible });
});
