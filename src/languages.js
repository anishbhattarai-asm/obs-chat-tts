// Languages the Setup and Settings pages offer. Each becomes an entry in
// config.json "languages". A language is picked by its writing system, so two
// languages that share one (Hindi, Nepali and Marathi all use Devanagari)
// cannot be on together. The main language also reads Roman (Latin) text.
// Other languages can still be added by hand in config.json (see README).
export const LANGUAGE_PRESETS = [
  { code: "hi", name: "Hindi, Hinglish and English", scripts: ["Devanagari"], voice: "hi-IN-MadhurNeural", voiceLocales: ["hi-IN"], canBeMain: true, sample: "नमस्ते, यह Chat TTS की आवाज़ है। Hello, this is Chat TTS." },
  { code: "en", name: "English", scripts: [], voice: "en-IN-PrabhatNeural", voiceLocales: ["en-IN", "en-US", "en-GB"], canBeMain: true, sample: "Hello, this is the Chat TTS voice." },
  { code: "ne", name: "Nepali", scripts: ["Devanagari"], voice: "ne-NP-SagarNeural", voiceLocales: ["ne-NP"], canBeMain: true, sample: "नमस्ते, यो Chat TTS को आवाज हो।" },
  { code: "mr", name: "Marathi", scripts: ["Devanagari"], voice: "mr-IN-ManoharNeural", voiceLocales: ["mr-IN"], canBeMain: true, sample: "नमस्कार, हा Chat TTS चा आवाज आहे." },
  { code: "pa", name: "Punjabi (Gurmukhi)", scripts: ["Gurmukhi"], voice: "hi-IN-MadhurNeural", voiceLocales: ["pa-IN", "hi-IN"], markers: "punjabi-markers.txt", sample: "ਸਤ ਸ੍ਰੀ ਅਕਾਲ, ਇਹ Chat TTS ਦੀ ਆਵਾਜ਼ ਹੈ।" },
  { code: "bn", name: "Bengali", scripts: ["Bengali"], voice: "bn-IN-BashkarNeural", voiceLocales: ["bn-IN", "bn-BD"], sample: "নমস্কার, এটি Chat TTS এর কণ্ঠস্বর।" },
  { code: "gu", name: "Gujarati", scripts: ["Gujarati"], voice: "gu-IN-NiranjanNeural", voiceLocales: ["gu-IN"], sample: "નમસ્તે, આ Chat TTS નો અવાજ છે." },
  { code: "ta", name: "Tamil", scripts: ["Tamil"], voice: "ta-IN-ValluvarNeural", voiceLocales: ["ta-IN"], sample: "வணக்கம், இது Chat TTS குரல்." },
  { code: "te", name: "Telugu", scripts: ["Telugu"], voice: "te-IN-MohanNeural", voiceLocales: ["te-IN"], sample: "నమస్కారం, ఇది Chat TTS స్వరం." },
  { code: "ur", name: "Urdu", scripts: ["Arabic"], voice: "ur-PK-AsadNeural", voiceLocales: ["ur-PK", "ur-IN"], sample: "السلام علیکم، یہ Chat TTS کی آواز ہے۔" },
];

export const presetByCode = (code) => LANGUAGE_PRESETS.find((p) => p.code === code) ?? null;

// Builds config.json "languages" from the pages' choice. Returns
// { languages } or { error }.
export function buildLanguages({ main, extras = [], voices = {} }) {
  const mainP = presetByCode(main);
  if (!mainP?.canBeMain) return { error: "pick a main language" };
  const picked = [mainP, ...[...new Set(extras)].filter((c) => c !== main).map(presetByCode)];
  if (picked.some((p) => !p)) return { error: "unknown language" };
  const owner = new Map();
  for (const p of picked) {
    for (const s of p.scripts) {
      if (owner.has(s)) return { error: `${owner.get(s)} and ${p.name} are both written in ${s}; pick one of them` };
      owner.set(s, p.name);
    }
  }
  const voiceFor = (p) => {
    const v = voices[p.code];
    return typeof v === "string" && /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z]+Neural$/.test(v) ? v : p.voice;
  };
  return {
    languages: picked.map((p, i) => ({
      code: p.code,
      name: p.name,
      voice: voiceFor(p),
      scripts: p.scripts,
      ...(p.markers ? { markers: p.markers } : {}),
      ...(i === 0 ? { default: true } : {}),
      romanToDevanagari: false,
    })),
  };
}

// The voices a language may use, from Edge's live list.
export function voicesFor(code, liveVoices = []) {
  const p = presetByCode(code);
  const locales = p?.voiceLocales ?? [code];
  for (const loc of locales) {
    const list = liveVoices.filter((v) => v.startsWith(`${loc}-`));
    if (list.length) return [...new Set([...list, ...liveVoices.filter((v) => locales.some((l) => v.startsWith(`${l}-`)))])];
  }
  return p ? [p.voice] : [];
}
