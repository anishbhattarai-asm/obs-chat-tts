// Lists Microsoft Edge's free online voices, to pick one for a language.
//   node scripts/voices.js          all voices, grouped by language
//   node scripts/voices.js ta       Tamil (ta-IN, ta-LK, ...)
//   node scripts/voices.js en-IN    English (India)
// No API key or quota needed.
import { EdgeTts } from "../src/tts/edge.js";

const filter = (process.argv[2] ?? "").toLowerCase();
const tts = new EdgeTts({ clock: { now: () => Date.now(), sample() {} }, log: { warn() {} } });
let names;
try {
  names = await tts.listVoices();
} catch (e) {
  console.error(`Could not read the voice list: ${e.message}`);
  process.exit(1);
}
const picked = names.filter((n) => !filter || n.toLowerCase().startsWith(filter)).sort();
if (!picked.length) {
  console.log(`No voices start with "${process.argv[2]}". Try a two-letter language code such as ta, bn, ne, ur.`);
  process.exit(0);
}
const groups = new Map();
for (const n of picked) {
  const locale = n.split("-").slice(0, 2).join("-");
  if (!groups.has(locale)) groups.set(locale, []);
  groups.get(locale).push(n);
}
for (const [locale, list] of groups) console.log(`${locale.padEnd(8)} ${list.join("  ")}`);
console.log(`\n${picked.length} voice(s). Put one in "voice" of a languages entry in config.json.`);
