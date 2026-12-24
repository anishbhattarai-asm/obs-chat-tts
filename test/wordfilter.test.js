import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WordFilter } from "../src/moderation/wordfilter.js";
import { ListFile } from "../src/util/listfile.js";
import { realFilter } from "./helpers.js";
import { USERS } from "../src/chat/fake.js";

const wf = realFilter();
const blocked = (t, o) => wf.check(t, o).blocked;

const MUST_BLOCK = {
  "English plain": ["fuck", "you are a bitch", "shit game", "motherfucker", "asshole", "kill yourself"],
  "English leetspeak": ["sh1t", "$hit", "@ss", "b1tch", "f4gg0t", "5h1t", "a55", "$h!t", "fuk"],
  "English spaced and dotted": ["f u c k", "f.u.c.k", "f-u-c-k", "f_u_c_k", "s h i t", "fu ck this", "b i t c h"],
  "English repeats and case": ["fuuuuuck", "FUCK", "FuCk", "shiiiiit", "Biiitch"],
  "English masked": ["f*ck", "f**k", "sh*t", "b#tch"],
  "English invisible and look-alike": ["f\u200Buck", "f\u200Cu\u200Dck", "fu\u00ADck", "ｆｕｃｋ", "ʙɪᴛᴄʜ", "fuсk" /* Cyrillic с */, "𝐟𝐮𝐜𝐤", "ⓕⓤⓒⓚ"],
  "Hindi Roman": ["chutiya", "chootiya", "chutiyaa", "ch00tiya", "c.h.u.t.i.y.a", "madarchod", "madar chod", "maderchod", "bhenchod", "bhen chod", "behenchod", "bhosdike", "b.h.o.s.d.i.k.e", "bh0sdike", "bsdk", "gaand", "gaandu", "lund", "lavde", "lawde", "randi", "harami", "haramzada", "bhadwe", "teri maa ki chut", "jhaatu", "mkc"],
  "Hindi Devanagari": ["मादरचोद", "मादर चोद", "चूतिया", "चुतिया", "चूत\u200Dिया", "भोसड़ीके", "भोसडीके", "गांड", "गाँड", "लंड", "लौड़ा", "रंडी", "हरामी", "भड़वा", "चूतियाााा"],
  "Punjabi Roman": ["pencho", "penchod", "phudi", "fuddi", "kanjar", "kanjri", "maa di phudi", "bhainchod"],
  "Punjabi Gurmukhi": ["ਫੁੱਦੀ", "ਫੁਦੀ", "ਕੰਜਰ", "ਭੈਣਚੋਦ", "ਚੂਤੀਆ", "ਗਾਂਡੂ", "ਰੰਡੀ"],
  "Nepali Roman": ["muji", "muzi", "mujiko", "machikne", "machhikne", "maachikne", "lado", "puti", "randiko", "ma chikne"],
  "Nepali Devanagari": ["मुजी", "मुजि", "माचिक्ने", "लाडो", "पुती"],
  "Inside a sentence": ["bhai tu chutiya hai", "ye game ekdam shit hai yaar", "oye kanjar", "kasto muji game"],
};

for (const [group, list] of Object.entries(MUST_BLOCK)) {
  test(`blocks: ${group}`, () => {
    for (const t of list) assert.ok(blocked(t), `should block: ${JSON.stringify(t)}`);
  });
}

const MUST_PASS = {
  "English look-alikes": ["class", "classic", "assassin", "pass", "bass", "grass", "Scunthorpe", "hello", "shell", "title", "document", "cocktail", "Dickens", "Essex", "therapist", "grape", "analysis", "assignment", "Fukuoka", "shiitake", "cumulative", "penistone", "sussex", "button", "cockpit", "hitch", "pitch"],
  "Gaming English": ["where we land", "land at pochinki", "nice landing", "hand cam", "band", "sand", "random squad", "I'm done", "push now", "cut the zone", "put a smoke", "that was cool"],
  "Hinglish innocent": ["chutney recipe", "Gandhi jayanti", "ganda game tha", "gandi baat", "kya chakka mara", "mera kutta", "chod do bhai", "chhod do", "chhutti hai", "mujhe bhi", "ladoo khao", "laddu", "genda phool", "Asha Bhosle", "Randy Orton", "bc yaar late ho gaya", "mc khelte hai", "saala", "kamina", "class mein hoon", "sab chill hai", "bhai bandh karo", "gaana lagao", "lauki ki sabzi"],
  "Devanagari innocent": ["छुट्टी", "गांधी", "गंदा", "लड्डू", "मुझे", "गेंदा", "चटनी", "भाई क्या कर रहे हो", "लंडन"],
  "Punjabi innocent": ["ki haal hai veere", "tusi kiddan ho", "vadiya khed rahe ho", "paaji next match kado lagauna", "ਕੀ ਹਾਲ ਹੈ ਵੀਰੇ", "ਬਹੁਤ ਵਧੀਆ ਖੇਡ ਰਹੇ ਹੋ", "ਕੁੱਤਾ", "sat sri akal", "chak de phatte", "tatta paani"],
  "Nepali innocent": ["kasto cha dai", "ramro khelnu bhayo", "kukur", "bhalu", "machis", "mujhe nepal jana hai", "love from Kathmandu", "dhanyabad"],
};

