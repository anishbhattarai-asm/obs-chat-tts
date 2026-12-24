import { test } from "node:test";
import assert from "node:assert/strict";
import { baseForm, gurmukhiToDevanagari, normDeva } from "../src/moderation/normalize.js";
import { romanToDevanagari, convertLine } from "../src/moderation/translit.js";
import { detectLanguage, parseMarkers } from "../src/moderation/language.js";
import { readList } from "./helpers.js";
import { DEFAULTS, upgradeLegacy, validate } from "../src/config.js";

test("baseForm: NFKC, lower case, invisible characters, look-alikes, digits", () => {
  assert.equal(baseForm("ＨＥＬＬＯ"), "hello");
  assert.equal(baseForm("he\u200Bl\u2060lo\uFEFF"), "hello");
  assert.equal(baseForm("ʜᴇʟʟᴏ"), "hello");
  assert.equal(baseForm("рор"), "pop"); // Cyrillic
  assert.equal(baseForm("१२३ ੧੨੩"), "123 123");
  assert.equal(baseForm("a\u0007b"), "a b"); // control characters become spaces
});

test("Gurmukhi to Devanagari", () => {
  assert.equal(gurmukhiToDevanagari("ਕੀ ਹਾਲ ਹੈ ਵੀਰੇ"), "की हाल है वीरे");
  assert.equal(gurmukhiToDevanagari("ਪੱਕਾ"), "पक्का"); // addak doubles the next consonant
  assert.equal(gurmukhiToDevanagari("ਤੁਸੀਂ"), "तुसीं"); // bindi
  assert.equal(gurmukhiToDevanagari("ਮੁੰਡਾ"), "मुंडा"); // tippi
  assert.equal(gurmukhiToDevanagari("ਸ਼ੇਰ ਖ਼ਾਸ"), "शेर ख़ास");
  assert.equal(gurmukhiToDevanagari("ੳੁਹ ੲਿਹ"), "उह इह"); // vowel bearers
  assert.equal(gurmukhiToDevanagari("hello ਜੀ"), "hello जी");
});

test("Devanagari folding for matching", () => {
  assert.equal(normDeva("भोसड़ीके"), normDeva("भोसडिके"));
  assert.equal(normDeva("चूतिया"), normDeva("चुतिया"));
  assert.equal(normDeva("गाँड"), normDeva("गांड"));
  assert.equal(normDeva("ਚੂਤੀਆ"), normDeva("चूतीआ"));
  assert.notEqual(normDeva("लण्ड"), normDeva("लन्द")); // retroflex n is kept
});

test("Roman to Devanagari for speech", () => {
  assert.equal(romanToDevanagari("bhai"), "भाई");
  assert.equal(romanToDevanagari("kya"), "क्या");
  assert.equal(romanToDevanagari("chutiya"), "चुतिया");
  assert.equal(romanToDevanagari("veere", "pa"), "वीरे");
  assert.equal(romanToDevanagari("kheloge"), "खेलोगे");
  assert.equal(convertLine("paaji next match kado lagauna", "pa"), "पाजी next match कदों लगाउणा");
  assert.equal(convertLine("veere tusi bahut vadiya khed rahe ho", "pa"), "वीरे तुसीं बहुत वधिया खेड रहे हो");
  assert.equal(convertLine("bro ye game op hai"), "bro ये game op है");
});

test("language detection: script first, then Punjabi markers", () => {
  const markers = new Map([["pa", parseMarkers(readList("punjabi-markers.txt"))]]);
  const lang = (t) => detectLanguage(t, DEFAULTS.languages, markers).lang;
  assert.equal(lang("ਕੀ ਹਾਲ ਹੈ ਵੀਰੇ"), "pa");
  assert.equal(lang("भाई क्या कर रहे हो"), "hi");
  assert.equal(lang("veere vadiya"), "pa"); // two ordinary markers
  assert.equal(lang("tusi kithe ho"), "pa"); // distinctive
  assert.equal(lang("kiddan"), "pa"); // one distinctive marker
  assert.equal(lang("paaji hello"), "hi"); // one ordinary marker is not enough
  assert.equal(lang("menu dekho bhai"), "hi"); // "menu" alone is also English
  assert.equal(lang("bhai kya kar raha hai"), "hi");
  assert.equal(lang("hello bro, love from Delhi"), "hi");
  assert.equal(lang("ki haal hai veere"), "hi"); // only veere: unsure, so Hindi
});

