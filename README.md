# Chat TTS for OBS

Reads your YouTube live chat aloud on your stream, in the language each
message is written in, with free online voices. For Windows, next to OBS.

![A tour of the setup page and the control page](docs/images/demo.gif)

> **Beta: v1.0.0-beta.1.** The first public test version. It runs on real
> streams, but expect rough edges; what testers find goes into
> [Known issues](#known-issues). Problems and ideas are welcome as
> [issues](https://github.com/anishbhattarai-asm/obs-chat-tts/issues).

**Contents:** [What it does](#what-it-does) · [Please know](#please-know) ·
[Install](#install-about-5-minutes) · [API key](#get-your-youtube-api-key) ·
[Viewer commands](#viewer-commands) · [Control page](#control-page) ·
[Names](#names-and-regulars) · [Moderation](#moderation) ·
[Languages](#languages) · [Troubleshooting](#troubleshooting) ·
[Update](#update) · [Uninstall](#uninstall) · [Privacy](#privacy) ·
[Developers](#for-developers) · [Licence](#licence)

## What it does

- Viewers type `!tts hello bro` and your stream hears **"Ravi says, hello bro"**.
- **Many languages**: Hindi, Hinglish and English out of the box, plus
  Punjabi, Nepali, Marathi, Bengali, Gujarati, Tamil, Telugu and Urdu to pick
  on the setup page. A Devanagari message is read as "Ravi ने कहा, ...".
- **Names**: nicknames for your regulars, cleaned YouTube names for everyone
  else (`@ravi_gamer_4821` becomes "ravi gamer"), and "Someone" for names
  that fail the word filter.
- **Moderation**: blocked words in several scripts (with the usual tricks
  such as f*ck, b.a.d or spaced letters), no links, phone numbers or emails,
  fair rate limits, duplicates, automatic mutes for repeat offenders.
- **Starts with OBS** and connects to your chat by itself when you go live.
- **Saves quota**: checks chat every 5 s while it is busy and every 15 s once
  it has been quiet for 3 minutes.
- **Control page** in your browser: pause, skip, test, regulars, limits,
  and everything that was not read, with the reason.
- **Light and private**: one small background program at low priority,
  reachable only from your own PC. No account, no tracking.

## Please know

- **The voices are Microsoft's online voices** (the ones Microsoft Edge's
  Read Aloud uses). The text of every message that is read is sent to that
  service. Using it this way is unofficial: it can change or stop working at
  any time, and then Chat TTS cannot speak until an update fixes it.
- **Chat is read with the YouTube Data API**, using a free API key that you
  create (5 minutes, no payment). Chat TTS uses YouTube API Services; by
  using Chat TTS you agree to be bound by the
  [YouTube Terms of Service](https://www.youtube.com/t/terms). See also the
  [Google Privacy Policy](https://www.google.com/policies/privacy).
- **No filter is perfect.** Chat TTS blocks a lot, but people find new ways.
  You are responsible for what plays on your stream; keep the Stop button
  near.
- Chat TTS is **not made by, affiliated with or endorsed by** YouTube,
  Google, Microsoft or the OBS Project.

## Install (about 5 minutes)

You need Windows 10 or 11 (64-bit), [OBS Studio](https://obsproject.com)
30 or newer (tested with OBS 33), a Google account for the API key, and an
internet connection. Node.js is included; nothing else to install, and no
admin rights needed.

1. **Download** the ZIP from the
   [releases page](https://github.com/anishbhattarai-asm/obs-chat-tts/releases): the newest release
   is at the top (marked *Pre-release* during the beta).
2. **Optional: check it.** In PowerShell, run
   `Get-FileHash .\obs-chat-tts-*-windows-x64.zip` and compare the result
   with the SHA-256 on the release page.
3. **Unzip it and move the `ChatTTS` folder to your own user folder:**
   `C:\Users\<your name>\ChatTTS` (type `%USERPROFILE%` in Explorer's address
   bar to get there). Not in Downloads or a temporary folder (easy to clean
   up by mistake), not inside the ZIP, and not in Documents or Desktop when
   OneDrive syncs them (OneDrive uploads the folder and can turn its files
   into online-only placeholders). Spaces and non-English letters in the path
   are fine. The script's status warns if the folder is one of these.
4. **In OBS:** Tools > Scripts > **+** and pick `chat-tts.lua` from that
   folder.
5. **Press "Add or update the browser source".** This adds a source called
   "Chat TTS audio" to the current scene, set up the right way. It only does
   this when you press it.

   ![The script's settings in OBS](docs/images/obs-script-settings.png)

6. **The setup page opens in your browser.** If it does not, press
   **Open control page**. Six steps: agree to the privacy notice, your API
   key, your channel, languages and voices (with a Test button), stream
   size, and a final check.
7. **Go live.** Chat TTS finds your live stream and starts reading. For an
   unlisted stream, paste its link on the control page.

### Windows and browser warnings

- A browser may say the ZIP "isn't commonly downloaded". That is normal for
  new files. Keep it only if it came from this repository's Releases page,
  and check the SHA-256 (step 2).
- You never double-click a program: OBS starts Chat TTS itself, so Windows
  SmartScreen has nothing to ask about.
- `ChatTTS\node\node.exe` is the official Node.js program, digitally signed by
  the OpenJS Foundation (right-click > Properties > Digital Signatures).
- If your antivirus flags a file, do not turn your protection off. Compare
  the SHA-256 with the release page and
  [open an issue](https://github.com/anishbhattarai-asm/obs-chat-tts/issues)
  with the antivirus name and its message.

## Get your YouTube API key

The setup page walks you through this, with links:

1. Open [Google Cloud: new project](https://console.cloud.google.com/projectcreate),
   sign in, name the project (for example *Chat TTS*) and press **Create**.
2. Open [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com),
   check that your new project is selected at the top, and press **Enable**.
3. Open [Credentials](https://console.cloud.google.com/apis/credentials),
   press **Create credentials** > **API key**, and copy the key.
4. Recommended: **Edit API key** > **API restrictions** > **Restrict key** >
   tick only **YouTube Data API v3** > **Save**. Leave **Application
   restrictions** at **None**.
5. Paste it on the setup page and press **Check key**.

![The API key step](docs/images/setup-2-api-key.png)

The key stays on your PC (`%APPDATA%\ChatTTS\.env`). It is never shown again,
logged, or included in exported settings. Keep it to yourself; you can delete
it in Google Cloud at any time and make a new one.

### How much quota does it use?

Google gives each key 10,000 units a day, reset at midnight Pacific time.
Reading chat costs 5 units per check, and Google keeps each check open about
10 seconds:

| Chat | Checks | Units per hour | 10,000 units last |
|-|-|-|-|
| Busy (a message in the last 3 minutes) | every 5 s | about 1,200 | about 8 hours |
| Quiet for 3 minutes | every 15 s | about 720 | about 14 hours |

Finding your stream costs about 2 units per try for up to 3 minutes. The
control page shows units per hour right now and how long today's quota lasts.

## Viewer commands

| Viewer types | What happens |
|-|-|
| `!tts hello bro` | Read aloud: "Ravi says, hello bro" |
| `hello bro` (no command) | Not read, while "Only messages starting with a command" is on (the default) |

- The command can be changed, or turned off so every message is read
  (Settings page).
- Who may use it: everyone (default), members and moderators, moderators
  only, or a list of people (Settings).
- Limits per person, to keep it fair (see [Moderation](#moderation)).
- Never read: links, email addresses, phone numbers, blocked words,
  emoji-only or symbol-only messages, and messages longer than 100
  characters or 8 seconds of speech.

## Control page

Open it with **Open control page** in the script's settings, or at
http://127.0.0.1:8787/control (the port can differ, see the script's
settings).

![The control page](docs/images/control-page.png)

- **Status**: the app, chat, voice, the OBS browser source, and today's
  quota, each in plain words.
- **YouTube stream**: connect to a stream link, find your stream, disconnect.
- **Playback**: what is playing and waiting, Pause, Skip, Clear, Stop, Test
  voice, and Approval mode (you approve each message first).
- **Limits** with **Small stream** and **Busy stream** presets.
- **Regulars and names**, **Mute a user**, **Block a word**.
- **Blocked messages**: everything that was not read, and why.
- **Settings** (top right): everything from setup, plus export and import of
  your settings (without the API key).

## Names and regulars

| Who | Said as |
|-|-|
| A regular you gave a nickname | `Priya didi says, hello bro` |
| Anyone else | their YouTube name, cleaned: `@ravi_gamer_4821` becomes `ravi gamer says, hello bro` |
| A name that fails the word filter, or that you marked "Never say" | `Someone says, hello bro` |
| A message written in Devanagari | `Priya didi ने कहा, ...` (and `किसी ने कहा, ...`) |

![Regulars, recent chatters and limits](docs/images/regulars-and-limits.png)

On the control page, **Regulars and names** lists your regulars and the
recent chatters with how many messages each has sent. Search, add, edit and
delete, press **Test** to hear how a name sounds, or **Never say** for anyone;
it applies at once, even to messages already waiting. To add someone who is
not in chat right now, paste their channel link or @handle (looked up once,
1 quota unit).

Cleaning keeps a name close to the original and only removes what cannot be
spoken well: `@`, underscores and symbols, emoji, and trailing numbers of 3 or
more digits. YouTube's automatic `@user-xxxxxxxx` handles are said as
"Someone". Names can be turned off on the Settings page.

## Moderation

Every message passes all of these before any voice is requested:

- The `!tts` command (default on) and who may use it.
- Blocked and muted users.
- No links, email addresses, phone numbers, emoji-only or symbol-only text.
- Blocked words, after normalising case, accents, invisible characters,
  look-alike letters, leetspeak, repeats, spaced or dotted letters, masked
  words such as `f*ck`, and words split in two. Roman Hindi is also checked
  in Devanagari.
- At most 100 characters, 20 words and 8 seconds of speech (the name before
  the message does not count).
- No duplicates or near-duplicates within 60 s, from anyone.
- Rate limits: **Small stream** (default) allows one message per person per
  10 s and 20 per 10 minutes; **Busy stream** one per 30 s and 5 per 10
  minutes. At most 8 are read per minute in total, and the queue holds 3. A
  message not started within 20 s of arriving, or 40 s after it was sent, is
  dropped. Owner and moderators skip the rate limits, not the filters.
- Only messages that were read or are waiting count: a skipped message never
  uses up anyone's limit, and a retry of it is not a duplicate.
- Three strikes in 10 minutes (blocked words, links or phone numbers only)
  mute that person for 15 minutes.
- Messages your moderators delete on YouTube are removed before they play.

![Blocked messages with their reasons](docs/images/blocked-messages.png)

**Your own words:** type them in **Block a word** on the control page, or edit
`my-blocked-words.txt` in `%APPDATA%\ChatTTS`. Words that must never be
blocked (a place name, say) go in `my-allowed-words.txt` there. The app's own
list (`app\blocklist.txt`) is improved by updates; your files are kept.

## Languages

Each message is read by the voice of its language. A language is recognised
by its writing system; the **main language** also reads text in English
letters. Pick languages and voices on the setup page:

| Language | Script | Notes |
|-|-|-|
| Hindi, Hinglish and English | Devanagari | the default main language |
| English | Latin | as a main language |
| Nepali, Marathi | Devanagari | as a main language, instead of Hindi |
| Punjabi | Gurmukhi | Microsoft has no free Punjabi voice yet, so Gurmukhi is converted for a Hindi voice; a Punjabi voice is used once one exists |
| Bengali, Gujarati, Tamil, Telugu, Urdu | their own scripts | can be added to any main language |

Two languages that share a script (Hindi, Nepali and Marathi all use
Devanagari) cannot be on together; the setup page greys them out.

### Add your own language

Any language with a Microsoft voice can be added by hand in
`%APPDATA%\ChatTTS\config.json` (close OBS first, or save and it reloads):

```json
"languages": [
  { "code": "hi", "name": "Hindi, Hinglish and English", "voice": "hi-IN-MadhurNeural", "scripts": ["Devanagari"], "default": true },
  { "code": "ml", "name": "Malayalam", "voice": "ml-IN-MidhunNeural", "scripts": ["Malayalam"] }
]
```

- `scripts`: writing systems that mean this language, from Latin,
  Devanagari, Gurmukhi, Bengali, Gujarati, Oriya, Tamil, Telugu, Kannada,
  Malayalam, Sinhala, Arabic, Hebrew, Cyrillic, Greek, Armenian, Georgian,
  Thai, Lao, Khmer, Myanmar, Tibetan, Ethiopic, Hangul, Hiragana, Katakana and
  Han.
- `markers` (optional): a word list file in `%APPDATA%\ChatTTS` that
  recognises the language when it is typed in English letters, one
  `word weight` per line (2: this word alone is enough; 1: two are needed).
  See `app\punjabi-markers.txt`.
- Voices: [Microsoft's voice list](https://learn.microsoft.com/azure/ai-services/speech-service/language-support?tabs=tts),
  or `node scripts/voices.js ml` from a source checkout.
- Add rude words in your language to `my-blocked-words.txt`.

Marker files and blocked words for more languages are welcome as pull
requests.

## Troubleshooting

### I can't hear the voice

There are two different things here: **your viewers hearing it** and **you
hearing it yourself**. Start a test: press **Test voice** on the control page
and watch the **Chat TTS audio** meter in OBS's Audio Mixer.

![The Chat TTS audio source and its meter in OBS](docs/images/obs-browser-source.png)

**The meter does not move: nothing reaches OBS.**

1. Is there a source called **Chat TTS audio** in your scene? If not, press
   **Add or update the browser source** in Tools > Scripts > `chat-tts.lua`.
2. Look at the **Overlay** row on the control page:
   - *not connected*: the browser source is missing or uses another port.
     Press **Add or update the browser source** again.
   - *hidden in OBS*: the source is hidden (eye icon) or in a scene that is
     not live. Chat TTS pauses while hidden.
   - *paused*: press **Resume** on the control page.
3. Look at the **Voice** row. *problem* means Microsoft's voice service did
   not answer; it retries by itself. If it never recovers, see
   [the voice stopped working](#the-voice-stopped-working-for-good).
4. In the Audio Mixer, check that **Chat TTS audio** is not muted (speaker
   icon) and its fader is up.

**The meter moves but you hear nothing: your viewers do hear it.** OBS
does not play sources to your own headphones unless you ask it to:

1. In OBS, open **Edit > Advanced Audio Properties**. For **Chat TTS audio**,
   tick **Enable** under **Audio Monitoring**. In older OBS versions this is
   a list: choose **Monitor and Output** (not **Monitor Only**, which takes
   the voice off your stream).

   ![Advanced Audio Properties in OBS 33](docs/images/obs-advanced-audio.png)

2. In OBS **Settings > Audio > Advanced**, set **Monitoring Device** to the
   headphones or speakers you actually listen on. "Default" only works when
   Windows' default device is the one you are wearing.

   ![Settings, Audio, Advanced, Monitoring Device](docs/images/obs-monitoring-device.png)

3. Check that OBS is not turned down in the Windows volume mixer.

The setup page's final check shows the same two steps.

**Viewers hear the voice twice (an echo).** This happens when OBS captures
the same device it monitors to. Monitor to headphones, or make sure your
Desktop Audio source does not capture the monitoring device. And if you
watch your own stream in a browser tab, mute that tab: otherwise you hear
everything again a few seconds later.

### Chat is not read

- **Chat** row says *not connected*: press **Find my stream**, or paste the
  stream link and press **Connect**. Unlisted streams are never found by
  themselves.
- Check that a key and a channel are set (Settings page, or setup step 2 and
  3). "The stream is live but its chat is turned off" means what it says.
- Members-only chats cannot be read (they need a sign-in that Chat TTS does
  not do).
- Viewers must start with `!tts` while the command is on.
- **Blocked messages** on the control page lists every message that was not
  read, and why (for example *user_rate_limit* or *duplicate_self*).

### "Check key" says...

| Message | What to do |
|-|-|
| not valid | Copy the whole key again from Google Cloud > Credentials |
| YouTube Data API v3 is not turned on | APIs & Services > Library > YouTube Data API v3 > Enable, wait a minute |
| limited to other APIs | Edit the key: under API restrictions allow YouTube Data API v3 |
| only works for certain websites, IP addresses or apps | Edit the key: set Application restrictions to None |
| daily quota is used up | Wait for midnight Pacific time, or check what used it |

### The script's status says...

| Status | What to do |
|-|-|
| running from your Downloads folder, a OneDrive folder, a temporary folder or a ZIP | Close OBS, move the whole `ChatTTS` folder to `C:\Users\<your name>\ChatTTS`, open OBS, then remove the script in Tools > Scripts and add it again from there (your settings are kept) |
| The app files next to this script are missing or incomplete | Unzip the whole `ChatTTS` folder again (all of it), then reload the script |
| Port 8787 is used by another program | Enter another port in the script's settings (for example 8788), then press **Add or update the browser source** |
| Another copy of Chat TTS is already running | Remove the other `chat-tts.lua` from Tools > Scripts, or close the program that started the other copy |
| Setup is not finished | Press **Open control page** |
| Stopped restarting after 3 crashes | Look at `%APPDATA%\ChatTTS\logs\app.log` and open an issue with its last lines (remove anything private first) |

### The quota runs out

The Quota row shows units per hour and how long the rest lasts. Long busy
streams can use it up (see [the table](#how-much-quota-does-it-use)). Fewer
streams per day, or a second key in a second Google Cloud project for long
days, are the options.

### The voice stopped working for good

Microsoft's online voices are an unofficial service for Chat TTS and can
change. Check the [releases](https://github.com/anishbhattarai-asm/obs-chat-tts/releases)
for an update, and look for an existing issue before opening one.

### Where are the logs?

`%APPDATA%\ChatTTS\logs`: `app.log` (when OBS started the app),
`blocked.jsonl` (messages that were not read), `chat.jsonl` (connection
events only, no chat text), `latency.jsonl` (delays). Lines with YouTube
data are deleted after 30 days.

## Update

The control page and the script's status say when a new version exists.
On a beta, that includes newer betas; on a regular version, only regular
releases.
Chat TTS never downloads or installs anything by itself.

1. Close OBS.
2. Delete the old `ChatTTS` folder and unzip the new one in the same place.
3. Open OBS.

Your key, settings, nicknames, word lists and logs are in
`%APPDATA%\ChatTTS` and stay as they are.

## Uninstall

1. In OBS: Tools > Scripts, select `chat-tts.lua`, press the remove button.
2. Delete the **Chat TTS audio** source from your scenes.
3. Close OBS and delete the `ChatTTS` folder.
4. To remove your key, settings and logs too, delete `%APPDATA%\ChatTTS`. You
   can also delete the API key in Google Cloud > Credentials.

Nothing else was installed: no registry entries, services or startup items.

## Privacy

This is Chat TTS's privacy notice.

**What Chat TTS handles:** the public chat of your own live stream (message
text, author name, channel ID, message ID and time), read with the YouTube
Data API and your API key; your channel ID; your settings, nicknames and word
lists.

**Where data goes:**

- **Google (YouTube Data API):** requests made with your key: reading chat,
  finding your live stream, looking up a channel, checking the key.
- **Microsoft (online text-to-speech):** the text of each message that is
  read aloud, including the name said before it.
- **GitHub:** once a day, a request for the latest release version (no
  personal data; turn it off on the Settings page).
- Nowhere else. There is no analytics, no tracking and no account.

**What is stored, and only on your PC** (`%APPDATA%\ChatTTS`): the API key
(`.env`), settings (`config.json`), nicknames with the YouTube names of your
regulars (`regulars.json`), your word lists, and logs. Log lines with YouTube
data are deleted after 30 days, and so are regulars' YouTube names that were
not seen again for 30 days. The control page listens only on your own PC
(127.0.0.1) and refuses requests from websites.

**Deleting your data:** delete `%APPDATA%\ChatTTS`, and delete the API key in
Google Cloud > Credentials.

Chat TTS uses YouTube API Services. By using Chat TTS you agree to be bound by
the [YouTube Terms of Service](https://www.youtube.com/t/terms); Google's
handling of data is described in the
[Google Privacy Policy](https://www.google.com/policies/privacy). Questions
about privacy: [open an issue](https://github.com/anishbhattarai-asm/obs-chat-tts/issues).

## For developers

Run from source with Node.js 20 or newer (the release ships 26):

```
npm ci
npm test                                  # unit, process and package tests
node src/main.js --demo --port=8795       # invented chatters, no YouTube, no key
node src/main.js --fake --port=8795       # fake chat with test messages
npm run build                             # the release ZIP in dist\
```

`npm run build` downloads the Node.js build pinned in
`build/node-version.json`, checks it against that SHA-256, nodejs.org's list
and its signature, scans every file for keys and personal data (put your own
values in a git-ignored `.private-patterns.txt` to have them caught too), and
writes the ZIP with its SHA-256. The GitHub Action does the same on every push
and makes a draft release for version tags.

| Folder | What |
|-|-|
| `src/` | the app (server, chat client, voice client, moderation, setup) |
| `public/` | the control, setup, settings and overlay pages |
| `obs/chat-tts.lua` | the OBS script (LuaJIT FFI for a few Windows calls) |
| `scripts/` | build, scan, demo GIF and test tools |
| `test/` | tests; YouTube is always a local mock |

The pictures in `docs/images` come from demo mode (invented chatters) and a
separate test copy of OBS; `scripts/make-gif.mjs` builds the GIF from them.

## Known issues

None reported yet; testers' feedback will be listed here.

## Licence

[MIT](LICENSE). The ZIP includes Node.js (its licence is in `node\LICENSE`)
and the packages listed in `THIRD-PARTY-NOTICES.txt`. YouTube is a trademark
of Google LLC, Microsoft Edge of Microsoft, OBS Studio of the OBS Project;
Chat TTS is not affiliated with any of them. See the [changelog](CHANGELOG.md).