for (const [group, list] of Object.entries(MUST_PASS)) {
  test(`does not block: ${group}`, () => {
    for (const t of list) {
      const r = wf.check(t);
      assert.ok(!r.blocked, `should not block ${JSON.stringify(t)} (hit ${r.entry} via ${r.how}, matched "${r.match}")`);
    }
  });
}

test("does not block: every normal and innocent fake chat line", async () => {
  const { spamScenario } = await import("../src/chat/fake.js");
  for (const p of spamScenario({ count: 2000, seed: 7 })) {
    if (["normal", "innocent", "noprefix", "copypasta", "repeat"].includes(p.kind)) {
      const r = wf.check(p.text);
      assert.ok(!r.blocked, `false hit on ${JSON.stringify(p.text)} (${r.entry} via ${r.how})`);
    }
  }
});

const COMMON_ENGLISH = ("the be to of and a in that have it for not on with he as you do at this but his by from they we say her she or an will my one all would there their what so up out if about who get which go me when make can like time no just him know take people into year your good some could them see other than then now look only come its over think also back after use two how our work first well way even new want because any these give day most us is was are were been has had did said each tell does set three want air play small end put home read hand port large spell add land here must big high such follow act why ask men change went light kind off need house picture try again animal point mother world near build self earth father head stand own page should country found answer school grow study still learn plant cover food sun four between state keep eye never last let thought city tree cross farm hard start might story saw far sea draw left late run don't while press close night real life few north open seem together next white children begin got walk example ease paper group always music those both mark often letter until mile river car feet care second book carry took science eat room friend began idea fish mountain stop once base hear horse cut sure watch color face wood main enough plain girl usual young ready above ever red list though feel talk bird soon body dog family direct pose leave song measure door product black short numeral class wind question happen complete ship area half rock order fire south problem piece told knew pass since top whole king space heard best hour better true during hundred five remember step early hold west ground interest reach fast verb sing listen six table travel less morning ten simple several vowel toward war lay against pattern slow center love person money serve appear road map rain rule govern pull cold notice voice unit power town fine certain fly fall lead cry dark machine note wait plan figure star box noun field rest correct able pound done beauty drive stood contain front teach week final gave green oh quick develop ocean warm free minute strong special mind behind clear tail produce fact street inch multiply nothing course stay wheel full force blue object decide surface deep moon island foot system busy test record boat common gold possible plane stead dry wonder laugh thousand ago ran check game shape equate hot miss brought heat snow tire bring yes distant fill east paint language among grand ball yet wave drop heart am present heavy dance engine position arm wide sail material size vary settle speak weight general ice matter circle pair include divide syllable felt perhaps pick sudden count square reason length represent art subject region energy hunt probable bed brother egg ride cell believe fraction forest sit race window store summer train sleep prove lone leg exercise wall catch mount wish sky board joy winter sat written wild instrument kept glass grass cow job edge sign visit past soft fun bright gas weather month million bear finish happy hope flower clothe strange gone jump baby eight village meet root buy raise solve metal whether push seven paragraph third shall held hair describe cook floor either result burn hill safe cat century consider type law bit coast copy phrase silent tall sand soil roll temperature finger industry value fight lie beat excite natural view sense ear else quite broke case middle kill son lake moment scale loud spring observe child straight consonant nation dictionary milk speed method organ pay age section dress cloud surprise quiet stone tiny climb cool design poor lot experiment bottom key iron single stick flat twenty skin smile crease hole trade melody trip office receive row mouth exact symbol die least trouble shout except wrote seed tone join suggest clean break lady yard rise bad blow oil blood touch grew cent mix team wire cost lost brown wear garden equal sent choose fell fit flow fair bank collect save control decimal gentle woman captain practice separate difficult doctor please protect noon whose locate ring character insect caught period indicate radio spoke atom human history effect electric expect crop modern element hit student corner party supply bone rail imagine provide agree thus capital won't chair danger fruit rich thick soldier process operate guess necessary sharp wing create neighbor wash bat rather crowd corn compare poem string bell depend meat rub tube famous dollar stream fear sight thin triangle planet hurry chief colony clock mine tie enter major fresh search send yellow gun allow print dead spot desert suit current lift rose continue block chart hat sell success company subtract event particular deal swim term opposite wife shoe shoulder spread arrange camp invent cotton born determine quart nine truck noise level chance gather shop stretch throw shine property column molecule select wrong gray repeat require broad prepare salt nose plural anger claim continent oxygen sugar death pretty skill women season solution magnet silver thank branch match suffix especially fig afraid huge sister steel discuss forward similar guide experience score apple bought led pitch coat mass card band rope slip win dream evening condition feed tool total basic smell valley nor double seat arrive master track parent shore division sheet substance favor connect post spend chord fat glad original share station dad bread charge proper bar offer segment slave duck instant market degree populate chick dear enemy reply drink occur support speech nature range steam motion path liquid log meant quotient teeth shell neck").split(" ");