test("JSON logs rotate at their size cap", async () => {
  const { JsonLog } = await import("../src/util/jsonlog.js");
  const { mkdtempSync, statSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "ttslog"));
  const log = new JsonLog(join(dir, "chat.jsonl"), { maxBytes: 2000 });
  for (let i = 0; i < 100; i++) log.write({ state: "live", connects: i });
  assert.ok(existsSync(join(dir, "chat.jsonl.1")), "older copy kept");
  assert.ok(statSync(join(dir, "chat.jsonl")).size <= 2100, "current file stays near the cap");
});

test("any language can be added in config.json: script, marker words, voice", () => {
  const languages = [
    ...DEFAULTS.languages,
    { code: "ta", name: "Tamil", voice: "ta-IN-PallaviNeural", scripts: ["Tamil"], markers: "tamil-markers.txt" },
    { code: "bn", name: "Bengali", voice: "bn-IN-TanishaaNeural", scripts: ["Bengali"] },
  ];
  assert.deepEqual(validate({ ...DEFAULTS, languages }), []);
  const markers = new Map([["ta", new Map([["vanakkam", 2], ["enna", 1], ["da", 1]])]]);
  const lang = (t) => detectLanguage(t, languages, markers);
  assert.equal(lang("\u0BB5\u0BA3\u0B95\u0BCD\u0B95\u0BAE\u0BCD").lang, "ta"); // Tamil script
  assert.equal(lang("\u0986\u09AE\u09BF \u09AD\u09BE\u09B2\u09CB").lang, "bn"); // Bengali script
  assert.equal(lang("vanakkam bro").lang, "ta"); // one distinctive marker
  assert.equal(lang("enna da").lang, "ta"); // two ordinary markers
  assert.equal(lang("hello bro").lang, "hi"); // default
  const thai = lang("\u0E2A\u0E27\u0E31\u0E2A\u0E14\u0E35");
  assert.equal(thai.lang, "hi");
  assert.match(thai.reason, /Thai script, which no language/);
});

test("language settings are checked", () => {
  const bad = (languages) => validate({ ...DEFAULTS, languages }).join("; ");
  assert.match(bad([{ code: "hi", voice: "nope" }]), /voice/);
  assert.match(bad([{ code: "hi", voice: "hi-IN-MadhurNeural", scripts: ["Klingon"] }]), /scripts may only/);
  assert.match(bad([{ code: "hi", voice: "hi-IN-MadhurNeural", markers: "../secret.txt" }]), /markers/);
  assert.match(bad([{ code: "hi", voice: "hi-IN-MadhurNeural", default: true }, { code: "pa", voice: "hi-IN-MadhurNeural", default: true }]), /only one/);
  assert.match(bad([{ code: "hi", voice: "hi-IN-MadhurNeural" }, { code: "hi", voice: "hi-IN-SwaraNeural" }]), /twice/);
  assert.match(bad([]), /1 to 30/);
});

test("old configs (voices.hindi, voices.punjabi, romanToDevanagari) still work", () => {
  const up = upgradeLegacy({ voices: { hindi: "hi-IN-SwaraNeural", punjabi: "hi-IN-MadhurNeural", fallback: "hi-IN-SwaraNeural" }, romanToDevanagari: { hindi: false, punjabi: true } });
  assert.equal(up.languages[0].voice, "hi-IN-SwaraNeural");
  assert.equal(up.languages[1].romanToDevanagari, true);
  assert.equal(up.romanToDevanagari, undefined);
  assert.deepEqual(up.voices, { fallback: "hi-IN-SwaraNeural" });
  assert.deepEqual(validate({ ...DEFAULTS, ...up }), []);
});
