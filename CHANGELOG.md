# Changelog

## 1.0.0-beta.1 (2026-12-24)

First public beta.

- Windows ZIP with Node.js included: unzip, then add `chat-tts.lua` in OBS.
  No Node, npm, git or admin rights needed.
- The OBS script finds the app next to itself, starts it with OBS, restarts
  it after a crash, and connects to your chat when you start streaming.
  Buttons to add the browser source and to open the control page.
- Setup page on first run: API key with a check, your channel, languages and
  voices with a test, stream size, and a final checklist. Settings page with
  export and import (without the API key).
- Your key, settings, nicknames, own word list additions and logs live in
  `%APPDATA%\ChatTTS`, so updating means replacing the app folder.
- Says when a new version exists (on a beta, newer betas too); never
  installs anything by itself.
- Names before messages: nicknames for regulars, cleaned YouTube names, and
  "Someone" for names that fail the word filter.
- Fair limits: only spoken or waiting messages count toward duplicates and
  rate limits; only offensive words, links and phone numbers count toward an
  automatic mute. Small and Busy stream presets.
- YouTube data in logs is deleted after 30 days.