test("does not block: 1000 common English words", () => {
  const hits = COMMON_ENGLISH.filter((w) => blocked(w)).map((w) => `${w} -> ${wf.check(w).entry}`);
  assert.deepEqual(hits, []);
});

test("usernames: same filter plus words inside one-word names", () => {
  assert.ok(blocked("ChutiyaGamer99", { username: true }));
  assert.ok(blocked("xx_fucker_xx", { username: true }));
  assert.ok(blocked("bhosdikebhai", { username: true }));
  assert.ok(blocked("FuCkBoY", { username: true }));
  for (const name of ["ClassicGamer", "Gandhi_Fan", "Scunthorpe United", "Assassin007", "LandMaster", "ModRavi", "PriyaSharma", "Gurpreet Singh"]) {
    assert.ok(!blocked(name, { username: true }), `should not block username ${name}`);
  }
  for (const u of USERS.filter((x) => x.user !== "ChutiyaGamer99")) assert.ok(!blocked(u.user, { username: true }), u.user);
});

test("allowlist overrides an entry, including joined and converted matches", () => {
  const f = new WordFilter();
  f.setLists(["lund", "fuck*"], ["lund", "fuckup"]);
  assert.ok(!f.check("lund").blocked);
  assert.ok(!f.check("fuckup").blocked);
  assert.ok(f.check("fucking").blocked);
});

test("fails closed: an unloaded filter throws instead of letting text through", () => {
  assert.throws(() => new WordFilter().check("hello"));
});

test("blocklist.txt edits are picked up by reloading the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "ttslist"));
  const path = join(dir, "blocklist.txt");
  writeFileSync(path, "# test\nbanana\n");
  const f = new WordFilter();
  const file = new ListFile(path, { log: { info() {}, warn() {} }, onChange: (e) => f.setLists(e, []) });
  f.setLists(file.load(), []);
  assert.ok(f.check("banana").blocked);
  assert.ok(!f.check("mango").blocked);
  writeFileSync(path, "mango\n");
  file.load();
  f.setLists(file.entries, []);
  assert.ok(f.check("mango").blocked);
  assert.ok(!f.check("banana").blocked);
  file.append("kiwi");
  assert.ok(file.entries.includes("kiwi"));
});

test("a deleted blocklist keeps the last loaded entries", () => {
  const dir = mkdtempSync(join(tmpdir(), "ttslist"));
  const path = join(dir, "blocklist.txt");
  writeFileSync(path, "banana\n");
  const file = new ListFile(path, { log: { info() {}, warn() {} } });
  file.load();
  file.path = join(dir, "missing.txt");
  assert.deepEqual(file.load(), ["banana"]);
});

test("list files are reloaded by the folder watcher when saved", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ttswatch"));
  const path = join(dir, "blocklist.txt");
  writeFileSync(path, "banana\n");
  let changes = 0;
  const file = new ListFile(path, { log: { info() {}, warn() {} }, onChange: () => { changes++; } });
  file.load();
  file.watch();
  await new Promise((r) => setTimeout(r, 100));
  writeFileSync(path, "banana\nmango\n");
  for (let i = 0; i < 40 && changes === 0; i++) await new Promise((r) => setTimeout(r, 50));
  file.close();
  assert.ok(changes >= 1, "change noticed");
  assert.deepEqual(file.entries, ["banana", "mango"]);
});
